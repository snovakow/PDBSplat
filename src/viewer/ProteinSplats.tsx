import { useFrame } from '@react-three/fiber'
import { useEffect, useEffectEvent, useRef } from 'react'
import { AdditiveBlending, Matrix4, Mesh, PerspectiveCamera, Vector3, type Object3D } from 'three'
import { NodeMaterial } from 'three/webgpu'
import { useShallow } from 'zustand/react/shallow'
import { vdwRadii } from '../pdb/elements.ts'
import { copiesOf } from '../pdb/placements.ts'
import { sameChoice } from '../pdb/structure.ts'
import { chosenAtoms, entryHolds, shownAtoms, shownChoice, shownModel, useStore } from '../store.ts'
import { shownLayers, type TablePaint } from './atomTable.ts'
import { useBounds } from './bounds.ts'
import { drawsLevel, ellipsoidVertex, readPieceTable } from './ellipsoid.ts'
import { createPool, type Pool } from './ellipsoidGeometry.ts'
import type { AtomShape } from './ellipsoids.ts'
import { pickedKey } from './focus.ts'
import { levels, quadBudgets, type Level } from './levels.ts'
import { setDrawnReach } from './nearPlane.ts'
import { PieceTable, planesSize, sidePlanes, viewMargin } from './pieces.ts'
import { layerNodes, softColor, type Layer } from './shading.ts'
import { buildsMerged, builtLevels, fittingLevels, poolSize, SplatContent } from './splatContent.ts'
import {
  ContentBuild,
  drawPieces,
  paintStepOf,
  replaceContent,
  resizePools,
  showNothing,
  startFrames,
  steppedAtoms,
  type Frames,
  type Stage,
  type View,
} from './splatStage.ts'
import { compositeOf, hasGhosts, hasSolids, isBackShell } from './styles.ts'

// The see-through layers' places in the draw, each ahead of the colour's at three's default of 0: the back shell's
// depth alone, then its colour, then the ghost layer's depth alone, then its colour. All four list with the
// transparent objects, which are drawn in this order after the solid layer, as the see-through surface's draws are
const layerOrder: Record<Layer, number> = { backDepth: -3, back: -2, ghostDepth: -1, ghost: 0, solid: 0 }

interface Props {
  // The structure's object, which the meshes are children of
  structureObject: Object3D
  // How many times the budgets of quad pixels measured for a frame the pieces drawn under auto may cost, or Infinity
  // for no budget
  budgetScale: number
}

// Gives the piece table and the pools room for an entry's pieces as its chains arrive. A larger table takes the
// smaller one's place, with its values, and is sent whole
function roomForPieces(stage: Stage, count: number) {
  if (count > stage.table.capacity) {
    const table = new PieceTable(Math.ceil(count * 1.5), stage.table)
    stage.table.dispose()
    stage.table = table
    readPieceTable(table)
  }
  for (const pool of stage.pools) pool?.reservePieces(stage.table.capacity)
}

// The matrix from the structure's own space into clip space, the one from the scene into the structure's space, and
// the camera's place and the way it looks in the scene
const clip = new Matrix4()
const toStructure = new Matrix4()
const eye = new Vector3()
const forward = new Vector3()
// The view each frame is drawn from, in the structure's own space
const view: View = {
  planes: new Float64Array(planesSize),
  widened: new Float64Array(planesSize),
  eye: new Float64Array(3),
  forward: new Float64Array(3),
  height: 0,
  fov: 0,
  budget: Infinity,
  layered: true,
}

// How much of a frame a build under way takes, in milliseconds: enough that a giant's is done in seconds, and little
// enough that the view still turns at about ten frames a second meanwhile on a 2014 Mac mini
const buildSlice = 60

// Shows the meshes of each level that draws any piece, by its place among the levels, and hides the rest
function showLevels(meshes: readonly Object3D[][], drawn: readonly number[]) {
  for (let index = 0; index < meshes.length; index++) {
    for (const mesh of meshes[index]) mesh.visible = drawn[index] > 0
  }
}

// One ellipsoid per shown atom, round or its thermal ellipsoid, where the file puts it, or one per residue or per
// chain, each the moment match of its atoms', as Detail asks, all placed by the structure's object. A residue's or a
// chain's atoms drawn whole make one blob and those drawn in part another, and a hidden atom is in none, so that a
// blob is drawn in the same layer as its atoms; the loader merges them again as the layers change. Each level draws
// from a pool of its own, which holds the chains in view, a piece each, and a chain coming into view is written into
// it as it does. An entry is drawn as it arrives: each batch's atoms and blobs are added to what's drawn, its chains
// becoming pieces and a chain it adds to filled again, and painted a stretch at a time, as a repaint of a giant is.
// A new colour or alpha repaints in place, a new shape or a new choice of atoms empties the pools to be filled again,
// and a new layer of the spheres remakes their meshes on the same pools. The loader merges the blobs' places, and a
// new choice of atoms is drawn once it has merged them again, what's drawn standing until then; each blob's own
// spread is added here from its atoms' shapes, so that a new shape needs no merge. With no atoms shown nothing is
// drawn. Nothing is ever sorted: the spheres are told apart by their surfaces' depths, and the soft splats are summed
// or glow, in an order that doesn't matter. Under auto each piece is drawn at a detail of its own, which follows the
// size of its blobs at its own distance, each instance grown out of its parent one level coarser as far as the
// piece's detail has grown, under a threshold that keeps what's drawn within a budget; a fixed Detail draws its level
// whole for every piece
export function ProteinSplats({ structureObject, budgetScale }: Props) {
  // The entry's bounds, as far as it has arrived
  const bounds = useBounds()
  const scale = useStore((s) => s.options.scale)
  const thermal = useStore((s) => s.options.thermal)
  const ellipsoids = useStore((s) => s.options.ellipsoids)
  const detail = useStore((s) => s.options.detail)
  // How the splats are laid over one another, and, while they're layered, which layers there are to draw
  const composite = useStore((s) => compositeOf(s.options))
  const solids = useStore((s) => hasSolids(s.options))
  const ghosts = useStore((s) => hasGhosts(s.options, entryHolds(s)))
  const backShell = useStore((s) => isBackShell(s.options))
  const structure = useStore((s) => s.structure)
  // The shown atoms and their choice, and the blobs the loader last merged, with the choice and layers they were
  // merged for
  const shownNow = useStore(shownAtoms)
  const choice = useStore(useShallow(shownChoice))
  const merged = useStore((s) => s.merged)
  // Where the pieces are placed, and how many times a chain is at most, which the pools are sized by
  const placements = useStore((s) => s.placements)
  const copies = copiesOf(placements)
  const placedPieces = placements.plain ? 0 : placements.pieces.count
  const drawsMerged = buildsMerged(detail, structure, copies)
  // The atoms drawn: those shown, or where a merged level is built, those the loader's latest merge was made for while
  // the merge for the choice shown is on its way, so that what's drawn moves on with each merge that lands, however
  // long each takes, as the models playing ask
  const drawnChoice = drawsMerged && merged && !sameChoice(merged.choice, choice) ? merged.choice : choice
  const shown = drawnChoice === choice ? shownNow : chosenAtoms(structure, drawnChoice)
  // What the atoms are painted from, in one object that stands while its fields do. The atoms drawn already follow
  // Hydrogens, Waters, Alternates and the model, which the alpha factors read as well
  const paint = useStore(
    useShallow(
      (s): TablePaint => ({
        shown,
        structure: s.structure,
        colorBy: s.options.colorBy,
        burial: s.options.burial,
        buried: s.burial?.values ?? null,
        focus: s.options.focus,
        picked: pickedKey(s.structure, s.options.focus, s.picked),
        fade: s.options.fade,
        model: drawnChoice.model,
        modelCount: s.models.length,
        conformations: drawnChoice.conformations,
        layered: compositeOf(s.options) === 'layered',
        placements: s.placements,
        sitesFound: s.sitesFound,
      }),
    ),
  )
  // The layer each atom shown is drawn in, which the merged levels are merged by, where they're built
  const layers = useStore((s) =>
    drawsMerged
      ? shownLayers({
          shown: shownNow,
          structure: s.structure,
          focus: s.options.focus,
          picked: pickedKey(s.structure, s.options.focus, s.picked),
          fade: s.options.fade,
          model: shownModel(s),
          modelCount: s.models.length,
          conformations: s.options.conformations,
          layered: compositeOf(s.options) === 'layered',
          placements: s.placements,
          sitesFound: s.sitesFound,
        })
      : null,
  )
  // The entry every snapshot of it names as it arrives, which what's kept for it while it's shown is kept by
  const entryOf = structure.arrival ?? structure
  const fitting = fittingLevels(shown.count, merged, structure, copies)
  const stage = useRef<Stage | null>(null)
  const content = useRef<SplatContent | null>(null)
  // A giant's next content, built in steps while the one before it is drawn
  const build = useRef<ContentBuild | null>(null)
  // The meshes of each level
  const meshes = useRef<Mesh<Pool['geometry'], NodeMaterial>[][]>([])
  const frames = useRef<Frames>(startFrames())
  // The inputs the paint stands on, which the frames paint on from while a step is still to do
  const painting = useRef<TablePaint | null>(null)

  // Paints the content from the inputs as they stand now, so that the build below needn't depend on them and no frame
  // draws it blank
  const paintNow = useEffectEvent((current: SplatContent, entry: Stage) => {
    painting.current = paint
    paintStepOf(current, entry, paint)
  })
  // The bounds' centre, as they stand now, which the reach is measured from
  const centreNow = useEffectEvent((): [number, number, number] => [bounds.center.x, bounds.center.y, bounds.center.z])
  // The structure as it stands now, the blobs last merged and how many pieces are placed
  const structureNow = useEffectEvent(() => structure)
  const mergedNow = useEffectEvent(() => merged)
  const placedPiecesNow = useEffectEvent(() => placedPieces)
  // Takes the paint of the content before, where it was painted for the same atoms from the same inputs
  const adoptNow = useEffectEvent((current: SplatContent, previous: SplatContent) => current.adoptPaint(previous, paint))

  // The entry's pools, made as its levels are first built, and its piece table, which every mesh reads, all kept
  // while it's shown and as it arrives
  useEffect(() => {
    const entry: Stage = {
      entry: entryOf,
      pools: levels.map(() => null),
      filledFrom: levels.map(() => null),
      table: new PieceTable(structureNow().chains.count + 1),
    }
    readPieceTable(entry.table)
    stage.current = entry
    return () => {
      replaceContent(content, null)
      for (const pool of entry.pools) pool?.dispose()
      entry.table.dispose()
      stage.current = null
    }
  }, [entryOf])

  // The blobs merged again by the loader for a new choice of atoms, or new layers, where Detail builds a merged level
  const needsMerge = drawsMerged && shownNow.count > 0 && !(merged && sameChoice(merged.choice, choice) && merged.layers === layers)
  useEffect(() => {
    if (needsMerge) useStore.getState().requestMerge(choice, layers)
  }, [needsMerge, choice, layers])

  // What the atoms drawn are drawn as, grown by what each batch of an arriving entry adds, or made afresh for another
  // entry, choice of atoms, merge, shape or Detail. The pools take it as the frames fill them, and the pieces a
  // batch changed are taken out of them to be filled again. Where the merged levels' blobs are of another choice of
  // atoms, what's drawn stands until the loader's merge for this one lands. Blobs merged again for new layers are taken
  // in place, and content made afresh for the same atoms, as for another Detail, takes the paint the content before it
  // had, so that nothing drawn waits for a repaint. A whole entry of more atoms than a moment's work is made afresh in
  // the frames that follow instead, a step at a time and painted through, what's drawn standing until it's ready
  useEffect(() => {
    const entry = stage.current
    if (!entry) return
    // A build under way is of inputs that no longer stand
    build.current = null
    if (shown.count === 0) {
      showNothing(entry, content)
      return
    }
    const places = merged && sameChoice(merged.choice, drawnChoice) ? merged : null
    if (!places && drawsMerged) return

    const shape: AtomShape = { scale, thermal, ellipsoids }
    if (structure.whole) resizePools(entry, structure, places, meshes.current, copies, placedPieces)
    const slots = (level: Level) =>
      entry.pools[levels.indexOf(level)]?.capacity ?? poolSize(structure, level, places, copies, placedPieces)
    const previous = content.current
    let current = previous
    let changed: number[] | null
    const stepped = structure.whole && shown.count > steppedAtoms
    const made = () => {
      const radii = vdwRadii(structure.elements)
      return new SplatContent(structure, shown, drawnChoice, detail, shape, radii, structureObject, () => () => undefined, placements)
    }
    const placed = current?.placedBy(placements) ?? false
    if (current && placed && places && !stepped && current.relayers(structure, shown, drawnChoice, detail, shape, places, structureObject)) {
      // Blobs merged again for new layers are taken in place, the chains they touch worked out again
      changed = current.relayer(places, centreNow(), slots)
    } else if (placed && current?.growsInto(structure, drawnChoice, detail, shape, places, structureObject)) {
      changed = current.grow(structure, shown, places, centreNow(), slots)
    } else if (stepped) {
      build.current = new ContentBuild(made(), structure, shown, places, centreNow(), slots)
      return
    } else {
      current = made()
      replaceContent(content, current)
      changed = current.grow(structure, shown, places, centreNow(), slots)
    }
    if (!changed) {
      replaceContent(content, null)
      return
    }
    if (previous && previous !== current) adoptNow(current, previous)
    roomForPieces(entry, current.pieceTotal)
    entry.pools.forEach((pool, level) => {
      if (pool && entry.filledFrom[level] === current) for (const piece of changed) pool.hide(piece)
    })
    paintNow(current, entry)
    setDrawnReach(current.reachOnward() ?? current.reach)
    frames.current.stale = true
  }, [structureObject, structure, shown, drawnChoice, drawsMerged, merged, scale, thermal, ellipsoids, detail, placements, copies, placedPieces])

  // What's drawn goes with the component. The pointer's ray is tested against whatever content is drawn
  useEffect(() => {
    const unregister = useStore.getState().registerPick((raycaster, hit) => content.current?.pickTest(raycaster, hit))
    return () => {
      unregister()
      replaceContent(content, null)
      build.current = null
    }
  }, [])

  // The meshes on the pools of the levels Detail builds: under auto every level, each pool holding as many of its
  // instances as it can, and under a fixed Detail the levels whose instances all fit. One mesh for each layer while the
  // splats are layered, and otherwise one of soft splats that's summed or glows. Every mesh of a level draws the same
  // instances, and none is culled by the quad's own bounds, which say nothing of where its instances are. They start
  // hidden, and the frames show the levels that draw any piece
  useEffect(() => {
    const entry = stage.current
    if (entry?.entry !== entryOf) return undefined
    const layered = composite === 'layered'
    const latest = structureNow()
    const built = builtLevels(detail, latest, copies)
    const made = levels.map((level, index) => {
      const levelMeshes: Mesh<Pool['geometry'], NodeMaterial>[] = []
      if (!built.includes(level) || (detail !== 'auto' && fitting[index] !== '1')) return levelMeshes
      const pool = (entry.pools[index] ??= createPool(poolSize(latest, level, mergedNow(), copies, placedPiecesNow()), entry.table.capacity))
      const add = () => {
        const material = new NodeMaterial()
        material.vertexNode = ellipsoidVertex
        const mesh = new Mesh(pool.geometry, material)
        mesh.frustumCulled = false
        mesh.visible = false
        drawsLevel(mesh, index)
        levelMeshes.push(mesh)
        return mesh
      }
      if (layered) {
        const layer = (kind: Layer) => {
          const mesh = add()
          const { colorNode, depthNode, normalNode } = layerNodes(kind, backShell)
          mesh.material.colorNode = colorNode
          mesh.material.depthNode = depthNode
          mesh.material.normalNode = normalNode
          mesh.renderOrder = layerOrder[kind]
          return mesh.material
        }
        // A solid writes the depth of its surface, and its edge's fade sets how much of each pixel it covers, so its
        // rim stays smooth with nothing behind it showing through
        if (solids) layer('solid').alphaToCoverage = true
        // A see-through layer's colour is blended over what's behind it, and writes no depth
        const colourLayer = (kind: Layer) => {
          const material = layer(kind)
          material.transparent = true
          material.depthWrite = false
        }
        // A depth layer writes its surface's depth and no colour, and the colour layer after it passes only where
        // it's the surface that depth kept. It's transparent so that it lists, and draws in order, with the colours
        const depthLayer = (kind: Layer) => {
          const material = layer(kind)
          material.transparent = true
          material.colorWrite = false
        }
        if (ghosts) {
          if (backShell) {
            depthLayer('backDepth')
            colourLayer('back')
          }
          depthLayer('ghostDepth')
          colourLayer('ghost')
        }
      } else {
        // Added light doesn't depend on the order it's drawn in, and nor does a weighted sum, to which a splat adds
        // its colour and its alpha already multiplied by its alpha, both as they are
        const { material } = add()
        material.colorNode = softColor
        material.transparent = true
        material.depthWrite = false
        material.blending = AdditiveBlending
        if (composite === 'summed') material.premultipliedAlpha = true
      }
      for (const mesh of levelMeshes) structureObject.add(mesh)
      return levelMeshes
    })
    meshes.current = made
    frames.current.stale = true
    return () => {
      for (const levelMeshes of made) {
        for (const mesh of levelMeshes) {
          structureObject.remove(mesh)
          mesh.material.dispose()
        }
      }
      meshes.current = []
    }
  }, [structureObject, entryOf, detail, composite, solids, ghosts, backShell, fitting, copies])

  // A new colouring, Burial, Focus, Fade or pick repaints the ellipsoids, in place, a step now and the rest in the
  // frames that follow
  useEffect(() => {
    painting.current = paint
    if (content.current && stage.current) paintStepOf(content.current, stage.current, paint)
  }, [paint])

  // Each frame, after the controls have moved the camera and before the render, so that every pass of the frame draws
  // the same instances: a step of a paint or of the exact reach still to do; then, where the view or what's drawn has
  // changed, every piece placed again from the view in the structure's own space, each drawn at its level, and the
  // meshes of the levels that draw any piece shown; then whatever was written since the last frame, a fill or a
  // repaint, is sent
  useFrame(({ camera, size }) => {
    const entry = stage.current
    // A build under way takes a slice of the frame, and takes the place of what's drawn once it's done
    const pending = build.current
    if (entry && pending) {
      const result = pending.step(performance.now() + buildSlice, painting.current)
      if (result !== 'going') build.current = null
      if (result === 'done') {
        replaceContent(content, pending.content)
        roomForPieces(entry, pending.content.pieceTotal)
        setDrawnReach(pending.content.reachOnward() ?? pending.content.reach)
        frames.current.stale = true
      }
    }
    const current = content.current
    if (!entry || !current || !(camera instanceof PerspectiveCamera)) return
    const inputs = painting.current
    if (inputs && !current.paintedFrom(inputs)) paintStepOf(current, entry, inputs)
    const reach = current.reachOnward()
    if (reach !== null) setDrawnReach(reach)
    camera.updateMatrixWorld()
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(structureObject.matrixWorld)
    sidePlanes(clip.elements, 0, view.planes)
    sidePlanes(clip.elements, viewMargin, view.widened)
    toStructure.copy(structureObject.matrixWorld).invert()
    eye.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(toStructure)
    camera.getWorldDirection(forward).transformDirection(toStructure)
    eye.toArray(view.eye)
    forward.toArray(view.forward)
    view.height = size.height
    view.fov = camera.fov
    view.layered = composite === 'layered'
    view.budget = budgetScale * (view.layered ? quadBudgets.layered : quadBudgets.soft)
    const state = frames.current
    drawPieces(entry, current, state, view)
    showLevels(meshes.current, state.drawn)
  })

  return null
}
