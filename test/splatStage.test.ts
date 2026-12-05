import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Group, Matrix4, PerspectiveCamera } from 'three'
import { defaultOptions } from '../src/options.ts'
import { vdwRadii } from '../src/pdb/elements.ts'
import { mergeLevels } from '../src/pdb/merge.ts'
import { plainPlacements } from '../src/pdb/placements.ts'
import { StructureBuilder, type AtomRecord, type Structure } from '../src/pdb/structure.ts'
import { shownAtoms, shownChoice } from '../src/store.ts'
import type { TablePaint } from '../src/viewer/atomTable.ts'
import { createPool } from '../src/viewer/ellipsoidGeometry.ts'
import { levelPixels, levels, quadBudgets } from '../src/viewer/levels.ts'
import { pieceCount, PieceTable, planesSize, sidePlanes, viewMargin } from '../src/viewer/pieces.ts'
import { poolSize, SplatContent } from '../src/viewer/splatContent.ts'
import { drawPieces, showNothing, startFrames, type Frames, type Stage, type View } from '../src/viewer/splatStage.ts'

// What the splats are drawn from as the shown atoms change: an entry drawn, then shown with no atoms at all, then shown
// again

// An entry of waters alone, which Waters off shows none of
function watersAlone(): Structure {
  const builder = new StructureBuilder()
  for (let water = 0; water < 40; water++) {
    const atom: AtomRecord = {
      x: (water % 8) * 3,
      y: Math.floor(water / 8) * 3,
      z: water % 3,
      element: 'O',
      atomName: 'O',
      altLoc: '',
      occupancy: 1,
      bFactor: 20,
      model: 1,
      chain: water < 20 ? 'A' : 'B',
      labelChain: water < 20 ? 'C' : 'D',
      residueName: 'HOH',
      residueNumber: 100 + water,
      insertion: '',
      hydrogen: false,
      water: true,
      firstConformation: true,
      polymer: false,
    }
    builder.add(atom)
  }
  return builder.finish('waters')
}

// The splats' content of the atoms shown with Waters on or off, painted through
function contentOf(structure: Structure, waters: boolean) {
  const options = { ...defaultOptions, waters }
  const model = structure.models[0] ?? 1
  const state = { structure, options, models: structure.models, model }
  const shown = shownAtoms(state)
  const choice = shownChoice(state)
  const shape = { scale: options.scale, thermal: options.thermal, ellipsoids: false }
  const content = new SplatContent(structure, shown, choice, 'auto', shape, vdwRadii(structure.elements), new Group(), () => () => undefined)
  const merged = mergeLevels(structure, choice)
  assert.ok(content.grow(structure, shown, merged, [0, 0, 0], () => Infinity))
  const paint: TablePaint = {
    shown,
    structure,
    colorBy: 'chain',
    burial: 0,
    buried: null,
    focus: 'all',
    picked: null,
    fade: options.fade,
    model,
    modelCount: structure.models.length,
    conformations: options.conformations,
    layered: true,
    placements: plainPlacements(structure),
    sitesFound: 0,
  }
  while (!content.paintedFrom(paint)) content.paintOnward(paint, () => undefined)
  return { shown, content }
}

// What a frame draws of every level, with the whole entry in view and near enough for its atoms: each pool's instances.
// Planes of nought hold every sphere within them
const near: View = {
  planes: new Float64Array(planesSize),
  widened: new Float64Array(planesSize),
  eye: new Float64Array([0, 0, -100]),
  forward: new Float64Array([0, 0, 1]),
  height: 1e6,
  fov: 50,
  budget: Infinity,
  layered: true,
}
function drawn(stage: Stage, content: SplatContent | null, state: Frames) {
  // The frames draw nothing while there's no content, as they do while no atoms are shown
  if (content) drawPieces(stage, content, state, near)
  return levels.map((_, level) => stage.pools[level]?.geometry.instanceCount ?? 0)
}

void test('an entry whose shown atoms fall to none draws nothing, until atoms are shown again', () => {
  const structure = watersAlone()
  const table = new PieceTable(pieceCount(structure))
  const stage: Stage = {
    entry: structure,
    pools: levels.map((level) => createPool(poolSize(structure, level), table.capacity)),
    filledFrom: levels.map(() => null),
    table,
  }
  const state = startFrames()

  // With Waters on, the atoms level draws every water
  const shownWaters = contentOf(structure, true)
  assert.equal(shownWaters.shown.count, 40)
  const content: { current: SplatContent | null } = { current: shownWaters.content }
  assert.equal(drawn(stage, content.current, state)[0], 40)

  // With Waters off none are shown, and nothing is drawn at any level, the next frame included
  assert.equal(contentOf(structure, false).shown.count, 0)
  showNothing(stage, content)
  assert.equal(content.current, null)
  assert.deepEqual(stage.filledFrom, levels.map(() => null))
  assert.deepEqual(drawn(stage, content.current, state), levels.map(() => 0))

  // With Waters on again, the waters are drawn again from content of their own
  content.current = contentOf(structure, true).content
  assert.equal(drawn(stage, content.current, state)[0], 40)
})

// An entry of many small chains on a grid, each a few residues of a few atoms, so that the frames' groups, and pieces
// near and far, come into play
function gridOfChains(): Structure {
  const builder = new StructureBuilder()
  const names = ['N', 'CA', 'C', 'O', 'CB']
  for (let chain = 0; chain < 400; chain++) {
    for (let residue = 0; residue < 4; residue++) {
      names.forEach((name, k) => {
        const atom: AtomRecord = {
          x: (chain % 20) * 25 + residue * 4 + (k % 2) * 1.4,
          y: Math.floor(chain / 20) * 25 + k * 0.9,
          z: (chain % 7) * 3 + (k % 3) * 1.1,
          element: name === 'O' ? 'O' : name === 'N' ? 'N' : 'C',
          atomName: name,
          altLoc: '',
          occupancy: 1,
          bFactor: 20,
          model: 1,
          chain: `C${chain}`,
          labelChain: `C${chain}`,
          residueName: 'ALA',
          residueNumber: residue + 1,
          insertion: '',
          hydrogen: false,
          water: false,
          firstConformation: true,
          polymer: true,
        }
        builder.add(atom)
      })
    }
  }
  return builder.finish('grid')
}

void test('a frame placed from the frames before it draws what a frame placed afresh draws, as the camera turns and nears', () => {
  const structure = gridOfChains()
  const { content } = contentOf(structure, true)
  const stageOf = (): Stage => {
    const table = new PieceTable(pieceCount(structure))
    return { entry: structure, pools: levels.map((level) => createPool(poolSize(structure, level), table.capacity)), filledFrom: levels.map(() => null), table }
  }
  const camera = new PerspectiveCamera(50, 1200 / 713, 0.1, 10000)
  const clip = new Matrix4()
  const seen = levels.map(() => 0)
  for (const layered of [true, false]) {
    // Budgets small enough for the threshold and the floor to act on a few hundred chains
    for (const budget of [Infinity, (layered ? quadBudgets.layered : quadBudgets.soft) / 50, (layered ? quadBudgets.layered : quadBudgets.soft) / 400]) {
      const kept = stageOf()
      const afresh = stageOf()
      const state = startFrames()
      for (let frame = 0; frame < 90; frame++) {
        const distance = 900 * 0.965 ** frame
        const angle = frame * 0.004
        camera.position.set(240 + distance * Math.sin(angle), 240 + distance * 0.2, distance * Math.cos(angle))
        camera.lookAt(240 + frame, 240, 0)
        camera.updateMatrixWorld()
        clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        const view: View = {
          planes: new Float64Array(planesSize),
          widened: new Float64Array(planesSize),
          eye: new Float64Array(camera.position.toArray()),
          forward: new Float64Array(camera.getWorldDirection(camera.position.clone()).toArray()),
          height: 713,
          fov: 50,
          budget,
          layered,
        }
        sidePlanes(clip.elements, 0, view.planes)
        sidePlanes(clip.elements, viewMargin, view.widened)
        drawPieces(kept, content, state, view)
        // The same frame placed by frames that keep nothing from the ones before, but the count, which the pools'
        // slots are seen by
        const fresh = startFrames()
        fresh.frame = state.frame - 1
        drawPieces(afresh, content, fresh, view)
        assert.deepEqual(state.drawn, fresh.drawn, `frame ${frame} at ${budget}`)
        assert.ok(Math.abs(state.threshold - fresh.threshold) <= fresh.threshold * 1e-9, `frame ${frame}: ${state.threshold} against ${fresh.threshold}`)
        // Each texel the same, but for rounding where the two thresholds differ in their last places
        kept.table.values.forEach((value, at) => assert.ok(Math.abs(value - afresh.table.values[at]) <= 1e-6, `frame ${frame}, texel ${at}`))
        state.drawn.forEach((count, level) => (seen[level] += count))
        if (budget < Infinity) assert.ok(state.threshold >= levelPixels && state.threshold < Infinity)
      }
    }
  }
  // Every level is drawn in some frame
  assert.ok(seen.every((count) => count > 0), seen.join(', '))
})
