// An entry's bounds, which the view centres the structure on, turns and frames: the centroid of the atoms Models and
// Alternates show at their defaults, waters included, so that showing more models or conformations moves neither the
// structure nor the camera, the radius around it that holds every one's van der Waals sphere, and how they spread about
// the centroid, which the structure's pose follows: a long one stands upright, and each turns its broadest side to the
// camera. While an entry arrives they're kept as its atoms come: the centroid and the spread exactly for the atoms so
// far, and a radius that holds every one of them, exact unless a batch's share of measuring runs out
import { vdwRadii } from './elements.ts'
import { chainOf, firstConformationFlag, modelOf, type AtomPlaces, type Structure } from './structure.ts'

// How atoms spread about their centroid: the means of the products of their offsets from it, in the order xx, xy, xz,
// yy, yz, zz
export type Spread = [number, number, number, number, number, number]

export interface StructureBounds {
  // The centroid's x, y and z
  center: [number, number, number]
  radius: number
  spread: Spread
}

// The bounds of no atoms, which an entry has before any have arrived
export const noBounds: StructureBounds = { center: [0, 0, 0], radius: 0, spread: [0, 0, 0, 0, 0, 0] }

// The angle about the y axis, from the z axis towards x, of the level direction a structure spreads least along,
// which is the way to look at it to see its broadest side: from the sums over its atoms of the squares and the
// product of their x and z about the centre. Of the two ways along that direction it's the one within a quarter turn
// of the z axis, and the z axis itself for a structure spread evenly, so that a round structure opens as the file
// gives it
export function broadsideAngle(xx: number, xz: number, zz: number) {
  // The direction of greatest spread makes half this angle with the x axis, towards z, and the camera stands a
  // quarter turn from it
  return -Math.atan2(2 * xz, xx - zz) / 2
}

// How many times farther a structure must spread along its longest axis than along the next, as standard deviations,
// to stand upright. Among the examples the jumbo phage spreads 2.89 times as far along its length as across it,
// B-DNA's dozen base pairs 2.26, the sperm axoneme 2.14, insulin 1.66 and the HIV capsid's cone 1.58, and these stand,
// while ubiquitin spreads 1.34 times, the antibody, on which the looks were chosen, 1.31, and the rest at most 1.24,
// and these aren't stood up
export const uprightRatio = 1.5

// A structure's pose: the turn, about its centroid, it's drawn at, as a unit quaternion's x, y, z and w; how many times
// farther it spreads along its longest axis than along the next, as standard deviations; and whether that stood it
// upright
export interface Pose {
  rotation: [number, number, number, number]
  ratio: number
  upright: boolean
}

// The pose a structure is drawn at, from its spread. Where it's long enough beside its breadth, by the upright ratio,
// it's first turned to stand its longest axis on the y axis, by the smaller of the two turns that do, which keeps the
// end that lies higher at the top, so that a turn about the vertical turns it about its own length. Upright or not, it's
// then turned about the vertical so that its broadest side faces down the z axis, which the camera opens on. A ball and
// a disc aren't stood up, a long structure that already stands on the y axis isn't turned off it, and one spread
// evenly across the level keeps the file's own way round
export function poseOf(spread: Spread): Pose {
  const { values, vectors } = principalAxes(spread)
  const ratio = values[1] > 0 ? Math.sqrt(values[0] / values[1]) : values[0] > 0 ? Infinity : 1
  const upright = ratio >= uprightRatio
  // The turn that takes the longest axis onto the vertical: about the axis across both, by the angle between them,
  // which the half-way quaternion gives without a sine or a cosine. With the axis taken from its lower end to its
  // higher, that quaternion's w is at least 1 before it's made unit length
  let up: Quaternion = [0, 0, 0, 1]
  if (upright) {
    const axis = vectors[0]
    const sign = axis[1] < 0 ? -1 : 1
    const [x, y, z] = [axis[0] * sign, axis[1] * sign, axis[2] * sign]
    up = unit([-z, 0, x, 1 + y])
  }
  // The broadest side of the structure stood up, faced to the camera by a turn about the vertical
  const [xx, , xz, , , zz] = turnSpread(spread, up)
  const half = -broadsideAngle(xx, xz, zz) / 2
  const level: Quaternion = [0, Math.sin(half), 0, Math.cos(half)]
  return { rotation: multiply(level, up), ratio, upright }
}

type Quaternion = [number, number, number, number]

function unit([x, y, z, w]: Quaternion): Quaternion {
  const length = Math.hypot(x, y, z, w)
  return [x / length, y / length, z / length, w / length]
}

// The turn by b and then by a
function multiply(a: Quaternion, b: Quaternion): Quaternion {
  const [ax, ay, az, aw] = a
  const [bx, by, bz, bw] = b
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]
}

// The rotation matrix of a unit quaternion, row by row
function matrixOf([x, y, z, w]: Quaternion) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ]
}

// The spread as a symmetric matrix, row by row
function spreadMatrix([xx, xy, xz, yy, yz, zz]: Spread) {
  return [
    [xx, xy, xz],
    [xy, yy, yz],
    [xz, yz, zz],
  ]
}

// The spread of a structure turned by a rotation: R S Rᵀ
export function turnSpread(spread: Spread, rotation: Quaternion): Spread {
  const r = matrixOf(rotation)
  const s = spreadMatrix(spread)
  const at = (i: number, j: number) => {
    let sum = 0
    for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) sum += r[i][k] * s[k][l] * r[j][l]
    return sum
  }
  return [at(0, 0), at(0, 1), at(0, 2), at(1, 1), at(1, 2), at(2, 2)]
}

// The spread's principal axes, longest first: the variances along them and their unit directions, by Jacobi's
// rotations, each of which zeroes one product across two axes until none is left above rounding
export function principalAxes(spread: Spread) {
  const a = spreadMatrix(spread)
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]
  const scale = Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2])
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2])
    if (!(off > scale * 1e-15)) break
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ]) {
      if (a[p][q] === 0) continue
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q])
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
      const c = 1 / Math.sqrt(t * t + 1)
      const s = t * c
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p]
        const akq = a[k][q]
        a[k][p] = c * akp - s * akq
        a[k][q] = s * akp + c * akq
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k]
        const aqk = a[q][k]
        a[p][k] = c * apk - s * aqk
        a[q][k] = s * apk + c * aqk
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p]
        const vkq = v[k][q]
        v[k][p] = c * vkp - s * vkq
        v[k][q] = s * vkp + c * vkq
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[j][j] - a[i][i])
  return {
    values: order.map((i) => a[i][i]),
    vectors: order.map((i) => [v[0][i], v[1][i], v[2][i]]),
  }
}

// The bounds of the structure's atoms at the given rows, worked out exactly
export function measureBounds(structure: AtomPlaces, rows: ArrayLike<number>): StructureBounds {
  const { positions, element } = structure.atoms
  const radii = vdwRadii(structure.elements)
  let x = 0
  let y = 0
  let z = 0
  for (let i = 0; i < rows.length; i++) {
    const atom = rows[i]
    x += positions[atom * 3]
    y += positions[atom * 3 + 1]
    z += positions[atom * 3 + 2]
  }
  // The centroid is the sums times the count's reciprocal, as the running sums give it
  const share = rows.length > 0 ? 1 / rows.length : 1
  const center: StructureBounds['center'] = [x * share, y * share, z * share]

  let radius = 0
  const sums = [0, 0, 0, 0, 0, 0]
  for (let i = 0; i < rows.length; i++) {
    const atom = rows[i]
    const dx = positions[atom * 3] - center[0]
    const dy = positions[atom * 3 + 1] - center[1]
    const dz = positions[atom * 3 + 2] - center[2]
    radius = Math.max(radius, Math.hypot(dx, dy, dz) + radii[element[atom]])
    sums[0] += dx * dx
    sums[1] += dx * dy
    sums[2] += dx * dz
    sums[3] += dy * dy
    sums[4] += dy * dz
    sums[5] += dz * dz
  }
  const spread: Spread = [sums[0] * share, sums[1] * share, sums[2] * share, sums[3] * share, sums[4] * share, sums[5] * share]
  return { center, radius, spread }
}

// The floats each chain keeps as its atoms come: a sphere around their van der Waals spheres, its centre's x, y and z
// and its radius, below 0 while the chain has no default atoms; the farthest any of them reached from the centre it
// was last measured from, and that centre's x, y and z; and whether atoms have come since
const chainFloats = 9
const measuredFrom = 4
const changedSince = 8

// The bounds of a structure's default atoms kept as they arrive, a stretch of rows at a time in the file's order. The
// centroid is the sums of their places so far times their count's reciprocal, as the exact bounds take it for the same
// atoms, and the radius is the farthest any atom's sphere reaches from it, as the exact bounds find it, worked out a
// chain at a time and only for the chains that could hold that atom. Each chain keeps a sphere holding its atoms',
// grown just enough to take each atom that falls outside it, and the farthest it reached when last measured: from a
// centroid since moved it can reach no farther than that and the move, nor than its sphere does. The chains that gained
// atoms are measured again, then the rest from the farthest any could reach down, until no chain left could reach past
// the farthest found, or the batch's share of measuring is spent, when the farthest any chain left could reach is taken
// instead, which holds every atom, and is the exact radius but for how far the centroid has moved since. The spread is
// that of the atoms so far, from sums taken about the first atom to keep their precision far from the origin
export class RunningBounds {
  private count = 0
  private x = 0
  private y = 0
  private z = 0
  // The first atom's place, and the sums about it of the places, in x, y and z, and of their products, in xx, xy, xz,
  // yy, yz and zz
  private readonly shift = new Float64Array(3)
  private readonly sums = new Float64Array(3)
  private readonly products = new Float64Array(6)
  private chains = new Float64Array(64 * chainFloats).fill(-1)
  // The row after the last added, which the chains are measured up to, and the row the last measure had come to
  private end = 0
  private measuredTo = 0

  // Adds the default atoms among the rows from one up to another, the next after those added before
  add(structure: AtomPlaces, from: number, to: number) {
    this.end = Math.max(this.end, to)
    const { positions, element, flags } = structure.atoms
    const radii = vdwRadii(structure.elements)
    const firstModel = structure.models[0]
    for (let atom = from; atom < to; atom++) {
      if ((flags[atom] & firstConformationFlag) === 0 || modelOf(structure, atom) !== firstModel) continue
      const px = positions[atom * 3]
      const py = positions[atom * 3 + 1]
      const pz = positions[atom * 3 + 2]
      if (this.count === 0) this.shift.set([px, py, pz])
      this.count++
      this.x += px
      this.y += py
      this.z += pz
      const dx = px - this.shift[0]
      const dy = py - this.shift[1]
      const dz = pz - this.shift[2]
      const { sums, products } = this
      sums[0] += dx
      sums[1] += dy
      sums[2] += dz
      products[0] += dx * dx
      products[1] += dx * dy
      products[2] += dx * dz
      products[3] += dy * dy
      products[4] += dy * dz
      products[5] += dz * dz
      this.take(chainOf(structure, atom), px, py, pz, radii[element[atom]])
    }
  }

  // The bounds of the atoms added so far, from the structure they were added from, which may hold rows after them
  bounds(structure: Pick<Structure, 'models' | 'elements' | 'atoms' | 'residues' | 'runs' | 'chains'>): StructureBounds {
    if (this.count === 0) return noBounds
    const share = 1 / this.count
    const center: StructureBounds['center'] = [this.x * share, this.y * share, this.z * share]
    const [cx, cy, cz] = center
    const { chains } = this
    const most = (at: number) => {
      const sphere = Math.hypot(chains[at] - cx, chains[at + 1] - cy, chains[at + 2] - cz) + chains[at + 3]
      if (chains[at + changedSince] !== 0) return sphere
      const moved = Math.hypot(chains[at + measuredFrom + 1] - cx, chains[at + measuredFrom + 2] - cy, chains[at + measuredFrom + 3] - cz)
      return Math.min(sphere, chains[at + measuredFrom] + moved)
    }
    // The chains that gained atoms are measured afresh, and then the rest from the farthest any could reach down, as
    // far as the batch's share of measuring goes; past it, the farthest any chain left could reach stands for them
    let budget = Math.max(leastMeasured, (this.end - this.measuredTo) * measuredPerAtom)
    this.measuredTo = this.end
    let radius = 0
    const order: number[] = []
    const reaches: number[] = []
    for (let chain = 0; chain * chainFloats < chains.length; chain++) {
      const at = chain * chainFloats
      if (chains[at + 3] < 0) continue
      if (chains[at + changedSince] !== 0) {
        budget -= this.measureFrom(structure, chain, cx, cy, cz)
        radius = Math.max(radius, chains[at + measuredFrom])
        continue
      }
      order.push(chain)
      reaches[chain] = most(at)
    }
    order.sort((a, b) => reaches[b] - reaches[a])
    for (const chain of order) {
      if (reaches[chain] < radius) break
      if (budget <= 0) {
        radius = reaches[chain]
        break
      }
      budget -= this.measureFrom(structure, chain, cx, cy, cz)
      radius = Math.max(radius, chains[chain * chainFloats + measuredFrom])
    }
    // The products about the centroid, from those about the first atom less the centroid's offset from it
    const { sums, products } = this
    const [mx, my, mz] = [sums[0] * share, sums[1] * share, sums[2] * share]
    const spread: Spread = [
      (products[0] - sums[0] * mx) * share,
      (products[1] - sums[0] * my) * share,
      (products[2] - sums[0] * mz) * share,
      (products[3] - sums[1] * my) * share,
      (products[4] - sums[1] * mz) * share,
      (products[5] - sums[2] * mz) * share,
    ]
    return { center, radius, spread }
  }

  // Measures how far a chain's default atoms reach from a centre, and keeps it with the centre, giving how many atoms
  // were looked at
  private measureFrom(
    structure: Pick<Structure, 'models' | 'elements' | 'atoms' | 'residues' | 'runs' | 'chains'>,
    chain: number,
    cx: number,
    cy: number,
    cz: number,
  ) {
    const { chains } = this
    const at = chain * chainFloats
    const { reach, atoms } = this.measure(structure, chain, cx, cy, cz)
    chains[at + measuredFrom] = reach
    chains[at + measuredFrom + 1] = cx
    chains[at + measuredFrom + 2] = cy
    chains[at + measuredFrom + 3] = cz
    chains[at + changedSince] = 0
    return atoms
  }

  // The farthest a chain's default atoms' spheres reach from a centre, as the exact bounds measure each but for a
  // hair of slack, and how many atoms it looked at
  private measure(
    structure: Pick<Structure, 'models' | 'elements' | 'atoms' | 'residues' | 'runs' | 'chains'>,
    chain: number,
    cx: number,
    cy: number,
    cz: number,
  ) {
    const { positions, element, flags } = structure.atoms
    const { runs, chains } = structure
    const radii = vdwRadii(structure.elements)
    const firstModel = structure.models[0]
    if (chains.model[chain] !== firstModel) return { reach: 0, atoms: 0 }
    let reach = 0
    let atoms = 0
    for (let k = chains.firstRun[chain]; k < chains.firstRun[chain + 1]; k++) {
      const run = chains.runs[k]
      const last = Math.min(runs.firstAtom[run + 1], this.end)
      atoms += Math.max(0, last - runs.firstAtom[run])
      for (let atom = runs.firstAtom[run]; atom < last; atom++) {
        if ((flags[atom] & firstConformationFlag) === 0) continue
        const at = atom * 3
        const dx = positions[at] - cx
        const dy = positions[at + 1] - cy
        const dz = positions[at + 2] - cz
        reach = Math.max(reach, Math.sqrt(dx * dx + dy * dy + dz * dz) + radii[element[atom]])
      }
    }
    // A square root's rounding may differ from the exact bounds' by a hair, which the slack keeps it beyond
    return { reach: reach * (1 + roundingSlack), atoms }
  }

  // Grows a chain's sphere to hold an atom's: where the atom's reaches past it, the sphere becomes the smallest one
  // holding both, its centre moved towards the atom. The chain is to be measured again
  private take(chain: number, x: number, y: number, z: number, radius: number) {
    if ((chain + 1) * chainFloats > this.chains.length) {
      const grown = new Float64Array(Math.max(chain + 1, (this.chains.length / chainFloats) * 2) * chainFloats).fill(-1)
      grown.set(this.chains)
      this.chains = grown
    }
    const { chains } = this
    const at = chain * chainFloats
    chains[at + changedSince] = 1
    if (chains[at + 3] < 0) {
      chains[at] = x
      chains[at + 1] = y
      chains[at + 2] = z
      chains[at + 3] = radius
      return
    }
    const dx = x - chains[at]
    const dy = y - chains[at + 1]
    const dz = z - chains[at + 2]
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const old = chains[at + 3]
    if (distance + radius <= old) return
    // The larger of the two where one holds the other, and otherwise the sphere through both far sides, padded a
    // little against rounding
    if (old + distance <= radius) {
      chains[at] = x
      chains[at + 1] = y
      chains[at + 2] = z
      chains[at + 3] = radius
      return
    }
    const grown = (old + distance + radius) / 2
    const move = (grown - old) / distance
    chains[at] += dx * move
    chains[at + 1] += dy * move
    chains[at + 2] += dz * move
    chains[at + 3] = grown * (1 + roundingSlack)
  }
}

// How many atoms the bounds of a stretch of them may measure, for each atom the stretch brings and at least, so that
// what a batch's bounds cost goes as the batch, though the chains far out lie in a shell, as a virus's capsid's do
const measuredPerAtom = 2
const leastMeasured = 1 << 16

// How much a grown sphere is padded by, as a share of its radius, so that rounding never leaves an atom just outside
const roundingSlack = 1e-9
