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
import {
  bandsSize,
  chainsPrice,
  fixedLevel,
  floorShare,
  halfViewTangent,
  levels,
  noGroup,
  PieceCosts,
  pixelsAcross,
  levelPixels,
  rasterPixels,
  vertexPixels,
  type Level,
} from './levels.ts'
import { writeStart } from './morph.ts'
import { recolorAt } from './placedAtoms.ts'
import {
  grownTexel,
  hiddenTexel,
  pieceGroups,
  planesSize,
  sphereInView,
  sphereSize,
  sphereWithin,
  viewShare,
  visibleShare,
  type PieceGroups,
  type PieceTable,
} from './pieces.ts'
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
// whatever the view, the view's widened planes, height and budget they were last placed for, the threshold found then,
// the pieces' costs and the part each one listed there draws, made for as many pieces as there are, how many pieces
// each level draws, by its place among the levels, and the pieces' groups, made again whenever they're placed afresh
export interface Frames {
  frame: number
  stale: boolean
  planes: Float64Array
  height: number
  budget: number
  threshold: number
  costs: PieceCosts
  parts: Uint32Array
  drawn: number[]
  grouped: Grouped | null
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
    costs: new PieceCosts(0),
    parts: new Uint32Array(0),
    drawn: levels.map(() => 0),
    grouped: null,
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
    content.finishLater()
    this.content = content
    this.structure = structure
    this.shown = shown
    this.merged = merged
    this.center = center
    this.slots = slots
  }

  // Works on it until a time, a step at the least, and says whether it's done, every shown atom grown, every part
  // measured and placed piece's sphere made, and every shown atom painted from the inputs as they stand, or failed, as
  // where the blobs don't match the atoms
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
      } else if (content.unfinished) {
        content.finishOnward(this.center, until, now)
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
  pieces = 0,
) {
  stage.pools.forEach((pool, index) => {
    if (!pool) return
    const size = poolSize(structure, levels[index], merged, copies, pieces)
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
// ones seen longest ago give theirs up, down to half as many so that a pool doesn't give some up at every frame a few
// pieces leave the view, and how many slots between those held may lie free, beyond a quarter as many as are held,
// before the pool is packed again. Every slot up to the last one held passes through the vertex stage at every draw, a
// hidden one for about a fortieth of what a drawn one costs on a 2014 Mac mini, so what a pool keeps for pieces drawn
// at other levels or out of view is bounded by what it draws
const keptSlots = 1 << 16
const freeSlots = 1 << 16

// Takes out of each pool the pieces seen longest ago where it keeps too many it doesn't draw from, and packs one with
// too many free slots, as a frame has placed the pieces. The pieces filled ahead this frame are kept, as they're seen
// just before it. A pool holding no more than it may keep unseen has nothing to give up, but may still need packing,
// as one does once the pieces a merge changed have left their slots
function trim(stage: Stage, frame: number) {
  for (const pool of stage.pools) {
    if (!pool) continue
    if (pool.heldTotal > keptSlots) {
      const drawn = pool.heldSince(frame - 0.5)
      const kept = Math.max(keptSlots, drawn / 4)
      const unseen = pool.heldTotal - drawn
      if (unseen > kept) pool.evict(frame - 0.5, unseen - kept / 2)
    }
    if (pool.extent - pool.heldTotal > Math.max(freeSlots, pool.heldTotal / 4)) pool.compact()
  }
}

// Whether a piece is in a level's pool, filling it where it isn't, and marking it seen in a frame. A piece with no
// instances there has nothing to fill
function holds(stage: Stage, current: SplatContent, level: number, piece: number, frame: number) {
  const pool = stage.pools[level]
  const owned = current.levels[level]
  if (!pool || !owned) return false
  if (pool.slotOf(piece) >= 0) {
    pool.see(piece, frame)
    return true
  }
  if (owned.spans.sizes[current.partOf(piece)] === 0) return true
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

// What the last placement left a group's members as: some drawn one way and some another; none drawn; or every one
// drawn wholly at a level, by its place among the levels after these, from the slots it holds there, which the
// table then says already
const mixedGroup = 0
const hiddenGroup = 1
function steadyAt(level: number) {
  return 2 + level
}

// Where a group lies in a frame's view: wholly outside the margin, across a side, wholly within the sides, or wholly
// within them with every member's detail 0 under any threshold the frame may take
const groupOut = 0
const groupAcross = 1
const groupWithin = 2
const groupFar = 3

// Where a piece of a group across a side or within the sides lies, as a frame's first pass over the pieces finds:
// outside the margin, drawn at its chain's blobs at once, or listed
const pieceOut = 0
const piecePinned = 1
const pieceListed = 2

// The pieces' groups as the frames place them: the groups, the content they were made for, and for each group, how
// many members it has, and what they give between them, the sum of their chain blobs' counts and of those blobs' mean
// variances, the least start of their residues' bands and the least of their radii; where it lies in this frame's
// view; how many of its members this frame draws wholly at its level; and what the last placement left its members
// as. One group past the last holds the pieces that draw nothing, which lie outside every view. And where each piece
// of a group across a side or within the sides lies
interface Grouped {
  content: SplatContent
  groups: PieceGroups
  sizes: Uint32Array
  chainCounts: Float64Array
  chainVariances: Float64Array
  bandStarts: Float64Array
  radii: Float64Array
  lies: Uint8Array
  whole: Uint32Array
  left: Uint8Array
  marks: Uint8Array
}

// Groups the pieces of the content afresh, each group's members' sums and least values taken under auto, and hides
// the pieces that draw nothing
function groupPieces(stage: Stage, current: SplatContent): Grouped {
  const spheres = current.pieceSpheres
  const total = current.pieceTotal
  const groups = pieceGroups(spheres, total)
  const count = groups.starts.length - 1
  const grouped: Grouped = {
    content: current,
    groups,
    sizes: new Uint32Array(count + 1),
    chainCounts: new Float64Array(count),
    chainVariances: new Float64Array(count),
    bandStarts: new Float64Array(count).fill(Infinity),
    radii: new Float64Array(count).fill(Infinity),
    lies: new Uint8Array(count + 1).fill(groupOut),
    whole: new Uint32Array(count + 1),
    left: new Uint8Array(count + 1),
    marks: new Uint8Array(total),
  }
  const { pieceBands, pieceVariances } = current
  const chainCounts = current.levels[chainsLevel]?.spans.sizes
  for (let piece = 1; piece < total; piece++) {
    const group = groups.of[piece]
    grouped.sizes[group]++
    if (group === count) {
      hidePiece(stage, piece)
      continue
    }
    grouped.radii[group] = Math.min(grouped.radii[group], spheres[piece * sphereSize + 3])
    if (current.detail !== 'auto') continue
    const part = current.partOf(piece)
    grouped.chainCounts[group] += chainCounts?.[part] ?? 0
    grouped.chainVariances[group] += pieceVariances[part * levels.length + chainsLevel]
    grouped.bandStarts[group] = Math.min(grouped.bandStarts[group], pieceBands[part * bandsSize])
  }
  grouped.left[count] = hiddenGroup
  return grouped
}

// Says what a frame's placement leaves each group as: one outside the margin hidden, and another steady at a level
// where it drew every member wholly there
function leaveGroups(grouped: Grouped, level: number) {
  const { lies, whole, left, sizes } = grouped
  for (let group = 0; group < lies.length - 1; group++) {
    if (lies[group] === groupOut) left[group] = hiddenGroup
    else left[group] = whole[group] === sizes[group] ? steadyAt(level) : mixedGroup
  }
}

// Draws a piece wholly at a level from the slots it holds there or fills, or hides it where it can't be filled,
// counting it among its group's members drawn whole. A group the last placement left steady there has the table
// saying so already
function drawWhole(stage: Stage, current: SplatContent, state: Frames, grouped: Grouped, group: number, piece: number, level: number) {
  if (!holds(stage, current, level, piece, state.frame)) {
    hidePiece(stage, piece)
    return
  }
  grouped.whole[group]++
  if (grouped.left[group] === steadyAt(level)) state.drawn[level]++
  else show(stage, state, piece, level, grownTexel)
}

// How much over three quarters of the budget a lower bound on the pieces' price at their chain's blobs must come to
// for the floor to be taken to hold without pricing them, as a share, well beyond what rounding the sums could move
const floorMargin = 1e-9

// How far below the last frame's threshold a frame first takes its own to lie at the least, so that the pieces
// whose detail is 0 from there up needn't be listed. Where the threshold proves to lie lower, the frame lists again
// from the level threshold, so the guess changes nothing found, and a zoom fast enough to take a fifth off it in a
// frame costs that frame a second pass
const lowestShare = 0.8

// Places every piece in the view under a fixed Detail, each one in view or within its margin drawn wholly at its
// level, filled into that level's pool where it isn't there yet, and every other piece hidden
function placeFixed(stage: Stage, current: SplatContent, state: Frames, grouped: Grouped, view: View) {
  const { groups, lies, left } = grouped
  const groupOf = groups.of
  const { widened } = view
  const spheres = current.pieceSpheres
  const level = fixedLevel(current.detail === 'auto' ? 'chains' : current.detail, current.offered)
  const sizes = current.levels[level]?.spans.sizes
  const pool = stage.pools[level]
  const steady = steadyAt(level)
  const total = current.pieceTotal
  for (let group = 0; group < groups.starts.length - 1; group++) {
    const at = group * sphereSize
    const x = groups.spheres[at]
    const y = groups.spheres[at + 1]
    const z = groups.spheres[at + 2]
    const radius = groups.spheres[at + 3]
    if (!sphereInView(widened, x, y, z, radius)) lies[group] = groupOut
    else lies[group] = sphereWithin(widened, x, y, z, radius) ? groupWithin : groupAcross
  }
  for (let piece = 1; piece < total; piece++) {
    const group = groupOf[piece]
    const lie = lies[group]
    if (lie === groupOut) {
      if (left[group] !== hiddenGroup) hidePiece(stage, piece)
      continue
    }
    if (lie === groupWithin && left[group] === steady && pool?.keep(piece, state.frame)) {
      grouped.whole[group]++
      state.drawn[level]++
      continue
    }
    const at = piece * sphereSize
    const inView = lie === groupWithin || sphereInView(widened, spheres[at], spheres[at + 1], spheres[at + 2], spheres[at + 3])
    if (inView && sizes?.[current.partOf(piece)]) drawWhole(stage, current, state, grouped, group, piece, level)
    else hidePiece(stage, piece)
  }
  leaveGroups(grouped, level)
}

// Finds where each group lies in the view, and what the groups wholly in view cost at their chain's blobs at the least,
// from the far side of their spheres
function placeGroups(grouped: Grouped, view: View, tangent: number, raster: number) {
  const { groups, lies } = grouped
  const { eye, forward, planes, widened } = view
  let least = 0
  for (let group = 0; group < groups.starts.length - 1; group++) {
    const at = group * sphereSize
    const x = groups.spheres[at]
    const y = groups.spheres[at + 1]
    const z = groups.spheres[at + 2]
    const radius = groups.spheres[at + 3]
    if (!sphereInView(widened, x, y, z, radius)) lies[group] = groupOut
    else if (!sphereWithin(planes, x, y, z, radius) || !sphereWithin(widened, x, y, z, radius)) lies[group] = groupAcross
    else {
      const depth = (x - eye[0]) * forward[0] + (y - eye[1]) * forward[1] + (z - eye[2]) * forward[2]
      const pixels = pixelsAcross(view.height, tangent, depth + radius)
      least += chainsPrice(pixels, 1, 1, raster, grouped.chainVariances[group], grouped.chainCounts[group])
      lies[group] = groupWithin
    }
  }
  return least
}

// Finds which groups wholly in view have every member's detail 0 under any threshold from the lowest up, the nearer
// one its levels are filled ahead by among them: those whose nearest point, at their least radius, is for their least
// band start
function farGroups(grouped: Grouped, view: View, tangent: number, lowest: number) {
  const { groups, lies } = grouped
  const { eye, forward } = view
  const pinnedScale = lowest * aheadShare
  for (let group = 0; group < groups.starts.length - 1; group++) {
    if (lies[group] !== groupWithin && lies[group] !== groupFar) continue
    const at = group * sphereSize
    const x = groups.spheres[at] - eye[0]
    const y = groups.spheres[at + 1] - eye[1]
    const z = groups.spheres[at + 2] - eye[2]
    const depth = x * forward[0] + y * forward[1] + z * forward[2]
    const nearest = pixelsAcross(view.height, tangent, Math.max(depth - groups.spheres[at + 3], grouped.radii[group]))
    lies[group] = nearest / pinnedScale <= grouped.bandStarts[group] ? groupFar : groupWithin
  }
}

// What the first pass over the pieces finds: what those drawn at their chain's blobs at once cost there, where they're
// priced, and what those listed cost there
const listing = { pinned: 0, chains: 0 }

// Lists the pieces in view whose detail may move under a threshold from the lowest up, in their own order, with their
// shares, the pixels a unit spans at their distance and their parts, and marks every other piece of a group across a
// side or within the sides as outside the margin or drawn at its chain's blobs at once, as a far group's are. Those
// are priced there unless the floor holds already. A piece is sized at its centre's depth, and at its own radius where
// it's nearer, so that one the camera is in is taken at the size it fills the view with
function listPieces(current: SplatContent, state: Frames, grouped: Grouped, view: View, tangent: number, lowest: number, floored: boolean) {
  const { costs, parts } = state
  const { lies, marks } = grouped
  const groupOf = grouped.groups.of
  const { eye, forward, planes, widened } = view
  const spheres = current.pieceSpheres
  const { pieceBands, pieceVariances } = current
  const chainCounts = current.levels[chainsLevel]?.spans.sizes
  const { raster } = costs
  const pinnedScale = lowest * aheadShare
  const total = current.pieceTotal
  let pinned = 0
  let chains = 0
  costs.count = 0
  for (let piece = 1; piece < total; piece++) {
    const lie = lies[groupOf[piece]]
    if (lie === groupOut || (lie === groupFar && floored)) continue
    const at = piece * sphereSize
    const x = spheres[at]
    const y = spheres[at + 1]
    const z = spheres[at + 2]
    const radius = spheres[at + 3]
    if (lie === groupAcross && !sphereInView(widened, x, y, z, radius)) {
      marks[piece] = pieceOut
      continue
    }
    const depth = (x - eye[0]) * forward[0] + (y - eye[1]) * forward[1] + (z - eye[2]) * forward[2]
    const part = current.partOf(piece)
    const pixels = pixelsAcross(view.height, tangent, Math.max(depth, radius))
    const far = lie === groupFar || pixels / pinnedScale <= pieceBands[part * bandsSize]
    if (far && floored) {
      marks[piece] = piecePinned
      continue
    }
    // Most pieces lie wholly in view, where both shares are all of them
    const within = lie !== groupAcross || sphereWithin(planes, x, y, z, radius)
    const weight = within ? 1 : viewShare(planes, widened, x, y, z, radius)
    const visible = within ? 1 : visibleShare(planes, x, y, z, radius)
    const price = chainsPrice(pixels, weight, visible, raster, pieceVariances[part * levels.length + chainsLevel], chainCounts?.[part] ?? 0)
    if (far) {
      marks[piece] = piecePinned
      pinned += price
      continue
    }
    marks[piece] = pieceListed
    const k = costs.count++
    costs.pieces[k] = piece
    costs.weights[k] = weight
    costs.visible[k] = visible
    costs.pixels[k] = pixels
    parts[k] = part
    chains += price
  }
  listing.pinned = pinned
  listing.chains = chains
}

// Gives each piece listed what its part has: its bands, its finest detail, and each level's count and variance
function sizeListed(current: SplatContent, state: Frames, finest: number) {
  const { costs, parts } = state
  const { pieceBands, pieceVariances } = current
  const atomCounts = current.levels[atomsLevel]?.spans.sizes
  const residueCounts = current.levels[residuesLevel]?.spans.sizes
  const chainCounts = current.levels[chainsLevel]?.spans.sizes
  for (let k = 0; k < costs.count; k++) {
    const part = parts[k]
    for (let b = 0; b < bandsSize; b++) costs.bands[k * bandsSize + b] = pieceBands[part * bandsSize + b]
    costs.finest[k] = finest
    const listed = k * levels.length
    costs.instances[listed + atomsLevel] = atomCounts?.[part] ?? 0
    costs.instances[listed + residuesLevel] = residueCounts?.[part] ?? 0
    costs.instances[listed + chainsLevel] = chainCounts?.[part] ?? 0
    for (let level = 0; level < levels.length; level++) {
      costs.variances[listed + level] = pieceVariances[part * levels.length + level]
    }
  }
}

// Draws each piece as the frame has placed it, in their own order: one outside the margin hidden, one marked drawn at
// its chain's blobs there, and one listed at its detail under the threshold. A level that can't be filled gives way to
// the next coarser the piece holds, wholly grown, which is what the level it gave way to starts from
function drawPlaced(stage: Stage, current: SplatContent, state: Frames, grouped: Grouped, threshold: number) {
  const { lies, left, marks, whole } = grouped
  const groupOf = grouped.groups.of
  const { costs, frame } = state
  const chains = stage.pools[chainsLevel]
  const steady = steadyAt(chainsLevel)
  const total = current.pieceTotal
  let k = 0
  for (let piece = 1; piece < total; piece++) {
    const group = groupOf[piece]
    const lie = lies[group]
    if (lie === groupOut) {
      if (left[group] !== hiddenGroup) hidePiece(stage, piece)
      continue
    }
    const mark = lie === groupFar ? piecePinned : marks[piece]
    if (mark === pieceOut) {
      hidePiece(stage, piece)
      continue
    }
    const detail = mark === piecePinned ? 0 : costs.detail(k++, threshold)
    if (detail > 0) {
      let level = levelAt(detail)
      let grown = grownAt(detail)
      while (level < chainsLevel && !holds(stage, current, level, piece, frame)) {
        level++
        grown = grownTexel
      }
      if (level === chainsLevel && !holds(stage, current, level, piece, frame)) hidePiece(stage, piece)
      else show(stage, state, piece, level, grown)
    } else if (left[group] === steady && chains?.keep(piece, frame)) {
      whole[group]++
      state.drawn[chainsLevel]++
    } else drawWhole(stage, current, state, grouped, group, piece, chainsLevel)
  }
  leaveGroups(grouped, chainsLevel)
}

// Fills the levels each piece listed is about to reach ahead, seen just before this frame, so that a fill this frame
// needs takes their slots only after any piece's that weren't
function fillAhead(stage: Stage, current: SplatContent, state: Frames, threshold: number) {
  const { costs, frame } = state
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
}

// Places every piece in the view: each one in view or within its margin drawn at its level, filled into that level's
// pool where it isn't there yet, and every other piece hidden. Under a fixed Detail every piece is drawn at its level
// whole. Under auto each piece's detail follows its size at its own distance under the threshold that fits the
// budget, its cost fading across the margin, and its levels are filled ahead as far as it's about to grow either way.
// A piece whose level can't be filled is drawn whole at the next coarser one it holds. The pieces are taken in their
// own order, and those of a group wholly outside the margin, or wholly within the view, by where the group lies
function place(stage: Stage, current: SplatContent, state: Frames, view: View) {
  const afresh = state.stale || state.grouped?.content !== current
  state.planes.set(view.widened)
  state.height = view.height
  state.budget = view.budget
  state.stale = false
  state.drawn.fill(0)
  const frame = ++state.frame
  if (afresh) state.grouped = groupPieces(stage, current)
  const grouped = state.grouped
  if (!grouped) return
  grouped.whole.fill(0)
  if (current.detail !== 'auto') {
    placeFixed(stage, current, state, grouped, view)
    trim(stage, frame)
    return
  }
  const finest = finestDetail(stage, current)
  if (finest < 0) return
  if (state.costs.capacity < current.pieceTotal) {
    state.costs = new PieceCosts(Math.ceil(current.pieceTotal * 1.5))
    state.parts = new Uint32Array(state.costs.capacity)
  }
  const { costs } = state
  const budget = budgetFor(stage, current, view.budget)
  costs.raster = view.layered ? rasterPixels.layered : rasterPixels.soft
  const tangent = halfViewTangent(view.fov)
  // Where the groups wholly in view cost enough at their chain's blobs for the floor to hold, whatever the rest cost,
  // the pieces drawn at their chain's blobs needn't be priced
  const least = placeGroups(grouped, view, tangent, costs.raster)
  const floored = least > (1 - floorShare) * budget * (1 + floorMargin)
  // The threshold the frame first takes its own to be no less than
  let lowest = budget < Infinity && state.threshold < Infinity ? Math.max(levelPixels, state.threshold * lowestShare) : levelPixels
  let threshold = levelPixels
  for (;;) {
    farGroups(grouped, view, tangent, lowest)
    listPieces(current, state, grouped, view, tangent, lowest, floored)
    sizeListed(current, state, finest)
    // Where the floor holds without the pieces drawn at their chain's blobs priced, what they cost is at least the
    // groups' lower bound less what the pieces listed cost there, which already makes it hold
    threshold = costs.thresholdFor(budget, floored ? least - listing.chains : listing.pinned, lowest)
    if (threshold > lowest || lowest === levelPixels) break
    lowest = levelPixels
  }
  state.threshold = threshold
  drawPlaced(stage, current, state, grouped, threshold)
  fillAhead(stage, current, state, threshold)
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
