import { useEffect, useEffectEvent, useRef } from 'react'
import { BackSide, BufferAttribute, BufferGeometry, Mesh, Ray, type Object3D, type Sphere } from 'three'
import { MeshBasicNodeMaterial } from 'three/webgpu'
import { vdwRadii } from '../pdb/elements.ts'
import type { Placements } from '../pdb/placements.ts'
import type { ShownAtoms, Structure } from '../pdb/structure.ts'
import type { ColorBy } from '../options.ts'
import { shownAtoms, useStore, type PickTest } from '../store.ts'
import { requestSurface } from '../surface/surfaceWorker.ts'
import { atomColors, pieceRecolors } from './atomColors.ts'
import { useBounds } from './bounds.ts'
import { cutAlong, setDrawnReach } from './nearPlane.ts'
import { placeAtoms, recolorAt, tooManyPlaced, type PlacedAtoms } from './placedAtoms.ts'
import { rayInto } from './placement.ts'
import { nearestSphere, type SphereHit } from './raySpheres.ts'
import { cutMask, meshColor, samePlacement } from './shading.ts'
import { isBackShell } from './styles.ts'

interface Props {
  // The structure's object, which the meshes are children of
  structureObject: Object3D
}

// A see-through surface's draws, in the order they go, each ahead of the colour's at three's default of 0: the far
// side's depth alone, then its colour, then the near side's depth alone, then its colour. All four list with the
// transparent objects, which are drawn in this order after everything opaque, so that each side's depth pass hides the
// layers behind that side's nearest face and leaves the other side's alone; two depth passes drawn with the opaque
// objects would share one depth, and keep the nearer face alone
const backDepthOrder = -3
const backOrder = -2
const frontDepthOrder = -1

// A drawn surface, with what a recolour needs: the atoms it was built from and their structure, and each vertex's atom
// among them; and what removes its pick when it goes
interface Surface {
  mesh: Mesh<BufferGeometry, MeshBasicNodeMaterial>
  // The same mesh, drawn first into depth alone, so that a see-through surface shows only its nearest layer
  depth: Mesh<BufferGeometry, MeshBasicNodeMaterial>
  // The same mesh again by its back faces, drawn ahead of the two above while the back shell is on: the surface's far
  // side, which the near side then composites over
  back: Mesh<BufferGeometry, MeshBasicNodeMaterial>
  backDepth: Mesh<BufferGeometry, MeshBasicNodeMaterial>
  colors: BufferAttribute
  structure: Structure
  shown: ShownAtoms
  // The atoms as placed, which the mesh was made from, and the placements that placed them
  placed: PlacedAtoms
  placements: Placements
  owners: Uint32Array
  unregister: () => void
}

// The shown atoms' surface, meshed by marching cubes in a worker where the file puts them, placed by the structure's
// object, and lit from the viewer, as the spheres are
export function ProteinSurface({ structureObject }: Props) {
  // The entry's bounds, as far as it has arrived
  const bounds = useBounds()
  const structure = useStore((s) => s.structure)
  const shown = useStore(shownAtoms)
  const placements = useStore((s) => s.placements)
  const colorBy = useStore((s) => s.options.colorBy)
  const burial = useStore((s) => s.options.burial)
  // Each atom's burial, once the loader has worked it out
  const buried = useStore((s) => s.burial?.values ?? null)
  const scale = useStore((s) => s.options.scale)
  const opacity = useStore((s) => s.options.opacity)
  const backShell = useStore((s) => isBackShell(s.options))
  const resolution = useStore((s) => s.options.resolution)
  const material = useRef<MeshBasicNodeMaterial | null>(null)
  const depthMaterial = useRef<MeshBasicNodeMaterial | null>(null)
  const backMaterial = useRef<MeshBasicNodeMaterial | null>(null)
  const backDepthMaterial = useRef<MeshBasicNodeMaterial | null>(null)
  const surface = useRef<Surface | null>(null)
  // How far from the structure's centre, as its bounds stand now, a mesh within a bounding sphere reaches
  const reachOf = useEffectEvent((bounding: Sphere) => bounding.center.distanceTo(bounds.center) + bounding.radius)

  // The materials serve every surface while this style is on, and go with the last one. The depth-only materials are
  // transparent, though they write no colour, so that they list with the colour materials and draw in their order
  useEffect(() => {
    const created = new MeshBasicNodeMaterial()
    const depthOnly = new MeshBasicNodeMaterial({ colorWrite: false, transparent: true })
    const back = new MeshBasicNodeMaterial({ side: BackSide })
    const backDepthOnly = new MeshBasicNodeMaterial({ colorWrite: false, transparent: true, side: BackSide })
    // The colour takes its lighting and its depth cue from the shading
    for (const colour of [created, back]) colour.colorNode = meshColor
    // Clip opens the surface where it's cut, in every one of its draws, and each draw places the mesh alike, so that
    // a side's colour meets the depth its depth pass wrote
    for (const each of [created, depthOnly, back, backDepthOnly]) {
      each.maskNode = cutMask
      each.contextNode = samePlacement
    }
    material.current = created
    depthMaterial.current = depthOnly
    backMaterial.current = back
    backDepthMaterial.current = backDepthOnly
    return () => {
      if (surface.current) discard(structureObject, surface.current)
      surface.current = null
      material.current = null
      depthMaterial.current = null
      backMaterial.current = null
      backDepthMaterial.current = null
      created.dispose()
      depthOnly.dispose()
      back.dispose()
      backDepthOnly.dispose()
    }
  }, [structureObject])

  useEffect(() => {
    // A new entry's surface goes at once; for a changed option, the old one stays until the new one is ready. An entry
    // still arriving is meshed once it all has, as a surface can't grow by parts
    if (surface.current && surface.current.structure !== structure) {
      discard(structureObject, surface.current)
      surface.current = null
    }
    if (!structure.whole) return undefined
    // Nothing is drawn with no atoms shown, nor with more placed than a surface is made from, as Status says
    if (shown.count === 0 || tooManyPlaced(structure, shown, placements)) {
      if (surface.current) discard(structureObject, surface.current)
      surface.current = null
      return undefined
    }

    const placed = placeAtoms(structure, shown, placements)
    const { centers, shownIndex, pieces } = placed
    const radii = new Float32Array(placed.count)
    const { element } = structure.atoms
    const elementRadii = vdwRadii(structure.elements)
    for (let k = 0; k < placed.count; k++) radii[k] = elementRadii[element[shown.rows[shownIndex ? shownIndex[k] : k]]] * scale

    // A cancelled request can still arrive, during a drag or while models play, and shows until the latest does, unless
    // its entry has gone. Results arrive in the order they were asked for, so one never replaces a newer surface
    const request = requestSurface({ centers, radii, spacing: 1 / resolution })
    request.result.then(
      ({ mesh: built, milliseconds }) => {
        const surfaceMaterial = material.current
        const surfaceDepth = depthMaterial.current
        const surfaceBack = backMaterial.current
        const surfaceBackDepth = backDepthMaterial.current
        if (!surfaceMaterial || !surfaceDepth || !surfaceBack || !surfaceBackDepth) return
        if (useStore.getState().structure !== structure) return
        const geometry = new BufferGeometry()
        geometry.setAttribute('position', new BufferAttribute(built.positions, 3))
        geometry.setAttribute('normal', new BufferAttribute(built.normals, 3))
        const colors = new BufferAttribute(new Float32Array(built.positions.length), 3)
        geometry.setAttribute('color', colors)
        geometry.setIndex(new BufferAttribute(built.indices, 1))
        geometry.computeBoundingSphere()

        // A ray picks the atom whose sphere it enters first, among those this surface was meshed from, tested in the
        // structure's own space, where the spheres are. Each surface brings its own pick, so that a pointer held still
        // is tested again when a new surface is drawn
        const sphereHit: SphereHit = { index: -1, distance: 0 }
        const local = new Ray()
        const pick: PickTest = (raycaster, hit) => {
          const cut = cutAlong(raycaster.ray, raycaster.camera)
          nearestSphere(rayInto(raycaster.ray, structureObject, local), centers, radii, cut, sphereHit)
          if (sphereHit.index < 0 || sphereHit.distance >= hit.distance) return
          hit.atom = shown.rows[shownIndex ? shownIndex[sphereHit.index] : sphereHit.index]
          hit.distance = sphereHit.distance
          hit.piece = pieces ? pieces[sphereHit.index] : 0
        }

        const next: Surface = {
          mesh: new Mesh(geometry, surfaceMaterial),
          depth: new Mesh(geometry, surfaceDepth),
          back: new Mesh(geometry, surfaceBack),
          backDepth: new Mesh(geometry, surfaceBackDepth),
          colors,
          structure,
          shown,
          placed,
          placements,
          owners: built.owners,
          unregister: useStore.getState().registerPick(pick),
        }
        next.depth.renderOrder = frontDepthOrder
        next.back.renderOrder = backOrder
        next.backDepth.renderOrder = backDepthOrder
        const { options } = useStore.getState()
        paint(next, options.colorBy, options.burial, buriedIn(structure))
        if (surface.current) discard(structureObject, surface.current)
        structureObject.add(next.backDepth, next.back, next.depth, next.mesh)
        // The mesh reaches as far from the structure's centre as its bounding sphere does
        const bounding = geometry.boundingSphere
        if (bounding) setDrawnReach(reachOf(bounding))
        surface.current = next
        console.info(
          `PDBSplat: surface of ${placed.count} atoms at ${built.spacing.toFixed(2)} Å: ` +
            `${built.positions.length / 3} vertices, ${built.indices.length / 3} triangles, in ${Math.round(milliseconds)} ms`,
        )
      },
      (error: unknown) => console.warn(`PDBSplat: the surface couldn't be meshed: ${String(error)}`),
    )
    // While models play, a step leaves the mesh under way to finish and show while the latest model waits. Cut off at
    // every step, each mesh would start in a fresh worker, and one slower than its grace would never arrive, leaving
    // the surface on an old model, or showing none
    return () => {
      if (useStore.getState().options.models !== 'play') request.cancel()
    }
  }, [structureObject, structure, shown, placements, scale, resolution])

  // A new colouring or Burial, or the burial landing, repaints the vertices from their atoms, without meshing again
  useEffect(() => {
    const current = surface.current
    if (!current) return
    paint(current, colorBy, burial, current.structure === useStore.getState().structure ? buried : null)
  }, [colorBy, burial, buried])

  // Below full opacity, the near side's depth pass draws ahead of its colour and hides every layer but the nearest; with
  // the back shell on as well, the far side's two passes draw ahead of both, so that its nearest face shows under the
  // near side's. At full Opacity the surface is opaque and hides its far side, so the back shell draws nothing. None of
  // this meshes the surface again
  useEffect(() => {
    const surfaceMaterial = material.current
    const surfaceDepth = depthMaterial.current
    const surfaceBack = backMaterial.current
    const surfaceBackDepth = backDepthMaterial.current
    if (!surfaceMaterial || !surfaceDepth || !surfaceBack || !surfaceBackDepth) return
    const transparent = opacity < 1
    for (const colour of [surfaceMaterial, surfaceBack]) {
      if (colour.transparent !== transparent) {
        colour.transparent = transparent
        colour.needsUpdate = true
      }
      colour.opacity = opacity
    }
    surfaceDepth.visible = transparent
    surfaceBack.visible = backShell
    surfaceBackDepth.visible = backShell
  }, [opacity, backShell])

  return null
}

// Each vertex takes the colour of the atom adding the most density there, darkened by its burial once that's landed,
// and under Colour by chain in its piece's hue
function paint(
  { colors, structure, shown, placed, placements, owners }: Surface,
  colorBy: ColorBy,
  burial: number,
  buried: Float32Array | null,
) {
  const atomRgb = atomColors(structure, shown, colorBy, burial, buried)
  const { shownIndex, pieces } = placed
  const recolors = colorBy === 'chain' && !placements.plain ? pieceRecolors(structure, shown, placements) : null
  const rgb = colors.array
  for (let v = 0; v < owners.length; v++) {
    const owner = owners[v]
    const a = (shownIndex ? shownIndex[owner] : owner) * 3
    rgb[v * 3] = atomRgb[a]
    rgb[v * 3 + 1] = atomRgb[a + 1]
    rgb[v * 3 + 2] = atomRgb[a + 2]
    if (recolors && pieces) recolorAt(rgb, v * 3, recolors, pieces[owner])
  }
  colors.needsUpdate = true
}

function discard(parent: Object3D, { mesh, depth, back, backDepth, unregister }: Surface) {
  unregister()
  parent.remove(mesh, depth, back, backDepth)
  mesh.geometry.dispose()
}

// A structure's burial, while it's the one shown and its burial has landed
function buriedIn(structure: Structure) {
  const state = useStore.getState()
  return state.structure === structure ? (state.burial?.values ?? null) : null
}
