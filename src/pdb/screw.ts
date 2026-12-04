// A nucleic-acid duplex and the screw that repeats it: which of an entry's nucleotides pair, the run of stacked pairs
// that makes its longest duplex, the one rigid step that best takes each of its pairs onto the next, and from that the
// move from one copy of the entry to the next, so that copies laid end to end continue the double helix. A rigid move
// is an operator's twelve numbers, a rotation's nine by rows and a shift's three, as the placements take them

import { neighbourGrid } from './neighbours.ts'
import { compose, mostCopies } from './placements.ts'
import { firstConformationFlag, hydrogenFlag, polymerFlag, waterFlag, type Structure } from './structure.ts'

// The atoms each nucleotide of a pair is fitted by: its sugar and phosphate backbone, which every nucleotide has whatever
// its base, then the nitrogen that joins its base to the sugar, N9 of a purine and N1 of a pyrimidine
const backboneNames = ["O5'", "C5'", "C4'", "O4'", "C3'", "O3'", "C2'", "C1'"]
const fitted = backboneNames.length + 1

// How far apart the atoms of two bases that face each other across a Watson–Crick pair may be, in ångströms: a purine's
// N1 and a pyrimidine's N3, which hold the pair's middle hydrogen bond, 2.8 to 3.0 Å long. It's past the longest such
// bond, and short of where those atoms of two bases stacked along one strand lie, 4 Å and more. A purine is told by
// its N9
const pairReach = 3.5

// The fewest stacked pairs a duplex holds: a third of a turn of B-DNA, few steps to average the step over but enough to
// tell a duplex from a stray pair at a crystal contact
const fewestPairs = 4

// How near, in ångströms, an atom of one copy of the entry may come to an atom of another before the copies are taken
// to run into each other: the shortest distance between two atoms that aren't bonded, as atoms in contact lie 3 Å and
// more apart and bonded ones 1.6 Å and less. 1BNA's copies come no nearer than 2.5 Å, at the phosphate each junction
// lacks; a nucleosome's, a protein bound to DNA's and a ribosome's, laid along one of their helices, cross by far
const leastGap = 2

// A duplex as an entry holds it: its pairs, each the rows of the residue on the first strand and of its partner on the
// second, in order along the first strand; the step, the rigid move that best takes each pair onto the next; and the
// move from one copy of the entry to the next, which lays the next copy's first pair one step past this one's last
export interface Duplex {
  pairs: Uint32Array
  step: number[]
  next: number[]
}

// A rigid move and how far, as a root mean square in ångströms, the points it was fitted to lie from where it puts them
export interface Fit {
  move: number[]
  deviation: number
}

// The largest eigenvalue's unit eigenvector of a symmetric 4 × 4 matrix, given by rows, by Jacobi's rotations, which
// converge for any symmetric matrix
function topEigenvector(matrix: number[][]) {
  const a = matrix.map((row) => [...row])
  const v: number[][] = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => (i === j ? 1 : 0)))
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 4; q++) off += a[p][q] * a[p][q]
    if (off < 1e-30) break
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 4; q++) {
        if (a[p][q] === 0) continue
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q])
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
        const c = 1 / Math.sqrt(t * t + 1)
        const s = t * c
        for (let k = 0; k < 4; k++) {
          const kp = a[k][p]
          const kq = a[k][q]
          a[k][p] = c * kp - s * kq
          a[k][q] = s * kp + c * kq
        }
        for (let k = 0; k < 4; k++) {
          const pk = a[p][k]
          const qk = a[q][k]
          a[p][k] = c * pk - s * qk
          a[q][k] = s * pk + c * qk
        }
        for (let k = 0; k < 4; k++) {
          const kp = v[k][p]
          const kq = v[k][q]
          v[k][p] = c * kp - s * kq
          v[k][q] = s * kp + c * kq
        }
      }
    }
  }
  let top = 0
  for (let k = 1; k < 4; k++) if (a[k][k] > a[top][top]) top = k
  return v.map((row) => row[top])
}

// The rigid move that best takes each point of one set onto its partner in another, x, y, z each, in least squares,
// and the deviation left: Horn's closed form, the rotation as the unit quaternion that's the top eigenvector of a 4 × 4
// matrix made from the sets' cross-covariance about their centroids
export function fit(from: ArrayLike<number>, to: ArrayLike<number>): Fit {
  const count = Math.floor(from.length / 3)
  const middle = (points: ArrayLike<number>) => {
    const sum = [0, 0, 0]
    for (let k = 0; k < count * 3; k++) sum[k % 3] += points[k]
    return sum.map((value) => value / count)
  }
  const p = middle(from)
  const q = middle(to)
  const s = [0, 0, 0, 0, 0, 0, 0, 0, 0]
  for (let k = 0; k < count; k++) {
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) s[i * 3 + j] += (from[k * 3 + i] - p[i]) * (to[k * 3 + j] - q[j])
    }
  }
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = s
  const [w, x, y, z] = topEigenvector([
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
  ])
  const r = [
    w * w + x * x - y * y - z * z,
    2 * (x * y - w * z),
    2 * (x * z + w * y),
    2 * (x * y + w * z),
    w * w - x * x + y * y - z * z,
    2 * (y * z - w * x),
    2 * (x * z - w * y),
    2 * (y * z + w * x),
    w * w - x * x - y * y + z * z,
  ]
  const move = [...r, ...[0, 1, 2].map((row) => q[row] - (r[row * 3] * p[0] + r[row * 3 + 1] * p[1] + r[row * 3 + 2] * p[2]))]
  let squares = 0
  for (let k = 0; k < count; k++) {
    for (let row = 0; row < 3; row++) {
      const placed = r[row * 3] * from[k * 3] + r[row * 3 + 1] * from[k * 3 + 1] + r[row * 3 + 2] * from[k * 3 + 2] + move[9 + row]
      squares += (placed - to[k * 3 + row]) ** 2
    }
  }
  return { move, deviation: Math.sqrt(squares / Math.max(1, count)) }
}

// A rigid move as a screw: the direction of its axis, the turn about it in degrees, from 0 to 180, and how far it
// carries a point along it in ångströms
export function screwOf(move: readonly number[]) {
  const trace = move[0] + move[4] + move[8]
  const angle = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)))
  const axis = [move[7] - move[5], move[2] - move[6], move[3] - move[1]]
  const length = Math.hypot(axis[0], axis[1], axis[2])
  const direction = length > 1e-9 ? axis.map((value) => value / length) : [0, 0, 1]
  const rise = direction[0] * move[9] + direction[1] * move[10] + direction[2] * move[11]
  return { axis: direction, twist: (angle * 180) / Math.PI, rise }
}

const duplexesFound = new WeakMap<object, Duplex | null>()

// The longest duplex of the entry's first model, in its first conformations, or null where it holds none that copies
// can be laid along: a run of at least fewestPairs pairs, each stacked on the one before, the next residue along one
// strand paired with the one before along the other, as the two strands of a double helix run opposite ways. Two
// nucleotides pair where a purine's N1 and a pyrimidine's N3 lie within pairReach of each other, each the other's
// nearest, so that a base pairs once. A duplex whose copies, up to the most a strand holds, would run into the first,
// as one in a larger structure's does, is none: copies are laid along a duplex that stands alone. Found once for a
// structure, and only once all of it has arrived
export function duplexOf(structure: Pick<Structure, 'atoms' | 'residues' | 'runs' | 'chains' | 'atomNames' | 'models' | 'whole'>): Duplex | null {
  if (!structure.whole) return null
  const known = duplexesFound.get(structure.residues)
  if (known !== undefined) return known
  const duplex = findDuplex(structure)
  duplexesFound.set(structure.residues, duplex)
  return duplex
}

function findDuplex(structure: Pick<Structure, 'atoms' | 'residues' | 'runs' | 'chains' | 'atomNames' | 'models'>): Duplex | null {
  const { atoms, residues, runs, chains, atomNames } = structure
  const nameIndex = (name: string) => atomNames.indexOf(name)
  const backbone = backboneNames.map(nameIndex)
  const [n1, n3, n9] = ['N1', 'N3', 'N9'].map(nameIndex)
  if (backbone.includes(-1) || n1 < 0) return null
  const sugar = backbone[backbone.length - 1]
  const firstModel = structure.models[0]
  const needed = polymerFlag | firstConformationFlag
  const kept = (atom: number) => (atoms.flags[atom] & needed) === needed
  // The nucleotides: the polymer residues of the first model with the sugar atom a base joins in their first
  // conformation, found by that atom alone, as most atoms of most entries are no nucleotide's
  const nucleotides: number[] = []
  for (let atom = 0; atom < atoms.count; atom++) {
    if (atoms.name[atom] !== sugar || !kept(atom)) continue
    const residue = atoms.residue[atom]
    if (chains.model[runs.chain[residues.run[residue]]] === firstModel && nucleotides.at(-1) !== residue) nucleotides.push(residue)
  }
  if (nucleotides.length < 2 * fewestPairs) return null
  // Each nucleotide's fitted atoms by their rows, or -1 where one is missing, by its place among the nucleotides; whether
  // it's a purine, by residue; and its facing atom
  const placeOf = new Map(nucleotides.map((residue, k) => [residue, k]))
  const atomsOf = new Int32Array(nucleotides.length * fitted).fill(-1)
  const purine = new Map<number, boolean>()
  const facingAtoms: number[] = []
  nucleotides.forEach((residue, k) => {
    let nine = -1
    let one = -1
    let three = -1
    for (let atom = residues.firstAtom[residue]; atom < residues.firstAtom[residue + 1]; atom++) {
      if (!kept(atom)) continue
      const name = atoms.name[atom]
      const at = backbone.indexOf(name)
      if (at >= 0 && atomsOf[k * fitted + at] < 0) atomsOf[k * fitted + at] = atom
      if (name === n9 && nine < 0) nine = atom
      if (name === n1 && one < 0) one = atom
      if (name === n3 && three < 0) three = atom
    }
    if (one < 0) return
    purine.set(residue, nine >= 0)
    atomsOf[k * fitted + backbone.length] = nine >= 0 ? nine : one
    const faces = nine >= 0 ? one : three
    if (faces >= 0) facingAtoms.push(faces)
  })
  if (facingAtoms.length < 2 * fewestPairs) return null
  // Each base's nearest base of the other kind within reach, and the pairs, where two are each other's nearest
  const grid = neighbourGrid(atoms.positions, pairReach, facingAtoms)
  const nearest = new Map<number, number>()
  const { positions } = atoms
  for (const atom of facingAtoms) {
    const residue = atoms.residue[atom]
    let best = pairReach * pairReach
    grid.forEachWithin(positions[atom * 3], positions[atom * 3 + 1], positions[atom * 3 + 2], (other, distanceSquared) => {
      const partner = atoms.residue[other]
      if (purine.get(partner) === purine.get(residue) || distanceSquared > best) return
      best = distanceSquared
      nearest.set(residue, partner)
    })
  }
  const partnerOf = (residue: number) => {
    const partner = nearest.get(residue) ?? -1
    return partner >= 0 && nearest.get(partner) === residue ? partner : -1
  }
  // The next residue along a strand, or the one before, in the same run, or -1
  const along = (residue: number, by: number) => {
    const next = residue + by
    return next >= 0 && next < residues.count && residues.run[next] === residues.run[residue] ? next : -1
  }
  // The longest run of stacked pairs, by its first pair: each pair's first strand's residue the next along it, and its
  // partner the one before along the other
  let start = -1
  let longest = 0
  for (const residue of nucleotides) {
    const partner = partnerOf(residue)
    if (partner < 0) continue
    const before = along(residue, -1)
    if (before >= 0 && along(partner, 1) >= 0 && partnerOf(before) === along(partner, 1)) continue
    let length = 1
    for (let a = along(residue, 1), b = along(partner, -1); a >= 0 && b >= 0 && partnerOf(a) === b; a = along(a, 1), b = along(b, -1)) length++
    if (length > longest) {
      longest = length
      start = residue
    }
  }
  if (longest < fewestPairs) return null
  const pairs = new Uint32Array(longest * 2)
  for (let k = 0, a = start; k < longest; k++, a = along(a, 1)) {
    pairs[k * 2] = a
    pairs[k * 2 + 1] = partnerOf(a)
  }
  // Each pair's fitted points, or null where an atom of either nucleotide is missing
  const pointsOf = (k: number) => {
    const points: number[] = []
    for (const residue of [pairs[k * 2], pairs[k * 2 + 1]]) {
      for (let at = 0; at < fitted; at++) {
        const atom = atomsOf[(placeOf.get(residue) ?? 0) * fitted + at]
        if (atom < 0) return null
        points.push(positions[atom * 3], positions[atom * 3 + 1], positions[atom * 3 + 2])
      }
    }
    return points
  }
  const points = Array.from({ length: longest }, (_, k) => pointsOf(k))
  // The step, fitted over every step between two whole pairs at once
  const from: number[] = []
  const to: number[] = []
  for (let k = 0; k + 1 < longest; k++) {
    const here = points[k]
    const there = points[k + 1]
    if (here && there) {
      from.push(...here)
      to.push(...there)
    }
  }
  const first = points.findIndex((each) => each !== null)
  const last = points.findLastIndex((each) => each !== null)
  const firstPoints = points[first]
  const lastPoints = points[last]
  if (from.length === 0 || !firstPoints || !lastPoints || first === last) return null
  const step = fit(from, to).move
  // The next copy's first whole pair lands as many steps past this copy's last whole pair as there are pairs beyond them
  let next = fit(firstPoints, lastPoints).move
  for (let k = 0; k < longest - last + first; k++) next = compose(step, next)
  return runsInto(structure, next) ? null : { pairs, step, next }
}

// Whether any of the copies a move lays, up to the most a strand holds, puts an atom within leastGap of the first
// copy's: the first model's atoms in their first conformations, but waters, which Waters may leave out, and hydrogens,
// which touch at that distance. Only a copy whose sphere meets the first's is searched
function runsInto(structure: Pick<Structure, 'atoms' | 'residues' | 'runs' | 'chains' | 'models'>, next: readonly number[]) {
  const { atoms, residues, runs, chains } = structure
  const { positions, flags } = atoms
  const firstModel = structure.models[0]
  const rows: number[] = []
  const middle = [0, 0, 0]
  for (let atom = 0; atom < atoms.count; atom++) {
    if ((flags[atom] & firstConformationFlag) === 0 || (flags[atom] & (waterFlag | hydrogenFlag)) !== 0) continue
    if (chains.model[runs.chain[residues.run[atoms.residue[atom]]]] !== firstModel) continue
    rows.push(atom)
    for (let axis = 0; axis < 3; axis++) middle[axis] += positions[atom * 3 + axis]
  }
  if (rows.length === 0) return false
  for (let axis = 0; axis < 3; axis++) middle[axis] /= rows.length
  let reach = 0
  for (const atom of rows) {
    reach = Math.max(reach, Math.hypot(positions[atom * 3] - middle[0], positions[atom * 3 + 1] - middle[1], positions[atom * 3 + 2] - middle[2]))
  }
  const grid = neighbourGrid(positions, leastGap, rows)
  const place = (move: readonly number[], x: number, y: number, z: number, row: number) =>
    move[row * 3] * x + move[row * 3 + 1] * y + move[row * 3 + 2] * z + move[9 + row]
  let power: readonly number[] = next
  let crossed = false
  const cross = () => {
    crossed = true
  }
  for (let copy = 1; copy < mostCopies; copy++) {
    if (copy > 1) power = compose(next, power)
    const [x, y, z] = [0, 1, 2].map((row) => place(power, middle[0], middle[1], middle[2], row))
    if (Math.hypot(x - middle[0], y - middle[1], z - middle[2]) > 2 * reach + leastGap) continue
    for (const atom of rows) {
      const at = atom * 3
      const ax = positions[at]
      const ay = positions[at + 1]
      const az = positions[at + 2]
      grid.forEachWithin(place(power, ax, ay, az, 0), place(power, ax, ay, az, 1), place(power, ax, ay, az, 2), cross)
      if (crossed) return true
    }
  }
  return false
}
