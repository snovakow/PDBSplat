// The pieces an entry is drawn, culled and picked by: each of its chains is one, a group of runs, numbered by the
// chain's row plus one, so that 0 is no piece, and where its placements place some of a chain's runs apart from the
// rest, or leave some of its atoms out, each such set of runs and atoms is a part of its own, numbered after the
// chains. Each placed piece draws one of them.
// Each piece has a sphere that holds everything it draws at any level, a texel in the piece table that says whether
// it's drawn at each level and how far it has grown there out of the level coarser, and the stretches of each level's
// instances it owns, which its pool slots are filled from
import { DataArrayTexture, FloatType, NearestFilter, RGBAFormat, type Ray } from 'three'
import { operatorSize, placeCovariance, placePoint } from '../pdb/placements.ts'
import type { ShownAtoms, Structure } from '../pdb/structure.ts'
import { covarianceSize, ellipsoidExtent, noPiece, surfaceDeviations } from './ellipsoidGeometry.ts'
import type { EllipsoidHit } from './rayEllipsoids.ts'

// How many pieces an entry has: one for each chain, and the one that's no piece
export function pieceCount(structure: Structure) {
  return structure.chains.count + 1
}

// A level's instances, piece by piece: the stretches of the level's own list of instances that each piece owns
export interface PieceSpans {
  // Where each piece's stretches start among them, with the stretch count after the last piece
  first: Uint32Array
  // Each stretch's first instance, and the one after its last
  start: Uint32Array
  end: Uint32Array
  // How many instances each piece owns
  sizes: Uint32Array
}

// The spans of no pieces, which content has before anything has arrived
export const noPieces: PieceSpans = {
  first: new Uint32Array(1),
  start: new Uint32Array(0),
  end: new Uint32Array(0),
  sizes: new Uint32Array(0),
}

// Builds spans piece by piece, each new stretch joining the piece's last one where the two overlap or touch
class SpanBuilder {
  private readonly first: Uint32Array
  private readonly sizes: Uint32Array
  private readonly start: number[] = []
  private readonly end: number[] = []
  private piece = 0

  constructor(count: number) {
    this.first = new Uint32Array(count + 1)
    this.sizes = new Uint32Array(count)
  }

  // Opens the next piece, which takes the stretches added until the one after it opens
  open(piece: number) {
    while (this.piece < piece) this.first[++this.piece] = this.start.length
  }

  add(start: number, end: number) {
    if (end <= start) return
    const last = this.start.length - 1
    if (last >= this.first[this.piece] && start <= this.end[last]) {
      if (end > this.end[last]) {
        this.sizes[this.piece] += end - this.end[last]
        this.end[last] = end
      }
      return
    }
    this.start.push(start)
    this.end.push(end)
    this.sizes[this.piece] += end - start
  }

  finish(): PieceSpans {
    this.open(this.sizes.length)
    return { first: this.first, start: Uint32Array.from(this.start), end: Uint32Array.from(this.end), sizes: this.sizes }
  }
}

// The first place in a sorted list holding a value at or above a bound
export function lowerBound(sorted: Uint32Array, bound: number) {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (sorted[middle] < bound) low = middle + 1
    else high = middle
  }
  return low
}

// A set of a chain's runs that some piece holds apart from the rest of its chain, the runs in the chain's order, and
// the atoms of them it leaves out, by their rows in order, or null where it leaves none out
export interface SplitPart {
  chain: number
  runs: ArrayLike<number>
  left: Uint32Array | null
}

// Where each run's stretch of the shown list starts, with the end of the last after them. The shown list holds the atoms
// in the file's order, as a run's atoms are, so each run's shown atoms are one stretch of it
export function runStarts(structure: Pick<Structure, 'runs'>, rows: Uint32Array) {
  const { runs } = structure
  const starts = new Uint32Array(runs.count + 1)
  for (let run = 0; run <= runs.count; run++) starts[run] = lowerBound(rows, runs.firstAtom[run])
  return starts
}

// Calls a visitor with each stretch of the shown list a run holds, given where each run's starts: its whole stretch, or
// for a part that leaves some of its atoms out, by their rows in order, the stretches between them
export function eachRunStretch(
  rows: Uint32Array,
  starts: Uint32Array,
  firstAtom: Uint32Array,
  run: number,
  left: Uint32Array | null,
  visit: (start: number, end: number) => void,
) {
  let start = starts[run]
  const end = starts[run + 1]
  if (start >= end) return
  if (left) {
    for (let k = lowerBound(left, firstAtom[run]); k < left.length && left[k] < firstAtom[run + 1]; k++) {
      const at = lowerBound(rows, left[k])
      if (at >= end || rows[at] !== left[k]) continue
      if (at > start) visit(start, at)
      start = at + 1
    }
  }
  if (end > start) visit(start, end)
}

// The shown atoms, piece by piece: for each of a chain's runs, the stretch of the shown list that falls in it, and then
// for each split part, the stretches of its runs, broken where it leaves an atom out. A split part of a chain that
// holds no shown atom holds none, which spares a cell's thousands of membrane groups while its molecules arrive
export function atomSpans(structure: Structure, shown: ShownAtoms, splits: readonly SplitPart[] = []): PieceSpans {
  const { chains, runs } = structure
  const builder = new SpanBuilder(pieceCount(structure) + splits.length)
  const rows = shown.rows.subarray(0, shown.count)
  const starts = runStarts(structure, rows)
  const add = (start: number, end: number) => builder.add(start, end)
  const holds = new Uint8Array(chains.count)
  for (let chain = 0; chain < chains.count; chain++) {
    builder.open(chain + 1)
    for (let k = chains.firstRun[chain]; k < chains.firstRun[chain + 1]; k++) {
      const run = chains.runs[k]
      if (starts[run + 1] > starts[run]) holds[chain] = 1
      eachRunStretch(rows, starts, runs.firstAtom, run, null, add)
    }
  }
  splits.forEach((split, k) => {
    builder.open(chains.count + 1 + k)
    if (holds[split.chain] === 0) return
    for (let r = 0; r < split.runs.length; r++) eachRunStretch(rows, starts, runs.firstAtom, split.runs[r], split.left, add)
  })
  return builder.finish()
}

// The residues a part draws blobs of its own for, as it leaves some of their atoms out and keeps others, by their rows
// in order, and those blobs, in order
export interface OwnResidues {
  residues: Uint32Array
  blobs: Uint32Array
}

// A merged level's blobs, piece by piece, where a residue's blobs are numbered together and the residues' in their
// order: for each stretch of the shown atoms, the blobs from its first residue's first up to its last residue's last,
// given the residue each shown atom is in, and each residue's first blob and how many it has, by the residue's row. A
// part with residues of its own draws its own blobs for them in place of theirs, after the rest
export function residueSpans(
  atoms: PieceSpans,
  residueOf: (atom: number) => number,
  firstBlob: Uint32Array,
  blobCount: Uint8Array,
  own: readonly (OwnResidues | null | undefined)[] = [],
): PieceSpans {
  const builder = new SpanBuilder(atoms.sizes.length)
  for (let piece = 0; piece < atoms.sizes.length; piece++) {
    builder.open(piece)
    const owned = own[piece]
    for (let s = atoms.first[piece]; s < atoms.first[piece + 1]; s++) {
      const first = residueOf(atoms.start[s])
      const last = residueOf(atoms.end[s] - 1)
      let from = firstBlob[first]
      if (owned) {
        for (let k = lowerBound(owned.residues, first); k < owned.residues.length && owned.residues[k] <= last; k++) {
          const residue = owned.residues[k]
          builder.add(from, firstBlob[residue])
          from = firstBlob[residue] + blobCount[residue]
        }
      }
      builder.add(from, firstBlob[last] + blobCount[last])
    }
    if (owned) for (let k = 0; k < owned.blobs.length; k++) builder.add(owned.blobs[k], owned.blobs[k] + 1)
  }
  return builder.finish()
}

// A chain level's blobs, piece by piece: each chain's own, one in each layer it has members in, given each chain's blob
// in each layer by the chain's row times the layers plus the layer, or below 0 where it has none there
export function chainSpans(pieces: number, chainBlobs: Int32Array, layers: number): PieceSpans {
  const builder = new SpanBuilder(pieces)
  // A piece's blobs in order, each added after the last below it
  const owned: number[] = []
  for (let piece = noPiece + 1; piece < pieces; piece++) {
    builder.open(piece)
    owned.length = 0
    for (let layer = 0; layer < layers; layer++) {
      const blob = chainBlobs[(piece - 1) * layers + layer] ?? -1
      if (blob < 0) continue
      let at = owned.length
      while (at > 0 && owned[at - 1] > blob) at--
      owned.splice(at, 0, blob)
    }
    for (const blob of owned) builder.add(blob, blob + 1)
  }
  return builder.finish()
}

// What a level draws, for its piece's sphere: its spans, and its instances' centres and covariances
export interface DrawnInstances {
  spans: PieceSpans
  centers: Float32Array
  covariances: Float32Array
}

// A level as its piece's sphere reads it: its spans, and each instance's centre and covariance, which a level whose
// instances' shapes aren't kept works out as it's asked
export interface DrawnLevel {
  spans: PieceSpans
  centreOf: (instance: number, centre: Float64Array) => void
  shapeOf: (instance: number, shape: Float32Array) => void
}

// A level whose centres and covariances are kept, as its sphere reads it
export function keptLevel({ spans, centers, covariances }: DrawnInstances): DrawnLevel {
  return {
    spans,
    centreOf: (i, centre) => {
      centre[0] = centers[i * 3]
      centre[1] = centers[i * 3 + 1]
      centre[2] = centers[i * 3 + 2]
    },
    shapeOf: (i, shape) => {
      for (let k = 0; k < covarianceSize; k++) shape[k] = covariances[i * covarianceSize + k]
    },
  }
}

// An instance's covariance, as a sphere reads it
const instanceShape = new Float32Array(covarianceSize)

// An instance's centre in its piece's own frame, before a placed level places it
const ownCentre = new Float64Array(3)

// A level as a placed piece draws it, each instance's centre and covariance placed by the piece's operator
export function levelPlacedBy(level: DrawnLevel, operators: Float64Array, operator: number): DrawnLevel {
  return {
    spans: level.spans,
    centreOf: (i, centre) => {
      level.centreOf(i, ownCentre)
      placePoint(operators, operator, ownCentre, 0, centre, 0)
    },
    shapeOf: (i, shape) => {
      level.shapeOf(i, shape)
      placeCovariance(operators, operator, shape, 0, shape, 0)
    },
  }
}

// How far an instance of a level reaches from its centre
export function extentOf(level: DrawnLevel, instance: number) {
  level.shapeOf(instance, instanceShape)
  return ellipsoidExtent(instanceShape, 0)
}

// The floats of a sphere: its centre's x, y and z, and its radius
export const sphereSize = 4

// How much a sphere's radius is padded by, as a share of it and in ångströms, so that rounding never leaves a surface
// that touches the sphere just outside it, for the cull or the pick
const sphereSlack = 1e-6

// An instance's centre, as a sphere reads it
const centre = new Float64Array(3)

// Writes the sphere around a piece, in the structure's own space, into the spheres at its place or the place given:
// about the middle of the box around its first level's centres, out to the farthest any instance of any level given
// reaches from it, or a radius below 0 for a piece that draws nothing
export function pieceSphere(drawn: readonly DrawnLevel[], piece: number, spheres: Float64Array, at = piece * sphereSize) {
  const { spans } = drawn[0]
  if (spans.sizes[piece] === 0) {
    spheres[at + 3] = -1
    return
  }
  let lowX = Infinity
  let lowY = Infinity
  let lowZ = Infinity
  let highX = -Infinity
  let highY = -Infinity
  let highZ = -Infinity
  for (let s = spans.first[piece]; s < spans.first[piece + 1]; s++) {
    for (let i = spans.start[s]; i < spans.end[s]; i++) {
      drawn[0].centreOf(i, centre)
      lowX = Math.min(lowX, centre[0])
      lowY = Math.min(lowY, centre[1])
      lowZ = Math.min(lowZ, centre[2])
      highX = Math.max(highX, centre[0])
      highY = Math.max(highY, centre[1])
      highZ = Math.max(highZ, centre[2])
    }
  }
  spheres[at] = (lowX + highX) / 2
  spheres[at + 1] = (lowY + highY) / 2
  spheres[at + 2] = (lowZ + highZ) / 2
  let radius = 0
  for (const level of drawn) {
    const owned = level.spans
    for (let s = owned.first[piece]; s < owned.first[piece + 1]; s++) {
      for (let i = owned.start[s]; i < owned.end[s]; i++) {
        level.centreOf(i, centre)
        const x = centre[0] - spheres[at]
        const y = centre[1] - spheres[at + 1]
        const z = centre[2] - spheres[at + 2]
        radius = Math.max(radius, Math.hypot(x, y, z) + extentOf(level, i))
      }
    }
  }
  spheres[at + 3] = radius * (1 + sphereSlack) + sphereSlack
}

// How much the bounds on an instance's reach are widened by, as a share of them and in ångströms, so that rounding never
// leaves out an instance that reaches farthest
const boundSlack = 1e-5

// A level as a placed sphere reads it: its spans, its instances' centres as x, y, z triples, the least and the most
// each reaches from its centre whatever turns it, both by its place, and its instances' shapes, which are worked out
// only where they're needed
export interface PlacedLevel {
  spans: PieceSpans
  centres: Float64Array
  reaches: Float64Array
  shapeOf: (instance: number, shape: Float32Array) => void
}

// The level given as a placed sphere reads it. The largest of a covariance's rows' sums of magnitudes, which an
// ellipsoid's reach is taken at, is no smaller than its largest diagonal term, itself no smaller than a third of its
// trace, and no larger than the root of three times its largest eigenvalue, itself no larger than the trace, and no turn
// changes a trace
export function placedLevel(level: DrawnLevel): PlacedLevel {
  const steps = placedLevelSteps(level)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

// How many instances a placed level is made of between the points its making may stop at
const instancesAStep = 1 << 14

// The placed level made a step at a time, so that a build that makes one can go on between frames
export function* placedLevelSteps(level: DrawnLevel): Generator<void, PlacedLevel> {
  const { spans, centreOf, shapeOf } = level
  const count = spans.end.reduce((most, end) => Math.max(most, end), 0)
  const centres = new Float64Array(count * 3)
  const reaches = new Float64Array(count * 2)
  for (let i = 0; i < count; i++) {
    centreOf(i, centre)
    centres.set(centre, i * 3)
    shapeOf(i, instanceShape)
    const trace = Math.max(instanceShape[0] + instanceShape[3] + instanceShape[5], 0)
    reaches[i * 2] = surfaceDeviations * Math.sqrt(trace / 3) * (1 - boundSlack)
    reaches[i * 2 + 1] = surfaceDeviations * Math.sqrt(Math.sqrt(3) * trace) * (1 + boundSlack) + boundSlack
    if ((i + 1) % instancesAStep === 0) yield
  }
  return { spans, centres, reaches, shapeOf }
}

// Each instance's centre as a placed sphere places it, and its distance from the sphere's centre, in the order the
// sphere reads them, kept from one sphere to the next
let placedCentres = new Float64Array(0)
let distances = new Float64Array(0)

// Writes the sphere around a part's instances as an operator places them, as pieceSphere writes it around those
// instances standing there, into the spheres at the place given. Each centre is placed once, as placePoint places it,
// and placing a shape is most of the rest of the work, so the instances are first taken at the least they reach, which
// gives the radius at its least, and only those that may reach past that at their most have their shapes placed
export function placedSphere(
  drawn: readonly PlacedLevel[],
  part: number,
  operators: Float64Array,
  operator: number,
  spheres: Float64Array,
  at: number,
) {
  if (drawn[0].spans.sizes[part] === 0) {
    spheres[at + 3] = -1
    return
  }
  let count = 0
  for (const level of drawn) count += level.spans.sizes[part] ?? 0
  if (distances.length < count) {
    distances = new Float64Array(Math.max(count, distances.length * 2))
    placedCentres = new Float64Array(distances.length * 3)
  }
  const placed = placedCentres
  const reached = distances
  const o = operator * operatorSize
  const r0 = operators[o]
  const r1 = operators[o + 1]
  const r2 = operators[o + 2]
  const r3 = operators[o + 3]
  const r4 = operators[o + 4]
  const r5 = operators[o + 5]
  const r6 = operators[o + 6]
  const r7 = operators[o + 7]
  const r8 = operators[o + 8]
  const t0 = operators[o + 9]
  const t1 = operators[o + 10]
  const t2 = operators[o + 11]
  let lowX = Infinity
  let lowY = Infinity
  let lowZ = Infinity
  let highX = -Infinity
  let highY = -Infinity
  let highZ = -Infinity
  let k = 0
  for (let index = 0; index < drawn.length; index++) {
    const { spans, centres } = drawn[index]
    for (let s = spans.first[part]; s < spans.first[part + 1]; s++) {
      for (let i = spans.start[s]; i < spans.end[s]; i++) {
        const cx = centres[i * 3]
        const cy = centres[i * 3 + 1]
        const cz = centres[i * 3 + 2]
        const px = r0 * cx + r1 * cy + r2 * cz + t0
        const py = r3 * cx + r4 * cy + r5 * cz + t1
        const pz = r6 * cx + r7 * cy + r8 * cz + t2
        placed[k * 3] = px
        placed[k * 3 + 1] = py
        placed[k * 3 + 2] = pz
        k++
        if (index > 0) continue
        lowX = Math.min(lowX, px)
        lowY = Math.min(lowY, py)
        lowZ = Math.min(lowZ, pz)
        highX = Math.max(highX, px)
        highY = Math.max(highY, py)
        highZ = Math.max(highZ, pz)
      }
    }
  }
  const x = (lowX + highX) / 2
  const y = (lowY + highY) / 2
  const z = (lowZ + highZ) / 2
  let least = 0
  k = 0
  for (const { spans, reaches } of drawn) {
    for (let s = spans.first[part]; s < spans.first[part + 1]; s++) {
      for (let i = spans.start[s]; i < spans.end[s]; i++) {
        const dx = placed[k * 3] - x
        const dy = placed[k * 3 + 1] - y
        const dz = placed[k * 3 + 2] - z
        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
        reached[k++] = distance
        least = Math.max(least, distance + reaches[i * 2])
      }
    }
  }
  let radius = 0
  k = 0
  for (const { spans, reaches, shapeOf } of drawn) {
    for (let s = spans.first[part]; s < spans.first[part + 1]; s++) {
      for (let i = spans.start[s]; i < spans.end[s]; i++) {
        const near = reached[k] + reaches[i * 2 + 1] < least
        k++
        if (near) continue
        shapeOf(i, instanceShape)
        placeCovariance(operators, operator, instanceShape, 0, instanceShape, 0)
        const reach = Math.hypot(placed[k * 3 - 3] - x, placed[k * 3 - 2] - y, placed[k * 3 - 1] - z)
        radius = Math.max(radius, reach + ellipsoidExtent(instanceShape, 0))
      }
    }
  }
  spheres[at] = x
  spheres[at + 1] = y
  spheres[at + 2] = z
  spheres[at + 3] = radius * (1 + sphereSlack) + sphereSlack
}

// The spheres around every piece, each as pieceSphere writes it, from levels whose centres and covariances are kept
export function pieceSpheres(drawn: readonly DrawnInstances[]): Float64Array {
  const count = drawn[0].spans.sizes.length
  const spheres = new Float64Array(count * sphereSize)
  const levels = drawn.map(keptLevel)
  for (let piece = 0; piece < count; piece++) pieceSphere(levels, piece, spheres)
  return spheres
}

// How far from a point anything a piece draws reaches, at most: the farthest any piece's sphere does
export function spheresReach(spheres: Float64Array, count: number, x: number, y: number, z: number) {
  let reach = 0
  for (let piece = noPiece + 1; piece < count; piece++) {
    const at = piece * sphereSize
    if (spheres[at + 3] < 0) continue
    reach = Math.max(reach, Math.hypot(spheres[at] - x, spheres[at + 1] - y, spheres[at + 2] - z) + spheres[at + 3])
  }
  return reach
}

// How far past the view's edges a piece is still taken as in view, as a share of the view's half-width and
// half-height, so that a piece the view turns towards is filled before it reaches the edge. It also covers the pixel
// or so the vertex stage widens every ellipsoid by, which is a far smaller angle
export const viewMargin = 0.2

// The floats of the view's four side planes: each plane's normal, of unit length and pointing into the view, and its
// offset, so that a point lies inside where the normal's dot with it plus the offset isn't below 0
export const planesSize = 16

// Writes the planes of the view's left, right, bottom and top sides, each widened by a margin, in the space a matrix
// takes into clip space, given as three's column-major elements. A point is in view where its clip x and y lie
// within ±w, and within ±(1 + margin)w inside the widened sides. The near and far planes are left out: a piece the
// near plane cuts may still be partly drawn, and the sides alone already leave out what's behind the camera
export function sidePlanes(clip: ArrayLike<number>, margin: number, target: Float64Array) {
  const row = (i: number, k: number) => clip[k * 4 + i]
  const widen = 1 + margin
  for (let side = 0; side < 4; side++) {
    // x then y, each with its low side first, whose sign takes the axis's own row
    const axis = side >> 1
    const sign = side & 1 ? -1 : 1
    let length = 0
    for (let k = 0; k < 4; k++) {
      const value = widen * row(3, k) + sign * row(axis, k)
      target[side * 4 + k] = value
      if (k < 3) length += value * value
    }
    length = Math.sqrt(length)
    for (let k = 0; k < 4; k++) target[side * 4 + k] /= length
  }
}

// Whether a sphere lies at all within the side planes
export function sphereInView(planes: Float64Array, x: number, y: number, z: number, radius: number) {
  for (let side = 0; side < 4; side++) {
    const at = side * 4
    if (planes[at] * x + planes[at + 1] * y + planes[at + 2] * z + planes[at + 3] < -radius) return false
  }
  return true
}

// Whether a sphere lies wholly within the side planes, where both its share on screen and its share of the view's cost
// are all of it, so that a frame over many pieces works out neither for most of them
export function sphereWithin(planes: Float64Array, x: number, y: number, z: number, radius: number) {
  for (let side = 0; side < 4; side++) {
    const at = side * 4
    if (planes[at] * x + planes[at + 1] * y + planes[at + 2] * z + planes[at + 3] < radius) return false
  }
  return true
}

// How many pieces a group of them holds, about, where an entry has many
const groupSize = 64

// The pieces gathered into groups by the cell of a grid their spheres' centres lie in, each group with a sphere that
// holds its members' spheres, so that a frame over many pieces can test a group against the view before any of its
// members. A group's members are pieces in their own order, those of group g from starts[g] to starts[g + 1] in
// members, its sphere is four floats as a piece's is, and each piece's group is given by its index. A piece that draws
// nothing is in no group, which it's given as the count of groups
export interface PieceGroups {
  members: Uint32Array
  starts: Uint32Array
  spheres: Float64Array
  of: Uint32Array
}

// How much a group's sphere is padded by beyond its members' spheres, as a share of it and in ångströms, so that a
// group wholly within a plane or wholly outside it has every member so after rounding too
const groupSlack = 1e-6

// Groups the pieces below a count by their spheres, on a grid whose cells are the narrowest that make no more cells
// than there are groups' worth of pieces, each group's sphere about the middle of the box around its members' spheres
export function pieceGroups(spheres: Float64Array, total: number): PieceGroups {
  let count = 0
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let piece = 1; piece < total; piece++) {
    const at = piece * sphereSize
    if (spheres[at + 3] < 0) continue
    count++
    minX = Math.min(minX, spheres[at])
    minY = Math.min(minY, spheres[at + 1])
    minZ = Math.min(minZ, spheres[at + 2])
    maxX = Math.max(maxX, spheres[at])
    maxY = Math.max(maxY, spheres[at + 1])
    maxZ = Math.max(maxZ, spheres[at + 2])
  }
  if (count === 0) return { members: new Uint32Array(0), starts: new Uint32Array(1), spheres: new Float64Array(0), of: new Uint32Array(total) }
  const spanX = maxX - minX
  const spanY = maxY - minY
  const spanZ = maxZ - minZ
  const cellsFor = (size: number) => (Math.floor(spanX / size) + 1) * (Math.floor(spanY / size) + 1) * (Math.floor(spanZ / size) + 1)
  const wanted = Math.ceil(count / groupSize)
  // A cell wider than the box makes one, and the narrowest that makes few enough lies between it and nothing
  let wide = 2 * Math.max(spanX, spanY, spanZ, Number.MIN_VALUE)
  let narrow = 0
  for (let step = 0; step < 60; step++) {
    const middle = (wide + narrow) / 2
    if (cellsFor(middle) <= wanted) wide = middle
    else narrow = middle
  }
  const size = wide
  const nx = Math.floor(spanX / size) + 1
  const ny = Math.floor(spanY / size) + 1
  const cellOf = (at: number) =>
    (Math.floor((spheres[at + 2] - minZ) / size) * ny + Math.floor((spheres[at + 1] - minY) / size)) * nx +
    Math.floor((spheres[at] - minX) / size)
  // Each cell's pieces, in their own order, by counting
  const cells = cellsFor(size)
  const cellStarts = new Uint32Array(cells + 1)
  for (let piece = 1; piece < total; piece++) if (spheres[piece * sphereSize + 3] >= 0) cellStarts[cellOf(piece * sphereSize) + 1]++
  let groups = 0
  for (let cell = 0; cell < cells; cell++) {
    if (cellStarts[cell + 1] > 0) groups++
    cellStarts[cell + 1] += cellStarts[cell]
  }
  const members = new Uint32Array(count)
  const filled = cellStarts.slice(0, cells)
  for (let piece = 1; piece < total; piece++) {
    if (spheres[piece * sphereSize + 3] >= 0) members[filled[cellOf(piece * sphereSize)]++] = piece
  }
  // The cells that hold any piece are the groups
  const starts = new Uint32Array(groups + 1)
  const groupSpheres = new Float64Array(groups * sphereSize)
  const of = new Uint32Array(total).fill(groups)
  let group = 0
  for (let cell = 0; cell < cells; cell++) {
    const first = cellStarts[cell]
    const end = cellStarts[cell + 1]
    if (end === first) continue
    starts[group] = first
    let lowX = Infinity
    let lowY = Infinity
    let lowZ = Infinity
    let highX = -Infinity
    let highY = -Infinity
    let highZ = -Infinity
    for (let m = first; m < end; m++) {
      const at = members[m] * sphereSize
      const radius = spheres[at + 3]
      lowX = Math.min(lowX, spheres[at] - radius)
      lowY = Math.min(lowY, spheres[at + 1] - radius)
      lowZ = Math.min(lowZ, spheres[at + 2] - radius)
      highX = Math.max(highX, spheres[at] + radius)
      highY = Math.max(highY, spheres[at + 1] + radius)
      highZ = Math.max(highZ, spheres[at + 2] + radius)
    }
    const x = (lowX + highX) / 2
    const y = (lowY + highY) / 2
    const z = (lowZ + highZ) / 2
    let reach = 0
    for (let m = first; m < end; m++) {
      of[members[m]] = group
      const at = members[m] * sphereSize
      reach = Math.max(reach, Math.hypot(spheres[at] - x, spheres[at + 1] - y, spheres[at + 2] - z) + spheres[at + 3])
    }
    groupSpheres.set([x, y, z, reach * (1 + groupSlack) + groupSlack], group * sphereSize)
    group++
  }
  starts[groups] = count
  return { members, starts, spheres: groupSpheres, of }
}

// How much of a sphere lies within the view, given the view's side planes: on each side the share of its width that
// lies inside, the four multiplied. It's 1 for a sphere wholly in view and 0 for one wholly outside any side, and moves
// continuously between, as the pixels a piece's splats cover on screen do
export function visibleShare(view: Float64Array, x: number, y: number, z: number, radius: number) {
  if (!(radius > 0)) return sphereInView(view, x, y, z, 0) ? 1 : 0
  let share = 1
  for (let side = 0; side < 4; side++) {
    const at = side * 4
    const inside = (view[at] * x + view[at + 1] * y + view[at + 2] * z + view[at + 3] + radius) / (2 * radius)
    if (inside <= 0) return 0
    if (inside < 1) share *= inside
  }
  return share
}

// How much of a sphere's cost the view takes, given the view's side planes and the same widened by the margin: all of
// it once the sphere reaches into the view, none once it lies wholly outside the margin, and between, on each side, by
// how far it reaches into the margin from its outer edge towards the view's, the least of the sides. It moves
// continuously as the sphere does, so that a piece crossing the margin adds its cost a little at a time
export function viewShare(view: Float64Array, widened: Float64Array, x: number, y: number, z: number, radius: number) {
  let share = 1
  for (let side = 0; side < 4; side++) {
    const at = side * 4
    const inner = view[at] * x + view[at + 1] * y + view[at + 2] * z + view[at + 3] + radius
    if (inner >= 0) continue
    const outer = widened[at] * x + widened[at + 1] * y + widened[at + 2] * z + widened[at + 3] + radius
    if (outer <= 0) return 0
    share = Math.min(share, outer / (outer - inner))
  }
  return share
}

// The piece table the vertex stage reads: a texel per piece, a channel per level, whose value below 0 hides the
// piece's instances at that level, and whose value from 0 to 1 draws them, grown that far out of their parents, from
// nothing beyond their parents' own picture at 0 to wholly themselves at 1. A piece is drawn at one level at a time:
// its chain's blobs at detail 0, its residues grown as far as its detail between 0 and 1, and its atoms as far as its
// detail past 1. It's a stack of square layers, so that a change sends again only the layers it touched
export const tableSide = 64
export const texelsPerLayer = tableSide * tableSide
export const hiddenTexel = -1
export const grownTexel = 1
// The channels of a texel, of which the levels take the first three and the last stays hidden
const texelSize = 4

export class PieceTable {
  readonly texture: DataArrayTexture
  readonly values: Float32Array
  // How many pieces it has a texel for
  readonly capacity: number
  // Whether the texture has been sent whole once, before which a change of some layers alone would send only those
  // and leave the rest unset on the GPU
  private sent = false
  private changed = false

  // A table for a count of pieces, all hidden, or holding the values of a smaller one it takes the place of
  constructor(count: number, from?: PieceTable) {
    const layers = Math.max(1, Math.ceil(count / texelsPerLayer))
    this.capacity = layers * texelsPerLayer
    this.values = new Float32Array(layers * texelsPerLayer * texelSize).fill(hiddenTexel)
    if (from) this.values.set(from.values)
    // The values are read by texel, so they take no filtering and no mipmaps
    const texture = new DataArrayTexture(this.values, tableSide, tableSide, layers)
    texture.format = RGBAFormat
    texture.type = FloatType
    texture.minFilter = NearestFilter
    texture.magFilter = NearestFilter
    texture.generateMipmaps = false
    texture.onUpdate = () => {
      this.sent = true
    }
    texture.needsUpdate = true
    this.texture = texture
  }

  // Sets a piece's value at a level, and marks its layer to be sent where that changes it
  set(piece: number, level: number, value: number) {
    const at = piece * texelSize + level
    if (this.values[at] === value) return
    this.values[at] = value
    this.changed = true
    if (this.sent) this.texture.addLayerUpdate(Math.floor(piece / texelsPerLayer))
  }

  // Has the GPU's copy take the changes since the last time
  send() {
    if (!this.changed) return
    this.changed = false
    this.texture.needsUpdate = true
  }

  dispose() {
    this.texture.dispose()
  }
}

// The pieces a ray passes through, by their spheres: each one's piece and how far along the ray it's entered, nearest
// first, kept in arrays made once for an entry's pieces
export class PieceWalk {
  readonly pieces: Uint32Array
  readonly entries: Float64Array
  count = 0

  constructor(count: number) {
    this.pieces = new Uint32Array(count)
    this.entries = new Float64Array(count)
  }
}

// Writes into hit the instance a ray meets first among the pieces, testing only the pieces whose spheres it passes
// through beyond the cut, nearest entry first, and stopping once the next one's entry lies beyond the best hit. Each
// piece's test writes its own nearer hit, and takes the lower index where two lie at the same distance, as a walk of
// every instance in order does, so the hit is the one that walk finds. The ray's direction has unit length
export function pickByPieces(
  ray: Ray,
  spheres: Float64Array,
  cut: number,
  walk: PieceWalk,
  hit: EllipsoidHit,
  test: (piece: number) => void,
) {
  const { origin, direction } = ray
  hit.index = -1
  hit.distance = Infinity
  walk.count = 0
  for (let piece = noPiece + 1; piece < walk.pieces.length; piece++) {
    const at = piece * sphereSize
    const radius = spheres[at + 3]
    if (radius < 0) continue
    const x = origin.x - spheres[at]
    const y = origin.y - spheres[at + 1]
    const z = origin.z - spheres[at + 2]
    const along = -(x * direction.x + y * direction.y + z * direction.z)
    const missSquared = x * x + y * y + z * z - along * along
    if (missSquared > radius * radius) continue
    const half = Math.sqrt(radius * radius - missSquared)
    if (along + half < cut) continue
    // Kept sorted by entry as it's built: the pieces a ray meets are few
    const entry = Math.max(along - half, cut)
    let k = walk.count++
    while (k > 0 && walk.entries[k - 1] > entry) {
      walk.entries[k] = walk.entries[k - 1]
      walk.pieces[k] = walk.pieces[k - 1]
      k--
    }
    walk.entries[k] = entry
    walk.pieces[k] = piece
  }
  for (let k = 0; k < walk.count; k++) {
    if (walk.entries[k] > hit.distance) break
    test(walk.pieces[k])
  }
}
