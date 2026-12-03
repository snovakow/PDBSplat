// The atoms the surface and the field are made from: each shown atom once for each piece that places it, where it
// places it, but where a piece leaves it out as another places an atom there, up to a count of atoms beyond which
// neither draws anything, as each is made whole from every atom it takes
import { copiesLeftOut, leavesOut, pieceRuns, placePoint, type Placements } from '../pdb/placements.ts'
import type { ShownAtoms, Structure } from '../pdb/structure.ts'
import { lowerBound } from './pieces.ts'

// The most atoms the surface and the field are made from: more than the jumbo phage's 11,167,649, the most any example
// shows, so that every entry drawn whole is still drawn so, and an assembly of as many is drawn too
export const placedAtomLimit = 12_000_000

export interface PlacedAtoms {
  count: number
  // Each placed atom's place among the shown atoms, and its piece, or null where each shown atom is placed once where
  // it stands, as a plain entry's are
  shownIndex: Uint32Array | null
  pieces: Uint32Array | null
  centers: Float32Array
}

// Calls a visitor with each shown atom each piece places, but those it leaves out, piece by piece, by its place among
// the shown atoms
function eachPlaced(structure: Structure, shown: ShownAtoms, placements: Placements, visit: (i: number, piece: number) => void) {
  const { runs } = structure
  const rows = shown.rows.subarray(0, shown.count)
  const left = copiesLeftOut(structure, placements, shown.mask)
  for (let piece = 1; piece <= placements.pieces.count; piece++) {
    const held = pieceRuns(structure, placements.pieces, piece)
    for (let k = 0; k < held.length; k++) {
      const end = lowerBound(rows, runs.firstAtom[held[k] + 1])
      for (let i = lowerBound(rows, runs.firstAtom[held[k]]); i < end; i++) if (!leavesOut(left[piece], rows[i])) visit(i, piece)
    }
  }
}

const counted = new WeakMap<Placements, { shown: ShownAtoms; count: number }>()

// How many atoms the placements place of those shown, but those the pieces leave out
export function placedShownCount(structure: Structure, shown: ShownAtoms, placements: Placements) {
  if (placements.plain) return shown.count
  const last = counted.get(placements)
  if (last?.shown === shown) return last.count
  let count = 0
  const { runs } = structure
  const rows = shown.rows.subarray(0, shown.count)
  const left = copiesLeftOut(structure, placements, shown.mask)
  for (let piece = 1; piece <= placements.pieces.count; piece++) {
    const held = pieceRuns(structure, placements.pieces, piece)
    for (let k = 0; k < held.length; k++) {
      count += lowerBound(rows, runs.firstAtom[held[k] + 1]) - lowerBound(rows, runs.firstAtom[held[k]])
    }
    count -= left[piece]?.length ?? 0
  }
  counted.set(placements, { shown, count })
  return count
}

// Whether the placed atoms are too many for the surface and the field
export function tooManyPlaced(structure: Structure, shown: ShownAtoms, placements: Placements) {
  return placedShownCount(structure, shown, placements) > placedAtomLimit
}

// The shown atoms as the placements place them, each one's centre where its piece puts it
export function placeAtoms(structure: Structure, shown: ShownAtoms, placements: Placements): PlacedAtoms {
  const { positions } = structure.atoms
  if (placements.plain) {
    const centers = new Float32Array(shown.count * 3)
    for (let i = 0; i < shown.count; i++) {
      const atom = shown.rows[i]
      centers[i * 3] = positions[atom * 3]
      centers[i * 3 + 1] = positions[atom * 3 + 1]
      centers[i * 3 + 2] = positions[atom * 3 + 2]
    }
    return { count: shown.count, shownIndex: null, pieces: null, centers }
  }
  const count = placedShownCount(structure, shown, placements)
  const shownIndex = new Uint32Array(count)
  const pieces = new Uint32Array(count)
  const centers = new Float32Array(count * 3)
  let k = 0
  eachPlaced(structure, shown, placements, (i, piece) => {
    shownIndex[k] = i
    pieces[k] = piece
    placePoint(placements.operators, placements.pieces.operator[piece], positions, shown.rows[i] * 3, centers, k * 3)
    k++
  })
  return { count, shownIndex, pieces, centers }
}

// Takes a colour at an offset from its chain's hue to its piece's own, under Colour by chain: the shade it has, from
// the channel its chain's hue is brightest in, given the piece's hue, on whatever scale the colour is written in. A
// colour already in the piece's hue is left alone
export function recolorAt(color: { [index: number]: number }, at: number, recolors: Float32Array, piece: number) {
  const o = piece * 6
  if (recolors[o] === recolors[o + 3] && recolors[o + 1] === recolors[o + 4] && recolors[o + 2] === recolors[o + 5]) return
  let brightest = 0
  if (recolors[o + 1] > recolors[o + brightest]) brightest = 1
  if (recolors[o + 2] > recolors[o + brightest]) brightest = 2
  const shade = color[at + brightest] / recolors[o + brightest]
  for (let k = 0; k < 3; k++) color[at + k] = recolors[o + 3 + k] * shade
}
