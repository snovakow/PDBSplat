import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compose, fractionalOf, invert } from '../src/pdb/placements.ts'
import { readOperator, spaceGroupNamed, spaceGroupNames } from '../src/pdb/spaceGroups.ts'

// The space groups: the 65 a crystal of chiral molecules can take, each a group of operators with no mirror and no
// inversion, as many as its point group and its lattice's centring make; the reader of an operator's string; and the
// fractional coordinates of a cell, against a real entry's own matrix

// The order of each crystal class's point group, by the first and last numbers of the space groups in the class, from
// the International Tables: the Sohncke groups of each, and their order
const pointGroups: [number, number, number][] = [
  [1, 1, 1],
  [3, 5, 2],
  [16, 24, 4],
  [75, 80, 4],
  [89, 98, 8],
  [143, 146, 3],
  [149, 155, 6],
  [168, 173, 6],
  [177, 182, 12],
  [195, 199, 12],
  [207, 214, 24],
]

// How many lattice points a cell holds, by the letter its symbol starts with: a rhombohedral lattice holds three in the
// hexagonal setting, written H, and one in its own, written R
const latticePoints: Record<string, number> = { P: 1, B: 2, C: 2, I: 2, F: 4, H: 3, R: 1 }

function pointGroupOrder(number: number) {
  return pointGroups.find(([first, last]) => number >= first && number <= last)?.[2]
}

// Two fractional operators alike up to whole cells of shift
function sameModuloCells(a: readonly number[], b: readonly number[]) {
  for (let k = 0; k < 9; k++) if (Math.abs(a[k] - b[k]) > 1e-9) return false
  for (let k = 9; k < 12; k++) {
    const difference = a[k] - b[k]
    if (Math.abs(difference - Math.round(difference)) > 1e-9) return false
  }
  return true
}

function determinant(m: readonly number[]) {
  return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6])
}

void test('the table holds the 65 Sohncke groups, each in its usual setting, and other settings the PDB writes', () => {
  const names = spaceGroupNames()
  const numbers = new Set(names.map((name) => spaceGroupNamed(name)?.number))
  assert.equal(numbers.size, 65)
  for (const number of numbers) assert.ok(number !== undefined && pointGroupOrder(number) !== undefined, `${number}`)
  // The full symbols the PDB writes, with the hexagonal and rhombohedral settings kept apart
  for (const name of ['P 1', 'P 1 21 1', 'C 1 2 1', 'P 21 21 21', 'P 43 21 2', 'H 3', 'R 3', 'H 3 2', 'R 3 2', 'P 61 2 2', 'F 41 3 2']) {
    assert.equal(spaceGroupNamed(name)?.name, name)
  }
  for (const name of ['P 2 21 21', 'I 1 2 1', 'P 21 2 21', 'B 1 1 2', 'P 21 21 2 A', 'C 1 21 1']) assert.ok(spaceGroupNamed(name), name)
  // Spaces and case as a file may write them
  assert.equal(spaceGroupNamed('  p 21  21 21 ')?.name, 'P 21 21 21')
  // A short symbol, a group with an inversion or a mirror, a setting written for only an entry or two, and nothing
  // at all are unknown
  for (const name of ['P 21', 'P -1', 'P 1 21/c 1', 'P n n a', 'C 4 21 2', 'F 4 2 2', 'A 1 2 1', '']) assert.equal(spaceGroupNamed(name), null, name)
})

void test("each group's operators are distinct, close under composition up to whole cells, number its order, and turn without mirroring", () => {
  for (const name of spaceGroupNames()) {
    const group = spaceGroupNamed(name)
    assert.ok(group, name)
    const { operators, number } = group
    assert.deepEqual(operators[0], [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], name)
    const order = (pointGroupOrder(number) ?? 0) * (latticePoints[name[0]] ?? 0)
    assert.equal(operators.length, order, name)
    for (const operator of operators) {
      assert.equal(determinant(operator), 1, `${name}: ${operator.join(' ')}`)
      // Each shift within one cell
      for (let k = 9; k < 12; k++) assert.ok(operator[k] >= 0 && operator[k] < 1, `${name}: ${operator.join(' ')}`)
    }
    operators.forEach((a, i) => {
      operators.forEach((b, j) => {
        if (i < j) assert.equal(sameModuloCells(a, b), false, `${name}: operators ${i} and ${j} alike`)
        const product = compose(a, b)
        assert.ok(
          operators.some((c) => sameModuloCells(product, c)),
          `${name}: ${i}·${j} isn't in the group`,
        )
      })
    })
  }
})

// Operators in an order of their own, as a listing may give a group's in another
function sorted(operators: readonly (readonly number[])[] | undefined) {
  return (operators ?? []).map((operator) => operator.join(' ')).sort()
}

void test('the operators of a group the PDB writes often, as its listing writes them', () => {
  // P 21 21 21, whose four operators are written out in every crystallographer's table
  assert.deepEqual(sorted(spaceGroupNamed('P 21 21 21')?.operators), sorted([
    [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    [-1, 0, 0, 0, -1, 0, 0, 0, 1, 0.5, 0, 0.5],
    [-1, 0, 0, 0, 1, 0, 0, 0, -1, 0, 0.5, 0.5],
    [1, 0, 0, 0, -1, 0, 0, 0, -1, 0.5, 0.5, 0],
  ]))
  // C 1 2 1's two operators, and each again moved by the C-centring's half of a and b
  const c2 = spaceGroupNamed('C 1 2 1')?.operators
  assert.deepEqual(c2, [
    [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    [-1, 0, 0, 0, 1, 0, 0, 0, -1, 0, 0, 0],
    [1, 0, 0, 0, 1, 0, 0, 0, 1, 0.5, 0.5, 0],
    [-1, 0, 0, 0, 1, 0, 0, 0, -1, 0.5, 0.5, 0],
  ])
  // The rhombohedral setting's three-fold turns the cell's edges into one another, where the hexagonal setting's
  // turns about c and adds two lattice points
  assert.deepEqual(spaceGroupNamed('R 3')?.operators.slice(1), [
    [0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 0],
    [0, 1, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0],
  ])
  assert.deepEqual(spaceGroupNamed('H 3')?.operators[1], [0, -1, 0, 1, -1, 0, 0, 0, 1, 0, 0, 0])
  assert.equal(spaceGroupNamed('H 3')?.operators.length, 9)
})

void test('reads each form of operator string the table writes', () => {
  assert.deepEqual(readOperator('x,y,z'), [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])
  assert.deepEqual(readOperator('-x+1/2,-y,z+1/2'), [-1, 0, 0, 0, -1, 0, 0, 0, 1, 0.5, 0, 0.5])
  // Two coordinates in a part, either way round, and a sixth, a third and three quarters
  assert.deepEqual(readOperator('x-y,x,z+1/6'), [1, -1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1 / 6])
  assert.deepEqual(readOperator('-x+y,-x,z+2/3'), [-1, 1, 0, -1, 0, 0, 0, 0, 1, 0, 0, 2 / 3])
  assert.deepEqual(readOperator('y+3/4,-x+1/4,z+5/6'), [0, 1, 0, -1, 0, 0, 0, 0, 1, 0.75, 0.25, 5 / 6])
  // Spaces, capitals, a shift written first and a decimal shift, as other listings write them
  assert.deepEqual(readOperator(' 1/2+X, -Y , 0.5-Z '), [1, 0, 0, 0, -1, 0, 0, 0, -1, 0.5, 0, 0.5])
  // Not an operator
  for (const text of ['x,y', 'x,y,z,x', 'x,y,1/2', 'x,y,w', 'x,y,z+a', 'x,,z', 'x,y,z++1/2']) assert.equal(readOperator(text), null, text)
})

// 10CH, a triclinic crystal in P 1: its cell, its file's own fractional matrix to six decimals, and its first atom
const cell10CH = { lengths: [67.618, 68.133, 69.809], angles: [96.73, 98.46, 99.85] }
const fractional10CH = [0.014789, 0.002568, 0.002603, 0, 0.014897, 0.0022, 0, 0, 0.014639]
const atom10CH = [29.40051, -19.9112, -4.26191]

void test("a triclinic cell's fractional coordinates, as its file's own matrix gives them, and back", () => {
  const fractional = fractionalOf(cell10CH.lengths, cell10CH.angles)
  assert.ok(fractional)
  // The matrix built from the cell is the file's, to the six decimals the file writes, and holds no shift
  for (let k = 0; k < 9; k++) assert.ok(Math.abs(fractional[k] - fractional10CH[k]) < 5e-7, `${k}: ${fractional[k]}`)
  assert.deepEqual(fractional.slice(9).map(Math.abs), [0, 0, 0])
  // Each edge of the cell, in ångströms, is one whole edge in fractions, and an atom goes there and back
  const cartesian = invert(fractional)
  const [a, b, c] = cell10CH.lengths
  const edge = (column: number) => [cartesian[column], cartesian[3 + column], cartesian[6 + column]]
  assert.ok(Math.abs(Math.hypot(...edge(0)) - a) < 1e-9)
  assert.ok(Math.abs(Math.hypot(...edge(1)) - b) < 1e-9)
  assert.ok(Math.abs(Math.hypot(...edge(2)) - c) < 1e-9)
  const angle = (u: number[], v: number[]) =>
    (Math.acos((u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v))) * 180) / Math.PI
  assert.ok(Math.abs(angle(edge(1), edge(2)) - cell10CH.angles[0]) < 1e-9)
  assert.ok(Math.abs(angle(edge(0), edge(2)) - cell10CH.angles[1]) < 1e-9)
  assert.ok(Math.abs(angle(edge(0), edge(1)) - cell10CH.angles[2]) < 1e-9)
  const there = compose(fractional, [1, 0, 0, 0, 1, 0, 0, 0, 1, ...atom10CH]).slice(9)
  const byFile = [0, 1, 2].map((row) => fractional10CH[row * 3] * atom10CH[0] + fractional10CH[row * 3 + 1] * atom10CH[1] + fractional10CH[row * 3 + 2] * atom10CH[2])
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(there[k] - byFile[k]) < 1e-4, `${k}: ${there[k]} for ${byFile[k]}`)
  const back = compose(cartesian, [1, 0, 0, 0, 1, 0, 0, 0, 1, ...there]).slice(9)
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(back[k] - atom10CH[k]) < 1e-9)
  // A cell with no volume, or a number missing, has none
  assert.equal(fractionalOf([10, 10, 10], [90, 90, 180]), null)
  assert.equal(fractionalOf([10, 10, 10], [120, 120, 120]), null)
  assert.equal(fractionalOf([10, NaN, 10], [90, 90, 90]), null)
})
