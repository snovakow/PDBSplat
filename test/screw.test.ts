import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compose, placementsFor, plainPlacements, strandPlacements, operatorSize } from '../src/pdb/placements.ts'
import { duplexOf, fit, screwOf } from '../src/pdb/screw.ts'
import { noCrystal, StructureBuilder, type AtomRecord, type Structure } from '../src/pdb/structure.ts'

// The screw that repeats a duplex: the fit of one point set onto another, a rigid move as a screw, which nucleotides
// pair and the duplex they make, the step fitted over its pairs, the move from one copy to the next, a duplex whose
// copies would run into each other taken for none, and the copies as that move's powers

const base: AtomRecord = {
  x: 0,
  y: 0,
  z: 0,
  element: 'C',
  atomName: 'CA',
  altLoc: '',
  occupancy: 1,
  bFactor: 20,
  model: 1,
  chain: 'A',
  labelChain: 'A',
  residueName: 'GLY',
  residueNumber: 1,
  insertion: '',
  hydrogen: false,
  water: false,
  firstConformation: true,
  polymer: true,
}

// A purine's atoms in the plane of its pair, the pair's middle on the z axis: its backbone, the nitrogen N9 joining its
// base to the sugar, and N1, facing its partner. A pyrimidine's are the mirror image across the pair's middle, its
// joining nitrogen N1 and its facing one N3, 2.9 Å from the purine's N1, as a Watson–Crick pair holds them
const purine: [string, number, number][] = [
  ["O5'", -8.6, 1.4],
  ["C5'", -7.4, 1.8],
  ["C4'", -6.4, 0.8],
  ["O4'", -5.2, 1],
  ["C3'", -6.8, -0.5],
  ["O3'", -8, -0.8],
  ["C2'", -5.4, -1.1],
  ["C1'", -4.5, 0],
  ['N9', -3.5, 0],
  ['N1', -1.45, 0],
]
const pyrimidine: [string, number, number][] = purine.map(([name, x, y]) => [name === 'N9' ? 'N1' : name === 'N1' ? 'N3' : name, -x, y])

// The twist and rise of B-DNA's ideal helix
const twist = 36
const rise = 3.38

// A place in a pair's plane turned by the pair's twist and raised by its rise
function helical(x: number, y: number, pair: number, turns = twist, lifts = rise) {
  const angle = (pair * turns * Math.PI) / 180
  return { x: x * Math.cos(angle) - y * Math.sin(angle), y: x * Math.sin(angle) + y * Math.cos(angle), z: pair * lifts }
}

// An ideal duplex of pairs, chain A's purines numbered up from 1 and chain B's pyrimidines on from there, B's first
// residue pairing with A's last, as the two strands run opposite ways; and any other atoms after them
function duplexAtoms(pairs: number, turns = twist, lifts = rise): Partial<AtomRecord>[] {
  const atoms: Partial<AtomRecord>[] = []
  for (let k = 0; k < pairs; k++) {
    for (const [atomName, x, y] of purine) atoms.push({ atomName, element: atomName[0], residueName: 'DA', residueNumber: k + 1, ...helical(x, y, k, turns, lifts) })
  }
  for (let j = 0; j < pairs; j++) {
    const k = pairs - 1 - j
    for (const [atomName, x, y] of pyrimidine) {
      atoms.push({ atomName, element: atomName[0], residueName: 'DT', residueNumber: pairs + j + 1, chain: 'B', labelChain: 'B', ...helical(x, y, k, turns, lifts) })
    }
  }
  return atoms
}

function structureOf(atoms: Partial<AtomRecord>[]): Structure {
  const builder = new StructureBuilder()
  for (const changes of atoms) builder.add({ ...base, ...changes })
  builder.setCrystal(noCrystal)
  return builder.finish()
}

// A turn by an angle in degrees about an axis, by its rows, and a shift after it
function turn(axis: [number, number, number], degrees: number, shift: [number, number, number]) {
  const length = Math.hypot(...axis)
  const [x, y, z] = axis.map((value) => value / length)
  const angle = (degrees * Math.PI) / 180
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const t = 1 - c
  return [
    t * x * x + c,
    t * x * y - s * z,
    t * x * z + s * y,
    t * x * y + s * z,
    t * y * y + c,
    t * y * z - s * x,
    t * x * z - s * y,
    t * y * z + s * x,
    t * z * z + c,
    ...shift,
  ]
}

function assertClose(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance: number, message = '') {
  assert.equal(actual.length, expected.length, message)
  for (let k = 0; k < expected.length; k++) {
    assert.ok(Math.abs(actual[k] - expected[k]) <= tolerance, `${message} value ${k}: ${actual[k]} for ${expected[k]}`)
  }
}

void test('the fit of a point set onto a turned and shifted copy of itself is that turn and shift, with nothing left', () => {
  const points = [3, 1, -2, -4, 5, 0.5, 7, -3, 2, 0, 0, 6, -1.5, -6, -3, 9, 4, 1]
  for (const move of [turn([0.3, -1, 0.6], 123, [40, -12, 30]), turn([1, 0, 0], 179, [0, 0, 0]), turn([0, 0, 1], 0, [5, 6, 7])]) {
    const moved: number[] = []
    for (let k = 0; k < points.length; k += 3) {
      for (let row = 0; row < 3; row++) {
        moved.push(move[row * 3] * points[k] + move[row * 3 + 1] * points[k + 1] + move[row * 3 + 2] * points[k + 2] + move[9 + row])
      }
    }
    const found = fit(points, moved)
    assertClose(found.move, move, 1e-9)
    assert.ok(found.deviation < 1e-9)
  }
})

void test('a screw is read back as the turn about its axis and the rise along it', () => {
  const read = screwOf(turn([0, 0, 1], 36, [0, 0, 3.38]))
  assertClose(read.axis, [0, 0, 1], 1e-12)
  assert.ok(Math.abs(read.twist - 36) < 1e-9)
  assert.ok(Math.abs(read.rise - 3.38) < 1e-9)
  // A turn the other way about the opposite axis is the same screw
  const back = screwOf(turn([0, 0, -1], -36, [0, 0, 3.38]))
  assert.ok(Math.abs(back.twist - 36) < 1e-9)
  assert.ok(Math.abs(back.rise - 3.38) < 1e-9)
})

void test("an ideal helix's pairs are found in order, and its fitted step is the helix's twist and rise", () => {
  for (const [turns, lifts] of [
    [twist, rise],
    [32.7, 2.8],
  ]) {
    const structure = structureOf(duplexAtoms(12, turns, lifts))
    const duplex = duplexOf(structure)
    assert.ok(duplex, `${turns}`)
    // A's residues in order, each with B's residue on the far side, B's last with A's first
    const pairs = Array.from(duplex.pairs)
    assert.equal(pairs.length, 24)
    for (let k = 0; k < 12; k++) assert.deepEqual([pairs[k * 2], pairs[k * 2 + 1]], [k, 23 - k])
    const step = screwOf(duplex.step)
    assert.ok(Math.abs(step.twist - turns) < 1e-6, `${step.twist}`)
    assert.ok(Math.abs(step.rise - lifts) < 1e-6, `${step.rise}`)
    // The next copy's first pair lies one step past this copy's last, which on an ideal helix is the helix carried on
    const next = screwOf(duplex.next)
    assert.ok(Math.abs(next.twist - ((12 * turns) % 360 > 180 ? 360 - ((12 * turns) % 360) : (12 * turns) % 360)) < 1e-6, `${next.twist}`)
    assert.ok(Math.abs(Math.abs(next.rise) - 12 * lifts) < 1e-6, `${next.rise}`)
    // The same object for the same structure
    assert.equal(duplexOf(structure), duplex)
  }
})

void test('a single strand, a protein, and too few pairs hold no duplex', () => {
  const strandA = duplexAtoms(12).filter((atom) => atom.chain === undefined)
  assert.equal(duplexOf(structureOf(strandA)), null)
  const protein: Partial<AtomRecord>[] = Array.from({ length: 40 }, (_, k) => ({ residueNumber: k + 1, x: k * 3.8, atomName: k % 2 ? 'CA' : 'N' }))
  assert.equal(duplexOf(structureOf(protein)), null)
  assert.equal(duplexOf(structureOf(duplexAtoms(3))), null)
  assert.ok(duplexOf(structureOf(duplexAtoms(4))))
  // A pair is two different kinds of base: two purines facing each other pair no strands
  const twoPurines = duplexAtoms(12).map((atom) =>
    atom.chain === 'B' ? { ...atom, atomName: atom.atomName === 'N3' ? 'N1' : atom.atomName === 'N1' ? 'N9' : atom.atomName } : atom,
  )
  assert.equal(duplexOf(structureOf(twoPurines)), null)
})

void test('a duplex whose copies join end to end is kept, and one whose copies would run into each other is none', () => {
  const joined = duplexOf(structureOf(duplexAtoms(12)))
  assert.ok(joined)
  // A rod of atoms along the helix's axis, three times its height: the next copy's rod lies across this one's
  const rod: Partial<AtomRecord>[] = Array.from({ length: 80 }, (_, k) => ({ chain: 'C', labelChain: 'C', residueNumber: k + 1, z: k * 1.5 }))
  assert.equal(duplexOf(structureOf([...duplexAtoms(12), ...rod])), null)
  // Waters there are the Waters switch's, and leave the duplex as it was
  const waters = rod.map((atom) => ({ ...atom, residueName: 'HOH', atomName: 'O', element: 'O', water: true, polymer: false }))
  assert.ok(duplexOf(structureOf([...duplexAtoms(12), ...waters])))
  // A short rod within the duplex's own height reaches no copy
  assert.ok(duplexOf(structureOf([...duplexAtoms(12), ...rod.slice(0, 20)])))
})

void test("the copies are the move's powers, each holding every chain, the first the entry itself, and one copy is the entry alone", () => {
  const structure = structureOf(duplexAtoms(12))
  const duplex = duplexOf(structure)
  assert.ok(duplex)
  assert.equal(strandPlacements(structure, duplex.next, 1), null)
  const strand = strandPlacements(structure, duplex.next, 3)
  assert.ok(strand)
  assert.equal(strand.pieces.count, 6)
  assert.equal(strand.copies, 3)
  assert.equal(strand.plain, false)
  assert.deepEqual(strand.pieces.names, ['', 'A', 'B', 'A-2', 'B-2', 'A-3', 'B-3'])
  assert.deepEqual(Array.from(strand.pieces.operator), [0, 1, 1, 2, 2, 3, 3])
  const operator = (k: number) => Array.from(strand.operators.subarray(k * operatorSize, (k + 1) * operatorSize))
  assertClose(operator(1), [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 0)
  assertClose(operator(2), duplex.next, 1e-12)
  assertClose(operator(3), compose(duplex.next, duplex.next), 1e-12)
  // The same object for the same count, and a count past the most a strand holds is held to it
  assert.equal(strandPlacements(structure, duplex.next, 3), strand)
  assert.equal(strandPlacements(structure, duplex.next, 80)?.copies, 50)
  // Copies are drawn only while neither an assembly nor a lattice is, and two of them are a strand
  assert.equal(placementsFor(structure, '', null, { next: duplex.next, copies: 3 }), strand)
  assert.equal(placementsFor(structure, '', null, { next: duplex.next, copies: 1 }), plainPlacements(structure))
  assert.equal(placementsFor(structure, ''), plainPlacements(structure))
})
