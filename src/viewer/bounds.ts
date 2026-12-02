import { useMemo } from 'react'
import { Quaternion, Vector3 } from 'three'
import { poseOf } from '../pdb/bounds.ts'
import { useStore } from '../store.ts'

export interface Bounds {
  center: Vector3
  radius: number
  // The turn about the centre the structure is drawn at: upright where it's long, and its broadest side towards the
  // camera, which opens down the z axis; and whether it stood the structure upright
  rotation: Quaternion
  upright: boolean
}

// The shown entry's bounds, which every style centres the atoms on and the camera frames, and the pose they give: as
// far as the entry has arrived while it does, and exactly once it has. They're those of the atoms Models and Alternates
// show at their defaults, waters included, so that showing more models or conformations doesn't move the structure or
// the camera
export function useBounds(): Bounds {
  const bounds = useStore((s) => s.bounds)
  return useMemo(() => {
    const { rotation, upright } = poseOf(bounds.spread)
    return { center: new Vector3(...bounds.center), radius: bounds.radius, rotation: new Quaternion(...rotation), upright }
  }, [bounds])
}
