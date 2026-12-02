import type { OrbitControls } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useEffectEvent, useRef, type ComponentRef, type RefObject } from 'react'
import { PerspectiveCamera, Quaternion, Vector3, type Object3D } from 'three'
import { useStore } from '../store.ts'
import { useBounds } from './bounds.ts'
import { easedLeft, framingDistance, leastPace, nearestPose, viewBounds } from './framing.ts'
import { drawnReach, nearPlane } from './nearPlane.ts'
import { placeStructure } from './placement.ts'
import { structureRadius } from './shading.ts'

// drei's orbit controls update in a frame callback of priority -1, and a lower priority runs first without taking over
// the render, so each frame eases the view before they turn the camera, and every pass of the frame sees it
const beforeControls = -2

interface Props {
  controlsRef: RefObject<ComponentRef<typeof OrbitControls> | null>
  // The structure's object, which places the structure in the scene
  structureObject: Object3D
}

// What the frames ease: the entry they ease for, the centre, the turn and the radius eased to, the largest radius the
// entry's bounds have reached as it arrives, and whether the visitor has taken the view, after which the camera's
// distance is theirs
interface Eased {
  entry: string
  center: Vector3
  rotation: Quaternion
  radius: number
  most: number
  taken: boolean
}

// The way from the eased centre to the bounds' own, and the pose the turn eases towards, reused by every frame
const towards = new Vector3()
const pose = new Quaternion()

// A new entry is framed whole, whatever the style, as its first batch gives it: the structure's object turns it to its
// pose, upright where it's long and its broadest side towards the camera, and the camera looks level at its centroid
// down the z axis, the one side every entry opens on, so that Spin and the visitor turn the camera alone. While the
// rest of it arrives, the bounds move, grow and spread, and each frame the structure's object eases towards placing
// their centre at the origin and turning to their pose, or to whichever pose as good lies nearest the turn it has, so
// that it never swings half round where the pose's choice of way round tips over, not even as the exact bounds land,
// and the camera's distance towards framing the largest radius they have reached, so that the view only ever eases
// out as the entry comes, until the visitor zooms, turns or pans the view, which leaves the distance to them; the
// centre and the turn ease on. Once the entry has arrived, its exact bounds land the same way. The near plane follows
// the camera, and the far plane and the farthest the controls zoom out follow the bounds
export function Framing({ controlsRef, structureObject }: Props) {
  // The entry's bounds, as far as it has arrived
  const bounds = useBounds()
  const get = useThree((s) => s.get)
  const entry = useStore((s) => s.id)
  // Whether the entry has all arrived, after which its own radius is framed
  const whole = useStore((s) => s.structure.whole)
  const eased = useRef<Eased>({ entry: '', center: new Vector3(), rotation: new Quaternion(), radius: 0, most: 0, taken: false })

  // Sets the far plane beyond the farthest the bounds or the radius eased to could reach, and the farthest the
  // controls zoom out well before it
  const reachOut = (camera: PerspectiveCamera, radius: number) => {
    const controls = controlsRef.current
    const widest = Math.max(radius, bounds.radius)
    const far = framingDistance(widest, camera) * 4 + widest
    if (controls) controls.maxDistance = framingDistance(radius, camera) * 3
    if (camera.far === far) return
    camera.far = far
    camera.updateProjectionMatrix()
  }

  // Frames the entry by its bounds as they stand when it's framed, with nothing eased. Only a new entry is framed: a
  // later change of its bounds, or a repeat load of the entry shown, leaves the view to the easing
  const frame = useEffectEvent(() => {
    const controls = controlsRef.current
    const { camera } = get()
    if (bounds.radius === 0 || !controls || !(camera instanceof PerspectiveCamera)) return
    const distance = framingDistance(bounds.radius, camera)

    // The structure is turned to face the camera, which opens on the same side for every entry, so that Spin turns the
    // view about the structure's upright axis
    camera.position.set(0, 0, distance)
    controls.target.set(0, 0, 0)
    const view = eased.current
    view.entry = entry
    view.center.copy(bounds.center)
    view.rotation.copy(bounds.rotation)
    view.radius = bounds.radius
    view.most = bounds.radius
    view.taken = false
    reachOut(camera, view.radius)
    controls.update()
    placeStructure(structureObject, view.center, view.rotation)
    viewBounds.center.copy(view.center)
    viewBounds.offset = 0
    viewBounds.radius = view.radius
    structureRadius.value = view.radius
  })
  // Nothing is framed before the first entry arrives, and then each new one is
  useEffect(() => {
    if (entry !== '') frame()
  }, [entry])

  // A press, a wheel turn or a touch on the view takes it from the easing
  useEffect(() => {
    const controls = controlsRef.current
    if (!controls) return undefined
    const take = () => {
      eased.current.taken = true
    }
    controls.addEventListener('start', take)
    return () => controls.removeEventListener('start', take)
  }, [controlsRef])

  // Each frame, before the controls: the centre, the turn and the radius eased a step towards the bounds' centre and
  // pose and the radius framed, each by what's left to go and a least pace, of the radius for the centre and the
  // radius, and of a radian for the turn, which moves the structure's outermost atoms at that same pace of the radius,
  // and what follows them placed
  useFrame(({ camera }, delta) => {
    const view = eased.current
    const controls = controlsRef.current
    if (view.entry !== entry || entry === '' || !controls || !(camera instanceof PerspectiveCamera)) return
    view.most = Math.max(view.most, bounds.radius)
    const framed = whole ? bounds.radius : view.most
    const speed = leastPace * Math.max(framed, view.radius)
    towards.subVectors(bounds.center, view.center)
    const offset = towards.length()
    // The turn eases towards the nearest pose as good, while it isn't that pose exactly, as the angle between two turns
    // a rounding apart may read 0
    nearestPose(bounds.rotation, bounds.upright, view.rotation, pose)
    const turning = !view.rotation.equals(pose)
    if (offset > 0) {
      const left = easedLeft(offset, delta, speed)
      if (left === 0) view.center.copy(bounds.center)
      else view.center.addScaledVector(towards, 1 - left / offset)
      viewBounds.center.copy(view.center)
      viewBounds.offset = left
    }
    if (turning) {
      const turn = view.rotation.angleTo(pose)
      const left = easedLeft(turn, delta, leastPace)
      if (left === 0) view.rotation.copy(pose)
      else view.rotation.slerp(pose, 1 - left / turn)
    }
    if (offset > 0 || turning) placeStructure(structureObject, view.center, view.rotation)
    if (view.radius !== framed) {
      const gap = framed - view.radius
      const left = easedLeft(Math.abs(gap), delta, speed)
      view.radius = framed - Math.sign(gap) * left
      viewBounds.radius = view.radius
      structureRadius.value = view.radius
      reachOut(camera, view.radius)
      if (!view.taken) {
        const target = controls.target
        camera.position.sub(target).setLength(framingDistance(view.radius, camera)).add(target)
      }
    }
  }, beforeControls)

  // Each frame, after the controls have moved the camera, the near plane goes in front of what's drawn, as the
  // camera's distance from the structure's centre places it, with room for the way the centre has still to ease. The
  // centre sits at the origin, so a turn about it leaves the near plane where it is, and a zoom or a pan moves it
  useFrame(({ camera }) => {
    if (viewBounds.radius === 0 || !(camera instanceof PerspectiveCamera)) return
    const near = nearPlane(camera.position.length(), drawnReach() + viewBounds.offset, viewBounds.radius)
    if (near === camera.near) return
    camera.near = near
    camera.updateProjectionMatrix()
  })

  return null
}
