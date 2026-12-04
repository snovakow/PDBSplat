// The space groups a crystal of chiral molecules can take, the 65 Sohncke groups, under the full Hermann–Mauguin
// symbols the PDB writes for them (P 1 21 1, never P 21), each with its operators as the usual strings, such as
// -x+1/2,-y,z+1/2. Beside each group's usual setting are the other settings the PDB writes for some of its entries,
// each with operators of its own, such as P 2 21 21 or I 1 2 1. A group in the hexagonal setting is written H, as
// H 3, and in the rhombohedral setting R, as R 3, the two kept apart, as their cells differ. The operators are facts
// of crystallography, checked against the space-group tables of the Computational Crystallography Toolbox's sgtbx
// (cctbx, Lawrence Berkeley National Laboratory, BSD licence) and against gemmi's; no code of either is used. A group
// named otherwise is unknown here, as are the groups with a mirror or an inversion, which a crystal of a chiral
// molecule can't have, and the settings the PDB writes for only an entry or two, whose operators the entries' own
// atoms can't confirm

// The translations of each lattice's centring beside the origin's, by its letter: none for a primitive lattice; a
// face's middle for B and C; the cell's for I; every face's for F; and two points along the long diagonal for a
// rhombohedral lattice in the hexagonal setting, R. A group in the rhombohedral setting is primitive in its own cell
const centrings: Record<string, string[]> = {
  P: [],
  B: ['1/2,0,1/2'],
  C: ['1/2,1/2,0'],
  I: ['1/2,1/2,1/2'],
  F: ['0,1/2,1/2', '1/2,0,1/2', '1/2,1/2,0'],
  R: ['2/3,1/3,1/3', '1/3,2/3,2/3'],
}

// Each group by its symbol, its number in the International Tables, its lattice's centring, and the operators that
// with the centring's translations make up the whole group, the identity first
const groups: readonly (readonly [string, number, string, string])[] = [
  ['P 1', 1, 'P', 'x,y,z'],
  ['P 1 2 1', 3, 'P', 'x,y,z -x,y,-z'],
  ['P 1 21 1', 4, 'P', 'x,y,z -x,y+1/2,-z'],
  ['C 1 2 1', 5, 'C', 'x,y,z -x,y,-z'],
  ['P 2 2 2', 16, 'P', 'x,y,z x,-y,-z -x,y,-z -x,-y,z'],
  ['P 2 2 21', 17, 'P', 'x,y,z x,-y,-z -x,y,-z+1/2 -x,-y,z+1/2'],
  ['P 21 21 2', 18, 'P', 'x,y,z x+1/2,-y+1/2,-z -x+1/2,y+1/2,-z -x,-y,z'],
  ['P 21 21 21', 19, 'P', 'x,y,z x+1/2,-y+1/2,-z -x,y+1/2,-z+1/2 -x+1/2,-y,z+1/2'],
  ['C 2 2 21', 20, 'C', 'x,y,z x,-y,-z -x,y,-z+1/2 -x,-y,z+1/2'],
  ['C 2 2 2', 21, 'C', 'x,y,z x,-y,-z -x,y,-z -x,-y,z'],
  ['F 2 2 2', 22, 'F', 'x,y,z x,-y,-z -x,y,-z -x,-y,z'],
  ['I 2 2 2', 23, 'I', 'x,y,z x,-y,-z -x,y,-z -x,-y,z'],
  ['I 21 21 21', 24, 'I', 'x,y,z x,-y,-z+1/2 -x+1/2,y,-z -x,-y+1/2,z'],
  ['P 4', 75, 'P', 'x,y,z -y,x,z y,-x,z -x,-y,z'],
  ['P 41', 76, 'P', 'x,y,z -y,x,z+1/4 y,-x,z+3/4 -x,-y,z+1/2'],
  ['P 42', 77, 'P', 'x,y,z -y,x,z+1/2 y,-x,z+1/2 -x,-y,z'],
  ['P 43', 78, 'P', 'x,y,z -y,x,z+3/4 y,-x,z+1/4 -x,-y,z+1/2'],
  ['I 4', 79, 'I', 'x,y,z -y,x,z y,-x,z -x,-y,z'],
  ['I 41', 80, 'I', 'x,y,z -y+1/2,x,z+3/4 y+1/2,-x,z+3/4 -x,-y,z'],
  ['P 4 2 2', 89, 'P', 'x,y,z -y,x,z y,-x,z x,-y,-z -x,y,-z -x,-y,z y,x,-z -y,-x,-z'],
  ['P 4 21 2', 90, 'P', 'x,y,z -y+1/2,x+1/2,z y+1/2,-x+1/2,z x+1/2,-y+1/2,-z -x+1/2,y+1/2,-z -x,-y,z y,x,-z -y,-x,-z'],
  ['P 41 2 2', 91, 'P', 'x,y,z -y,x,z+1/4 y,-x,z+3/4 x,-y,-z+1/2 -x,y,-z -x,-y,z+1/2 y,x,-z+3/4 -y,-x,-z+1/4'],
  ['P 41 21 2', 92, 'P', 'x,y,z -y+1/2,x+1/2,z+1/4 y+1/2,-x+1/2,z+3/4 x+1/2,-y+1/2,-z+3/4 -x+1/2,y+1/2,-z+1/4 -x,-y,z+1/2 y,x,-z -y,-x,-z+1/2'],
  ['P 42 2 2', 93, 'P', 'x,y,z -y,x,z+1/2 y,-x,z+1/2 x,-y,-z -x,y,-z -x,-y,z y,x,-z+1/2 -y,-x,-z+1/2'],
  ['P 42 21 2', 94, 'P', 'x,y,z -y+1/2,x+1/2,z+1/2 y+1/2,-x+1/2,z+1/2 x+1/2,-y+1/2,-z+1/2 -x+1/2,y+1/2,-z+1/2 -x,-y,z y,x,-z -y,-x,-z'],
  ['P 43 2 2', 95, 'P', 'x,y,z -y,x,z+3/4 y,-x,z+1/4 x,-y,-z+1/2 -x,y,-z -x,-y,z+1/2 y,x,-z+1/4 -y,-x,-z+3/4'],
  ['P 43 21 2', 96, 'P', 'x,y,z -y+1/2,x+1/2,z+3/4 y+1/2,-x+1/2,z+1/4 x+1/2,-y+1/2,-z+1/4 -x+1/2,y+1/2,-z+3/4 -x,-y,z+1/2 y,x,-z -y,-x,-z+1/2'],
  ['I 4 2 2', 97, 'I', 'x,y,z -y,x,z y,-x,z x,-y,-z -x,y,-z -x,-y,z y,x,-z -y,-x,-z'],
  ['I 41 2 2', 98, 'I', 'x,y,z -y+1/2,x,z+3/4 y+1/2,-x,z+3/4 x+1/2,-y,-z+3/4 -x+1/2,y,-z+3/4 -x,-y,z y,x,-z -y,-x,-z'],
  ['P 3', 143, 'P', 'x,y,z -y,x-y,z -x+y,-x,z'],
  ['P 31', 144, 'P', 'x,y,z -y,x-y,z+1/3 -x+y,-x,z+2/3'],
  ['P 32', 145, 'P', 'x,y,z -y,x-y,z+2/3 -x+y,-x,z+1/3'],
  ['H 3', 146, 'R', 'x,y,z -y,x-y,z -x+y,-x,z'],
  ['R 3', 146, 'P', 'x,y,z z,x,y y,z,x'],
  ['P 3 1 2', 149, 'P', 'x,y,z -y,x-y,z -x+y,-x,z -y,-x,-z -x+y,y,-z x,x-y,-z'],
  ['P 3 2 1', 150, 'P', 'x,y,z -y,x-y,z -x+y,-x,z x-y,-y,-z -x,-x+y,-z y,x,-z'],
  ['P 31 1 2', 151, 'P', 'x,y,z -y,x-y,z+1/3 -x+y,-x,z+2/3 -y,-x,-z+2/3 -x+y,y,-z+1/3 x,x-y,-z'],
  ['P 31 2 1', 152, 'P', 'x,y,z -y,x-y,z+1/3 -x+y,-x,z+2/3 x-y,-y,-z+2/3 -x,-x+y,-z+1/3 y,x,-z'],
  ['P 32 1 2', 153, 'P', 'x,y,z -y,x-y,z+2/3 -x+y,-x,z+1/3 -y,-x,-z+1/3 -x+y,y,-z+2/3 x,x-y,-z'],
  ['P 32 2 1', 154, 'P', 'x,y,z -y,x-y,z+2/3 -x+y,-x,z+1/3 x-y,-y,-z+1/3 -x,-x+y,-z+2/3 y,x,-z'],
  ['H 3 2', 155, 'R', 'x,y,z -y,x-y,z -x+y,-x,z x-y,-y,-z -x,-x+y,-z y,x,-z'],
  ['R 3 2', 155, 'P', 'x,y,z z,x,y y,z,x -y,-x,-z -z,-y,-x -x,-z,-y'],
  ['P 6', 168, 'P', 'x,y,z x-y,x,z y,-x+y,z -y,x-y,z -x+y,-x,z -x,-y,z'],
  ['P 61', 169, 'P', 'x,y,z x-y,x,z+1/6 y,-x+y,z+5/6 -y,x-y,z+1/3 -x+y,-x,z+2/3 -x,-y,z+1/2'],
  ['P 65', 170, 'P', 'x,y,z x-y,x,z+5/6 y,-x+y,z+1/6 -y,x-y,z+2/3 -x+y,-x,z+1/3 -x,-y,z+1/2'],
  ['P 62', 171, 'P', 'x,y,z x-y,x,z+1/3 y,-x+y,z+2/3 -y,x-y,z+2/3 -x+y,-x,z+1/3 -x,-y,z'],
  ['P 64', 172, 'P', 'x,y,z x-y,x,z+2/3 y,-x+y,z+1/3 -y,x-y,z+1/3 -x+y,-x,z+2/3 -x,-y,z'],
  ['P 63', 173, 'P', 'x,y,z x-y,x,z+1/2 y,-x+y,z+1/2 -y,x-y,z -x+y,-x,z -x,-y,z+1/2'],
  ['P 6 2 2', 177, 'P', 'x,y,z x-y,x,z y,-x+y,z -y,x-y,z -x+y,-x,z x-y,-y,-z -x,-x+y,-z -x,-y,z y,x,-z -y,-x,-z -x+y,y,-z x,x-y,-z'],
  ['P 61 2 2', 178, 'P', 'x,y,z x-y,x,z+1/6 y,-x+y,z+5/6 -y,x-y,z+1/3 -x+y,-x,z+2/3 x-y,-y,-z -x,-x+y,-z+2/3 -x,-y,z+1/2 y,x,-z+1/3 -y,-x,-z+5/6 -x+y,y,-z+1/2 x,x-y,-z+1/6'],
  ['P 65 2 2', 179, 'P', 'x,y,z x-y,x,z+5/6 y,-x+y,z+1/6 -y,x-y,z+2/3 -x+y,-x,z+1/3 x-y,-y,-z -x,-x+y,-z+1/3 -x,-y,z+1/2 y,x,-z+2/3 -y,-x,-z+1/6 -x+y,y,-z+1/2 x,x-y,-z+5/6'],
  ['P 62 2 2', 180, 'P', 'x,y,z x-y,x,z+1/3 y,-x+y,z+2/3 -y,x-y,z+2/3 -x+y,-x,z+1/3 x-y,-y,-z -x,-x+y,-z+1/3 -x,-y,z y,x,-z+2/3 -y,-x,-z+2/3 -x+y,y,-z x,x-y,-z+1/3'],
  ['P 64 2 2', 181, 'P', 'x,y,z x-y,x,z+2/3 y,-x+y,z+1/3 -y,x-y,z+1/3 -x+y,-x,z+2/3 x-y,-y,-z -x,-x+y,-z+2/3 -x,-y,z y,x,-z+1/3 -y,-x,-z+1/3 -x+y,y,-z x,x-y,-z+2/3'],
  ['P 63 2 2', 182, 'P', 'x,y,z x-y,x,z+1/2 y,-x+y,z+1/2 -y,x-y,z -x+y,-x,z x-y,-y,-z -x,-x+y,-z -x,-y,z+1/2 y,x,-z -y,-x,-z+1/2 -x+y,y,-z+1/2 x,x-y,-z+1/2'],
  ['P 2 3', 195, 'P', 'x,y,z z,x,y y,z,x -y,-z,x z,-x,-y -y,z,-x -z,-x,y -z,x,-y y,-z,-x x,-y,-z -x,y,-z -x,-y,z'],
  ['F 2 3', 196, 'F', 'x,y,z z,x,y y,z,x -y,-z,x z,-x,-y -y,z,-x -z,-x,y -z,x,-y y,-z,-x x,-y,-z -x,y,-z -x,-y,z'],
  ['I 2 3', 197, 'I', 'x,y,z z,x,y y,z,x -y,-z,x z,-x,-y -y,z,-x -z,-x,y -z,x,-y y,-z,-x x,-y,-z -x,y,-z -x,-y,z'],
  ['P 21 3', 198, 'P', 'x,y,z z,x,y y,z,x -y+1/2,-z,x+1/2 z+1/2,-x+1/2,-y -y,z+1/2,-x+1/2 -z+1/2,-x,y+1/2 -z,x+1/2,-y+1/2 y+1/2,-z+1/2,-x x+1/2,-y+1/2,-z -x,y+1/2,-z+1/2 -x+1/2,-y,z+1/2'],
  ['I 21 3', 199, 'I', 'x,y,z z,x,y y,z,x -y,-z+1/2,x z,-x,-y+1/2 -y+1/2,z,-x -z,-x+1/2,y -z+1/2,x,-y y,-z,-x+1/2 x,-y,-z+1/2 -x+1/2,y,-z -x,-y+1/2,z'],
  ['P 4 3 2', 207, 'P', 'x,y,z x,-z,y x,z,-y z,y,-x -z,y,x -y,x,z y,-x,z z,x,y y,z,x -y,-z,x z,-x,-y -y,z,-x -z,-x,y -z,x,-y y,-z,-x x,-y,-z -x,y,-z -x,-y,z y,x,-z -y,-x,-z z,-y,x -z,-y,-x -x,z,y -x,-z,-y'],
  ['P 42 3 2', 208, 'P', 'x,y,z x+1/2,-z+1/2,y+1/2 x+1/2,z+1/2,-y+1/2 z+1/2,y+1/2,-x+1/2 -z+1/2,y+1/2,x+1/2 -y+1/2,x+1/2,z+1/2 y+1/2,-x+1/2,z+1/2 z,x,y y,z,x -y,-z,x z,-x,-y -y,z,-x -z,-x,y -z,x,-y y,-z,-x x,-y,-z -x,y,-z -x,-y,z y+1/2,x+1/2,-z+1/2 -y+1/2,-x+1/2,-z+1/2 z+1/2,-y+1/2,x+1/2 -z+1/2,-y+1/2,-x+1/2 -x+1/2,z+1/2,y+1/2 -x+1/2,-z+1/2,-y+1/2'],
  ['F 4 3 2', 209, 'F', 'x,y,z x,-z,y x,z,-y z,y,-x -z,y,x -y,x,z y,-x,z z,x,y y,z,x -y,-z,x z,-x,-y -y,z,-x -z,-x,y -z,x,-y y,-z,-x x,-y,-z -x,y,-z -x,-y,z y,x,-z -y,-x,-z z,-y,x -z,-y,-x -x,z,y -x,-z,-y'],
  ['F 41 3 2', 210, 'F', 'x,y,z x+1/4,-z+1/4,y+1/4 x+1/4,z+1/4,-y+1/4 z+1/4,y+1/4,-x+1/4 -z+1/4,y+1/4,x+1/4 -y+1/4,x+1/4,z+1/4 y+1/4,-x+1/4,z+1/4 z,x,y y,z,x -y,-z,x z,-x,-y -y,z,-x -z,-x,y -z,x,-y y,-z,-x x,-y,-z -x,y,-z -x,-y,z y+1/4,x+1/4,-z+1/4 -y+1/4,-x+1/4,-z+1/4 z+1/4,-y+1/4,x+1/4 -z+1/4,-y+1/4,-x+1/4 -x+1/4,z+1/4,y+1/4 -x+1/4,-z+1/4,-y+1/4'],
  ['I 4 3 2', 211, 'I', 'x,y,z x,-z,y x,z,-y z,y,-x -z,y,x -y,x,z y,-x,z z,x,y y,z,x -y,-z,x z,-x,-y -y,z,-x -z,-x,y -z,x,-y y,-z,-x x,-y,-z -x,y,-z -x,-y,z y,x,-z -y,-x,-z z,-y,x -z,-y,-x -x,z,y -x,-z,-y'],
  ['P 43 3 2', 212, 'P', 'x,y,z x+3/4,-z+3/4,y+1/4 x+1/4,z+3/4,-y+3/4 z+1/4,y+3/4,-x+3/4 -z+3/4,y+1/4,x+3/4 -y+3/4,x+1/4,z+3/4 y+3/4,-x+3/4,z+1/4 z,x,y y,z,x -y+1/2,-z,x+1/2 z+1/2,-x+1/2,-y -y,z+1/2,-x+1/2 -z+1/2,-x,y+1/2 -z,x+1/2,-y+1/2 y+1/2,-z+1/2,-x x+1/2,-y+1/2,-z -x,y+1/2,-z+1/2 -x+1/2,-y,z+1/2 y+1/4,x+3/4,-z+3/4 -y+1/4,-x+1/4,-z+1/4 z+3/4,-y+3/4,x+1/4 -z+1/4,-y+1/4,-x+1/4 -x+3/4,z+1/4,y+3/4 -x+1/4,-z+1/4,-y+1/4'],
  ['P 41 3 2', 213, 'P', 'x,y,z x+1/4,-z+1/4,y+3/4 x+3/4,z+1/4,-y+1/4 z+3/4,y+1/4,-x+1/4 -z+1/4,y+3/4,x+1/4 -y+1/4,x+3/4,z+1/4 y+1/4,-x+1/4,z+3/4 z,x,y y,z,x -y+1/2,-z,x+1/2 z+1/2,-x+1/2,-y -y,z+1/2,-x+1/2 -z+1/2,-x,y+1/2 -z,x+1/2,-y+1/2 y+1/2,-z+1/2,-x x+1/2,-y+1/2,-z -x,y+1/2,-z+1/2 -x+1/2,-y,z+1/2 y+3/4,x+1/4,-z+1/4 -y+3/4,-x+3/4,-z+3/4 z+1/4,-y+1/4,x+3/4 -z+3/4,-y+3/4,-x+3/4 -x+1/4,z+3/4,y+1/4 -x+3/4,-z+3/4,-y+3/4'],
  ['I 41 3 2', 214, 'I', 'x,y,z x+1/4,-z+1/4,y+3/4 x+1/4,z+3/4,-y+3/4 z+1/4,y+3/4,-x+3/4 -z+1/4,y+3/4,x+1/4 -y+1/4,x+3/4,z+1/4 y+1/4,-x+1/4,z+3/4 z,x,y y,z,x -y,-z+1/2,x z,-x,-y+1/2 -y+1/2,z,-x -z,-x+1/2,y -z+1/2,x,-y y,-z,-x+1/2 x,-y,-z+1/2 -x+1/2,y,-z -x,-y+1/2,z y+1/4,x+3/4,-z+3/4 -y+1/4,-x+1/4,-z+1/4 z+1/4,-y+1/4,x+3/4 -z+1/4,-y+1/4,-x+1/4 -x+1/4,z+3/4,y+1/4 -x+1/4,-z+1/4,-y+1/4'],
  ['I 1 2 1', 5, 'I', 'x,y,z -x,y,-z'],
  ['P 2 21 21', 18, 'P', 'x,y,z x,-y,-z -x,y+1/2,-z+1/2 -x,-y+1/2,z+1/2'],
  ['P 21 2 21', 18, 'P', 'x,y,z x+1/2,-y,-z+1/2 -x,y,-z -x+1/2,-y,z+1/2'],
  ['B 1 1 2', 5, 'B', 'x,y,z -x,-y,z'],
  ['P 21 2 2', 17, 'P', 'x,y,z x+1/2,-y,-z -x,y,-z -x+1/2,-y,z'],
  ['I 1 21 1', 5, 'I', 'x,y,z -x,y+1/2,-z'],
  ['P 1 1 21', 4, 'P', 'x,y,z -x,-y,z+1/2'],
  ['P 2 21 2', 17, 'P', 'x,y,z x,-y+1/2,-z -x,y+1/2,-z -x,-y,z'],
  ['C 1 21 1', 5, 'C', 'x,y,z -x+1/2,y,-z'],
  ['P 21 21 2 A', 18, 'P', 'x,y,z x+1/2,-y,-z -x,y+1/2,-z -x+1/2,-y+1/2,z'],
]

// An operator on fractional coordinates: its rotation's nine numbers by rows, then its shift's three, in cell edges
export type FractionalOperator = number[]

export interface SpaceGroup {
  name: string
  number: number
  // Every operator of the group within one cell, the centring's included, the identity first
  operators: FractionalOperator[]
}

// The number a shift's text reads as: a fraction such as 1/2 or a decimal, or NaN
function readShift(text: string) {
  const fraction = /^(\d+)\/(\d+)$/.exec(text)
  if (fraction) return Number(fraction[1]) / Number(fraction[2])
  return /^\d*\.?\d+$/.test(text) ? Number(text) : NaN
}

const axes = ['x', 'y', 'z']

// An operator's string, such as -x+1/2,y,-z or x-y,x,z+1/6, read as a fractional operator: each of its three parts,
// one for each coordinate it gives, a sum of signed terms, each a coordinate or a shift. Null where the string isn't
// one, as where a part names no coordinate
export function readOperator(text: string): FractionalOperator | null {
  const parts = text.replace(/\s+/g, '').toLowerCase().split(',')
  if (parts.length !== 3) return null
  const operator = new Array<number>(12).fill(0)
  for (let row = 0; row < 3; row++) {
    const terms = parts[row].match(/[+-]?[^+-]+/g)
    if (!terms || terms.join('') !== parts[row]) return null
    let named = false
    for (const term of terms) {
      const sign = term.startsWith('-') ? -1 : 1
      const body = term.replace(/^[+-]/, '')
      const axis = axes.indexOf(body)
      if (axis >= 0) {
        operator[row * 3 + axis] += sign
        named = true
        continue
      }
      const shift = readShift(body)
      if (!Number.isFinite(shift)) return null
      operator[9 + row] += sign * shift
    }
    if (!named) return null
  }
  return operator
}

// A shift brought into the cell, from 0 up to 1, as every whole cell's shift of an operator is the same operator's
// in another cell
function intoCell(shift: number) {
  const within = shift - Math.floor(shift)
  // A shift a rounding short of a whole cell is the cell's start
  return within > 1 - 1e-9 ? 0 : within
}

const found = new Map<string, SpaceGroup | null>()

// The symbol as compared: its spaces made single and its letters capitals
function symbolKey(name: string) {
  return name.trim().replace(/\s+/g, ' ').toUpperCase()
}

const byName = new Map(groups.map((row) => [symbolKey(row[0]), row]))

// A group by the symbol the PDB writes for it, its operators each composed with each of its centring's translations,
// or null for a symbol the table doesn't hold
export function spaceGroupNamed(name: string): SpaceGroup | null {
  const key = symbolKey(name)
  const known = found.get(key)
  if (known !== undefined) return known
  const row = byName.get(key)
  let group: SpaceGroup | null = null
  if (row) {
    const [symbol, number, centring, written] = row
    const own = written.split(' ').map(readOperator)
    const shifts = ['0,0,0', ...(centrings[centring] ?? [])].map((shift) => shift.split(',').map(readShift))
    const operators: FractionalOperator[] = []
    for (const shift of shifts) {
      for (const operator of own) {
        if (!operator) continue
        const moved = [...operator]
        for (let axis = 0; axis < 3; axis++) moved[9 + axis] = intoCell(operator[9 + axis] + shift[axis])
        operators.push(moved)
      }
    }
    group = { name: symbol, number, operators }
  }
  found.set(key, group)
  return group
}

// Every symbol the table holds, in its order
export function spaceGroupNames(): string[] {
  return groups.map((row) => row[0])
}
