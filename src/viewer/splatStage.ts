// What the splats of an entry are drawn from while it's shown, and the work the frames and the builds do on it: the
// pools each level's instances are written into as their pieces come into view, the piece table the vertex stage reads
// which pieces are shown from, and what each pool was last filled from

import type { Mesh } from 'three'
import type { NodeMaterial } from 'three/webgpu'
import type { MergedLevels } from '../pdb/merge.ts'
import { placeCovariance, placePoint } from '../pdb/placements.ts'
import type { ShownAtoms, Structure } from '../pdb/structure.ts'
import type { TablePaint } from './atomTable.ts'
import { carrierFlag, covarianceSize, createPool, paintSize, shapeSize, slotPaintSize, type Pool } from './ellipsoidGeometry.ts'
import { writeAtomShape } from './ellipsoids.ts'
import { fixedLevel, levels, noGroup, PieceCosts, pixelsPerUnit, rasterPixels, vertexPixels, type Level } from './levels.ts'
import { writeStart } from './morph.ts'
import { recolorAt } from './placedAtoms.ts'
import { grownTexel, hiddenTexel, planesSize, sphereInView, sphereSize, viewShare, visibleShare, type PieceTable } from './pieces.ts'
import { poolSize, type SplatContent } from './splatContent.ts'

// What the entry is drawn from while it's shown: a pool for each level, made the first time that level is built, what
// each pool was last filled from, and the piece table every pool's meshes read, which grows as an arriving entry's
// chains do
export interface Stage {
  // The entry it's for, as every snapshot of it names it
  entry: object
  pools: (Pool | null)[]
  filledFrom: (SplatContent | null)[]
  table: PieceTable
}

// What the frames keep between them: a count of the frames that placed the pieces, whether they must be placed again
// whatever the view, the view's widened planes, height and budget they were last placed for, the threshold found then
// and what the pieces cost under it, the pieces' costs, made for as many pieces as there are, and how many pieces each
// level draws, by its place among the levels
export interface Frames {
  frame: number
  stale: boolean
  planes: Float64Array
  height: number
  budget: number
  threshold: number
  cost: number
  costs: PieceCosts
  drawn: number[]
}

// The frames' state before any is drawn
export function startFrames(): Frames {
  return {
    frame: 0,
    stale: true,
    planes: new Float64Array(planesSize),
    height: 0,
    budget: Infinity,
    threshold: 0,
    cost: 0,
    costs: new PieceCosts(0),
    drawn: levels.map(() => 0),
  }
}

// What a frame is drawn from, in the structure's own space: the view's side planes and the same widened by the
// margin, the camera's place and the unit direction it looks along, the viewport's height in pixels and the camera's
// vertical field of view in degrees, the budget of quad pixels the pieces drawn may cost, or Infinity for none, and
// whether they're layered spheres, whose instances cost more to rasterise, or soft splats
export interface View {
  planes: Float64Array
  widened: Float64Array
  eye: Float64Array
  forward: Float64Array
  height: number
  fov: number
  budget: number
  layered: boolean
}

// Puts other content in place of what's drawn, or none, and takes the old one's pick away where it registered one
export function replaceContent(content: { current: SplatContent | null }, next: SplatContent | null) {
  content.current?.unregister()
  content.current = next
}

// How many atoms a step of a build grows its content by at most, about a twentieth of a second's work on a 2014 Mac
// mini, ending where a residue does, and how many shown atoms a whole entry must have for a new content of it to be
// built in steps rather than at once: any entry's up to a quarter of a million atoms, the examples' up to the ribosome
// among them, are built at once, as before any frame draws them
export const buildStep = 1 << 16
export const steppedAtoms = 1 << 18

// Content built aside a stretch of atoms at a time and then painted through, as a giant's is after an option that
// changes what it's drawn as, while the content before it is drawn, so that no frame waits for the whole of it. It's
// for the whole entry, the atoms its choice shows and the blobs merged for them
export class ContentBuild {
  readonly content: SplatContent
  private readonly structure: Structure
  private readonly shown: ShownAtoms
  private readonly merged: MergedLevels | null
  private readonly center: [number, number, number]
  private readonly slots: (level: Level) => number
  // How many of the shown atoms it has grown through, and grows through in a step at most
  private grown = 0
  private readonly stepAtoms: number

  constructor(
    content: SplatContent,
    structure: Structure,
    shown: ShownAtoms,
    merged: MergedLevels | null,
    center: [number, number, number],
    slots: (level: Level) => number,
    stepAtoms = buildStep,
  ) {
    this.stepAtoms = stepAtoms
    this.content = content
    this.structure = structure
    this.shown = shown
    this.merged = merged
    this.center = center
    this.slots = slots
  }

  // Works on it until a time, a step at the least, and says whether it's done, every shown atom grown and painted from
  // the inputs as they stand, or failed, as where the blobs don't match the atoms
  step(until: number, inputs: TablePaint | null, now: () => number = () => performance.now()): 'done' | 'failed' | 'going' {
    const { content, structure, shown } = this
    const { residue } = structure.atoms
    do {
      if (this.grown < shown.count) {
        let end = Math.min(shown.count, this.grown + this.stepAtoms)
        while (end < shown.count && residue[shown.rows[end]] === residue[shown.rows[end - 1]]) end++
        const complete = end === shown.count
        const part = complete ? shown : { mask: shown.mask, rows: shown.rows, count: end }
        if (!content.grow(structure, part, this.merged, this.center, this.slots, complete)) return 'failed'
        this.grown = end
      } else if (inputs && inputs.shown === shown && !content.paintedFrom(inputs)) {
        content.paintOnward(inputs, () => undefined)
      } else return 'done'
    } while (now() < until)
    return 'going'
  }
}

// With no atoms shown, nothing is drawn: the content goes, and every pool is emptied, to be filled again from the
// content made once atoms are shown again
export function showNothing(stage: Stage, content: { current: SplatContent | null }) {
  replaceContent(content, null)
  for (const pool of stage.pools) pool?.clear()
  stage.filledFrom.fill(null)
}

// Writes a slot's paint, its own and its parent's, from an instance of a level drawn by a piece: its parent's where it
// has one in the level built after, and its own again where it carries itself, each in the piece's own hue where
// Colour by chain gives it one
function writePaints(pool: Pool, slot: number, content: SplatContent, level: number, i: number, piece: number) {
  const owned = content.levels[level]
  if (!owned) return
  const parentLevel = content.parentOf(level)
  const parent = parentLevel ? content.parentAt(level, content.partOf(piece), i) : noGroup
  const source = parent === noGroup || !parentLevel ? owned.paint : parentLevel.paint
  const from = (parent === noGroup ? i : parent) * paintSize
  const at = slot * slotPaintSize
  for (let k = 0; k < paintSize; k++) {
    pool.paint[at + k] = owned.paint[i * paintSize + k]
    pool.paint[at + paintSize + k] = source[from + k]
  }
  const { recolors } = content
  if (recolors) {
    recolorAt(pool.paint, at, recolors, piece)
    recolorAt(pool.paint, at + paintSize, recolors, piece)
  }
}

// A parent's centre and covariance placed by a piece's operator, reused by every fill
const placedCentre = new Float64Array(3)
const placedCovariance = new Float64Array(covarianceSize)

// Writes a piece's instances at a level into its pool, refusing where they don't fit: each one's shape, what it grows
// from out of its parent in the level built after, and its paints, with the carrier's flag where it carries its
// parent. An instance with no parent there, as a chain's blob has none, and as a hidden atom's is in no blob, carries
// itself, growing from its own shape. The piece draws its part's instances, each shape and its parent's placed by the
// piece's operator, its centre moved and its covariance turned, unless that's the identity
function fillPiece(pool: Pool, content: SplatContent, level: number, piece: number, frame: number) {
  const owned = content.levels[level]
  if (!owned) return false
  const { spans, blobs } = owned
  const part = content.partOf(piece)
  let slot = pool.fill(piece, spans.sizes[part], frame)
  if (slot < 0) return false
  const { structure, shown, radii, shape, placements } = content
  const { positions } = structure.atoms
  const { shapes, starts, pieces } = pool
  const parentLevel = content.parentOf(level)
  const operator = content.operatorOf(piece)
  const moved = placements !== null && !content.inPlace(piece)
  for (let s = spans.first[part]; s < spans.first[part + 1]; s++) {
    for (let i = spans.start[s]; i < spans.end[s]; i++, slot++) {
      const at = slot * shapeSize
      if (blobs) {
        for (let k = 0; k < 3; k++) shapes[at + k] = blobs.centers[i * 3 + k]
        for (let k = 0; k < covarianceSize; k++) shapes[at + 3 + k] = blobs.covariances[i * covarianceSize + k]
      } else {
        const atom = shown.rows[i]
        for (let k = 0; k < 3; k++) shapes[at + k] = positions[atom * 3 + k]
        writeAtomShape(shapes, at + 3, structure, atom, radii, shape)
      }
      if (moved) {
        placePoint(placements.operators, operator, shapes, at, shapes, at)
        placeCovariance(placements.operators, operator, shapes, at + 3, shapes, at + 3)
      }
      writePaints(pool, slot, content, level, i, piece)
      const parent = parentLevel?.blobs ? content.parentAt(level, part, i) : noGroup
      if (parent === noGroup || !parentLevel?.blobs) {
        for (let k = 0; k < shapeSize; k++) starts[at + k] = shapes[at + k]
        pieces[slot] = (piece | carrierFlag) >>> 0
        continue
      }
      const carries = parentLevel.carriers?.[parent] === i
      const { centers, covariances } = parentLevel.blobs
      if (moved) {
        placePoint(placements.operators, operator, centers, parent * 3, placedCentre, 0)
        placeCovariance(placements.operators, operator, covariances, parent * covarianceSize, placedCovariance, 0)
        writeStart(starts, at, shapes, at, shapes, at + 3, placedCentre, 0, placedCovariance, 0, carries)
      } else writeStart(starts, at, shapes, at, shapes, at + 3, centers, parent * 3, covariances, parent * covarianceSize, carries)
      if (carries) pieces[slot] = (piece | carrierFlag) >>> 0
    }
  }
  return true
}

// Copies a piece's paints at a level into its slots, its own and its parents', where it holds any
function repaintPiece(pool: Pool, content: SplatContent, level: number, piece: number) {
  const owned = content.levels[level]
  let slot = pool.slotOf(piece)
  if (!owned || slot < 0) return
  const { spans } = owned
  const part = content.partOf(piece)
  for (let s = spans.first[part]; s < spans.first[part + 1]; s++) {
    for (let i = spans.start[s]; i < spans.end[s]; i++, slot++) writePaints(pool, slot, content, level, i, piece)
  }
  pool.repainted(piece)
}

// Paints a step of the content from the inputs, and repaints in place each piece it repainted, in every pool filled
// from it
export function paintStepOf(content: SplatContent, stage: Stage, inputs: TablePaint) {
  content.paintOnward(inputs, (piece) => {
    content.levels.forEach((owned, level) => {
      const pool = stage.pools[level]
      if (owned && pool && stage.filledFrom[level] === content) repaintPiece(pool, content, level, piece)
    })
  })
}

// How much larger than an entry's instances at a level its pool may be once the entry has all arrived, and still be
// kept, as one made for what it was expected to hold
const poolSlack = 1.25

// Once an entry has all arrived, makes each pool it outgrew, or that's far larger than it, again at the entry's own
// size, or its blobs', its meshes drawing from the new one, which the frames fill
export function resizePools(
  stage: Stage,
  structure: Structure,
  merged: MergedLevels | null,
  meshes: readonly Mesh<Pool['geometry'], NodeMaterial>[][],
  copies = 1,
) {
  stage.pools.forEach((pool, index) => {
    if (!pool) return
    const size = poolSize(structure, levels[index], merged, copies)
    if (pool.capacity >= size && pool.capacity <= size * poolSlack) return
    const next = createPool(size, stage.table.capacity)
    for (const mesh of meshes[index] ?? []) mesh.geometry = next.geometry
    pool.dispose()
    stage.pools[index] = next
    stage.filledFrom[index] = null
  })
}

// The level a piece at a detail is drawn at, by its place among the levels: its chain's blobs at 0, its residues up to
// 1 and its atoms past it, and how far it's grown there out of the level coarser
const chainsLevel = levels.indexOf('chains')
const residuesLevel = levels.indexOf('residues')
const atomsLevel = levels.indexOf('atoms')
function levelAt(detail: number) {
  return detail <= 0 ? chainsLevel : detail <= 1 ? residuesLevel : atomsLevel
}
function grownAt(detail: number) {
  return detail <= 0 ? grownTexel : detail <= 1 ? detail : detail - 1
}

// How far nearer, as a share of the threshold, and as far farther, a piece's levels are filled ahead of the detail it
// takes, so that one about to grow finer, or coarser, as the view moves, already holds its slots there
const aheadShare = 0.8

// How many instances a frame fills ahead of need at most, about a fiftieth of a second's work on a 2014 Mac mini, so
// that a zoom's fills ahead are spread over the frames as it goes
const aheadStep = 1 << 17

// How many slots a pool keeps for pieces it doesn't draw from, beyond a quarter as many as those it does, before the
// ones seen longest ago give theirs up, and how many slots between those held may lie free, beyond a quarter as many
// as are held, before the pool is packed again. Every slot up to the last one held passes through the vertex stage at
// every draw, a hidden one for about a fortieth of what a drawn one costs on a 2014 Mac mini, so what a pool keeps
// for pieces drawn at other levels or out of view is bounded by what it draws
const keptSlots = 1 << 16
const freeSlots = 1 << 16

// Takes out of each pool the pieces seen longest ago where it keeps too many it doesn't draw from, and packs one with
// too many free slots, as a frame has placed the pieces. The pieces filled ahead this frame are kept, as they're seen
// just before it
function trim(stage: Stage, frame: number) {
  for (const pool of stage.pools) {
    if (!pool) continue
    let drawn = 0
    for (let piece = 0; piece < pool.pieceRoom; piece++) {
      if (pool.slotOf(piece) >= 0 && pool.seenIn(piece) >= frame - 0.5) drawn += pool.heldBy(piece)
    }
    pool.evict(frame - 0.5, Math.max(keptSlots, drawn / 4))
    if (pool.extent - pool.heldTotal > Math.max(freeSlots, pool.heldTotal / 4)) pool.compact()
  }
}

// Whether a piece is in a level's pool, filling it where it isn't, and marking it seen in a frame. A piece with no
// instances there has nothing to fill
function holds(stage: Stage, current: SplatContent, level: number, piece: number, frame: number) {
  const pool = stage.pools[level]
  const owned = current.levels[level]
  if (!pool || !owned) return false
  if (owned.spans.sizes[current.partOf(piece)] === 0) return true
  if (pool.slotOf(piece) >= 0) {
    pool.see(piece, frame)
    return true
  }
  return fillPiece(pool, current, level, piece, frame)
}

// Draws a piece at a level grown so far, and hides it at every other, counting it among the pieces the level draws
function show(stage: Stage, state: Frames, piece: number, level: number, grown: number) {
  for (let other = 0; other < levels.length; other++) stage.table.set(piece, other, other === level ? grown : hiddenTexel)
  state.drawn[level]++
}

// Hides a piece at every level
function hidePiece(stage: Stage, piece: number) {
  for (let level = 0; level < levels.length; level++) stage.table.set(piece, level, hiddenTexel)
}

// The budget a frame's pieces may cost under auto: the one given, but where a level's pool can't hold all its
// instances, no more than lets the instances drawn there fill half its slots, as every instance drawn costs at least
// its corners, and the pieces at the margin's edge are drawn at a share of their cost, so that the budget never asks
// for more than the pools hold
function budgetFor(stage: Stage, current: SplatContent, budget: number) {
  let least = budget
  stage.pools.forEach((pool, level) => {
    if (pool && current.levels[level] && pool.capacity < current.countAt(level)) {
      least = Math.min(least, (vertexPixels * pool.capacity) / 2)
    }
  })
  return least
}

// The finest detail the content can be drawn at: each level's pool must be made and the level built
function finestDetail(stage: Stage, current: SplatContent) {
  const has = (level: number) => Boolean(stage.pools[level] && current.levels[level])
  if (!has(chainsLevel)) return -1
  if (!has(residuesLevel)) return 0
  return has(atomsLevel) ? 2 : 1
}

// Places every piece in the view: each one in view or within its margin drawn at its level, filled into that level's
// pool where it isn't there yet, and every other piece hidden. Under a fixed Detail every piece is drawn at its level
// whole. Under auto each piece's detail follows its size at its own distance under the threshold that fits the
// budget, its cost fading across the margin, and its levels are filled ahead as far as it's about to grow either way.
// A piece whose level can't be filled is drawn whole at the next coarser one it holds
function place(stage: Stage, current: SplatContent, state: Frames, view: View) {
  state.planes.set(view.widened)
  state.height = view.height
  state.budget = view.budget
  state.stale = false
  state.drawn.fill(0)
  const frame = ++state.frame
  // Each placed piece, by its sphere as placed, drawing its part's instances, sized as its part is
  const spheres = current.pieceSpheres
  const pieces = current.pieceTotal
  if (current.detail !== 'auto') {
    const level = fixedLevel(current.detail, current.offered)
    for (let piece = 1; piece < pieces; piece++) {
      const at = piece * sphereSize
      const inView =
        spheres[at + 3] >= 0 && sphereInView(view.widened, spheres[at], spheres[at + 1], spheres[at + 2], spheres[at + 3])
      if (inView && current.levels[level]?.spans.sizes[current.partOf(piece)] && holds(stage, current, level, piece, frame)) {
        show(stage, state, piece, level, grownTexel)
      } else hidePiece(stage, piece)
    }
    trim(stage, frame)
    return
  }
  const finest = finestDetail(stage, current)
  if (finest < 0) return
  if (state.costs.capacity < pieces) state.costs = new PieceCosts(Math.ceil(pieces * 1.5))
  const { costs } = state
  const { eye, forward } = view
  costs.count = 0
  costs.raster = view.layered ? rasterPixels.layered : rasterPixels.soft
  for (let piece = 1; piece < pieces; piece++) {
    const at = piece * sphereSize
    const x = spheres[at]
    const y = spheres[at + 1]
    const z = spheres[at + 2]
    const radius = spheres[at + 3]
    if (radius < 0 || !sphereInView(view.widened, x, y, z, radius)) {
      hidePiece(stage, piece)
      continue
    }
    // A piece is sized at its centre's depth, and at its own radius where it's nearer, so that one the camera is in
    // is taken at the size it fills the view with
    const depth = (x - eye[0]) * forward[0] + (y - eye[1]) * forward[1] + (z - eye[2]) * forward[2]
    const k = costs.count++
    const part = current.partOf(piece)
    costs.pieces[k] = piece
    costs.weights[k] = viewShare(view.planes, view.widened, x, y, z, radius)
    costs.visible[k] = visibleShare(view.planes, x, y, z, radius)
    costs.pixels[k] = pixelsPerUnit(view.height, view.fov, Math.max(depth, radius))
    costs.atomSizes[k] = current.pieceSizes[part * 2]
    costs.residueSizes[k] = current.pieceSizes[part * 2 + 1]
    costs.finest[k] = finest
    for (let level = 0; level < levels.length; level++) {
      costs.instances[k * levels.length + level] = current.levels[level]?.spans.sizes[part] ?? 0
      costs.variances[k * levels.length + level] = current.pieceVariances[part * levels.length + level]
    }
  }
  const threshold = costs.thresholdFor(budgetFor(stage, current, view.budget))
  state.threshold = threshold
  let cost = 0
  for (let k = 0; k < costs.count; k++) {
    const piece = costs.pieces[k]
    const detail = costs.detail(k, threshold)
    cost += costs.price(k, detail)
    let level = levelAt(detail)
    let grown = grownAt(detail)
    // A level that can't be filled gives way to the next coarser the piece holds, wholly grown, which is what the level
    // it gave way to starts from
    while (level < chainsLevel && !holds(stage, current, level, piece, frame)) {
      level++
      grown = grownTexel
    }
    if (level === chainsLevel && !holds(stage, current, level, piece, frame)) hidePiece(stage, piece)
    else show(stage, state, piece, level, grown)
  }
  state.cost = cost
  // Then the levels each piece is about to reach, filled ahead and seen just before this frame, so that a fill this
  // frame needs takes their slots only after any piece's that weren't
  let ahead = aheadStep
  for (let k = 0; k < costs.count && ahead > 0; k++) {
    const piece = costs.pieces[k]
    const nearest = levelAt(costs.detail(k, threshold * aheadShare))
    const farthest = levelAt(costs.detail(k, threshold / aheadShare))
    for (let level = nearest; level <= farthest; level++) {
      const pool = stage.pools[level]
      const owned = current.levels[level]
      const size = owned?.spans.sizes[current.partOf(piece)] ?? 0
      if (!pool || !owned || size === 0) continue
      if (pool.slotOf(piece) >= 0) {
        if (pool.seenIn(piece) < frame) pool.see(piece, frame - 0.5)
      } else if (fillPiece(pool, current, level, piece, frame)) {
        pool.see(piece, frame - 0.5)
        ahead -= size
      }
    }
  }
  trim(stage, frame)
}

// A frame's work on the pieces: each pool emptied where it was last filled from other content, the pieces placed again
// where the view, its height, the budget or what's drawn has changed, and whatever was written since the last frame, a
// fill or a repaint, sent
export function drawPieces(stage: Stage, current: SplatContent, state: Frames, view: View) {
  stage.pools.forEach((pool, level) => {
    if (!pool || !current.levels[level] || stage.filledFrom[level] === current) return
    pool.clear()
    stage.filledFrom[level] = current
    state.stale = true
  })
  let moved = state.stale || view.height !== state.height || view.budget !== state.budget
  for (let k = 0; k < planesSize; k++) moved ||= view.widened[k] !== state.planes[k]
  if (moved) place(stage, current, state, view)
  // A repaint since the last frame goes too, though nothing was placed
  for (const pool of stage.pools) pool?.send()
  stage.table.send()
}
