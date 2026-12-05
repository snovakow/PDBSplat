// Where an entry's pieces are drawn: a list of operators, each a rotation and a shift, the first of them the identity,
// and the pieces, each one chain of the structure under one operator, holding those of the chain's runs the operator
// is applied to. A plain entry has the identity alone and a piece for each chain, which holds all of it. An assembly
// the entry's file defines has an operator for each copy it builds, its pieces copy by copy, each copy's in the order
// of the structure's chains, and each copy's chains named as the RCSB's assembly files name them. A crystal's lattice
// has an operator for each of its space group's operators in each cell of a block of cells, its pieces likewise copy
// by copy, each copy's chains named by the group's operator and the cell, as a crystal's symmetry mates are named. A
// strand has an operator for each copy of the entry laid end to end along its duplex, each the move from one copy to
// the next applied once more than the one before

import { vdwRadii } from './elements.ts'
import { neighbourGrid, sphereGrid } from './neighbours.ts'
import type { Spread, StructureBounds } from './bounds.ts'
import { spaceGroupNamed, type SpaceGroup } from './spaceGroups.ts'
import type { Assemblies, Crystal, Structure } from './structure.ts'

// The floats of an operator: its rotation's nine numbers by rows, then its shift's three
export const operatorSize = 12

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]

// The pieces, numbered from 1, as a plain entry's chains are from their first, so that 0 is no piece: each one's
// chain, operator, the runs of its chain it holds in the chain's order, or null for all of them, and its name, the
// chain's own for a plain entry's piece and for an assembly's first copy
export interface PlacedPieces {
  // How many there are, so that the columns hold one more, for the piece 0 that's none
  count: number
  chain: Uint32Array
  operator: Uint32Array
  runs: (Uint32Array | null)[]
  names: string[]
}

export interface Placements {
  operators: Float64Array
  // Each operator's inverse, which takes what it placed back into the piece's own frame
  inverses: Float64Array
  // Whether each operator is the identity, number for number, which leaves what it places as it was
  identities: Uint8Array
  pieces: PlacedPieces
  // Whether they're the plain entry's: the identity alone, each chain whole in a piece of its own, in the chains' order
  plain: boolean
  // How many pieces draw one chain at most
  copies: number
}

// How many times the placements draw a chain at most, which what's sized by the instances drawn is sized by
export function copiesOf(placements: Placements) {
  return placements.copies
}

// The operators from their floats, each marked where it's the identity
function operatorsOf(matrices: readonly (readonly number[])[]) {
  const operators = new Float64Array(matrices.length * operatorSize)
  const inverses = new Float64Array(matrices.length * operatorSize)
  const identities = new Uint8Array(matrices.length)
  matrices.forEach((matrix, k) => {
    operators.set(matrix, k * operatorSize)
    invertInto(matrix, inverses, k * operatorSize)
    let same = true
    for (let at = 0; at < operatorSize && same; at++) same = matrix[at] === identity[at]
    identities[k] = same ? 1 : 0
  })
  return { operators, inverses, identities }
}

const plainFound = new WeakMap<object, Placements>()

// A plain entry's placements: the identity, and a piece for each chain in the chains' order, holding all its runs. The
// same object comes back for the same chains
export function plainPlacements(structure: Pick<Structure, 'chains'>): Placements {
  const { chains } = structure
  const found = plainFound.get(chains)
  if (found) return found
  const placements = makePlain(chains)
  plainFound.set(chains, placements)
  return placements
}

function makePlain(chains: Structure['chains']): Placements {
  const count = chains.count
  const chain = new Uint32Array(count + 1)
  for (let k = 0; k < count; k++) chain[k + 1] = k
  return {
    ...operatorsOf([identity]),
    pieces: {
      count,
      chain,
      operator: new Uint32Array(count + 1),
      runs: new Array<Uint32Array | null>(count + 1).fill(null),
      names: ['', ...chains.name],
    },
    plain: true,
    copies: 1,
  }
}

// The operators' IDs an item of a list names: a range of whole numbers such as 1-60, or one ID
function expandItem(item: string): string[] {
  if (item === '') return []
  const range = /^(\d+)-(\d+)$/.exec(item)
  if (!range) return [item]
  const first = Number(range[1])
  const last = Number(range[2])
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, k) => String(first + k))
}

// The operators an operator expression builds copies by, each copy as the IDs of the operators it's composed of: a list
// such as 1, 1,2,3, (1-60) or (1,2,5), an operator for each copy, or a product of lists such as (1-5)(61-88), a copy
// for every pairing of one operator of each list, the first list's outermost. A copy of a product is placed by its
// operators composed in the order they're written, so that the last is applied first, as the RCSB's own assembly
// files place them
export function expandExpression(expression: string): string[][] {
  const text = expression.replace(/\s+/g, '')
  const groups = text.includes('(') ? [...text.matchAll(/\(([^)]*)\)/g)].map((match) => match[1]) : [text]
  let copies: string[][] = [[]]
  for (const group of groups) {
    const ids = group.split(',').flatMap(expandItem)
    copies = copies.flatMap((copy) => ids.map((id) => [...copy, id]))
  }
  return groups.length > 0 ? copies.filter((copy) => copy.length > 0) : []
}

// An operator composed with another, a·b, which applies b first
export function compose(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(operatorSize)
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      out[row * 3 + column] =
        a[row * 3] * b[column] + a[row * 3 + 1] * b[3 + column] + a[row * 3 + 2] * b[6 + column]
    }
    out[9 + row] = a[row * 3] * b[9] + a[row * 3 + 1] * b[10] + a[row * 3 + 2] * b[11] + a[9 + row]
  }
  return out
}

// An operator's inverse, by the rotation's adjugate, as a file's rotation may not be orthonormal to its last digit
export function invert(m: readonly number[]): number[] {
  const out = new Array<number>(operatorSize)
  invertInto(m, out, 0)
  return out
}

// Writes an operator's inverse among the numbers given, from a place
function invertInto(m: readonly number[], out: { [index: number]: number }, at: number) {
  const [a, b, c, d, e, f, g, h, i] = m
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  out[at] = (e * i - f * h) / det
  out[at + 1] = (c * h - b * i) / det
  out[at + 2] = (b * f - c * e) / det
  out[at + 3] = (f * g - d * i) / det
  out[at + 4] = (a * i - c * g) / det
  out[at + 5] = (c * d - a * f) / det
  out[at + 6] = (d * h - e * g) / det
  out[at + 7] = (b * g - a * h) / det
  out[at + 8] = (a * e - b * d) / det
  for (let row = 0; row < 3; row++) {
    const r = at + row * 3
    out[at + 9 + row] = -(out[r] * m[9] + out[r + 1] * m[10] + out[r + 2] * m[11])
  }
}

// The operators an assembly's expressions name, by their IDs: those whose twelve numbers are all finite, as one with a
// number missing places nothing
function knownOperators(assemblies: Assemblies) {
  const known = new Map<string, number[]>()
  for (const { id, matrix } of assemblies.operators) {
    let finite = matrix.length === operatorSize
    for (let at = 0; at < operatorSize && finite; at++) finite = Number.isFinite(matrix[at])
    if (finite) known.set(id, matrix)
  }
  return known
}

// An assembly's placements, or null where the file defines no assembly by that ID or it places nothing: a copy for
// each composition of operators its generators' expressions build, in the order they're first built, each copy holding
// the label chains every generator that builds it lists. A copy built by an operator that isn't known is left out.
// Each copy's pieces are its chains in the structure's order, each holding the runs of its label chains, and named as
// the RCSB's assembly files name a copy's chains: the first copy's by their own names, and each later copy's by its
// own followed by the IDs of the operators it's composed of, such as A-2 or A-1-62. The same object comes back for the
// same chains and assembly
export function assemblyPlacements(structure: Pick<Structure, 'assemblies' | 'chains' | 'runs'>, id: string): Placements | null {
  const { found } = foundFor(structure)
  const known = found.get(id)
  if (known !== undefined) return known
  const placements = makeAssembly(structure, id)
  found.set(id, placements)
  return placements
}

// Keeps the placements an assembly was found to make elsewhere, as a loader's worker finds those of an entry drawn only
// as one assembly to frame it, so that the same chains and assembly give them without working them out again
export function keepAssemblyPlacements(structure: Pick<Structure, 'assemblies' | 'chains'>, id: string, placements: Placements) {
  foundFor(structure).found.set(id, placements)
}

const assembliesFound = new WeakMap<object, { assemblies: Assemblies; found: Map<string, Placements | null> }>()

// The placements found so far for a structure's chains and assemblies
function foundFor(structure: Pick<Structure, 'assemblies' | 'chains'>) {
  let byId = assembliesFound.get(structure.chains)
  if (byId?.assemblies !== structure.assemblies) {
    byId = { assemblies: structure.assemblies, found: new Map() }
    assembliesFound.set(structure.chains, byId)
  }
  return byId
}

function makeAssembly(structure: Pick<Structure, 'assemblies' | 'chains' | 'runs'>, id: string): Placements | null {
  const { assemblies, chains, runs } = structure
  const known = knownOperators(assemblies)
  // Each copy by the IDs of the operators it's composed of: its operator, a lone operator as it stands, and the label
  // lists of the generators that build it
  const copies = new Map<string, { matrix: readonly number[]; lists: (readonly string[])[] }>()
  for (const generator of assemblies.generators) {
    if (generator.assembly !== id) continue
    for (const ids of expandExpression(generator.expression)) {
      const key = ids.join('-')
      const copy = copies.get(key)
      if (copy) {
        if (!copy.lists.includes(generator.labels)) copy.lists.push(generator.labels)
        continue
      }
      const matrices = ids.map((name) => known.get(name))
      if (matrices.some((matrix) => matrix === undefined)) continue
      const matrix =
        matrices.length === 1 ? (matrices[0] ?? identity) : matrices.reduce<number[]>((product, next) => compose(product, next ?? identity), identity)
      copies.set(key, { matrix, lists: [generator.labels] })
    }
  }
  // Each run's place among the chains' runs, which lists them chain by chain, and each label chain's runs, so that a
  // copy's runs are gathered from its labels and put in the chains' order, rather than sought among every chain's
  const order = new Uint32Array(runs.count)
  for (let k = 0; k < chains.runs.length; k++) order[chains.runs[k]] = k
  const byLabel = new Map<string, number[]>()
  for (let run = 0; run < runs.count; run++) {
    const listed = byLabel.get(runs.label[run])
    if (listed) listed.push(run)
    else byLabel.set(runs.label[run], [run])
  }
  // The pieces the label chains listed make, one for each chain they hold runs of, in the chains' order, with the runs
  // it holds, or null where it holds them all. They're worked out once for each generator's list, which every copy it
  // alone builds shares, as a whole cell's hundred thousand copies come from a few thousand generators
  const piecesOf = (labels: Iterable<string>) => {
    const held: number[] = []
    for (const label of new Set(labels)) for (const run of byLabel.get(label) ?? []) held.push(run)
    held.sort((a, b) => order[a] - order[b])
    const made: { chain: number; runs: Uint32Array | null }[] = []
    for (let from = 0; from < held.length; ) {
      const c = runs.chain[held[from]]
      let to = from + 1
      while (to < held.length && runs.chain[held[to]] === c) to++
      made.push({ chain: c, runs: to - from === chains.firstRun[c + 1] - chains.firstRun[c] ? null : Uint32Array.from(held.slice(from, to)) })
      from = to
    }
    return made
  }
  const listPieces = new Map<readonly string[], ReturnType<typeof piecesOf>>()
  const chain: number[] = [0]
  const operator: number[] = [0]
  const heldRuns: (Uint32Array | null)[] = [null]
  const names: string[] = ['']
  const matrices: (readonly number[])[] = [identity]
  let first = true
  for (const [key, { matrix, lists }] of copies) {
    matrices.push(matrix)
    let made = lists.length === 1 ? listPieces.get(lists[0]) : piecesOf(lists.flat())
    if (!made) {
      made = piecesOf(lists[0])
      listPieces.set(lists[0], made)
    }
    for (const piece of made) {
      chain.push(piece.chain)
      operator.push(matrices.length - 1)
      heldRuns.push(piece.runs)
      names.push(first ? chains.name[piece.chain] : `${chains.name[piece.chain]}-${key}`)
    }
    first = false
  }
  if (chain.length === 1) return null
  const perChain = new Map<number, number>()
  for (let piece = 1; piece < chain.length; piece++) perChain.set(chain[piece], (perChain.get(chain[piece]) ?? 0) + 1)
  return {
    ...operatorsOf(matrices),
    pieces: { count: chain.length - 1, chain: Uint32Array.from(chain), operator: Uint32Array.from(operator), runs: heldRuns, names },
    plain: false,
    copies: Math.max(...perChain.values()),
  }
}

// The runs a piece holds, in its chain's order
export function pieceRuns(structure: Pick<Structure, 'chains'>, pieces: PlacedPieces, piece: number): ArrayLike<number> {
  const held = pieces.runs[piece]
  if (held) return held
  const { chains } = structure
  const chain = pieces.chain[piece]
  return chains.runs.subarray(chains.firstRun[chain], chains.firstRun[chain + 1])
}

// How far two operators' rotations, and their shifts in ångströms, may differ and still be taken for the same: a
// file's numbers have six decimals, and its shifts reach a few hundred ångströms
const sameRotation = 1e-3
const sameShift = 1e-2

// The width of the cells shifts are sorted into to find those alike, in ångströms: wider than sameShift, so that two
// shifts taken for the same lie in neighbouring cells
const shiftCell = 4 * sameShift

// Whether two sets of placements draw the same picture once the structure is posed by its own spread, as it's framed:
// the same pieces, each the same runs of the same chain, whatever their order, each placed by an operator of the other's
// after one rigid move common to all of them, which the pose takes away. The pieces are matched as sets, since an
// assembly may build in another order the copies a lattice's block builds, as one of a space group's turns about the
// cell's origin does
export function samePicture(structure: Pick<Structure, 'chains'>, a: Placements, b: Placements) {
  const count = a.pieces.count
  if (count !== b.pieces.count) return false
  if (count === 0) return true
  const partOf = (placements: Placements, piece: number) =>
    `${placements.pieces.chain[piece]}:${Array.from(pieceRuns(structure, placements.pieces, piece)).join(' ')}`
  const operatorOf = (placements: Placements, operator: number) =>
    Array.from(placements.operators.subarray(operator * operatorSize, (operator + 1) * operatorSize))
  const cellOf = (shift: number) => Math.floor(shift / shiftCell)
  // b's pieces by their part and the cell their operator's shift lies in
  const bParts: string[] = ['']
  const bOperators = Array.from({ length: b.operators.length / operatorSize }, (_, operator) => operatorOf(b, operator))
  const cells = new Map<string, number[]>()
  for (let piece = 1; piece <= count; piece++) {
    const part = partOf(b, piece)
    bParts.push(part)
    const operator = bOperators[b.pieces.operator[piece]]
    const key = `${part} ${cellOf(operator[9])} ${cellOf(operator[10])} ${cellOf(operator[11])}`
    const found = cells.get(key)
    if (found) found.push(piece)
    else cells.set(key, [piece])
  }
  const aParts = Array.from({ length: count + 1 }, (_, piece) => (piece === 0 ? '' : partOf(a, piece)))
  const aOperators = Array.from({ length: a.operators.length / operatorSize }, (_, operator) => operatorOf(a, operator))
  const alike = (x: readonly number[], y: readonly number[]) =>
    x.every((value, k) => Math.abs(value - y[k]) <= (k < 9 ? sameRotation : sameShift))
  // Whether a move takes each of a's pieces onto one of b's, each of b's taken once
  const matches = (move: number[]) => {
    const taken = new Uint8Array(count + 1)
    const moved = new Map<number, number[]>()
    for (let piece = 1; piece <= count; piece++) {
      const operator = a.pieces.operator[piece]
      let placed = moved.get(operator)
      if (!placed) {
        placed = compose(move, aOperators[operator])
        moved.set(operator, placed)
      }
      const [x, y, z] = [cellOf(placed[9]), cellOf(placed[10]), cellOf(placed[11])]
      let found = 0
      for (let dx = -1; dx <= 1 && !found; dx++) {
        for (let dy = -1; dy <= 1 && !found; dy++) {
          for (let dz = -1; dz <= 1 && !found; dz++) {
            for (const other of cells.get(`${aParts[piece]} ${x + dx} ${y + dy} ${z + dz}`) ?? []) {
              if (taken[other] === 0 && alike(placed, bOperators[b.pieces.operator[other]])) {
                found = other
                break
              }
            }
          }
        }
      }
      if (!found) return false
      taken[found] = 1
    }
    return true
  }
  // The move is the one that takes a's first piece onto a piece of b's of the same part, b's first tried first
  const first = invert(aOperators[a.pieces.operator[1]])
  for (let piece = 1; piece <= count; piece++) {
    if (bParts[piece] === aParts[1] && matches(compose(bOperators[b.pieces.operator[piece]], first))) return true
  }
  return false
}

// An assembly the panel offers, by its ID, and as it's listed, such as "1: 60-meric"
export interface AssemblyChoice {
  id: string
  label: string
}

const choicesFound = new WeakMap<Assemblies, { crystal: Crystal; choices: AssemblyChoice[] }>()

// Whether placements draw the picture of a block of the crystal's lattice, as an assembly of a space group's turns
// about the cell's origin draws its one cell. Only a block of as many pieces is built to be compared
function drawsLattice(structure: Pick<Structure, 'crystal' | 'chains'>, placements: Placements) {
  const crystal = crystalOf(structure)
  if (!crystal) return false
  const perCell = crystal.group.operators.length * structure.chains.count
  for (let a = 1; a <= mostCells; a++) {
    for (let b = 1; b <= mostCells; b++) {
      for (let c = 1; c <= mostCells; c++) {
        if (a * b * c * perCell !== placements.pieces.count) continue
        const block = latticePlacements(structure, [a, b, c])
        if (block && samePicture(structure, block, placements)) return true
      }
    }
  }
  return false
}

// The assemblies the panel offers beside the asymmetric unit, in the file's order: each that places something and draws
// a picture neither the asymmetric unit, a block of the crystal's lattice, nor an assembly before it does, as one that
// places each chain once where it stands, or that moves the whole entry rigidly, draws the asymmetric unit's own, and
// one made of a space group's turns about the cell's origin draws what Lattice draws on one cell. One that leaves a
// chain out is a picture of its own. They're found once for the assemblies and the crystal a structure holds
export function assemblyChoices(structure: Pick<Structure, 'assemblies' | 'chains' | 'runs' | 'crystal'>): AssemblyChoice[] {
  const { assemblies, crystal } = structure
  // An entry always drawn as one assembly is offered no other
  if (assemblies.only !== undefined) return []
  const found = choicesFound.get(assemblies)
  if (found?.crystal === crystal) return found.choices
  const choices: AssemblyChoice[] = []
  const drawn = [plainPlacements(structure)]
  for (const { id, oligomers } of assemblies.list) {
    const placements = assemblyPlacements(structure, id)
    if (!placements || drawn.some((other) => samePicture(structure, other, placements)) || drawsLattice(structure, placements)) continue
    drawn.push(placements)
    choices.push({ id, label: oligomers ? `${id}: ${oligomers}` : id })
  }
  choicesFound.set(assemblies, { crystal, choices })
  return choices
}

// The methods of an experiment on a crystal, whose cell and space group are the crystal's. An entry solved otherwise,
// by NMR or electron microscopy, may still write a cell of 1 Å in P 1, which is no crystal
const crystalMethods = new Set(['X-RAY DIFFRACTION', 'NEUTRON DIFFRACTION', 'ELECTRON CRYSTALLOGRAPHY', 'POWDER DIFFRACTION'])

// The least volume a cell of edges of one ångström may have, as a share of the cube's, for it to be taken for one: a
// cell flattened to none comes out a rounding above nought, and the flattest crystal's is above a tenth
const leastVolume = 1e-6

// The matrix and shift that take a place in ångströms to its place in the cell's edges, as the PDB builds them from a
// cell: a along x, b in the xy plane, and c making the rest, the inverse of the matrix whose columns are the edges.
// Null for a cell with no volume, or with a number missing
export function fractionalOf(lengths: readonly number[], angles: readonly number[]): number[] | null {
  const [a, b, c] = lengths
  const [cosAlpha, cosBeta, cosGamma] = angles.map((angle) => Math.cos((angle * Math.PI) / 180))
  const sinGamma = Math.sin((angles[2] * Math.PI) / 180)
  const volume = Math.sqrt(1 - cosAlpha ** 2 - cosBeta ** 2 - cosGamma ** 2 + 2 * cosAlpha * cosBeta * cosGamma)
  if (!(a > 0 && b > 0 && c > 0 && volume > leastVolume && sinGamma > 0)) return null
  const edges = [a, b * cosGamma, c * cosBeta, 0, b * sinGamma, (c * (cosAlpha - cosBeta * cosGamma)) / sinGamma, 0, 0, (c * volume) / sinGamma, 0, 0, 0]
  return invert(edges)
}

// Whether a matrix and shift can be inverted, as one whose numbers are all finite and whose rotation has volume can
function invertible(m: readonly number[]) {
  const [a, b, c, d, e, f, g, h, i] = m
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  return m.every(Number.isFinite) && Math.abs(det) > 0
}

// A crystal whose lattice can be built: its space group, and the matrices and shifts that take a place in ångströms to
// its place in the cell's edges and back
export interface KnownCrystal {
  group: SpaceGroup
  fractional: number[]
  cartesian: number[]
}

const crystalsFound = new WeakMap<Crystal, KnownCrystal | null>()

// The crystal an entry's file gives, where its lattice draws a picture of its own: an entry solved as a crystal, its
// space group one the table knows with more than one operator, as a lattice of one operator's copies on a single cell
// draws what the entry alone does, and a cell with volume. The file's own fractional transform is taken where it gives
// one, as the word on where its atoms lie in the cell, and one built from the cell otherwise. Null for any other
export function crystalOf(structure: Pick<Structure, 'crystal'>): KnownCrystal | null {
  const { crystal } = structure
  const known = crystalsFound.get(crystal)
  if (known !== undefined) return known
  const group = spaceGroupNamed(crystal.spaceGroup)
  const solved = crystal.methods.some((method) => crystalMethods.has(method.toUpperCase()))
  const fromCell = fractionalOf(crystal.lengths, crystal.angles)
  const own = crystal.fractional && invertible(crystal.fractional) ? crystal.fractional : null
  const fractional = own ?? fromCell
  const found = group && group.operators.length > 1 && solved && fromCell && fractional ? { group, fractional, cartesian: invert(fractional) } : null
  crystalsFound.set(crystal, found)
  return found
}

// The cells a lattice's block holds along each of the cell's edges, a, b and c, and the most along any
export type Block = readonly [number, number, number]
const mostCells = 3

const latticesFound = new WeakMap<object, Map<string, Placements | null>>()

// A crystal's lattice over a block of cells, or null where the entry gives no crystal: a copy for each of the space
// group's operators in each cell of the block, the cells with their place along c changing fastest and along a slowest,
// and the operators in the group's order within each, the first the entry itself. A copy's operator is the group's on
// the places in the cell's edges, shifted by its cell, taken there and back by the fractional transform; its shift is
// never brought into the cell, so that each operator's copies stand in a block of their own, as the operator puts them.
// Each copy holds every chain whole, each named as a crystal's symmetry mate is, by its chain, the operator's number
// and the cell, from 555 for the first along each edge, such as A-2_565. The same object comes back for the same chains
// and block
export function latticePlacements(structure: Pick<Structure, 'crystal' | 'chains'>, block: Block): Placements | null {
  const { chains } = structure
  const crystal = crystalOf(structure)
  if (!crystal) return null
  const cells = block.map((count) => Math.min(mostCells, Math.max(1, Math.round(count))))
  const key = `${cells.join(' ')} ${structure.crystal.spaceGroup}`
  let byBlock = latticesFound.get(chains)
  const known = byBlock?.get(key)
  if (known !== undefined) return known
  const { group, fractional, cartesian } = crystal
  const matrices: number[][] = [identity]
  const chain: number[] = [0]
  const operator: number[] = [0]
  const names: string[] = ['']
  for (let i = 0; i < cells[0]; i++) {
    for (let j = 0; j < cells[1]; j++) {
      for (let k = 0; k < cells[2]; k++) {
        group.operators.forEach((within, o) => {
          const first = i === 0 && j === 0 && k === 0 && o === 0
          const shifted = [...within.slice(0, 9), within[9] + i, within[10] + j, within[11] + k]
          matrices.push(first ? identity : compose(cartesian, compose(shifted, fractional)))
          for (let c = 0; c < chains.count; c++) {
            chain.push(c)
            operator.push(matrices.length - 1)
            names.push(first ? chains.name[c] : `${chains.name[c]}-${o + 1}_${5 + i}${5 + j}${5 + k}`)
          }
        })
      }
    }
  }
  const placements: Placements | null =
    chain.length === 1
      ? null
      : {
          ...operatorsOf(matrices),
          pieces: {
            count: chain.length - 1,
            chain: Uint32Array.from(chain),
            operator: Uint32Array.from(operator),
            runs: new Array<Uint32Array | null>(chain.length).fill(null),
            names,
          },
          plain: false,
          copies: matrices.length - 1,
        }
  if (!byBlock) {
    byBlock = new Map()
    latticesFound.set(chains, byBlock)
  }
  byBlock.set(key, placements)
  return placements
}

// The most copies of an entry a strand holds
export const mostCopies = 50

const strandsFound = new WeakMap<object, WeakMap<object, Map<number, Placements>>>()

// An entry repeated end to end, each copy placed by the move from one copy to the next applied once more than the copy
// before, the move's powers, the first the entry itself, or null for one copy. Each copy holds every chain whole, each
// named by its chain and the copy's number, such as A-2. The same object comes back for the same chains, move and count
export function strandPlacements(structure: Pick<Structure, 'chains'>, next: readonly number[], count: number): Placements | null {
  const copies = Math.min(mostCopies, Math.max(1, Math.round(count)))
  if (copies === 1) return null
  const { chains } = structure
  let byMove = strandsFound.get(chains)
  let byCount = byMove?.get(next)
  const known = byCount?.get(copies)
  if (known) return known
  const matrices: number[][] = [identity]
  const chain: number[] = [0]
  const operator: number[] = [0]
  const names: string[] = ['']
  let power = identity
  for (let copy = 0; copy < copies; copy++) {
    if (copy > 0) power = compose(next, power)
    matrices.push(power)
    for (let c = 0; c < chains.count; c++) {
      chain.push(c)
      operator.push(copy + 1)
      names.push(copy === 0 ? chains.name[c] : `${chains.name[c]}-${copy + 1}`)
    }
  }
  const placements: Placements = {
    ...operatorsOf(matrices),
    pieces: {
      count: chain.length - 1,
      chain: Uint32Array.from(chain),
      operator: Uint32Array.from(operator),
      runs: new Array<Uint32Array | null>(chain.length).fill(null),
      names,
    },
    plain: false,
    copies,
  }
  if (!byMove) {
    byMove = new WeakMap()
    strandsFound.set(chains, byMove)
  }
  if (!byCount) {
    byCount = new Map()
    byMove.set(next, byCount)
  }
  byCount.set(copies, placements)
  return placements
}

// Copies of an entry laid end to end along its duplex: the move from one copy to the next, and how many
export interface Strand {
  next: readonly number[]
  copies: number
}

// The placements an Assembly choice, Lattice and Copies draw: for an entry always drawn as one assembly, that one,
// whatever they're set to; otherwise the assembly's where the panel offers it; otherwise, with the entry on its
// asymmetric unit, the crystal's lattice over the block of cells where Lattice is on, given as its block, and the entry
// gives a crystal; otherwise the strand of copies Copies lays where the entry holds a duplex, given as its move and
// count; and otherwise the plain entry's
export function placementsFor(
  structure: Pick<Structure, 'assemblies' | 'chains' | 'runs' | 'crystal'>,
  assembly: string,
  lattice: Block | null = null,
  strand: Strand | null = null,
): Placements {
  const { only } = structure.assemblies
  if (only !== undefined) return assemblyPlacements(structure, only) ?? plainPlacements(structure)
  const offered = assembly !== '' && assemblyChoices(structure).some((choice) => choice.id === assembly)
  if (offered) return assemblyPlacements(structure, assembly) ?? plainPlacements(structure)
  const latticed = lattice ? latticePlacements(structure, lattice) : null
  if (latticed) return latticed
  return (strand ? strandPlacements(structure, strand.next, strand.copies) : null) ?? plainPlacements(structure)
}

// Writes the operator that takes what one operator places into the frame of another's: the second's inverse after the
// first, so that a copy by the first lies there as it lies beside the copy by the second
export function relativeOperator(placements: Placements, first: number, second: number, out: { [index: number]: number }) {
  const { operators, inverses } = placements
  const a = second * operatorSize
  const b = first * operatorSize
  for (let row = 0; row < 3; row++) {
    const x = inverses[a + row * 3]
    const y = inverses[a + row * 3 + 1]
    const z = inverses[a + row * 3 + 2]
    for (let column = 0; column < 3; column++) {
      out[row * 3 + column] = x * operators[b + column] + y * operators[b + 3 + column] + z * operators[b + 6 + column]
    }
    out[9 + row] = x * operators[b + 9] + y * operators[b + 10] + z * operators[b + 11] + inverses[a + 9 + row]
  }
}

// Writes a point placed by an operator
export function placePoint(
  operators: Float64Array,
  operator: number,
  from: ArrayLike<number>,
  fromAt: number,
  to: { [index: number]: number },
  toAt: number,
) {
  const o = operator * operatorSize
  const x = from[fromAt]
  const y = from[fromAt + 1]
  const z = from[fromAt + 2]
  for (let row = 0; row < 3; row++) {
    to[toAt + row] =
      operators[o + row * 3] * x + operators[o + row * 3 + 1] * y + operators[o + row * 3 + 2] * z + operators[o + 9 + row]
  }
}

// Writes a covariance, [xx, xy, xz, yy, yz, zz], turned by an operator's rotation R as R Σ Rᵀ
export function placeCovariance(
  operators: Float64Array,
  operator: number,
  from: ArrayLike<number>,
  fromAt: number,
  to: { [index: number]: number },
  toAt: number,
) {
  const o = operator * operatorSize
  const xx = from[fromAt]
  const xy = from[fromAt + 1]
  const xz = from[fromAt + 2]
  const yy = from[fromAt + 3]
  const yz = from[fromAt + 4]
  const zz = from[fromAt + 5]
  // Each row of R Σ, then that taken against each row of R
  const r = operators
  const a0 = r[o] * xx + r[o + 1] * xy + r[o + 2] * xz
  const a1 = r[o] * xy + r[o + 1] * yy + r[o + 2] * yz
  const a2 = r[o] * xz + r[o + 1] * yz + r[o + 2] * zz
  const b0 = r[o + 3] * xx + r[o + 4] * xy + r[o + 5] * xz
  const b1 = r[o + 3] * xy + r[o + 4] * yy + r[o + 5] * yz
  const b2 = r[o + 3] * xz + r[o + 4] * yz + r[o + 5] * zz
  const c0 = r[o + 6] * xx + r[o + 7] * xy + r[o + 8] * xz
  const c1 = r[o + 6] * xy + r[o + 7] * yy + r[o + 8] * yz
  const c2 = r[o + 6] * xz + r[o + 7] * yz + r[o + 8] * zz
  to[toAt] = a0 * r[o] + a1 * r[o + 1] + a2 * r[o + 2]
  to[toAt + 1] = a0 * r[o + 3] + a1 * r[o + 4] + a2 * r[o + 5]
  to[toAt + 2] = a0 * r[o + 6] + a1 * r[o + 7] + a2 * r[o + 8]
  to[toAt + 3] = b0 * r[o + 3] + b1 * r[o + 4] + b2 * r[o + 5]
  to[toAt + 4] = b0 * r[o + 6] + b1 * r[o + 7] + b2 * r[o + 8]
  to[toAt + 5] = c0 * r[o + 6] + c1 * r[o + 7] + c2 * r[o + 8]
}

// Writes a direction turned by an operator's rotation alone, as a ray's is taken into a piece's own frame by an inverse
export function turnDirection(
  operators: Float64Array,
  operator: number,
  from: ArrayLike<number>,
  fromAt: number,
  to: { [index: number]: number },
  toAt: number,
) {
  const o = operator * operatorSize
  const x = from[fromAt]
  const y = from[fromAt + 1]
  const z = from[fromAt + 2]
  for (let row = 0; row < 3; row++) {
    to[toAt + row] = operators[o + row * 3] * x + operators[o + row * 3 + 1] * y + operators[o + row * 3 + 2] * z
  }
}

// How near two atoms that different copies place lie, in ångströms, to be taken for one atom at one place: twice the
// farthest apart such copies were found, 0.052 Å between a zinc's on 10IC's axes (0.018 Å between 2BUK's calciums
// and waters), under a third of the nearest that two different atoms of different copies come, 0.351 Å on 1M4X, where
// they clash, and a tenth of the shortest bond
export const samePlace = 0.1

// A key that operators placing alike share: the rotation to a millionth and the shift to a ten-thousandth of an
// ångström, finer than a file writes its coordinates
export function operatorKey(operator: ArrayLike<number>) {
  let key = ''
  for (let k = 0; k < operatorSize; k++) key += `${Math.round(operator[k] * (k < 9 ? 1e6 : 1e4))} `
  return key
}

// Each residue's sphere in its chain's own frame, about the middle of the box of its atoms, kept beside the structure's
// residues
interface ResidueSpheres {
  middles: Float64Array
  reaches: Float64Array
}

const residueSpheresFound = new WeakMap<object, ResidueSpheres>()

// Writes one residue's sphere among the middles and reaches given, at the residue's place, leaving an empty one's be
export function writeResidueSphere(
  { atoms, residues }: Pick<Structure, 'atoms' | 'residues'>,
  residue: number,
  middles: Float64Array,
  reaches: Float64Array,
) {
  const { positions } = atoms
  let lowX = Infinity
  let lowY = Infinity
  let lowZ = Infinity
  let highX = -Infinity
  let highY = -Infinity
  let highZ = -Infinity
  for (let atom = residues.firstAtom[residue]; atom < residues.firstAtom[residue + 1]; atom++) {
    const x = positions[atom * 3]
    const y = positions[atom * 3 + 1]
    const z = positions[atom * 3 + 2]
    lowX = Math.min(lowX, x)
    lowY = Math.min(lowY, y)
    lowZ = Math.min(lowZ, z)
    highX = Math.max(highX, x)
    highY = Math.max(highY, y)
    highZ = Math.max(highZ, z)
  }
  if (lowX > highX) return
  middles[residue * 3] = (lowX + highX) / 2
  middles[residue * 3 + 1] = (lowY + highY) / 2
  middles[residue * 3 + 2] = (lowZ + highZ) / 2
  reaches[residue] = Math.hypot(highX - lowX, highY - lowY, highZ - lowZ) / 2
}

export function residueSpheres({ atoms, residues }: Pick<Structure, 'atoms' | 'residues'>): ResidueSpheres {
  const known = residueSpheresFound.get(residues)
  if (known) return known
  const middles = new Float64Array(residues.count * 3)
  const reaches = new Float64Array(residues.count)
  for (let residue = 0; residue < residues.count; residue++) writeResidueSphere({ atoms, residues }, residue, middles, reaches)
  const found = { middles, reaches }
  residueSpheresFound.set(residues, found)
  return found
}

// The atoms the operators put at one place, kept beside the placements with the entry they place: for each piece, as
// pairs of rows, each atom it places within samePlace of an atom that a piece under an earlier operator places, beside
// that atom, or null where it places none
const coincidencesFound = new WeakMap<Placements, { structure: object; pairs: (Uint32Array | null)[] }>()

// Finds the atoms the operators put at one place, whichever atoms are shown. Two copies matter only by how one lies in
// the other's frame, so each pair of parts placed alike is searched once: a piece's atoms taken into the frame of a
// piece under an earlier operator whose sphere its own meets, residue by residue as their spheres reach that piece's,
// and looked for among the atoms that piece holds there
function coincidences(structure: Pick<Structure, 'atoms' | 'residues' | 'runs' | 'chains'>, placements: Placements) {
  const known = coincidencesFound.get(placements)
  if (known && known.structure === structure) return known.pairs
  const { atoms, residues, runs } = structure
  const { positions } = atoms
  const { pieces } = placements
  const { middles: residueMiddles, reaches: residueReaches } = residueSpheres(structure)
  // Each piece's part, which pieces holding the same runs share, and its sphere in its own frame, about the middle of
  // the box of its residues' spheres, found once for each part; and each piece's middle placed
  const parts = Array.from({ length: pieces.count + 1 }, (_, piece) => pieces.runs[piece]?.join(' ') ?? `chain ${pieces.chain[piece]}`)
  const partSpheres = new Map<string, number[]>()
  const middles = new Float64Array((pieces.count + 1) * 3)
  const reaches = new Float64Array(pieces.count + 1).fill(-1)
  const placed = new Float64Array((pieces.count + 1) * 3)
  const reaching: number[] = []
  const held = new Uint8Array(runs.count)
  for (let piece = 1; piece <= pieces.count; piece++) {
    let sphere = partSpheres.get(parts[piece])
    if (!sphere) {
      const own = pieceRuns(structure, pieces, piece)
      const low = [Infinity, Infinity, Infinity]
      const high = [-Infinity, -Infinity, -Infinity]
      for (let k = 0; k < own.length; k++) {
        held[own[k]] = 1
        for (let residue = runs.firstResidue[own[k]]; residue < runs.firstResidue[own[k] + 1]; residue++) {
          for (let axis = 0; axis < 3; axis++) {
            low[axis] = Math.min(low[axis], residueMiddles[residue * 3 + axis] - residueReaches[residue])
            high[axis] = Math.max(high[axis], residueMiddles[residue * 3 + axis] + residueReaches[residue])
          }
        }
      }
      sphere = [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2, low[0] > high[0] ? -1 : Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]) / 2]
      partSpheres.set(parts[piece], sphere)
    }
    if (sphere[3] < 0) continue
    for (let axis = 0; axis < 3; axis++) middles[piece * 3 + axis] = sphere[axis]
    reaches[piece] = sphere[3]
    placePoint(placements.operators, pieces.operator[piece], middles, piece * 3, placed, piece * 3)
    reaching.push(piece)
  }
  const members: number[] = []
  for (let run = 0; run < runs.count; run++) {
    if (held[run] === 1) for (let atom = runs.firstAtom[run]; atom < runs.firstAtom[run + 1]; atom++) members.push(atom)
  }
  // The atoms in their chains' own frame, and the pieces by their placed spheres
  const grid = neighbourGrid(positions, samePlace, members)
  const near = sphereGrid(placed, reaches, reaching)
  const holds = (piece: number, run: number) => pieces.runs[piece]?.includes(run) ?? runs.chain[run] === pieces.chain[piece]
  const searched = new Map<string, number[]>()
  const relative = new Float64Array(operatorSize)
  const point = new Float64Array(3)
  // The pair under way: the atom looked for, the piece it's looked for in, and where its pairs go
  let looked = 0
  let other = 0
  let found: number[] = []
  const visit = (atom: number) => {
    if (holds(other, residues.run[atoms.residue[atom]])) found.push(looked, atom)
  }
  const search = (piece: number) => {
    const at = other * 3
    const within = reaches[other] + samePlace
    const own = pieceRuns(structure, pieces, piece)
    for (let k = 0; k < own.length; k++) {
      for (let residue = runs.firstResidue[own[k]]; residue < runs.firstResidue[own[k] + 1]; residue++) {
        placePoint(relative, 0, residueMiddles, residue * 3, point, 0)
        const reach = within + residueReaches[residue]
        if ((point[0] - middles[at]) ** 2 + (point[1] - middles[at + 1]) ** 2 + (point[2] - middles[at + 2]) ** 2 > reach * reach) continue
        for (let atom = residues.firstAtom[residue]; atom < residues.firstAtom[residue + 1]; atom++) {
          placePoint(relative, 0, positions, atom * 3, point, 0)
          looked = atom
          grid.forEachWithin(point[0], point[1], point[2], visit)
        }
      }
    }
  }
  const pairs: (Uint32Array | null)[] = new Array<Uint32Array | null>(pieces.count + 1).fill(null)
  const piecePairs: number[] = []
  for (const piece of reaching) {
    const operator = pieces.operator[piece]
    const at = piece * 3
    piecePairs.length = 0
    near.forEachMeeting(placed[at], placed[at + 1], placed[at + 2], reaches[piece] + samePlace, (candidate) => {
      if (pieces.operator[candidate] >= operator) return
      relativeOperator(placements, operator, pieces.operator[candidate], relative)
      const key = `${parts[piece]}|${parts[candidate]}|${operatorKey(relative)}`
      let pairsFound = searched.get(key)
      if (!pairsFound) {
        other = candidate
        found = []
        search(piece)
        pairsFound = found
        searched.set(key, pairsFound)
      }
      for (const row of pairsFound) piecePairs.push(row)
    })
    if (piecePairs.length > 0) pairs[piece] = Uint32Array.from(piecePairs)
  }
  coincidencesFound.set(placements, { structure, pairs })
  return pairs
}

// Each set of placements' atoms left out, by the atoms shown they were found for
const leftOutFound = new WeakMap<Placements, WeakMap<Uint8Array, (Uint32Array | null)[]>>()

// The atoms each piece leaves out of those shown, by their rows in order, or null where it leaves none out: each atom
// it places at one place with a shown atom that a piece under an earlier operator places, whether a copy of the same
// atom, as on an assembly's axis, or of another, so that each place is drawn once, by the earliest operator. Which is
// kept depends only on the operators' order and the atoms shown, among which alone a pair counts, so that no atom
// drawn is left out for one that isn't. The entry's own placements leave none out, as they place each atom once, and
// atoms the entry itself writes at one place stand, as a pair under one operator isn't one the operators made. An
// entry drawn only as its assembly, a cell, is outside the rule: its operators pack different molecules side by side
// rather than turn copies of one about shared axes, so two of its atoms within the tolerance are two real atoms where
// the packing let molecules clash, a protein's on a lipid's, at distances running down to almost none, with no gap
// such as an assembly's shows between the copies that coincide and the atoms that only clash, and both are drawn
export function copiesLeftOut(
  structure: Pick<Structure, 'atoms' | 'residues' | 'runs' | 'chains' | 'assemblies'>,
  placements: Placements,
  shown: Uint8Array,
): (Uint32Array | null)[] {
  const { pieces } = placements
  if (placements.plain || structure.assemblies.only !== undefined) return new Array<Uint32Array | null>(pieces.count + 1).fill(null)
  let byShown = leftOutFound.get(placements)
  const known = byShown?.get(shown)
  if (known) return known
  const pairs = coincidences(structure, placements)
  const left = pairs.map((found) => {
    if (!found) return null
    const rows: number[] = []
    for (let k = 0; k < found.length; k += 2) if (shown[found[k]] && shown[found[k + 1]]) rows.push(found[k])
    if (rows.length === 0) return null
    rows.sort((a, b) => a - b)
    return Uint32Array.from(rows.filter((row, k) => k === 0 || row !== rows[k - 1]))
  })
  if (!byShown) {
    byShown = new WeakMap()
    leftOutFound.set(placements, byShown)
  }
  byShown.set(shown, left)
  return left
}

// Whether an atom is among those a piece leaves out, given in order
export function leavesOut(left: Uint32Array | null, atom: number) {
  if (!left) return false
  let low = 0
  let high = left.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (left[middle] < atom) low = middle + 1
    else high = middle
  }
  return left[low] === atom
}

// Writes a piece's placed atoms among the atoms at the given rows, run by run, but those it leaves out of them: their
// rows into the atoms given, and their places, as placePoint places them, into the places given, which hold a piece's
// most. Gives how many there are
function placePieceAtoms(
  structure: Pick<Structure, 'chains' | 'runs' | 'atoms'>,
  placements: Placements,
  piece: number,
  mask: Uint8Array,
  left: Uint32Array | null,
  atoms: Uint32Array,
  places: Float64Array,
) {
  const { runs } = structure
  const { positions } = structure.atoms
  const { pieces, operators, identities } = placements
  const operator = pieces.operator[piece]
  const inPlace = identities[operator] === 1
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
  const held = pieceRuns(structure, pieces, piece)
  let count = 0
  for (let k = 0; k < held.length; k++) {
    const run = held[k]
    for (let atom = runs.firstAtom[run]; atom < runs.firstAtom[run + 1]; atom++) {
      if (!mask[atom] || leavesOut(left, atom)) continue
      const x = positions[atom * 3]
      const y = positions[atom * 3 + 1]
      const z = positions[atom * 3 + 2]
      atoms[count] = atom
      places[count * 3] = inPlace ? x : r0 * x + r1 * y + r2 * z + t0
      places[count * 3 + 1] = inPlace ? y : r3 * x + r4 * y + r5 * z + t1
      places[count * 3 + 2] = inPlace ? z : r6 * x + r7 * y + r8 * z + t2
      count++
    }
  }
  return count
}

// A share just short of one, which a squared distance is held under before the root is passed by, so that rounding
// never passes by an atom that reaches farthest
const nearlyOne = 1 - 1e-9

// How far a piece's bound is widened, in ångströms, so that rounding never passes by a piece that reaches farthest
const boundSlack = 1e-6

// The atoms of one part, or of one piece that leaves atoms out, among those at the rows given: how many, their mean,
// their scatter about it (xx, xy, xz, yy, yz, zz) and the farthest any reaches from it, its own radius added
interface Tally {
  count: number
  mean: [number, number, number]
  scatter: Spread
  reach: number
}

// Tallies the atoms given by their places, the first count of them
function tallyOf(atoms: Uint32Array, places: Float64Array, count: number, radii: ArrayLike<number>, element: ArrayLike<number>): Tally {
  let x = 0
  let y = 0
  let z = 0
  for (let k = 0; k < count; k++) {
    x += places[k * 3]
    y += places[k * 3 + 1]
    z += places[k * 3 + 2]
  }
  const share = count > 0 ? 1 / count : 0
  const mean: Tally['mean'] = [x * share, y * share, z * share]
  const scatter: Spread = [0, 0, 0, 0, 0, 0]
  let reach = 0
  for (let k = 0; k < count; k++) {
    const dx = places[k * 3] - mean[0]
    const dy = places[k * 3 + 1] - mean[1]
    const dz = places[k * 3 + 2] - mean[2]
    scatter[0] += dx * dx
    scatter[1] += dx * dy
    scatter[2] += dx * dz
    scatter[3] += dy * dy
    scatter[4] += dy * dz
    scatter[5] += dz * dz
    // The reach need only bound the atoms, so one whose centre lies within it less its own radius is passed by
    const within = reach - radii[element[atoms[k]]]
    if (!(within > 0 && dx * dx + dy * dy + dz * dz < within * within)) {
      reach = Math.max(reach, Math.hypot(dx, dy, dz) + radii[element[atoms[k]]])
    }
  }
  return { count, mean, scatter, reach }
}

// The tally of several tallies' atoms together, its reach bounding theirs: each scatter moved to the shared mean
function joinedTally(tallies: Tally[]): Tally {
  let count = 0
  let x = 0
  let y = 0
  let z = 0
  for (const tally of tallies) {
    count += tally.count
    x += tally.count * tally.mean[0]
    y += tally.count * tally.mean[1]
    z += tally.count * tally.mean[2]
  }
  const share = count > 0 ? 1 / count : 0
  const mean: Tally['mean'] = [x * share, y * share, z * share]
  const scatter: Spread = [0, 0, 0, 0, 0, 0]
  let reach = 0
  for (const tally of tallies) {
    if (tally.count === 0) continue
    const dx = tally.mean[0] - mean[0]
    const dy = tally.mean[1] - mean[1]
    const dz = tally.mean[2] - mean[2]
    const n = tally.count
    scatter[0] += tally.scatter[0] + n * dx * dx
    scatter[1] += tally.scatter[1] + n * dx * dy
    scatter[2] += tally.scatter[2] + n * dx * dz
    scatter[3] += tally.scatter[3] + n * dy * dy
    scatter[4] += tally.scatter[4] + n * dy * dz
    scatter[5] += tally.scatter[5] + n * dz * dz
    reach = Math.max(reach, Math.hypot(dx, dy, dz) + tally.reach)
  }
  return { count, mean, scatter, reach }
}

// The bounds of the placed copies of the atoms at the given rows, but those the pieces leave out of them, worked out
// exactly, as the bounds of an entry's own atoms are. Each run's atoms are tallied once, a part's tally is joined from
// its runs', and each piece moves its part's tally by its operator, which turns the scatter and keeps the reach; a
// piece that leaves atoms out is tallied alone. The radius then places, atom by atom, only the pieces whose tally could
// reach past the farthest atom found, the farthest-reaching first, as holding every copy's atoms would take far more
// room than placing a few again takes time
export function placedBounds(structure: Structure, rows: ArrayLike<number>, placements: Placements): StructureBounds {
  const mask = new Uint8Array(structure.atoms.count)
  for (let i = 0; i < rows.length; i++) mask[rows[i]] = 1
  const radii = vdwRadii(structure.elements)
  const { element } = structure.atoms
  const { pieces, operators, identities } = placements
  const { firstAtom } = structure.runs
  const left = copiesLeftOut(structure, placements, mask)
  let most = 0
  for (let piece = 1; piece <= pieces.count; piece++) {
    const held = pieceRuns(structure, pieces, piece)
    let size = 0
    for (let k = 0; k < held.length; k++) size += firstAtom[held[k] + 1] - firstAtom[held[k]]
    most = Math.max(most, size)
  }
  const atoms = new Uint32Array(most)
  const places = new Float64Array(most * 3)
  // Each piece's tally, shared by the pieces of one part, and whether it's tallied where the piece puts it
  const tallies: Tally[] = []
  const tallyOfPiece = new Uint32Array(pieces.count + 1)
  const placedTally = new Uint8Array(pieces.count + 1)
  const partTally = new Map<Uint32Array | number, number>()
  // Each run's tally, in the structure's own frame, made when a part first holds the run
  const { positions } = structure.atoms
  const runTallies: (Tally | undefined)[] = []
  const runTally = (run: number) => {
    let count = 0
    for (let atom = firstAtom[run]; atom < firstAtom[run + 1]; atom++) {
      if (!mask[atom]) continue
      atoms[count] = atom
      places[count * 3] = positions[atom * 3]
      places[count * 3 + 1] = positions[atom * 3 + 1]
      places[count * 3 + 2] = positions[atom * 3 + 2]
      count++
    }
    return tallyOf(atoms, places, count, radii, element)
  }
  for (let piece = 1; piece <= pieces.count; piece++) {
    const leaves = left[piece]
    const key = pieces.runs[piece] ?? pieces.chain[piece]
    let index = leaves ? undefined : partTally.get(key)
    if (index === undefined) {
      if (leaves) {
        const count = placePieceAtoms(structure, placements, piece, mask, leaves, atoms, places)
        index = tallies.push(tallyOf(atoms, places, count, radii, element)) - 1
        placedTally[piece] = 1
      } else {
        const held = pieceRuns(structure, pieces, piece)
        const parts: Tally[] = []
        for (let k = 0; k < held.length; k++) parts.push((runTallies[held[k]] ??= runTally(held[k])))
        index = tallies.push(joinedTally(parts)) - 1
        partTally.set(key, index)
      }
    }
    tallyOfPiece[piece] = index
  }
  // Each piece's tally moved by its operator: its mean, and its scatter turned
  const means = new Float64Array((pieces.count + 1) * 3)
  const placedMean = (piece: number) => {
    const { mean } = tallies[tallyOfPiece[piece]]
    const operator = pieces.operator[piece]
    if (placedTally[piece] === 1 || identities[operator] === 1) return mean
    const o = operator * operatorSize
    const [x, y, z] = mean
    return [
      operators[o] * x + operators[o + 1] * y + operators[o + 2] * z + operators[o + 9],
      operators[o + 3] * x + operators[o + 4] * y + operators[o + 5] * z + operators[o + 10],
      operators[o + 6] * x + operators[o + 7] * y + operators[o + 8] * z + operators[o + 11],
    ]
  }
  let count = 0
  let x = 0
  let y = 0
  let z = 0
  for (let piece = 1; piece <= pieces.count; piece++) {
    const n = tallies[tallyOfPiece[piece]].count
    const mean = placedMean(piece)
    means[piece * 3] = mean[0]
    means[piece * 3 + 1] = mean[1]
    means[piece * 3 + 2] = mean[2]
    x += n * mean[0]
    y += n * mean[1]
    z += n * mean[2]
    count += n
  }
  const share = count > 0 ? 1 / count : 1
  const center: StructureBounds['center'] = [x * share, y * share, z * share]
  // The spread: each piece's scatter, turned, and its mean's offset from the centre, weighed by its atoms
  const sums = [0, 0, 0, 0, 0, 0]
  const bounds = new Float64Array(pieces.count + 1)
  for (let piece = 1; piece <= pieces.count; piece++) {
    const tally = tallies[tallyOfPiece[piece]]
    if (tally.count === 0) {
      bounds[piece] = -Infinity
      continue
    }
    const dx = means[piece * 3] - center[0]
    const dy = means[piece * 3 + 1] - center[1]
    const dz = means[piece * 3 + 2] - center[2]
    const n = tally.count
    const operator = pieces.operator[piece]
    const turned = placedTally[piece] === 1 || identities[operator] === 1 ? tally.scatter : turnedScatter(tally.scatter, operators, operator * operatorSize)
    sums[0] += turned[0] + n * dx * dx
    sums[1] += turned[1] + n * dx * dy
    sums[2] += turned[2] + n * dx * dz
    sums[3] += turned[3] + n * dy * dy
    sums[4] += turned[4] + n * dy * dz
    sums[5] += turned[5] + n * dz * dz
    bounds[piece] = Math.hypot(dx, dy, dz) + tally.reach + boundSlack
  }
  // The radius: the pieces placed atom by atom, the farthest-reaching first, until none left could reach farther
  const order = Uint32Array.from({ length: pieces.count }, (_, k) => k + 1).sort((a, b) => bounds[b] - bounds[a])
  let radius = 0
  for (const piece of order) {
    if (bounds[piece] <= radius) break
    const placed = placePieceAtoms(structure, placements, piece, mask, left[piece], atoms, places)
    for (let k = 0; k < placed; k++) {
      const dx = places[k * 3] - center[0]
      const dy = places[k * 3 + 1] - center[1]
      const dz = places[k * 3 + 2] - center[2]
      // An atom whose centre lies well within the radius less its own is passed by without the slower root
      const within = radius - radii[element[atoms[k]]]
      if (!(within > 0 && dx * dx + dy * dy + dz * dz < within * within * nearlyOne)) {
        radius = Math.max(radius, Math.hypot(dx, dy, dz) + radii[element[atoms[k]]])
      }
    }
  }
  const spread: Spread = [sums[0] * share, sums[1] * share, sums[2] * share, sums[3] * share, sums[4] * share, sums[5] * share]
  return { center, radius, spread }
}

// A scatter turned by an operator's rotation, R S Rᵀ, the operator's numbers starting at the offset given
function turnedScatter(scatter: Spread, operators: Float64Array, o: number): Spread {
  const [xx, xy, xz, yy, yz, zz] = scatter
  // S Rᵀ, column by column: its column j is S times row j of R
  const column = (j: number) => {
    const a = operators[o + j * 3]
    const b = operators[o + j * 3 + 1]
    const c = operators[o + j * 3 + 2]
    return [xx * a + xy * b + xz * c, xy * a + yy * b + yz * c, xz * a + yz * b + zz * c]
  }
  const row = (i: number, v: number[]) => operators[o + i * 3] * v[0] + operators[o + i * 3 + 1] * v[1] + operators[o + i * 3 + 2] * v[2]
  const c0 = column(0)
  const c1 = column(1)
  const c2 = column(2)
  return [row(0, c0), row(0, c1), row(0, c2), row(1, c1), row(1, c2), row(2, c2)]
}
