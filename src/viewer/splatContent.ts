// What the splats draw an entry as while its shown atoms and their shapes stand: each shown atom's ellipsoid, the
// blobs of the merged levels Detail builds, each piece's spans and sphere, each level's typical size, the paint, and
// the pick. It's built a batch at a time as an entry arrives, each batch's atoms, residues and chains added after the
// ones before, which nothing a batch adds ever changes but the blob of a chain it adds to, so that each batch costs
// what it brings and the pieces it touches, and an entry that arrives whole is built in one batch alike
import { Ray, type Object3D } from 'three'
import type { Detail } from '../options.ts'
import { hiddenLayer, partLayer, wholeLayer, type MergedLevels } from '../pdb/merge.ts'
import { vdwRadius } from '../pdb/elements.ts'
import {
  copiesLeftOut,
  copiesOf,
  leavesOut,
  pieceRuns,
  placePoint,
  turnDirection,
  type Placements,
} from '../pdb/placements.ts'
import { chainOf, roomToGrow, sameChoice, type ShownAtoms, type ShownChoice, type Structure } from '../pdb/structure.ts'
import type { PickTest } from '../store.ts'
import { pieceRecolors } from './atomColors.ts'
import { isPickable, paintAtoms, paintMergedRange, type TablePaint } from './atomTable.ts'
import { covarianceSize, paintSize, surfaceDeviations } from './ellipsoidGeometry.ts'
import { writeAtomShape, type AtomShape } from './ellipsoids.ts'
import { bandsSize, detailBands, drawnDiameter, levels, noGroup, type Grouping, type Level } from './levels.ts'
import { cutAlong } from './nearPlane.ts'
import {
  atomSpans,
  chainSpans,
  keptLevel,
  levelPlacedBy,
  noPieces,
  extentOf,
  pickByPieces,
  pieceCount,
  pieceSphere,
  PieceWalk,
  placedLevel,
  placedLevelSteps,
  placedSphere,
  residueSpans,
  runStarts,
  eachRunStretch,
  sphereSize,
  spheresReach,
  lowerBound,
  type DrawnLevel,
  type OwnResidues,
  type PieceSpans,
  type PlacedLevel,
  type SplitPart,
} from './pieces.ts'
import { rayInto } from './placement.ts'
import { ellipsoidEntry, invertCovariance, type EllipsoidHit } from './rayEllipsoids.ts'

// The most instances a level's pool holds, though an entry's pool holds no more than the entry's own atoms, residues
// or chains. The atoms' holds the 4,527,463 atoms of the bovine sperm axoneme, the most any entry draws as atoms, and
// the residues' as many; their shapes stay under the 256 MiB a WebGPU buffer takes by default, with room for a wider
// slot. On a 2014 Mac mini's Intel Iris, in Chrome, that entry drew whole from its atoms' pool on both backends, if at
// a frame every fourteen seconds. The chains' holds every chain, so that some level always fits
export const poolCapacity: Record<Level, number> = { atoms: 5_000_000, residues: 5_000_000, chains: Infinity }

// How much more than an entry still arriving is expected to hold at a level its pool is made for, as the expectation
// is an estimate until the rest has come
const arrivingMargin = 1.1

// A count of a structure's so far as it's expected to stand once the structure is whole: the count itself once it is,
// and while it arrives, the count in the share the atoms so far are of the atoms expected
function expectedOf(structure: Structure, count: number) {
  const { arrival, whole, atoms } = structure
  if (whole || !arrival) return count
  return Math.ceil(count * Math.max(1, arrival.expectedAtoms / Math.max(atoms.count, 1)))
}

// The layers a merged level's blobs are drawn in, whole and in part
const drawnLayers = 2

// How many instances an entry has at a level, at most, or is expected to have once it has all arrived: its atoms, or
// its residues or chains, or the blobs merged for them, where those are more, as a residue or a chain has a blob in
// each layer its atoms are drawn in; each as many times as its placements place a chain at most, and with a blob of
// its own in each layer for each piece, as one holding only some of its chain's runs has, at the chains. The chains
// are no more than a blob in each layer for each of the pieces placed, where those are given, as a whole cell's few
// kinds placed unevenly, one kind tens of thousands of times, are far fewer
export function entryCount(structure: Structure, level: Level, merged: MergedLevels | null = null, copies = 1, pieces = 0) {
  const count =
    level === 'atoms'
      ? structure.atoms.count
      : level === 'residues'
        ? Math.max(structure.residues.count, merged?.residues.count ?? 0)
        : Math.max(structure.chains.count, merged?.chains.count ?? 0)
  let placed = copies === 1 ? count : count * copies + (level === 'chains' ? structure.chains.count * copies * drawnLayers : 0)
  if (level === 'chains' && pieces > 0) placed = Math.min(placed, pieces * drawnLayers)
  return expectedOf(structure, placed)
}

// How many slots an entry's pool at a level is made with: as many as its instances, or as an entry still arriving is
// expected to have with a margin, up to the level's capacity
export function poolSize(structure: Structure, level: Level, merged: MergedLevels | null = null, copies = 1, pieces = 0) {
  const count = entryCount(structure, level, merged, copies, pieces)
  return Math.max(1, Math.min(poolCapacity[level], structure.whole ? count : Math.ceil(count * arrivingMargin)))
}

// Which levels' instances, as the shown atoms and the blobs last merged count them, or as they're expected to once the
// entry has all arrived, each as many times as a chain is placed at most, fit their pools: the atoms shown, the
// residues' blobs, and the chains, which always do. A level that doesn't fit isn't drawn, so no pool is made for it.
// Each is 1 or 0, in the levels' order, as one key that changes only as a level comes to fit or stops
export function fittingLevels(shownCount: number, merged: MergedLevels | null, structure: Structure, copies = 1) {
  const residues = merged?.residues.count ?? structure.residues.count
  return [
    expectedOf(structure, shownCount * copies) <= poolCapacity.atoms,
    expectedOf(structure, residues * copies) <= poolCapacity.residues,
    true,
  ]
    .map(Number)
    .join('')
}

// The levels Detail builds for an entry, placed as many times as a chain is at most: every level under auto, each
// piece drawn at its own and grown out of the next, and otherwise the one it asks for, followed by the coarser ones as
// far as the first whose pool holds all of the entry's, so that one level always fits, each drawn whole
export function builtLevels(detail: Detail, structure: Structure, copies = 1): readonly Level[] {
  if (detail === 'auto') return levels
  const built: Level[] = []
  for (let index = levels.indexOf(detail); index < levels.length; index++) {
    built.push(levels[index])
    if (entryCount(structure, levels[index], null, copies) <= poolCapacity[levels[index]]) break
  }
  return built
}

// Whether Detail builds a merged level for an entry, whose blobs the loader merges
export function buildsMerged(detail: Detail, structure: Structure, copies = 1) {
  return builtLevels(detail, structure, copies).some((level) => level !== 'atoms')
}

// A level as its pool is filled from it: the instances each piece owns, a merged level's blobs with its members'
// groups, the paint of each instance, whether all of them fit the pool, without which the level isn't drawn, and for
// the morph, each instance's parent in the next level built, or none where there's none and it carries itself, and
// each instance's child in the level before that carries it. A merged level's columns have room for the blobs to come,
// and hold as many as its grouping counts
export interface LevelContent {
  spans: PieceSpans
  blobs: { centers: Float32Array; covariances: Float32Array; grouping: Grouping } | null
  paint: Uint8ClampedArray
  offered: boolean
  parents: Uint32Array | null
  carriers: Uint32Array | null
}

// How many shown atoms a step of the paint takes at most, about a fiftieth of a second's work on a 2014 Mac mini, so
// that a giant's repaint, such as its burial landing, is spread over frames, and that of an example up to the ribosome
// is done at once
export const paintStep = 1 << 18

// How many of a piece's instances at a level its typical size is taken from at most, evenly spaced among them, and its
// atoms' summed variance, as their shapes aren't kept: enough for a median that stands from one piece to the next
// alike, at a cost per piece that doesn't grow with it
const pieceSample = 64

// How many instances the exact reach works through in a step at most, so that a giant's is spread over frames
const reachStep = 1 << 18

// The colourings whose colours need the whole entry, which an entry still arriving paints without
const wholeColorings = new Set(['bfactor', 'rainbow', 'structure'])

// Whether the paint of a later snapshot of the same entry as it arrives differs from an earlier one's only by the atoms
// it adds, so that only those need painting: the options the same, the placements the same or both the plain entry's,
// which paint alike though each snapshot has its own, and the entry's having all arrived changing nothing a colouring
// or a focus waits for
function grownFrom(earlier: TablePaint, later: TablePaint) {
  const { arrival } = later.structure
  if (!arrival || earlier.structure.arrival !== arrival || earlier.structure === later.structure) return false
  const same =
    earlier.colorBy === later.colorBy &&
    earlier.burial === later.burial &&
    earlier.buried === later.buried &&
    earlier.focus === later.focus &&
    earlier.picked === later.picked &&
    earlier.fade === later.fade &&
    earlier.model === later.model &&
    earlier.modelCount === later.modelCount &&
    earlier.conformations === later.conformations &&
    earlier.layered === later.layered &&
    (earlier.placements === later.placements || (earlier.placements.plain && later.placements.plain)) &&
    earlier.sitesFound === later.sitesFound
  if (!same) return false
  const waited = wholeColorings.has(later.colorBy) || later.focus === 'ligands'
  return !waited || earlier.structure.whole === later.structure.whole
}

// A column of floats with room for a count, keeping what it held
function roomFor<T extends Float32Array | Float64Array | Uint32Array | Uint8Array | Uint8ClampedArray | Int32Array>(
  column: T,
  length: number,
  make: (length: number) => T,
): T {
  if (column.length >= length) return column
  const grown = make(length)
  grown.set(column)
  return grown
}

// The length a growing column takes, as a structure's own columns grow
function grownLength(needed: number, expected: number, had: number) {
  return roomToGrow(needed, expected, had)
}

// An atom's covariance, as each atom is worked out in turn, and an instance's centre
const atomShape = new Float32Array(covarianceSize)
const centreAt = new Float64Array(3)

// How much a widened sphere is padded by, as a share of its radius, so that rounding never leaves an instance outside
const widenSlack = 1e-6

// Widens a piece's sphere, at its place among the spheres or the place given, to hold each instance of a level it owns
// from a place in the level's list on, where it reaches past it: to the smallest sphere holding both, its centre moved
// towards the instance
function widenSphere(level: DrawnLevel, piece: number, from: number, spheres: Float64Array, at = piece * sphereSize) {
  const { spans } = level
  for (let s = spans.first[piece]; s < spans.first[piece + 1]; s++) {
    for (let i = Math.max(spans.start[s], from); i < spans.end[s]; i++) {
      level.centreOf(i, centreAt)
      const dx = centreAt[0] - spheres[at]
      const dy = centreAt[1] - spheres[at + 1]
      const dz = centreAt[2] - spheres[at + 2]
      const distance = Math.hypot(dx, dy, dz)
      const extent = extentOf(level, i)
      const reach = distance + extent
      const radius = spheres[at + 3]
      if (reach <= radius) continue
      // An instance whose own reach holds the sphere takes its place
      if (extent >= distance + radius) {
        spheres.set([centreAt[0], centreAt[1], centreAt[2], extent * (1 + widenSlack) + widenSlack], at)
        continue
      }
      const grown = (radius + reach) / 2
      const move = distance > 0 ? (grown - radius) / distance : 0
      spheres[at] += dx * move
      spheres[at + 1] += dy * move
      spheres[at + 2] += dz * move
      spheres[at + 3] = grown * (1 + widenSlack) + widenSlack
    }
  }
}

// A stretch of a split part's shown atoms in one run, as its chain blobs are merged from it: in each layer, how many
// atoms it has there, their weight, their weighted mean place, their weighted scatter about it, and the weighted sum of
// their own covariances; and as they're painted from it: in each layer, their weight so far painted, and the weighted
// sum of their paint
const mergeTallySize = 2 + 3 + covarianceSize * 2
const paintTallySize = 1 + paintSize

// The work a build in steps leaves to its end, once all its atoms are in, as nothing draws its content before: the next
// part to measure, under auto, and for a placed entry, the levels as a placed sphere reads them, each made a step at a
// time, the one under way, and the next piece to make a sphere for
interface FinishingWork {
  measured: number
  levels: PlacedLevel[]
  making: Generator<void, PlacedLevel> | null
  next: number
}

// How many parts are measured between the points a build in steps may stop at
const partsAStep = 256

// The stretches of the split parts' shown atoms in one run, each part's in turn, for the spans they were found in: each
// one's part, by its place among the split parts, and its place among the distinct stretches, which parts holding one
// run whole share; and each distinct stretch's first atom, by its place among the shown atoms, the one after its last,
// and its chain
interface SplitStretches {
  of: PieceSpans
  part: Uint32Array
  stretch: Uint32Array
  starts: Uint32Array
  ends: Uint32Array
  chains: Uint32Array
}

// The work of finding how far from the structure's centre the built levels' instances reach, exactly, a step at a
// time: the pieces in order of how far their spheres reach, each one's instances tested in turn, until the next
// sphere reaches no farther than the farthest instance found
interface ReachWork {
  center: [number, number, number]
  order: number[]
  next: number
  reach: number
}

export class SplatContent {
  // What it was made for, which it keeps: the entry, as every snapshot of it names it, the shown atoms' choice, Detail,
  // the atoms' shape and their elements' radii, and the levels built
  readonly entry: object
  readonly choice: ShownChoice
  readonly detail: Detail
  readonly shape: AtomShape
  readonly radii: number[]
  readonly built: readonly Level[]
  readonly structureObject: Object3D
  // The entry as it has arrived, its shown atoms, and the blobs merged for them
  structure: Structure
  shown: ShownAtoms
  merged: MergedLevels | null = null
  // The shown atoms' spans, which the pick walks at every level, each level's content, each shown atom's weight in its
  // blobs, its van der Waals volume, and its paint, each piece's sphere where the entry isn't placed, and which levels
  // are offered, as their instances fit their pools. Under auto, for each piece, its atoms' and its residues' typical
  // drawn diameters, which its detail follows, the scales its bands run between, as detailBands writes them from
  // those, and for each level, in the levels' order, the sum of its instances' mean variances, a third of each
  // covariance's trace, which its cost there is priced by
  atoms: PieceSpans = noPieces
  readonly levels: (LevelContent | null)[]
  weights = new Float32Array(0)
  atomPaint = new Uint8ClampedArray(0)
  spheres = new Float64Array(0)
  readonly offered: boolean[] = levels.map(() => false)
  pieceSizes = new Float64Array(0)
  pieceBands = new Float64Array(0)
  pieceVariances = new Float64Array(0)
  // The atoms' and residues' spans that the split parts leaving atoms out would have if they left none, which their
  // sizes are measured from, so that every copy of a chain measures alike whatever it leaves to an earlier copy, with
  // the spans they were made beside
  private whole: { of: readonly (PieceSpans | null)[]; atoms: PieceSpans; residues: PieceSpans | null } | null = null
  // How far from the structure's centre what's drawn reaches: from the pieces' spheres while the entry arrives, and
  // exactly once it has
  reach = 0
  // What it was last painted from, and how many shown atoms are painted from it so far
  painted: TablePaint | null = null
  paintedTo = 0

  // Each residue's first blob and how many it has, by its row, as the residues' blobs are numbered together; each
  // chain's blob in each layer, by its row times the layers plus the layer, or -1 before its first shown atom there;
  // and each chain blob's weighted sums of its members' covariances and paint so far, with their weights
  private residueFirst = new Uint32Array(0)
  private residueBlobs = new Uint8Array(0)
  private chainBlobs = new Int32Array(0)
  private chainShape = new Float64Array(0)
  private chainShapeWeight = new Float64Array(0)
  private chainPaint = new Float64Array(0)
  private chainPaintWeight = new Float64Array(0)
  private reaching: ReachWork | null = null
  // The levels as the spheres and the reach read them, made again as each batch grows them
  private drawn: DrawnLevel[] | null = null
  // The pick's walk through the pieces, for as many as there are
  private walk = new PieceWalk(0)
  // The placements it draws, or null for a plain entry's, which draw each chain once where it stands, and with them
  // the sets of runs they place apart from the rest of a chain, or of runs and the atoms they leave out of them, each a
  // part numbered after the chains; each part's residues of its own and their blobs, by the part, and each split part's
  // blob for each of those residues' own blobs it takes the place of, with the shown atoms each is merged from and where
  // they're numbered from; each placed piece's part; each part's placed
  // pieces, as a list by the part and where each part's starts in it; each piece's sphere as it's placed; and under
  // Colour by chain, each piece's paint taken from its chain's hue to its own. Each chain's split parts, as a list by the
  // chain and where each chain's starts in it, and the placed pieces' spheres a build in steps has still to make
  readonly placements: Placements | null
  readonly splits: SplitPart[] = []
  private readonly chainSplits: { first: Uint32Array; parts: Uint32Array } | null = null
  private stretches: SplitStretches | null = null
  private finishing: FinishingWork | null = null
  private ownResidues: (OwnResidues | null)[] = []
  private ownBlobs: (Map<number, number> | null)[] = []
  private ownMembers: number[][] = []
  private ownBase = 0
  private readonly partOfPiece: Uint32Array = new Uint32Array(0)
  private readonly partPieces: { first: Uint32Array; pieces: Uint32Array } | null = null
  private placed = new Float64Array(0)
  recolors: Float32Array | null = null
  // The pointer's ray tested against what it draws, and what takes that pick away from the store's list where it's on it
  readonly pickTest: PickTest
  unregister: () => void = () => undefined

  constructor(
    structure: Structure,
    shown: ShownAtoms,
    choice: ShownChoice,
    detail: Detail,
    shape: AtomShape,
    radii: number[],
    structureObject: Object3D,
    register: (pick: PickTest) => () => void,
    placements: Placements | null = null,
  ) {
    this.placements = placements && !placements.plain ? placements : null
    if (this.placements) {
      const { pieces } = this.placements
      const chainCount = structure.chains.count
      // A piece holding only some of its chain's runs, or leaving some of the shown atoms out as another piece draws
      // an atom where it places them, draws the part those runs and atoms make, one for each distinct set
      const left = copiesLeftOut(structure, this.placements, shown.mask)
      const splitParts = new Map<string, number>()
      this.partOfPiece = new Uint32Array(pieces.count + 1)
      for (let piece = 1; piece <= pieces.count; piece++) {
        const runs = pieces.runs[piece]
        const chain = pieces.chain[piece]
        const leaves = left[piece]
        if (!runs && !leaves) {
          this.partOfPiece[piece] = chain + 1
          continue
        }
        const key = `${chain} ${runs?.join(',') ?? 'all'} ${leaves?.join(',') ?? ''}`
        let part = splitParts.get(key)
        if (part === undefined) {
          part = chainCount + 1 + this.splits.length
          splitParts.set(key, part)
          this.splits.push({ chain, runs: runs ?? pieceRuns(structure, pieces, piece), left: leaves })
        }
        this.partOfPiece[piece] = part
      }
      const parts = chainCount + 1 + this.splits.length
      const first = new Uint32Array(parts + 1)
      for (let piece = 1; piece <= pieces.count; piece++) first[this.partOfPiece[piece] + 1]++
      for (let part = 0; part < parts; part++) first[part + 1] += first[part]
      const filled = first.slice(0, parts)
      const list = new Uint32Array(pieces.count)
      for (let piece = 1; piece <= pieces.count; piece++) list[filled[this.partOfPiece[piece]]++] = piece
      this.partPieces = { first, pieces: list }
      const splitsFirst = new Uint32Array(chainCount + 1)
      for (const { chain } of this.splits) splitsFirst[chain + 1]++
      for (let chain = 0; chain < chainCount; chain++) splitsFirst[chain + 1] += splitsFirst[chain]
      const splitsFilled = splitsFirst.slice(0, chainCount)
      const splitsListed = new Uint32Array(this.splits.length)
      this.splits.forEach(({ chain }, k) => {
        splitsListed[splitsFilled[chain]++] = chainCount + 1 + k
      })
      this.chainSplits = { first: splitsFirst, parts: splitsListed }
    }
    this.entry = structure.arrival ?? structure
    this.structure = structure
    this.shown = { ...shown, count: 0 }
    this.choice = choice
    this.detail = detail
    this.shape = shape
    this.radii = radii
    this.built = builtLevels(detail, structure, this.placements ? copiesOf(this.placements) : 1)
    this.structureObject = structureObject
    this.levels = levels.map(() => null)
    for (const level of this.built) {
      const blobs = level === 'atoms' ? null : { centers: new Float32Array(0), covariances: new Float32Array(0), grouping: { groups: new Uint32Array(0), count: 0 } }
      this.levels[levels.indexOf(level)] = { spans: noPieces, blobs, paint: new Uint8ClampedArray(0), offered: false, parents: null, carriers: null }
    }
    this.pickTest = this.pick(structureObject)
    this.unregister = register(this.pickTest)
  }

  // The level an instance of a level grows out of, the next one built, which holds its parents, or null where none is
  // built after it and its instances carry themselves
  parentOf(level: number): LevelContent | null {
    const parent = this.levels[level + 1]
    return parent?.blobs ? parent : null
  }

  // The parent an instance of a level grows out of for a part, or none: its own parent, but for a split part's atom in a
  // residue the part has blobs of its own for, which grows out of the part's own blob, and for a split part's residue,
  // which grows out of the split part's own chain blob in its parent's layer
  parentAt(level: number, part: number, i: number) {
    const owned = this.levels[level]
    const parentLevel = this.parentOf(level)
    const parent = parentLevel?.blobs && owned?.parents ? owned.parents[i] : noGroup
    const chainCount = this.structure.chains.count
    if (parent === noGroup || part <= chainCount) return parent
    const split = part - chainCount - 1
    if (levels[level + 1] === 'residues') return this.ownBlobs[split]?.get(parent) ?? parent
    if (levels[level + 1] !== 'chains') return parent
    const { chain } = this.splits[split]
    const layer = parent === this.chainBlobs[chain * drawnLayers] ? 0 : 1
    const own = this.chainBlobs[(part - 1) * drawnLayers + layer]
    return own >= 0 ? own : parent
  }

  // How many pieces it places, with the one that's no piece: a plain entry's chains, or its placements' pieces
  get pieceTotal() {
    return this.placements ? this.placements.pieces.count + 1 : pieceCount(this.structure)
  }

  // The part a placed piece draws, and the operator that places it
  partOf(piece: number) {
    return this.placements ? this.partOfPiece[piece] : piece
  }

  operatorOf(piece: number) {
    return this.placements ? this.placements.pieces.operator[piece] : 0
  }

  // Whether a piece is drawn where its part stands, by the identity
  inPlace(piece: number) {
    return !this.placements || this.placements.identities[this.placements.pieces.operator[piece]] === 1
  }

  // Each placed piece's sphere: its part's own for a plain entry, and otherwise its part's placed by its operator
  get pieceSpheres() {
    return this.placements ? this.placed : this.spheres
  }

  // How many parts it draws from: the chains, and after them the split parts
  private partsTotal() {
    return pieceCount(this.structure) + this.splits.length
  }

  // Calls a visitor with each placed piece that draws a part, and for a chain, those that draw its split parts too
  eachPlaced(part: number, visit: (piece: number) => void) {
    const placed = this.partPieces
    if (!placed) {
      visit(part)
      return
    }
    const visitPart = (of: number) => {
      for (let k = placed.first[of]; k < placed.first[of + 1]; k++) visit(placed.pieces[k])
    }
    visitPart(part)
    const splits = this.chainSplits
    if (!splits || part > this.structure.chains.count) return
    for (let k = splits.first[part - 1]; k < splits.first[part]; k++) visitPart(splits.parts[k])
  }

  // The placed pieces of the parts given
  private placedOf(parts: readonly number[]): number[] {
    if (!this.placements) return [...parts]
    const pieces: number[] = []
    for (const part of parts) this.eachPlaced(part, (piece) => pieces.push(piece))
    return pieces
  }

  // Makes the spheres of the pieces that draw the parts given, or of every piece, each as its part's own is made, from
  // the part's instances as the piece's operator places them, their centres and their shapes, so that a copy has the
  // sphere the same chain standing where the copy does would have, as neither the middle of a box nor an ellipsoid's
  // reach along the axes turns with what it's taken from. A piece without a sphere takes one from everything it draws,
  // only the shapes of the instances that may reach farthest placed, by bounds on their reach that no turn changes; and
  // given the place in each drawn level its part's sphere was widened from, or below 0 for a level it wasn't, a piece
  // with a sphere widens it as its part's was, as that sphere depends on what it held before
  private placeSpheres(parts: readonly number[] | null = null, widenFrom: readonly number[] | null = null) {
    if (!this.placements) return
    const total = this.pieceTotal
    let some = parts
    if (this.placed.length < total * sphereSize) {
      this.placed = new Float64Array(total * sphereSize).fill(-1)
      some = null
    }
    const drawn = this.drawnLevels()
    let levelsPlaced: PlacedLevel[] | null = null
    const placedLevels = () => (levelsPlaced ??= drawn.map(placedLevel))
    const place = (piece: number) => this.placeSphere(piece, drawn, widenFrom, placedLevels)
    if (some) for (const part of some) this.eachPlaced(part, place)
    else for (let piece = 1; piece < total; piece++) place(piece)
  }

  // Makes a placed piece's sphere, or widens the one it has, as placeSpheres says, from the levels drawn and, for a
  // piece an operator turns, those levels as a placed sphere reads them
  private placeSphere(piece: number, drawn: readonly DrawnLevel[], widenFrom: readonly number[] | null, placedLevels: () => PlacedLevel[]) {
    const { placements } = this
    if (!placements) return
    const { operators, identities } = placements
    const operator = placements.pieces.operator[piece]
    const part = this.partOfPiece[piece]
    const at = piece * sphereSize
    const turned = identities[operator] !== 1
    if (widenFrom && this.placed[at + 3] >= 0) {
      drawn.forEach((level, k) => {
        if (widenFrom[k] < 0) return
        widenSphere(turned ? levelPlacedBy(level, operators, operator) : level, part, widenFrom[k], this.placed, at)
      })
    } else if (turned) placedSphere(placedLevels(), part, operators, operator, this.placed, at)
    else pieceSphere(drawn, part, this.placed, at)
  }

  // Leaves the parts' measures and the placed pieces' spheres, as a build in steps grows it, to be made once all its
  // atoms are in, as nothing draws it before, rather than measuring a chain again and widening every copy's sphere at
  // every step its atoms grow
  finishLater() {
    this.finishing = { measured: 1, levels: [], making: null, next: 1 }
  }

  // Whether what a build in steps left to its end is still to do
  get unfinished() {
    return this.finishing !== null
  }

  // Does a step of what a build in steps left to its end, until a time, a part or a piece at the least: each part's
  // measures, then the levels as a placed sphere reads them and each placed piece's sphere in turn, and once all are
  // made, how far they reach from the centre given. Says whether it's all done
  finishOnward(center: [number, number, number], until: number, now: () => number): boolean {
    const work = this.finishing
    if (!work) return true
    const parts = this.partsTotal()
    while (this.detail === 'auto' && work.measured < parts) {
      const from = work.measured
      work.measured = Math.min(parts, from + partsAStep)
      this.measurePieces(Array.from({ length: work.measured - from }, (_, k) => from + k))
      if (now() >= until) return false
    }
    if (!this.placements) {
      this.finishing = null
      return true
    }
    const drawn = this.drawnLevels()
    while (work.levels.length < drawn.length) {
      work.making ??= placedLevelSteps(drawn[work.levels.length])
      const step = work.making.next()
      if (step.done) {
        work.levels.push(step.value)
        work.making = null
      }
      if (now() >= until) return false
    }
    const total = this.pieceTotal
    if (this.placed.length < total * sphereSize) this.placed = new Float64Array(total * sphereSize).fill(-1)
    const placedLevels = () => work.levels
    while (work.next < total) {
      this.placeSphere(work.next++, drawn, null, placedLevels)
      if (work.next < total && now() >= until) return false
    }
    this.finishing = null
    this.reach = spheresReach(this.placed, total, center[0], center[1], center[2])
    return true
  }

  // Whether it draws the placements given: a plain entry's, or the same placements
  placedBy(placements: Placements) {
    return placements.plain ? this.placements === null : this.placements === placements
  }

  // Whether it can grow into a later snapshot of its entry with these shown atoms and blobs: the same entry, choice,
  // Detail and shape, placed by the same object, no fewer atoms, blobs merged by the same layers, and tensors that
  // haven't arrived to change an ellipsoid already drawn
  growsInto(
    structure: Structure,
    choice: ShownChoice,
    detail: Detail,
    shape: AtomShape,
    merged: MergedLevels | null,
    structureObject: Object3D,
  ) {
    const { arrival } = structure
    const tensorsCame = this.shape.ellipsoids && this.structure.tensors !== structure.tensors
    return (
      structureObject === this.structureObject &&
      arrival !== null &&
      arrival === this.entry &&
      sameChoice(choice, this.choice) &&
      detail === this.detail &&
      shape.scale === this.shape.scale &&
      shape.thermal === this.shape.thermal &&
      shape.ellipsoids === this.shape.ellipsoids &&
      !tensorsCame &&
      structure.atoms.count >= this.structure.atoms.count &&
      (!merged || !this.merged || (merged.residues.count >= this.merged.residues.count && merged.layers === this.merged.layers))
    )
  }

  // Whether it can take blobs merged again for other layers in place of its own: content of the same entry, all of it
  // arrived and grown through, the same shown atoms, choice, Detail, shape and object, and blobs of that choice merged
  // by other layers than its own
  relayers(
    structure: Structure,
    shown: ShownAtoms,
    choice: ShownChoice,
    detail: Detail,
    shape: AtomShape,
    merged: MergedLevels | null,
    structureObject: Object3D,
  ) {
    return (
      merged !== null &&
      this.merged !== null &&
      merged.layers !== this.merged.layers &&
      sameChoice(merged.choice, choice) &&
      structure === this.structure &&
      structure.whole &&
      shown === this.shown &&
      sameChoice(choice, this.choice) &&
      detail === this.detail &&
      shape.scale === this.shape.scale &&
      shape.thermal === this.shape.thermal &&
      shape.ellipsoids === this.shape.ellipsoids &&
      structureObject === this.structureObject
    )
  }

  // Takes blobs merged again for other layers in place of its own, and gives the pieces whose instances that changed,
  // which their pools take again, or null where the blobs don't match the atoms. Only the chains any of whose atoms
  // changed layer are worked out again from their atoms: their residues' and their own blobs' shapes, paint and
  // carriers, and their spheres widened to hold their new blobs. Every other residue's and chain's blobs keep what they
  // had, numbered again as the new blobs number them, so that a pick under a picked Focus costs the chains it touches,
  // and a new Focus no pass over the atoms' own shapes but theirs. The bounds' centre is the one the reach is measured
  // from, and the pools' slots decide what's offered
  relayer(merged: MergedLevels, center: [number, number, number], slots: (level: Level) => number): number[] | null {
    const previous = this.merged
    if (!previous) return null
    const residues = this.levels[1]
    const chains = this.levels[2]
    const { structure, shown, radii, shape } = this
    const { rows, count } = shown
    const { residue, positions } = structure.atoms
    const before = previous.layers
    const after = merged.layers
    const layerOf = (given: Uint8Array | null, i: number) => (given ? given[i] : wholeLayer)
    const present = (given: Uint8Array | null, start: number, end: number, layer: number) => {
      for (let i = start; i < end; i++) if (layerOf(given, i) === layer) return true
      return false
    }

    // The chains any of whose atoms changed layer, which are the pieces to fill again
    const chainRows = structure.chains.count
    const touched = new Uint8Array(chainRows)
    for (let i = 0; i < count; i++) if (layerOf(before, i) !== layerOf(after, i)) touched[chainOf(structure, rows[i])] = 1
    const changed: number[] = []
    for (let chain = 0; chain < chainRows; chain++) if (touched[chain]) changed.push(chain + 1)
    // And the split parts of those chains
    this.splits.forEach((split, k) => {
      if (touched[split.chain]) changed.push(chainRows + 1 + k)
    })

    // The chains' blobs numbered again, in each layer as their first residue there comes, the whole one first
    const chainBlobs = new Int32Array(Math.max(this.chainBlobs.length, chainRows * drawnLayers)).fill(-1)
    let chainCount = 0
    for (let start = 0; start < count; ) {
      const row = residue[rows[start]]
      let end = start
      while (end < count && residue[rows[end]] === row) end++
      const chain = chainOf(structure, rows[start])
      for (let layer = 0; layer < drawnLayers; layer++) {
        const key = chain * drawnLayers + layer
        if (chainBlobs[key] < 0 && present(after, start, end, layer)) chainBlobs[key] = chainCount++
      }
      start = end
    }
    if (chains?.blobs && chainCount !== merged.chains.count) return this.mismatch('chains', merged.chains.count, chainCount)
    // Each chain blob's sums of its members' shapes and paint: an untouched chain's as they were, and a touched
    // chain's summed again below
    const room = Math.max(chainCount, chainRows)
    const chainShape = new Float64Array(room * covarianceSize)
    const chainShapeWeight = new Float64Array(room)
    const chainPaint = new Float64Array(room * paintSize)
    const chainPaintWeight = new Float64Array(room)
    for (let key = 0; key < chainBlobs.length; key++) {
      const blob = chainBlobs[key]
      const was = this.chainBlobs[key] ?? -1
      if (blob < 0 || was < 0 || touched[Math.floor(key / drawnLayers)]) continue
      chainShapeWeight[blob] = this.chainShapeWeight[was]
      chainPaintWeight[blob] = this.chainPaintWeight[was]
      for (let k = 0; k < covarianceSize; k++) chainShape[blob * covarianceSize + k] = this.chainShape[was * covarianceSize + k]
      for (let k = 0; k < paintSize; k++) chainPaint[blob * paintSize + k] = this.chainPaint[was * paintSize + k]
    }

    // The residues' blobs numbered again, a residue's whole one before its one in part, each untouched residue's
    // taken from where it was, and each whose atoms changed layer worked out again
    const total = merged.residues.count
    const residueGroups = residues?.blobs?.grouping.groups ?? null
    const chainGroups = chains?.blobs?.grouping.groups ?? null
    const covariances = new Float32Array(residues?.blobs ? total * covarianceSize : 0)
    const paint = new Uint8ClampedArray(residues?.blobs ? total * paintSize : 0)
    const carriers = residues?.carriers ? new Uint32Array(total).fill(noGroup) : null
    const parents = residues?.parents ? new Uint32Array(total).fill(noGroup) : null
    const sums = new Float64Array(drawnLayers * covarianceSize)
    const weights = new Float64Array(drawnLayers)
    const paints = new Float64Array(drawnLayers * paintSize)
    const nearest = new Float64Array(drawnLayers)
    const blobOf = new Int32Array(drawnLayers)
    let blob = 0
    for (let start = 0; start < count; ) {
      const row = residue[rows[start]]
      let end = start
      let moved = false
      for (; end < count && residue[rows[end]] === row; end++) moved ||= layerOf(before, end) !== layerOf(after, end)
      const chain = chainOf(structure, rows[start])
      const first = blob
      for (let layer = 0; layer < drawnLayers; layer++) blobOf[layer] = present(after, start, end, layer) ? blob++ : -1
      if (residues?.blobs && residueGroups) {
        const was = this.residueFirst[row]
        if (!moved) {
          // An untouched residue's blobs are what they were, a place on
          for (let k = 0; k < blob - first; k++) {
            for (let c = 0; c < covarianceSize; c++) covariances[(first + k) * covarianceSize + c] = residues.blobs.covariances[(was + k) * covarianceSize + c]
            for (let c = 0; c < paintSize; c++) paint[(first + k) * paintSize + c] = residues.paint[(was + k) * paintSize + c]
            if (carriers && residues.carriers) carriers[first + k] = residues.carriers[was + k]
          }
          for (let i = start; i < end; i++) if (residueGroups[i] !== noGroup) residueGroups[i] = residueGroups[i] - was + first
        } else {
          sums.fill(0)
          weights.fill(0)
          paints.fill(0)
          nearest.fill(Infinity)
        }
        this.residueFirst[row] = first
        this.residueBlobs[row] = blob - first
        if (parents) {
          for (let layer = 0; layer < drawnLayers; layer++) if (blobOf[layer] >= 0) parents[blobOf[layer]] = chainBlobs[chain * drawnLayers + layer]
        }
      }
      if (!touched[chain]) {
        // An untouched chain's atoms keep their places in the chains' blobs, numbered again
        if (chainGroups) {
          for (let i = start; i < end; i++) {
            const layer = layerOf(after, i)
            chainGroups[i] = layer === hiddenLayer ? noGroup : chainBlobs[chain * drawnLayers + layer]
          }
        }
        start = end
        continue
      }
      for (let i = start; i < end; i++) {
        const layer = layerOf(after, i)
        const atom = rows[i]
        if (layer === hiddenLayer) {
          if (residueGroups && moved) residueGroups[i] = noGroup
          if (chainGroups) chainGroups[i] = noGroup
          continue
        }
        writeAtomShape(atomShape, 0, structure, atom, radii, shape)
        const weight = this.weights[i]
        const painted = i < this.paintedTo
        if (chainGroups) {
          const chainBlob = chainBlobs[chain * drawnLayers + layer]
          chainGroups[i] = chainBlob
          chainShapeWeight[chainBlob] += weight
          for (let k = 0; k < covarianceSize; k++) chainShape[chainBlob * covarianceSize + k] += weight * atomShape[k]
          if (painted) {
            chainPaintWeight[chainBlob] += weight
            for (let k = 0; k < paintSize; k++) chainPaint[chainBlob * paintSize + k] += weight * this.atomPaint[i * paintSize + k]
          }
        }
        if (!residueGroups || !moved) continue
        residueGroups[i] = blobOf[layer]
        weights[layer] += weight
        for (let k = 0; k < covarianceSize; k++) sums[layer * covarianceSize + k] += weight * atomShape[k]
        for (let k = 0; k < paintSize; k++) paints[layer * paintSize + k] += weight * this.atomPaint[i * paintSize + k]
        // Each blob is carried by its member nearest its centre, the earliest of those as near
        const at = blobOf[layer]
        const distance =
          (positions[atom * 3] - merged.residues.centers[at * 3]) ** 2 +
          (positions[atom * 3 + 1] - merged.residues.centers[at * 3 + 1]) ** 2 +
          (positions[atom * 3 + 2] - merged.residues.centers[at * 3 + 2]) ** 2
        if (carriers && distance < nearest[layer]) {
          nearest[layer] = distance
          carriers[at] = i
        }
      }
      if (residueGroups && moved) {
        for (let layer = 0; layer < drawnLayers; layer++) {
          const at = blobOf[layer]
          if (at < 0) continue
          for (let k = 0; k < covarianceSize; k++) {
            covariances[at * covarianceSize + k] = merged.residues.scatters[at * covarianceSize + k] + sums[layer * covarianceSize + k] / weights[layer]
          }
          // A residue's atoms are painted together, so its blobs are painted where its first atom is
          if (start < this.paintedTo) {
            for (let k = 0; k < paintSize; k++) paint[at * paintSize + k] = paints[layer * paintSize + k] / weights[layer]
          }
        }
      }
      start = end
    }
    if (residues?.blobs && blob !== total) return this.mismatch('residues', total, blob)

    // The new blobs take the place of the old
    if (residues?.blobs) {
      residues.blobs.centers = merged.residues.centers
      residues.blobs.covariances = covariances
      residues.blobs.grouping.count = total
      residues.paint = paint
      residues.carriers = carriers
      residues.parents = parents
    }
    if (chains?.blobs) {
      chains.blobs.centers = merged.chains.centers
      chains.blobs.grouping.count = chainCount
      const chainCovariances = new Float32Array(chainCount * covarianceSize)
      const chainBytes = new Uint8ClampedArray(chainCount * paintSize)
      for (let at = 0; at < chainCount; at++) {
        for (let k = 0; k < covarianceSize; k++) {
          const place = at * covarianceSize + k
          chainCovariances[place] = merged.chains.scatters[place] + chainShape[place] / chainShapeWeight[at]
        }
        if (chainPaintWeight[at] > 0) for (let k = 0; k < paintSize; k++) chainBytes[at * paintSize + k] = chainPaint[at * paintSize + k] / chainPaintWeight[at]
      }
      chains.blobs.covariances = chainCovariances
      chains.paint = chainBytes
    }
    this.chainBlobs = chainBlobs
    this.chainShape = chainShape
    this.chainShapeWeight = chainShapeWeight
    this.chainPaint = chainPaint
    this.chainPaintWeight = chainPaintWeight
    this.merged = merged
    this.drawn = null

    // The merged levels' spans, the atoms' parents, each chain blob's carrier among its residues' blobs, and each split
    // part's blobs made again
    const pieces = this.partsTotal()
    const residueOfShown = (i: number) => residue[rows[i]]
    if (residues?.blobs) residues.spans = residueSpans(this.atoms, residueOfShown, this.residueFirst, this.residueBlobs)
    const atomsLevel = this.levels[0]
    if (atomsLevel) atomsLevel.parents = residueGroups
    if (residues?.blobs && residues.parents && chains?.blobs) {
      chains.carriers = new Uint32Array(Math.max(chainCount, 1)).fill(noGroup)
      this.carryChains(Array.from({ length: chainRows }, (_, k) => k + 1))
    }
    this.mergeOwnResidues()
    if (chains?.blobs) {
      this.mergeSplits()
      chains.spans = chainSpans(pieces, this.chainBlobs, drawnLayers)
    }

    // The touched pieces' spheres widened to hold their new blobs, a placed entry's as placed alone, and their sizes,
    // which levels are offered, and the exact reach worked out again
    const drawn = this.drawnLevels()
    if (!this.placements) {
      for (const piece of changed) for (let k = 1; k < drawn.length; k++) widenSphere(drawn[k], piece, 0, this.spheres)
    }
    this.placeSpheres(changed, drawn.map((_, k) => (k === 0 ? -1 : 0)))
    this.measurePieces(changed)
    this.offer(slots)
    this.reach = spheresReach(this.pieceSpheres, this.pieceTotal, center[0], center[1], center[2])
    this.reaching = this.placements ? null : this.startReach(center)
    return this.placedOf(changed)
  }

  // Takes the atoms a later snapshot of the entry shows after the ones it has, with the blobs merged for them, and
  // gives the pieces whose instances that changed, which their pools take again, or null where the blobs don't match
  // the atoms. The bounds' centre is the one the reach is measured from, and the pools' slots decide what's offered.
  // The atoms given are all those their choice shows unless said otherwise, as a build stepped through a giant takes
  // them a stretch at a time, each ending where a residue does, the blobs merged for all of them closing as it goes
  grow(
    structure: Structure,
    shown: ShownAtoms,
    merged: MergedLevels | null,
    center: [number, number, number],
    slots: (level: Level) => number,
    complete = true,
  ): number[] | null {
    const from = this.shown.count
    const to = shown.count
    const residues = this.levels[1]
    const chains = this.levels[2]
    if ((residues?.blobs || chains?.blobs) && !merged) return null
    const expected = structure.arrival?.expectedAtoms ?? structure.atoms.count
    const { element, residue } = structure.atoms
    const { radii, shape } = this
    // An element a later batch brings first takes its radius, as the structure's elements gain it
    for (let symbol = radii.length; symbol < structure.elements.length; symbol++) radii.push(vdwRadius(structure.elements[symbol]))

    this.weights = roomFor(this.weights, to, (length) => new Float32Array(grownLength(length, expected, this.weights.length)))
    this.atomPaint = roomFor(this.atomPaint, to * paintSize, (length) =>
      new Uint8ClampedArray(grownLength(length, expected * paintSize, this.atomPaint.length)),
    )
    // The atoms level is painted with the atoms' own paint
    if (this.levels[0]) this.levels[0].paint = this.atomPaint

    // The residues' blobs of the new atoms each close among them, and are numbered on from the last, a residue's in each
    // layer its atoms are drawn in, the whole one first; the chains' are numbered in each layer as their first shown
    // residues there come, and their sums grow. An entry still arriving is merged in one layer, and a hidden atom is in
    // no blob
    const layers = merged?.layers ?? null
    const residueGroups = residues?.blobs?.grouping
    const chainGroups = chains?.blobs?.grouping
    if (residueGroups) residueGroups.groups = roomFor(residueGroups.groups, to, (length) => new Uint32Array(grownLength(length, expected, 0)))
    if (chainGroups) chainGroups.groups = roomFor(chainGroups.groups, to, (length) => new Uint32Array(grownLength(length, expected, 0)))
    const firstResidueBlob = residueGroups?.count ?? 0
    const newResidues = merged ? merged.residues.count - firstResidueBlob : 0
    const residueSums = new Float64Array(Math.max(newResidues, 0) * covarianceSize)
    const residueWeights = new Float64Array(Math.max(newResidues, 0))
    if (residues && residueGroups && merged) this.roomForResidues(residues, structure.residues.count, merged.residues.count, chainGroups !== undefined)
    if (chainGroups && chains) this.roomForChains(chains, structure.chains.count, merged?.chains.count ?? 0, residueGroups !== undefined)
    let residueBlob = firstResidueBlob
    const residueOf = new Int32Array(drawnLayers)
    const chainBlobOf = new Int32Array(drawnLayers)

    for (let start = from; start < to; ) {
      // A residue's shown atoms, and the layers they're drawn in
      const row = residue[shown.rows[start]]
      let end = start
      let whole = false
      let part = false
      for (; end < to && residue[shown.rows[end]] === row; end++) {
        const layer = layers ? layers[end] : wholeLayer
        whole ||= layer === wholeLayer
        part ||= layer === partLayer
      }
      const chain = chainOf(structure, shown.rows[start])
      if (residueGroups) this.residueFirst[row] = residueBlob
      for (let layer = 0; layer < drawnLayers; layer++) {
        residueOf[layer] = -1
        chainBlobOf[layer] = -1
        if (!(layer === wholeLayer ? whole : part)) continue
        if (residueGroups) residueOf[layer] = residueBlob++
        if (chainGroups) {
          const key = chain * drawnLayers + layer
          if (this.chainBlobs[key] < 0) this.chainBlobs[key] = chainGroups.count++
          chainBlobOf[layer] = this.chainBlobs[key]
        }
        if (residues?.parents) residues.parents[residueOf[layer]] = chainBlobOf[layer]
      }
      if (residueGroups) this.residueBlobs[row] = residueBlob - this.residueFirst[row]

      for (let i = start; i < end; i++) {
        const atom = shown.rows[i]
        const radius = radii[element[atom]] * shape.scale
        // Each atom's weight as its column holds it, in single precision, as the blobs and their paint are mixed by
        this.weights[i] = radius * radius * radius
        const weight = this.weights[i]
        writeAtomShape(atomShape, 0, structure, atom, radii, shape)
        const layer = layers ? layers[i] : wholeLayer
        if (residueGroups) {
          const blob = layer === hiddenLayer ? noGroup : residueOf[layer]
          residueGroups.groups[i] = blob
          const at = blob - firstResidueBlob
          if (blob !== noGroup && at >= 0 && at < newResidues) {
            residueWeights[at] += weight
            for (let k = 0; k < covarianceSize; k++) residueSums[at * covarianceSize + k] += weight * atomShape[k]
          }
        }
        if (chainGroups) {
          const blob = layer === hiddenLayer ? noGroup : chainBlobOf[layer]
          chainGroups.groups[i] = blob
          if (blob !== noGroup && blob < this.chainShapeWeight.length) {
            this.chainShapeWeight[blob] += weight
            for (let k = 0; k < covarianceSize; k++) this.chainShape[blob * covarianceSize + k] += weight * atomShape[k]
          }
        }
      }
      start = end
    }

    // The blobs' places come from the loader, and each blob's covariance is its members' scatter about it plus the
    // weighted mean of their own covariances
    if (residueGroups && residues?.blobs && merged) {
      if (complete && residueBlob !== merged.residues.count) return this.mismatch('residues', merged.residues.count, residueBlob)
      residueGroups.count = residueBlob
      residues.blobs.centers = merged.residues.centers
      const { scatters } = merged.residues
      const covariances = roomFor(residues.blobs.covariances, residueGroups.count * covarianceSize, (length) =>
        new Float32Array(grownLength(length, Math.ceil(expectedOf(structure, residueGroups.count) * arrivingMargin) * covarianceSize, 0)),
      )
      for (let at = 0; at < residueBlob - firstResidueBlob; at++) {
        const blob = firstResidueBlob + at
        for (let k = 0; k < covarianceSize; k++) {
          const place = blob * covarianceSize + k
          covariances[place] = scatters[place] + residueSums[at * covarianceSize + k] / residueWeights[at]
        }
      }
      residues.blobs.covariances = covariances
      residues.paint = roomFor(residues.paint, covariances.length / covarianceSize * paintSize, (length) => new Uint8ClampedArray(length))
      // Each new blob is carried by its member nearest its centre, the earliest of those as near
      if (residues.carriers) {
        const nearest = new Float64Array(Math.max(newResidues, 0)).fill(Infinity)
        const { positions } = structure.atoms
        const centres = residues.blobs.centers
        for (let i = from; i < to; i++) {
          const blob = residueGroups.groups[i]
          if (blob === noGroup) continue
          const atom = shown.rows[i]
          const distance =
            (positions[atom * 3] - centres[blob * 3]) ** 2 +
            (positions[atom * 3 + 1] - centres[blob * 3 + 1]) ** 2 +
            (positions[atom * 3 + 2] - centres[blob * 3 + 2]) ** 2
          const at = blob - firstResidueBlob
          if (distance < nearest[at]) {
            nearest[at] = distance
            residues.carriers[blob] = i
          }
        }
      }
    }
    if (chainGroups && chains?.blobs && merged) {
      if (complete && chainGroups.count !== merged.chains.count) return this.mismatch('chains', merged.chains.count, chainGroups.count)
      chains.blobs.centers = merged.chains.centers
      const { scatters } = merged.chains
      const covariances = new Float32Array(chainGroups.count * covarianceSize)
      for (let blob = 0; blob < chainGroups.count; blob++) {
        for (let k = 0; k < covarianceSize; k++) {
          const place = blob * covarianceSize + k
          covariances[place] = scatters[place] + this.chainShape[place] / this.chainShapeWeight[blob]
        }
      }
      chains.blobs.covariances = covariances
      chains.paint = roomFor(chains.paint, chainGroups.count * paintSize, (length) => new Uint8ClampedArray(length))
    }

    // Each piece's spans, and the pieces whose shown atoms grew
    this.drawn = null
    const before = this.atoms.sizes
    this.structure = structure
    this.shown = shown
    this.merged = merged
    this.atoms = atomSpans(structure, shown, this.splits)
    const pieces = this.partsTotal()
    const changed: number[] = []
    for (let piece = 1; piece < pieces; piece++) {
      if ((before[piece] ?? 0) !== this.atoms.sizes[piece]) changed.push(piece)
    }
    const residueOfShown = (i: number) => residue[shown.rows[i]]
    this.levels.forEach((owned, index) => {
      if (!owned) return
      if (!owned.blobs) owned.spans = this.atoms
      else if (levels[index] === 'residues') owned.spans = residueSpans(this.atoms, residueOfShown, this.residueFirst, this.residueBlobs)
    })
    // Each atom's parent is its residue's blob in its layer
    const atomsLevel = this.levels[0]
    if (atomsLevel) atomsLevel.parents = residues?.blobs ? residues.blobs.grouping.groups : null
    // Each chain blob of a piece whose atoms changed is carried by its residues' blob nearest its centre, and once all
    // the atoms are in, each split part has blobs of its own, for the residues it keeps only some atoms of and for its
    // chain
    this.carryChains(changed.filter((piece) => piece <= structure.chains.count))
    if (complete) this.mergeOwnResidues()
    if (complete && chains?.blobs) this.mergeSplits()
    if (chains?.blobs) chains.spans = chainSpans(pieces, this.chainBlobs, drawnLayers)

    // The spheres of the pieces that changed, each about its first level and holding every level it draws
    // A piece with no sphere yet draws nothing, which its radius below 0 says. A piece new in this batch takes its sphere
    // from everything it draws, and one that had a sphere widens it to hold what it draws that's new: its new atoms,
    // its new residues' blobs, and its chain's blob as it now stands. A placed entry's pieces take theirs from their
    // parts' instances as they're placed, so its parts make none of their own
    const drawn = this.drawnLevels()
    const firstNew = [from, firstResidueBlob, 0]
    const widenFrom = drawn.map((_, k) => firstNew[k === 0 ? 0 : levels.indexOf(this.built.filter((built) => built !== 'atoms')[k - 1])])
    if (!this.placements) {
      this.spheres = roomFor(this.spheres, pieces * sphereSize, (length) =>
        new Float64Array(Math.max(length, this.spheres.length * 2)).fill(-1),
      )
      for (const piece of changed) {
        if (this.spheres[piece * sphereSize + 3] < 0) {
          pieceSphere(drawn, piece, this.spheres)
          continue
        }
        drawn.forEach((level, k) => widenSphere(level, piece, widenFrom[k], this.spheres))
      }
    }
    if (!this.finishing) this.placeSpheres(changed, widenFrom)
    if (this.walk.pieces.length !== this.pieceTotal) this.walk = new PieceWalk(this.pieceTotal)

    if (!this.finishing) this.measurePieces(changed)
    this.offer(slots)
    // How far the levels reach from the centre, from the spheres while the entry arrives and exactly once it has; a
    // placed entry's from its pieces' placed spheres, once they're made
    if (!(this.finishing && this.placements)) this.reach = spheresReach(this.pieceSpheres, this.pieceTotal, center[0], center[1], center[2])
    this.reaching = structure.whole && !this.placements ? this.startReach(center) : null
    return this.placedOf(changed)
  }

  // Which levels are offered, as their instances so far stand to their pools' slots
  offer(slots: (level: Level) => number) {
    this.levels.forEach((owned, index) => {
      if (!owned) return
      owned.offered = this.countAt(index) <= slots(levels[index])
      this.offered[index] = owned.offered
    })
  }

  // How many instances a level draws: its own, or each of its parts' as many times as its pieces place it
  countAt(level: number) {
    const owned = this.levels[level]
    if (!owned) return 0
    const placed = this.partPieces
    if (!placed) return owned.blobs ? owned.blobs.grouping.count : this.shown.count
    let count = 0
    for (let part = 1; part + 1 < placed.first.length; part++) count += (owned.spans.sizes[part] ?? 0) * (placed.first[part + 1] - placed.first[part])
    return count
  }

  // The spans the sizes are measured from: the atoms' and residues' own, but for a split part that leaves atoms out,
  // the ones it would have if it left none, which are those of its runs whole
  private wholeSpans() {
    const residues = this.levels[1]
    const spans = residues?.blobs ? residues.spans : null
    if (this.whole && this.whole.of[0] === this.atoms && this.whole.of[1] === spans) return this.whole
    let atoms = this.atoms
    let wholeResidues = spans
    if (this.splits.some((split) => split.left)) {
      const { rows } = this.shown
      const { residue } = this.structure.atoms
      atoms = atomSpans(this.structure, this.shown, this.splits.map((split) => ({ ...split, left: null })))
      if (spans) wholeResidues = residueSpans(atoms, (i) => residue[rows[i]], this.residueFirst, this.residueBlobs)
    }
    this.whole = { of: [this.atoms, spans], atoms, residues: wholeResidues }
    return this.whole
  }

  // Under auto, the sizes and summed variances of the pieces given: the atoms' from a sample of each piece's atoms,
  // evenly spaced, as their shapes aren't kept, and each merged level's from its blobs, all of them for the variances
  // and a sample for the size. A piece's residues are taken as no smaller than its atoms, and its atoms' size stands in
  // for its residues' where none are built. A split part that leaves atoms out is sampled as if it left none, so that
  // its sizes and its atoms' mean variance are its chain's, as a sample's places move when its count does
  private measurePieces(pieces: readonly number[]) {
    if (this.detail !== 'auto') return
    const count = this.partsTotal()
    this.pieceSizes = roomFor(this.pieceSizes, count * 2, (length) => new Float64Array(Math.max(length, this.pieceSizes.length * 2)))
    this.pieceBands = roomFor(this.pieceBands, count * bandsSize, (length) =>
      new Float64Array(Math.max(length, this.pieceBands.length * 2)),
    )
    this.pieceVariances = roomFor(this.pieceVariances, count * levels.length, (length) =>
      new Float64Array(Math.max(length, this.pieceVariances.length * 2)),
    )
    const { structure, shown, radii, shape, pieceSizes, pieceBands, pieceVariances } = this
    const sample = new Float64Array(pieceSample)
    const bands = new Float64Array(bandsSize)
    // The instances at a level a piece owns, as one list through its stretches, by their places in it
    const instanceAt = (spans: PieceSpans, piece: number, place: number) => {
      for (let s = spans.first[piece]; s < spans.first[piece + 1]; s++) {
        const length = spans.end[s] - spans.start[s]
        if (place < length) return spans.start[s] + place
        place -= length
      }
      return -1
    }
    const median = (taken: number) => {
      const sorted = sample.subarray(0, taken).sort()
      return taken % 2 === 1 ? sorted[taken >> 1] : (sorted[(taken >> 1) - 1] + sorted[taken >> 1]) / 2
    }
    const whole = this.wholeSpans()
    for (const piece of pieces) {
      const at = piece * levels.length
      pieceVariances.fill(0, at, at + levels.length)
      const owned = this.atoms.sizes[piece] ?? 0
      const listed = whole.atoms.sizes[piece] ?? 0
      const taken = Math.min(listed, pieceSample)
      let summed = 0
      for (let k = 0; k < taken; k++) {
        const i = instanceAt(whole.atoms, piece, Math.floor(((k + 0.5) * listed) / taken))
        writeAtomShape(atomShape, 0, structure, shown.rows[i], radii, shape)
        const variance = (atomShape[0] + atomShape[3] + atomShape[5]) / 3
        summed += variance
        sample[k] = drawnDiameter(atomShape, 0, surfaceDeviations)
      }
      pieceVariances[at] = taken > 0 ? (summed / taken) * owned : 0
      const atomSize = taken > 0 ? median(taken) : 0
      pieceSizes[piece * 2] = atomSize
      pieceSizes[piece * 2 + 1] = atomSize
      for (let level = 1; level < levels.length; level++) {
        const merged = this.levels[level]
        if (!merged?.blobs) continue
        const { spans } = merged
        const { covariances } = merged.blobs
        let variance = 0
        for (let s = spans.first[piece]; s < spans.first[piece + 1]; s++) {
          for (let i = spans.start[s]; i < spans.end[s]; i++) {
            const c = i * covarianceSize
            variance += (covariances[c] + covariances[c + 3] + covariances[c + 5]) / 3
          }
        }
        pieceVariances[at + level] = variance
        if (levels[level] !== 'residues') continue
        const sized = whole.residues ?? spans
        const blobs = sized.sizes[piece] ?? 0
        const sampled = Math.min(blobs, pieceSample)
        for (let k = 0; k < sampled; k++) {
          const i = instanceAt(sized, piece, Math.floor(((k + 0.5) * blobs) / sampled))
          sample[k] = drawnDiameter(covariances, i * covarianceSize, surfaceDeviations)
        }
        if (sampled > 0) pieceSizes[piece * 2 + 1] = Math.max(median(sampled), atomSize)
      }
      detailBands(bands, pieceSizes[piece * 2], pieceSizes[piece * 2 + 1])
      pieceBands.set(bands, piece * bandsSize)
    }
  }

  // Works on the exact reach for a step, and gives it once it's found, or null while there's more to do
  reachOnward(): number | null {
    const work = this.reaching
    if (!work) return null
    // The atoms reach only where they're built, though their spans make every piece's sphere
    const drawn = this.drawnLevels()
    const built = this.built.includes('atoms') ? drawn : drawn.slice(1)
    const [cx, cy, cz] = work.center
    let tested = 0
    const centre = centreAt
    while (work.next < work.order.length && tested < reachStep) {
      const piece = work.order[work.next]
      const at = piece * sphereSize
      const bound = Math.hypot(this.spheres[at] - cx, this.spheres[at + 1] - cy, this.spheres[at + 2] - cz) + this.spheres[at + 3]
      if (bound <= work.reach) {
        work.next = work.order.length
        break
      }
      for (const level of built) {
        const { spans } = level
        for (let s = spans.first[piece]; s < spans.first[piece + 1]; s++) {
          for (let i = spans.start[s]; i < spans.end[s]; i++) {
            level.centreOf(i, centre)
            const reach = Math.hypot(centre[0] - cx, centre[1] - cy, centre[2] - cz) + extentOf(level, i)
            if (reach > work.reach) work.reach = reach
            tested++
          }
        }
      }
      work.next++
    }
    if (work.next < work.order.length) return null
    this.reaching = null
    this.reach = work.reach
    return work.reach
  }

  // Whether what it was last painted from stands, and every shown atom is painted from it
  paintedFrom(inputs: TablePaint) {
    return this.painted === inputs && this.paintedTo === this.shown.count
  }

  // Paints a step of the shown atoms from the inputs, and the blobs they're merged into, telling each piece repainted.
  // Inputs that differ from the last only by the atoms an arriving entry has added paint on from where the last
  // stopped, and any others paint afresh from the first. Inputs of other shown atoms wait for the content that draws them
  paintOnward(inputs: TablePaint, repainted: (piece: number) => void) {
    if (inputs.shown !== this.shown) return
    if (this.painted !== inputs && !(this.painted && grownFrom(this.painted, inputs))) {
      this.paintedTo = 0
      this.chainPaint.fill(0)
      this.chainPaintWeight.fill(0)
    }
    if (this.painted !== inputs) this.recolors = this.recolorsFor(inputs)
    this.painted = inputs
    const { rows, count } = this.shown
    const from = this.paintedTo
    if (from >= count) return
    // A step ends where a residue does, so that each residue's blob is painted from all its members
    const { residue } = this.structure.atoms
    let to = Math.min(count, from + paintStep)
    while (to < count && residue[rows[to]] === residue[rows[to - 1]]) to++
    paintAtoms(this.atomPaint, inputs, from, to)
    this.paintedTo = to
    this.paintBlobs(from, to)
    let last = -1
    for (let i = from; i < to; i++) {
      const piece = chainOf(this.structure, rows[i]) + 1
      if (piece === last) continue
      last = piece
      this.eachPlaced(piece, repainted)
    }
    // A split part's blobs are painted from all its atoms, once they're painted
    if (to === count) this.splits.forEach((_, k) => this.eachPlaced(this.structure.chains.count + 1 + k, repainted))
  }

  // Under Colour by chain, a placed entry's pieces each take a hue of their own in place of their chain's
  private recolorsFor(inputs: TablePaint) {
    return this.placements && inputs.colorBy === 'chain' ? pieceRecolors(this.structure, this.shown, this.placements) : null
  }

  // Takes the paint of content for the same shown atoms painted through from the same inputs, as content made afresh
  // for blobs merged again by layer is, and paints its blobs from it at once, so that nothing it draws waits for a
  // paint to come round to it
  adoptPaint(previous: SplatContent, inputs: TablePaint) {
    const { count } = this.shown
    if (previous.shown !== this.shown || inputs.shown !== this.shown || !previous.paintedFrom(inputs)) return
    this.atomPaint.set(previous.atomPaint.subarray(0, count * paintSize))
    this.chainPaint.fill(0)
    this.chainPaintWeight.fill(0)
    this.paintedTo = count
    this.paintBlobs(0, count)
    this.painted = inputs
    this.recolors = this.recolorsFor(inputs)
  }

  // Paints the merged levels' blobs from the shown atoms' paint from one place up to another, a residue's end. A
  // residue's blobs are painted from its members there, and a chain's from the sums of its members' so far
  private paintBlobs(from: number, to: number) {
    const residues = this.levels[1]
    if (residues?.blobs) paintMergedRange(residues.paint, this.atomPaint, residues.blobs.grouping.groups, this.weights, from, to)
    const chains = this.levels[2]
    if (chains?.blobs) {
      const { groups, count: blobs } = chains.blobs.grouping
      this.roomForChains(chains, this.structure.chains.count, blobs, Boolean(residues?.blobs))
      for (let i = from; i < to; i++) {
        const blob = groups[i]
        if (blob === noGroup) continue
        const weight = this.weights[i]
        this.chainPaintWeight[blob] += weight
        for (let k = 0; k < paintSize; k++) this.chainPaint[blob * paintSize + k] += weight * this.atomPaint[i * paintSize + k]
      }
      for (let blob = 0; blob < blobs; blob++) {
        const total = this.chainPaintWeight[blob]
        if (!(total > 0)) continue
        for (let k = 0; k < paintSize; k++) chains.paint[blob * paintSize + k] = this.chainPaint[blob * paintSize + k] / total
      }
      if (to === this.shown.count) this.paintSplits()
    }
    if (to === this.shown.count) this.paintOwnResidues()
  }

  // Each atom's layer among its chain's blobs, by its place among the shown atoms, or -1 where it's in none
  private chainLayerOf(i: number, chain: number) {
    const blob = this.levels[2]?.blobs?.grouping.groups[i] ?? noGroup
    if (blob === noGroup) return -1
    return blob === this.chainBlobs[chain * drawnLayers] ? 0 : 1
  }

  // The stretches of the split parts' shown atoms in one run, found once for their spans. Split parts that hold one run
  // whole share its stretch, as a cell's membrane groups share its lipids, so that what's tallied of a stretch once
  // serves every part that holds it
  private splitStretches(): SplitStretches {
    if (this.stretches?.of === this.atoms) return this.stretches
    const { runs } = this.structure
    const rows = this.shown.rows.subarray(0, this.shown.count)
    const starts = runStarts(this.structure, rows)
    let bound = 0
    for (const { runs: held, left } of this.splits) bound += held.length + (left?.length ?? 0)
    const part = new Uint32Array(bound)
    const stretch = new Uint32Array(bound)
    const firsts = new Uint32Array(bound)
    const ends = new Uint32Array(bound)
    const chains = new Uint32Array(bound)
    // Each run's whole stretch, once it's listed, by its place among the distinct ones
    const whole = new Int32Array(runs.count).fill(-1)
    let listed = 0
    let distinct = 0
    let k = 0
    let run = 0
    const list = (start: number, end: number) => {
      const all = start === starts[run] && end === starts[run + 1]
      let index = all ? whole[run] : -1
      if (index < 0) {
        index = distinct++
        firsts[index] = start
        ends[index] = end
        chains[index] = this.splits[k].chain
        if (all) whole[run] = index
      }
      part[listed] = k
      stretch[listed++] = index
    }
    for (k = 0; k < this.splits.length; k++) {
      const { runs: held, left } = this.splits[k]
      for (let r = 0; r < held.length; r++) {
        run = held[r]
        eachRunStretch(rows, starts, runs.firstAtom, run, left, list)
      }
    }
    this.stretches = {
      of: this.atoms,
      part: part.subarray(0, listed),
      stretch: stretch.subarray(0, listed),
      starts: firsts.subarray(0, distinct),
      ends: ends.subarray(0, distinct),
      chains: chains.subarray(0, distinct),
    }
    return this.stretches
  }

  // Tallies a stretch of a chain's shown atoms into the tallies at a place, each atom in its layer among the chain's
  // blobs, as its split parts' chain blobs are merged from it: the mean place first, and then the scatter about it
  private mergeTally(start: number, end: number, chain: number, tally: Float64Array, into: number) {
    const { structure, shown, radii, shape } = this
    const { positions } = structure.atoms
    for (let i = start; i < end; i++) {
      const layer = this.chainLayerOf(i, chain)
      if (layer < 0) continue
      const at = into + layer * mergeTallySize
      const atom = shown.rows[i]
      const weight = this.weights[i]
      tally[at]++
      tally[at + 1] += weight
      for (let k = 0; k < 3; k++) tally[at + 2 + k] += weight * positions[atom * 3 + k]
    }
    for (let layer = 0; layer < drawnLayers; layer++) {
      const at = into + layer * mergeTallySize
      if (tally[at + 1] > 0) for (let k = 0; k < 3; k++) tally[at + 2 + k] /= tally[at + 1]
    }
    for (let i = start; i < end; i++) {
      const layer = this.chainLayerOf(i, chain)
      if (layer < 0) continue
      const at = into + layer * mergeTallySize
      const atom = shown.rows[i]
      const weight = this.weights[i]
      const dx = positions[atom * 3] - tally[at + 2]
      const dy = positions[atom * 3 + 1] - tally[at + 3]
      const dz = positions[atom * 3 + 2] - tally[at + 4]
      const scatter = at + 5
      tally[scatter] += weight * dx * dx
      tally[scatter + 1] += weight * dx * dy
      tally[scatter + 2] += weight * dx * dz
      tally[scatter + 3] += weight * dy * dy
      tally[scatter + 4] += weight * dy * dz
      tally[scatter + 5] += weight * dz * dz
      writeAtomShape(atomShape, 0, structure, atom, radii, shape)
      const shapes = scatter + covarianceSize
      for (let k = 0; k < covarianceSize; k++) tally[shapes + k] += weight * atomShape[k]
    }
  }

  // Merges each split part's own residue blobs, for each residue it leaves some shown atoms out of and keeps others, one
  // in each layer the atoms it keeps are drawn in, as the residues' own are merged: the centre their weighted mean, and
  // the covariance their scatter about it plus the weighted mean of their own covariances, each carried by its member
  // nearest its centre and growing out of the chain blob its residue's does. They're numbered after the residues' own
  // blobs, whose columns are copied to hold them, and painted from their atoms, and the residues' spans are made again
  // with them. A residue all of whose shown atoms a part leaves out has no blob in it, as its spans pass it by
  private mergeOwnResidues() {
    const residues = this.levels[1]
    this.ownResidues = []
    this.ownBlobs = []
    this.ownMembers = []
    if (!residues?.blobs || this.splits.length === 0) return
    const { structure, shown } = this
    const { rows } = shown
    const count = this.shown.count
    const { residue, positions } = structure.atoms
    const firstAtom = structure.residues.firstAtom
    const { groups } = residues.blobs.grouping
    const base = residues.blobs.grouping.count
    const chainCount = structure.chains.count
    // Each own blob's members, by their places among the shown atoms, and the residue blob it takes the place of
    const members: number[][] = []
    const replaced: number[] = []
    this.splits.forEach(({ left }, k) => {
      if (!left) return
      const own = new Map<number, number>()
      const ownRows: number[] = []
      let last = -1
      for (const atom of left) {
        const row = residue[atom]
        if (row === last) continue
        last = row
        const kept: number[] = []
        const end = lowerBound(rows.subarray(0, count), firstAtom[row + 1])
        for (let i = lowerBound(rows.subarray(0, count), firstAtom[row]); i < end; i++) {
          if (groups[i] !== noGroup && !leavesOut(left, rows[i])) kept.push(i)
        }
        if (kept.length === 0) continue
        ownRows.push(row)
        for (const i of kept) {
          let blob = own.get(groups[i])
          if (blob === undefined) {
            blob = base + members.length
            own.set(groups[i], blob)
            members.push([])
            replaced.push(groups[i])
          }
          members[blob - base].push(i)
        }
      }
      if (own.size === 0) return
      this.ownBlobs[k] = own
      this.ownResidues[chainCount + 1 + k] = { residues: Uint32Array.from(ownRows), blobs: Uint32Array.from([...own.values()].sort((a, b) => a - b)) }
    })
    if (members.length === 0) return
    const total = base + members.length
    const centers = new Float32Array(total * 3)
    centers.set(residues.blobs.centers.subarray(0, base * 3))
    const covariances = new Float32Array(total * covarianceSize)
    covariances.set(residues.blobs.covariances.subarray(0, base * covarianceSize))
    const paint = new Uint8ClampedArray(total * paintSize)
    paint.set(residues.paint.subarray(0, base * paintSize))
    const grownColumn = (column: Uint32Array | null) => {
      if (!column) return null
      const grown = new Uint32Array(total).fill(noGroup)
      grown.set(column.subarray(0, base))
      return grown
    }
    const parents = grownColumn(residues.parents)
    const carriers = grownColumn(residues.carriers)
    const { radii, shape } = this
    members.forEach((own, at) => {
      const blob = base + at
      let weight = 0
      const centre = [0, 0, 0]
      for (const i of own) {
        weight += this.weights[i]
        for (let k = 0; k < 3; k++) centre[k] += this.weights[i] * positions[rows[i] * 3 + k]
      }
      for (let k = 0; k < 3; k++) centers[blob * 3 + k] = centre[k] / weight
      const sums = new Float64Array(covarianceSize)
      let nearest = Infinity
      for (const i of own) {
        const atom = rows[i]
        writeAtomShape(atomShape, 0, structure, atom, radii, shape)
        const dx = positions[atom * 3] - centers[blob * 3]
        const dy = positions[atom * 3 + 1] - centers[blob * 3 + 1]
        const dz = positions[atom * 3 + 2] - centers[blob * 3 + 2]
        const w = this.weights[i]
        sums[0] += w * (dx * dx + atomShape[0])
        sums[1] += w * (dx * dy + atomShape[1])
        sums[2] += w * (dx * dz + atomShape[2])
        sums[3] += w * (dy * dy + atomShape[3])
        sums[4] += w * (dy * dz + atomShape[4])
        sums[5] += w * (dz * dz + atomShape[5])
        const distance = dx * dx + dy * dy + dz * dz
        if (carriers && distance < nearest) {
          nearest = distance
          carriers[blob] = i
        }
      }
      for (let k = 0; k < covarianceSize; k++) covariances[blob * covarianceSize + k] = sums[k] / weight
      if (parents && residues.parents) parents[blob] = residues.parents[replaced[at]]
    })
    residues.blobs.centers = centers
    residues.blobs.covariances = covariances
    residues.paint = paint
    residues.parents = parents
    residues.carriers = carriers
    this.ownMembers = members
    this.ownBase = base
    residues.spans = residueSpans(this.atoms, (i) => residue[rows[i]], this.residueFirst, this.residueBlobs, this.ownResidues)
    this.drawn = null
    this.paintOwnResidues()
  }

  // Paints each split part's own residue blobs from their atoms painted so far, weighted as the residues' own are
  private paintOwnResidues() {
    const residues = this.levels[1]
    if (!residues?.blobs || this.ownMembers.length === 0) return
    const base = this.ownBase
    const sums = new Float64Array(paintSize)
    this.ownMembers.forEach((own, at) => {
      sums.fill(0)
      let weight = 0
      for (const i of own) {
        if (i >= this.paintedTo) continue
        weight += this.weights[i]
        for (let k = 0; k < paintSize; k++) sums[k] += this.weights[i] * this.atomPaint[i * paintSize + k]
      }
      if (weight > 0) for (let k = 0; k < paintSize; k++) residues.paint[(base + at) * paintSize + k] = sums[k] / weight
    })
  }

  // Merges each split part's own chain blobs, one in each layer its shown atoms are drawn in, as the chains' own are
  // merged: the centre their weighted mean, and the covariance their scatter about it plus the weighted mean of their
  // own covariances, each carried by its part's residue blob nearest its centre. They're numbered after the chains'
  // own blobs, whose columns are copied to hold them, and painted from their atoms. Each is joined from the tallies of
  // the stretches of its atoms in one run, so that a run many parts hold is gone through once
  private mergeSplits() {
    const chains = this.levels[2]
    if (this.splits.length === 0 || !chains?.blobs) return
    const chainCount = this.structure.chains.count
    const base = chains.blobs.grouping.count
    const needed = (chainCount + this.splits.length) * drawnLayers
    if (this.chainBlobs.length < needed) {
      const grown = new Int32Array(needed).fill(-1)
      grown.set(this.chainBlobs)
      this.chainBlobs = grown
    }
    // Each stretch of the split parts' atoms tallied once, however many parts share it, and joined into each part's blobs
    const stretches = this.splitStretches()
    const stride = drawnLayers * mergeTallySize
    const tallies = new Float64Array(stretches.starts.length * stride)
    stretches.starts.forEach((start, d) => this.mergeTally(start, stretches.ends[d], stretches.chains[d], tallies, d * stride))
    const listed = stretches.part.length
    // Each split part's blob in each layer it has atoms in, numbered on from the chains' own
    const counts = new Float64Array(this.splits.length * drawnLayers)
    for (let n = 0; n < listed; n++) {
      const k = stretches.part[n]
      const at = stretches.stretch[n] * stride
      for (let layer = 0; layer < drawnLayers; layer++) counts[k * drawnLayers + layer] += tallies[at + layer * mergeTallySize]
    }
    let total = base
    this.splits.forEach((_, k) => {
      const part = chainCount + 1 + k
      for (let layer = 0; layer < drawnLayers; layer++) {
        this.chainBlobs[(part - 1) * drawnLayers + layer] = counts[k * drawnLayers + layer] > 0 ? total++ : -1
      }
    })
    // Each blob's weight and weighted mean place, joined from its stretches'
    const splitBlobs = this.chainBlobs.subarray(chainCount * drawnLayers, (chainCount + this.splits.length) * drawnLayers)
    const blobOf = (k: number, layer: number) => splitBlobs[k * drawnLayers + layer]
    const weights = new Float64Array(total)
    const centres = new Float64Array(total * 3)
    for (let n = 0; n < listed; n++) {
      const k = stretches.part[n]
      for (let layer = 0; layer < drawnLayers; layer++) {
        const at = stretches.stretch[n] * stride + layer * mergeTallySize
        const blob = blobOf(k, layer)
        if (blob < 0 || !(tallies[at + 1] > 0)) continue
        weights[blob] += tallies[at + 1]
        for (let c = 0; c < 3; c++) centres[blob * 3 + c] += tallies[at + 1] * tallies[at + 2 + c]
      }
    }
    for (let blob = base; blob < total; blob++) for (let c = 0; c < 3; c++) centres[blob * 3 + c] /= weights[blob]
    // And its members' scatter about that place, each stretch's own and its mean's about the blob's, with their own
    // covariances
    const sums = new Float64Array(total * covarianceSize)
    for (let n = 0; n < listed; n++) {
      const k = stretches.part[n]
      for (let layer = 0; layer < drawnLayers; layer++) {
        const at = stretches.stretch[n] * stride + layer * mergeTallySize
        const blob = blobOf(k, layer)
        const weight = tallies[at + 1]
        if (blob < 0 || !(weight > 0)) continue
        const dx = tallies[at + 2] - centres[blob * 3]
        const dy = tallies[at + 3] - centres[blob * 3 + 1]
        const dz = tallies[at + 4] - centres[blob * 3 + 2]
        const into = blob * covarianceSize
        const scatter = at + 5
        const shapes = scatter + covarianceSize
        sums[into] += tallies[scatter] + tallies[shapes] + weight * dx * dx
        sums[into + 1] += tallies[scatter + 1] + tallies[shapes + 1] + weight * dx * dy
        sums[into + 2] += tallies[scatter + 2] + tallies[shapes + 2] + weight * dx * dz
        sums[into + 3] += tallies[scatter + 3] + tallies[shapes + 3] + weight * dy * dy
        sums[into + 4] += tallies[scatter + 4] + tallies[shapes + 4] + weight * dy * dz
        sums[into + 5] += tallies[scatter + 5] + tallies[shapes + 5] + weight * dz * dz
      }
    }
    const centers = new Float32Array(total * 3)
    centers.set(chains.blobs.centers.subarray(0, base * 3))
    const covariances = new Float32Array(total * covarianceSize)
    covariances.set(chains.blobs.covariances.subarray(0, base * covarianceSize))
    for (let blob = base; blob < total; blob++) {
      for (let k = 0; k < 3; k++) centers[blob * 3 + k] = centres[blob * 3 + k]
      for (let k = 0; k < covarianceSize; k++) covariances[blob * covarianceSize + k] = sums[blob * covarianceSize + k] / weights[blob]
    }
    chains.blobs.centers = centers
    chains.blobs.covariances = covariances
    const paint = new Uint8ClampedArray(total * paintSize)
    paint.set(chains.paint.subarray(0, base * paintSize))
    chains.paint = paint
    // Each split blob's carrier, its part's residue blob nearest its centre, the earliest of those as near
    const residues = this.levels[1]
    if (chains.carriers && residues?.blobs && residues.parents) {
      const carriers = new Uint32Array(total).fill(noGroup)
      carriers.set(chains.carriers.subarray(0, base))
      const nearest = new Float64Array(total).fill(Infinity)
      const residueCentres = residues.blobs.centers
      const { spans } = residues
      this.splits.forEach((_, k) => {
        const part = chainCount + 1 + k
        for (let s = spans.first[part]; s < spans.first[part + 1]; s++) {
          for (let blob = spans.start[s]; blob < spans.end[s]; blob++) {
            const own = this.parentAt(1, part, blob)
            if (own === noGroup || own < base) continue
            const distance =
              (residueCentres[blob * 3] - centers[own * 3]) ** 2 +
              (residueCentres[blob * 3 + 1] - centers[own * 3 + 1]) ** 2 +
              (residueCentres[blob * 3 + 2] - centers[own * 3 + 2]) ** 2
            if (distance < nearest[own]) {
              nearest[own] = distance
              carriers[own] = blob
            }
          }
        }
      })
      chains.carriers = carriers
    }
    this.paintSplits()
  }

  // Paints each split part's blobs from its atoms painted so far, weighted as the chains' own are, each joined from the
  // tallies of the stretches of its atoms in one run
  private paintSplits() {
    const chains = this.levels[2]
    if (this.splits.length === 0 || !chains?.blobs) return
    const total = chains.paint.length / paintSize
    const sums = new Float64Array(total * paintSize)
    const weights = new Float64Array(total)
    const chainCount = this.structure.chains.count
    const stretches = this.splitStretches()
    const stride = drawnLayers * paintTallySize
    const tallies = new Float64Array(stretches.starts.length * stride)
    stretches.starts.forEach((start, d) => {
      const chain = stretches.chains[d]
      for (let i = start; i < Math.min(stretches.ends[d], this.paintedTo); i++) {
        const layer = this.chainLayerOf(i, chain)
        if (layer < 0) continue
        const at = d * stride + layer * paintTallySize
        tallies[at] += this.weights[i]
        for (let k = 0; k < paintSize; k++) tallies[at + 1 + k] += this.weights[i] * this.atomPaint[i * paintSize + k]
      }
    })
    for (let n = 0; n < stretches.part.length; n++) {
      const k = stretches.part[n]
      for (let layer = 0; layer < drawnLayers; layer++) {
        const at = stretches.stretch[n] * stride + layer * paintTallySize
        const blob = this.chainBlobs[(chainCount + k) * drawnLayers + layer]
        if (blob < 0 || blob >= total) continue
        weights[blob] += tallies[at]
        for (let c = 0; c < paintSize; c++) sums[blob * paintSize + c] += tallies[at + 1 + c]
      }
    }
    for (let blob = 0; blob < total; blob++) {
      if (weights[blob] > 0) for (let k = 0; k < paintSize; k++) chains.paint[blob * paintSize + k] = sums[blob * paintSize + k] / weights[blob]
    }
  }

  // Gives each chain blob of the pieces given the carrier among its residues' blobs nearest its centre, the earliest of
  // those as near, where both merged levels are built
  private carryChains(pieces: readonly number[]) {
    const residues = this.levels[1]
    const chains = this.levels[2]
    if (!residues?.blobs || !residues.parents || !chains?.blobs || !chains.carriers) return
    const { centers } = residues.blobs
    const chainCentres = chains.blobs.centers
    const { spans, parents } = residues
    const { carriers } = chains
    const nearest = [Infinity, Infinity]
    for (const piece of pieces) {
      const at = (piece - 1) * drawnLayers
      nearest[0] = nearest[1] = Infinity
      for (let s = spans.first[piece]; s < spans.first[piece + 1]; s++) {
        for (let blob = spans.start[s]; blob < spans.end[s]; blob++) {
          const chainBlob = parents[blob]
          const layer = chainBlob === this.chainBlobs[at] ? 0 : 1
          const distance =
            (centers[blob * 3] - chainCentres[chainBlob * 3]) ** 2 +
            (centers[blob * 3 + 1] - chainCentres[chainBlob * 3 + 1]) ** 2 +
            (centers[blob * 3 + 2] - chainCentres[chainBlob * 3 + 2]) ** 2
          if (distance < nearest[layer]) {
            nearest[layer] = distance
            carriers[chainBlob] = blob
          }
        }
      }
    }
  }

  // The levels as a piece's sphere reads them: the atoms, whether or not they're built, as the first, then each merged
  // level built, in order
  private drawnLevels(): DrawnLevel[] {
    this.drawn ??= this.makeDrawnLevels()
    return this.drawn
  }

  private makeDrawnLevels(): DrawnLevel[] {
    const { structure, shown, radii, shape } = this
    const { positions } = structure.atoms
    const atoms: DrawnLevel = {
      spans: this.atoms,
      centreOf: (i, centre) => {
        const at = shown.rows[i] * 3
        centre[0] = positions[at]
        centre[1] = positions[at + 1]
        centre[2] = positions[at + 2]
      },
      shapeOf: (i, out) => writeAtomShape(out, 0, structure, shown.rows[i], radii, shape),
    }
    const drawn = [atoms]
    for (const level of this.built) {
      const blobs = this.levels[levels.indexOf(level)]
      if (level === 'atoms' || !blobs?.blobs) continue
      drawn.push(keptLevel({ spans: blobs.spans, centers: blobs.blobs.centers, covariances: blobs.blobs.covariances }))
    }
    return drawn
  }

  // The exact reach's work from its start, the pieces in order of how far their spheres reach from the centre
  private startReach(center: [number, number, number]): ReachWork {
    const [cx, cy, cz] = center
    const { spheres } = this
    const bound = (piece: number) => {
      const at = piece * sphereSize
      return Math.hypot(spheres[at] - cx, spheres[at + 1] - cy, spheres[at + 2] - cz) + spheres[at + 3]
    }
    const order: number[] = []
    for (let piece = 1; piece < this.partsTotal(); piece++) if (spheres[piece * sphereSize + 3] >= 0) order.push(piece)
    order.sort((a, b) => bound(b) - bound(a))
    return { center, order, next: 0, reach: 0 }
  }

  // Room in the residues' columns for a count of residues and of residue blobs: each residue's first blob and how many
  // it has, and each blob's parent, where the chains are built, and the member carrying it, where the atoms are
  private roomForResidues(residues: LevelContent, rows: number, blobs: number, parents: boolean) {
    if (this.residueFirst.length < rows) {
      const length = Math.max(rows, this.residueFirst.length * 2)
      this.residueFirst = roomFor(this.residueFirst, length, (size) => new Uint32Array(size))
      this.residueBlobs = roomFor(this.residueBlobs, length, (size) => new Uint8Array(size))
    }
    const room = (column: Uint32Array | null) => {
      if (column && column.length >= blobs) return column
      const grown = new Uint32Array(Math.max(blobs, (column?.length ?? 0) * 2)).fill(noGroup)
      if (column) grown.set(column)
      return grown
    }
    if (parents) residues.parents = room(residues.parents)
    if (this.levels[0]) residues.carriers = room(residues.carriers)
  }

  // Room in the chains' columns for a count of chains and of chain blobs, with each blob's carrier among the residues'
  // blobs where those are built
  private roomForChains(chains: LevelContent, rows: number, blobs: number, carriers: boolean) {
    if (this.chainBlobs.length < rows * drawnLayers) {
      const grown = new Int32Array(Math.max(rows * drawnLayers, this.chainBlobs.length * 2)).fill(-1)
      grown.set(this.chainBlobs)
      this.chainBlobs = grown
    }
    const room = Math.max(blobs, rows)
    if (this.chainShapeWeight.length < room) {
      const length = Math.max(room, this.chainShapeWeight.length * 2)
      this.chainShape = roomFor(this.chainShape, length * covarianceSize, (size) => new Float64Array(size))
      this.chainShapeWeight = roomFor(this.chainShapeWeight, length, (size) => new Float64Array(size))
      this.chainPaint = roomFor(this.chainPaint, length * paintSize, (size) => new Float64Array(size))
      this.chainPaintWeight = roomFor(this.chainPaintWeight, length, (size) => new Float64Array(size))
    }
    if (carriers && (!chains.carriers || chains.carriers.length < room)) {
      const grown = new Uint32Array(Math.max(room, (chains.carriers?.length ?? 0) * 2)).fill(noGroup)
      if (chains.carriers) grown.set(chains.carriers)
      chains.carriers = grown
    }
  }

  private mismatch(level: string, merged: number, shown: number): null {
    console.warn(`PDBSplat: the loader merged ${merged} ${level} where ${shown} are shown`)
    return null
  }

  // A ray picks the atom whose ellipsoid it meets first, whichever level is drawn, so the label names the atom under
  // the pointer at every level, and an atom of the blob under it. It passes through an atom faded far out of focus, and
  // through whatever the cut has taken. The ray is tested in the structure's own space, where the atoms' ellipsoids
  // are, and the cut is as far along it there as in the scene. Only the pieces whose spheres it passes through are
  // tested, nearest first, each in its part's own frame, the ray taken there by the inverse of the piece's operator,
  // which a rotation and a shift leave distances along it as they were, and each atom's ellipsoid is worked out as it's
  // tested, from the atoms arrived so far. The hit is the atom and the piece it's in
  private pick(structureObject: Object3D): PickTest {
    const found: EllipsoidHit = { index: -1, distance: Infinity }
    const local = new Ray()
    const placed = new Ray()
    const point = new Float64Array(3)
    const turned = new Float64Array(3)
    const shapeOf = new Float32Array(covarianceSize)
    const inverse = new Float32Array(covarianceSize)
    // How far along the ray the cut lies, and the piece of the nearest hit, for the pick under way
    const along = { cut: 0, piece: 0 }
    const testPiece = (piece: number) => {
      const { atoms, shown, structure, radii, shape, atomPaint, placements } = this
      const { positions } = structure.atoms
      const part = this.partOf(piece)
      let ray = local
      if (placements && !this.inPlace(piece)) {
        const operator = this.operatorOf(piece)
        local.origin.toArray(point)
        placePoint(placements.inverses, operator, point, 0, point, 0)
        local.direction.toArray(turned)
        turnDirection(placements.inverses, operator, turned, 0, turned, 0)
        placed.origin.fromArray(point)
        placed.direction.fromArray(turned)
        ray = placed
      }
      for (let s = atoms.first[part]; s < atoms.first[part + 1]; s++) {
        for (let i = atoms.start[s]; i < atoms.end[s]; i++) {
          const atom = shown.rows[i]
          writeAtomShape(shapeOf, 0, structure, atom, radii, shape)
          invertCovariance(shapeOf, 0, inverse, 0)
          const distance = ellipsoidEntry(ray, positions, atom * 3, inverse, 0, along.cut)
          if (distance > found.distance || (distance === found.distance && i > found.index)) continue
          if (!isPickable(atomPaint, i)) continue
          found.index = i
          found.distance = distance
          along.piece = piece
        }
      }
    }
    return (raycaster, hit) => {
      if (this.shown.count === 0) return
      along.cut = cutAlong(raycaster.ray, raycaster.camera)
      pickByPieces(rayInto(raycaster.ray, structureObject, local), this.pieceSpheres, along.cut, this.walk, found, testPiece)
      if (found.index < 0 || found.distance >= hit.distance) return
      hit.atom = this.shown.rows[found.index]
      hit.distance = found.distance
      hit.piece = this.placements ? along.piece : 0
    }
  }
}
