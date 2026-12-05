import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Group, OrthographicCamera, Raycaster, Vector3 } from 'three'
import { defaultOptions } from '../src/options.ts'
import { measureBounds } from '../src/pdb/bounds.ts'
import { vdwRadii } from '../src/pdb/elements.ts'
import { mergeLevels, partLayer, wholeLayer } from '../src/pdb/merge.ts'
import {
  assemblyChoices,
  assemblyPlacements,
  copiesLeftOut,
  crystalOf,
  expandExpression,
  fractionalOf,
  latticePlacements,
  operatorSize,
  placeCovariance,
  placedBounds,
  placementsFor,
  placePoint,
  plainPlacements,
  samePlace,
  type Placements,
} from '../src/pdb/placements.ts'
import {
  defaultAtoms,
  noAssemblies,
  noCrystal,
  StructureBuilder,
  type Assemblies,
  type AtomRecord,
  type Crystal,
  type ShownChoice,
  type Structure,
} from '../src/pdb/structure.ts'
import { shownAtoms, shownChoice, type PickHit } from '../src/store.ts'
import type { TablePaint } from '../src/viewer/atomTable.ts'
import { covarianceSize } from '../src/viewer/ellipsoidGeometry.ts'
import { levels } from '../src/viewer/levels.ts'
import { keptLevel, pieceSphere, placedLevel, placedSphere, sphereSize, type DrawnLevel } from '../src/viewer/pieces.ts'
import { placeAtoms } from '../src/viewer/placedAtoms.ts'
import { SplatContent } from '../src/viewer/splatContent.ts'

// The placements: the operator expressions an assembly's generators write, the copies they build and the order their
// operators are composed in, the plain entry's, an operator's turn of a covariance, the choices Assembly offers, the
// bounds of what's placed, a pick on a copy, a copy's sphere, the part a piece draws where it holds only some of its
// chain's runs, the atoms the operators put at one place, drawn once, and a crystal's lattice over a block of cells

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
  residueName: 'ALA',
  residueNumber: 1,
  insertion: '',
  hydrogen: false,
  water: false,
  firstConformation: true,
  polymer: true,
}

// A structure of the atoms given, each the base atom with its changes, in order, and the assemblies its file defines
function structureOf(atoms: Partial<AtomRecord>[], assemblies: Assemblies = noAssemblies): Structure {
  const builder = new StructureBuilder()
  for (const changes of atoms) builder.add({ ...base, ...changes })
  builder.setAssemblies(assemblies)
  return builder.finish()
}

// The identity, and a half turn about z ten ångströms along x
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
const shiftedTurn = [-1, 0, 0, 0, -1, 0, 0, 0, 1, 10, 0, 0]

// A turn by an angle about an axis, by its rows, and a shift after it
function turn(axis: [number, number, number], angle: number, shift: [number, number, number]) {
  const length = Math.hypot(...axis)
  const [x, y, z] = axis.map((value) => value / length)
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

// A point placed by an operator's twelve numbers
function applied(matrix: readonly number[], point: readonly number[]) {
  return [0, 1, 2].map((row) => matrix[row * 3] * point[0] + matrix[row * 3 + 1] * point[1] + matrix[row * 3 + 2] * point[2] + matrix[9 + row])
}

// A point placed by one of the placements' operators
function placedBy(placements: Placements, operator: number, point: readonly number[]) {
  const out = [0, 0, 0]
  placePoint(placements.operators, operator, point, 0, out, 0)
  return out
}

function assertClose(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance: number, message = '') {
  assert.equal(actual.length, expected.length, message)
  for (let k = 0; k < expected.length; k++) {
    assert.ok(Math.abs(actual[k] - expected[k]) <= tolerance, `${message} value ${k}: ${actual[k]} for ${expected[k]}`)
  }
}

// Assemblies of a file, each by its ID, expression and label chains, with the operators listed
function assembliesOf(generators: [string, string, string[]][], operators: [string, number[]][]): Assemblies {
  const ids = [...new Set(generators.map(([id]) => id))]
  return {
    list: ids.map((id) => ({ id, oligomers: `${id}-meric` })),
    generators: generators.map(([assembly, expression, labels]) => ({ assembly, expression, labels })),
    operators: operators.map(([id, matrix]) => ({ id, matrix })),
  }
}

void test('expands lists, ranges and IDs, and a product as every pairing, the first list outermost', () => {
  assert.deepEqual(expandExpression('1'), [['1']])
  assert.deepEqual(expandExpression('P'), [['P']])
  assert.deepEqual(expandExpression('(1,2,5)'), [['1'], ['2'], ['5']])
  assert.deepEqual(expandExpression('1,2,3'), [['1'], ['2'], ['3']])
  assert.deepEqual(
    expandExpression('(1-60)'),
    Array.from({ length: 60 }, (_, k) => [String(k + 1)]),
  )
  // A long expression may be written across lines
  assert.deepEqual(expandExpression('(1-3,\n 7)'), [['1'], ['2'], ['3'], ['7']])
  const product = expandExpression('(1-5)(61-88)')
  assert.equal(product.length, 140)
  product.forEach((ids, k) => assert.deepEqual(ids, [String(1 + Math.floor(k / 28)), String(61 + (k % 28))]))
  assert.deepEqual(expandExpression('(X0)(1-3)'), [['X0', '1'], ['X0', '2'], ['X0', '3']])
  // An ID that only looks like a range is an ID
  assert.deepEqual(expandExpression('(1-A)'), [['1-A']])
  assert.deepEqual(expandExpression(''), [])
})

void test("a product's copies are its operators composed with the last applied first, each copy named for them", () => {
  // Five turns about z and twenty-eight about x, each with a shift, so that composing them in either order differs
  const operators: [string, number[]][] = []
  for (let i = 1; i <= 5; i++) operators.push([String(i), turn([0, 0, 1], i * 0.4, [i * 3, 0, 1])])
  for (let j = 61; j <= 88; j++) operators.push([String(j), turn([1, 0.5, 0], j * 0.1, [0, j * 2, -5])])
  const structure = structureOf([{}, { chain: 'B', labelChain: 'B', x: 4 }], assembliesOf([['1', '(1-5)(61-88)', ['A', 'B']]], operators))
  const placements = assemblyPlacements(structure, '1')
  assert.ok(placements)
  const { pieces } = placements
  assert.equal(pieces.count, 280)
  assert.equal(placements.operators.length, 141 * operatorSize)
  assert.equal(placements.copies, 140)
  const matrix = new Map(operators)
  const point = [3, -2, 7]
  for (let copy = 0; copy < 140; copy++) {
    const i = String(1 + Math.floor(copy / 28))
    const j = String(61 + (copy % 28))
    const outer = matrix.get(i)
    const inner = matrix.get(j)
    assert.ok(outer && inner)
    // Each copy's pieces are its chains in the structure's order, under one operator
    for (const [c, name] of ['A', 'B'].entries()) {
      const piece = 1 + copy * 2 + c
      assert.equal(pieces.chain[piece], c)
      assert.equal(pieces.operator[piece], copy + 1)
      assert.equal(pieces.runs[piece], null)
      assert.equal(pieces.names[piece], copy === 0 ? name : `${name}-${i}-${j}`)
    }
    assertClose(placedBy(placements, copy + 1, point), applied(outer, applied(inner, point)), 1e-9, `copy ${copy}`)
  }
  // The other order puts the copy somewhere else
  const [outer, inner] = [matrix.get('2'), matrix.get('70')]
  assert.ok(outer && inner)
  const copy = 28 + 9
  const otherOrder = applied(inner, applied(outer, point))
  assert.ok(Math.hypot(...placedBy(placements, copy + 1, point).map((value, k) => value - otherOrder[k])) > 1)
  assert.equal(pieces.names[1 + copy * 2], 'A-2-70')
})

void test('an operator with a number missing places nothing, and an assembly placing nothing has no placements', () => {
  const broken = [1, 0, 0, 0, 1, 0, 0, 0, Number.NaN, 0, 0, 0]
  const assemblies = assembliesOf(
    [
      ['1', '(1,2,3)', ['A']],
      ['2', '2', ['A']],
      ['3', '1', ['Z']],
    ],
    [
      ['1', identity],
      ['2', broken],
      ['3', shiftedTurn],
    ],
  )
  const structure = structureOf([{}], assemblies)
  const placements = assemblyPlacements(structure, '1')
  assert.ok(placements)
  assert.equal(placements.pieces.count, 2)
  assertClose(placements.operators.subarray(2 * operatorSize, 3 * operatorSize), shiftedTurn, 0)
  assert.deepEqual(placements.pieces.names, ['', 'A', 'A-3'])
  // The broken operator alone, and a label chain the structure doesn't have, place nothing
  assert.equal(assemblyPlacements(structure, '2'), null)
  assert.equal(assemblyPlacements(structure, '3'), null)
  assert.equal(assemblyPlacements(structure, '9'), null)
  assert.deepEqual(
    assemblyChoices(structure).map((choice) => choice.id),
    ['1'],
  )
})

void test("a plain entry's placements are the identity and a piece for each chain, holding all of it", () => {
  const structure = structureOf([{}, { chain: 'B', labelChain: 'B' }, { chain: 'B', labelChain: 'C', polymer: false }])
  const placements = plainPlacements(structure)
  assert.equal(placements.plain, true)
  assert.equal(placements.copies, 1)
  assert.deepEqual(Array.from(placements.operators), identity)
  assertClose(placements.inverses, identity, 0)
  assert.deepEqual(Array.from(placements.identities), [1])
  const { pieces } = placements
  assert.equal(pieces.count, 2)
  assert.deepEqual(Array.from(pieces.chain), [0, 0, 1])
  assert.deepEqual(Array.from(pieces.operator), [0, 0, 0])
  assert.deepEqual(pieces.runs, [null, null, null])
  assert.deepEqual(pieces.names, ['', 'A', 'B'])
  // The same object for the same chains, which Assembly's asymmetric unit and an unknown choice both draw
  assert.equal(plainPlacements(structure), placements)
  assert.equal(placementsFor(structure, ''), placements)
  assert.equal(placementsFor(structure, '1'), placements)
})

void test('an operator turns a covariance as R Σ Rᵀ, symmetric and positive definite, its shift leaving it as it was', () => {
  const matrix = turn([0.3, -1, 0.6], 2.1, [40, -12, 300])
  const placements = assemblyPlacements(
    structureOf([{}], assembliesOf([['1', '(1,2)', ['A']]], [['1', identity], ['2', matrix]])),
    '1',
  )
  assert.ok(placements)
  // A covariance as [xx, xy, xz, yy, yz, zz], and as a full matrix
  const covariance = [4, 0.7, -1.1, 2.5, 0.4, 1.8]
  const full = (c: ArrayLike<number>) => [
    [c[0], c[1], c[2]],
    [c[1], c[3], c[4]],
    [c[2], c[4], c[5]],
  ]
  const r = [0, 1, 2].map((row) => matrix.slice(row * 3, row * 3 + 3))
  const sigma = full(covariance)
  const expected = [0, 1, 2].map((a) => [0, 1, 2].map((b) => {
    let sum = 0
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) sum += r[a][i] * sigma[i][j] * r[b][j]
    return sum
  }))
  const out = new Float64Array(covarianceSize)
  placeCovariance(placements.operators, 2, covariance, 0, out, 0)
  assertClose(out, [expected[0][0], expected[0][1], expected[0][2], expected[1][1], expected[1][2], expected[2][2]], 1e-12)
  // Its lower half, which the six numbers stand for, is the upper's
  for (let a = 0; a < 3; a++) for (let b = 0; b < a; b++) assert.ok(Math.abs(expected[a][b] - expected[b][a]) < 1e-12)
  // Positive definite by its leading minors, and with the trace and determinant it had
  const m = full(out)
  const minor2 = m[0][0] * m[1][1] - m[0][1] * m[1][0]
  const determinant = (n: number[][]) =>
    n[0][0] * (n[1][1] * n[2][2] - n[1][2] * n[2][1]) - n[0][1] * (n[1][0] * n[2][2] - n[1][2] * n[2][0]) + n[0][2] * (n[1][0] * n[2][1] - n[1][1] * n[2][0])
  assert.ok(m[0][0] > 0 && minor2 > 0 && determinant(m) > 0)
  assert.ok(Math.abs(out[0] + out[3] + out[5] - (covariance[0] + covariance[3] + covariance[5])) < 1e-12)
  assert.ok(Math.abs(determinant(m) - determinant(sigma)) < 1e-9)
  // The identity leaves it as it was
  placeCovariance(placements.operators, 0, covariance, 0, out, 0)
  assertClose(out, covariance, 0)
})

void test('Assembly offers the assemblies drawing a picture of their own, a subset of the chains among them', () => {
  // A rigid move of the whole entry, a turn and a shift, and the operator X0 that is the identity under another name
  const rigid = turn([1, 1, 0], 0.7, [25, -3, 8])
  const assemblies = assembliesOf(
    [
      ['1', '(1,2)', ['A', 'B']],
      ['2', '1', ['A', 'B']],
      ['3', '1', ['A']],
      ['3', '1', ['B']],
      ['4', 'P', ['A', 'B']],
      ['5', '(X0)(1,2)', ['A', 'B']],
      ['6', '2,1', ['A', 'B']],
      ['7', '1', ['A']],
      ['8', '2', ['A']],
      ['9', '(1,2)', ['A']],
    ],
    [
      ['1', identity],
      ['2', shiftedTurn],
      ['P', rigid],
      ['X0', identity],
    ],
  )
  const structure = structureOf([{}, { chain: 'B', labelChain: 'B', x: 5 }], assemblies)
  // 2 and 3 place each chain once where it stands, 4 moves the whole entry, 5 draws 1's picture, and 6 draws it too,
  // its copies in the other order, as the pose takes away the half turn between them; 7 leaves a chain out, 8 moves
  // 7's picture, and 9 places one chain twice
  assert.deepEqual(
    assemblyChoices(structure).map((choice) => choice.id),
    ['1', '7', '9'],
  )
  assert.equal(assemblyChoices(structure)[0].label, '1: 1-meric')
  assert.equal(assemblyChoices(structure), assemblyChoices(structure))
  assert.equal(placementsFor(structure, '5'), plainPlacements(structure))
  assert.equal(placementsFor(structure, '1').pieces.count, 4)
})

// The atoms of six residues of four atoms in chain A along x, far from the origin, the first two residues of another
// label chain, a ligand bound to the chain; and the same atoms with a copy of the chain after them, as chain B, as the
// RCSB's assembly file writes the copy a half turn about z ten ångströms along x places
function chainAtoms(): Partial<AtomRecord>[] {
  const atoms: Partial<AtomRecord>[] = []
  for (let residue = 1; residue <= 6; residue++) {
    const ligand = residue <= 2
    for (const [k, element] of ['N', 'C', 'C', 'O'].entries()) {
      atoms.push({
        residueNumber: ligand ? 500 + residue : residue,
        residueName: ligand ? 'HEM' : 'ALA',
        labelChain: ligand ? 'B' : 'A',
        polymer: !ligand,
        element,
        atomName: `${element}${k}`,
        x: 20 + residue * 3.1 + k * 0.7,
        y: 4 + (k % 2) * 1.3,
        z: -2 + k * 0.4,
      })
    }
  }
  // The ligand's label chain comes after the polymer's, as a file writes them
  return [...atoms.filter((atom) => atom.labelChain === 'A'), ...atoms.filter((atom) => atom.labelChain === 'B')]
}

function expandedAtoms(): Partial<AtomRecord>[] {
  const atoms = chainAtoms()
  const copy = atoms.map((atom) => {
    const [x, y, z] = applied(shiftedTurn, [atom.x ?? 0, atom.y ?? 0, atom.z ?? 0])
    return { ...atom, chain: 'B', labelChain: atom.labelChain === 'A' ? 'C' : 'D', x, y, z }
  })
  return [...atoms, ...copy]
}

const dimer = assembliesOf([['1', '(1,2)', ['A', 'B']]], [['1', identity], ['2', shiftedTurn]])

void test('the bounds of placed pieces are the bounds of the copies written out, and the atoms placed are theirs', () => {
  const structure = structureOf(chainAtoms(), dimer)
  const expanded = structureOf(expandedAtoms())
  const placements = placementsFor(structure, '1')
  assert.equal(placements.plain, false)
  const placed = placedBounds(structure, defaultAtoms(structure), placements)
  const written = measureBounds(expanded, defaultAtoms(expanded))
  assertClose(placed.center, written.center, 1e-5)
  assert.ok(Math.abs(placed.radius - written.radius) < 1e-5)
  assertClose(placed.spread, written.spread, 1e-4)
  // The plain entry's are its own
  const plain = placedBounds(structure, defaultAtoms(structure), plainPlacements(structure))
  const own = measureBounds(structure, defaultAtoms(structure))
  assertClose(plain.center, own.center, 1e-9)
  assert.ok(Math.abs(plain.radius - own.radius) < 1e-9)
  // The surface and the field take each shown atom once for each piece, where the piece puts it
  const state = { structure, options: defaultOptions, models: structure.models, model: 1 }
  const atoms = placeAtoms(structure, shownAtoms(state), placements)
  assert.equal(atoms.count, expanded.atoms.count)
  assertClose(atoms.centers, expanded.atoms.positions, 1e-5)
  assert.deepEqual(Array.from(atoms.pieces ?? []), Array.from({ length: atoms.count }, (_, k) => (k < structure.atoms.count ? 1 : 2)))
})

const options = { ...defaultOptions, waters: true }
const shape = { scale: options.scale, thermal: 0.4, ellipsoids: false }

// A content built whole for an entry, placed as given, and painted, its atoms shown by the options given
function contentOf(structure: Structure, placements: Placements | null, given = options) {
  const state = { structure, options: given, models: structure.models, model: structure.models[0] }
  const shown = shownAtoms(state)
  const choice: ShownChoice = shownChoice(state)
  const content = new SplatContent(structure, shown, choice, 'auto', shape, vdwRadii(structure.elements), new Group(), () => () => undefined, placements)
  assert.ok(content.grow(structure, shown, mergeLevels(structure, choice), [0, 0, 0], () => Infinity))
  const paint: TablePaint = {
    shown,
    structure,
    colorBy: 'chain',
    burial: 0.5,
    buried: null,
    focus: 'all',
    picked: null,
    fade: given.fade,
    model: structure.models[0],
    modelCount: 1,
    conformations: given.conformations,
    layered: true,
    placements: placements ?? plainPlacements(structure),
    sitesFound: 0,
  }
  while (!content.paintedFrom(paint)) content.paintOnward(paint, () => undefined)
  return content
}

void test('a pick on a copy, through its inverse operator, finds the atom a pick on the copy written out finds', () => {
  const structure = structureOf(chainAtoms(), dimer)
  const expanded = structureOf(expandedAtoms())
  const placed = contentOf(structure, placementsFor(structure, '1'))
  const written = contentOf(expanded, null)
  const count = structure.atoms.count
  const camera = new OrthographicCamera()
  camera.updateMatrixWorld()
  const pick = (content: SplatContent, x: number, y: number) => {
    const raycaster = new Raycaster(new Vector3(x, y, 50), new Vector3(0, 0, -1))
    raycaster.camera = camera
    const hit: PickHit = { atom: null, distance: Infinity, piece: 0 }
    content.pickTest(raycaster, hit)
    return hit
  }
  let copies = 0
  // Over the original and its copy, between atoms as well as on them
  for (let x = -25; x <= 45; x += 0.37) {
    for (let y = -7; y <= 7; y += 0.9) {
      const a = pick(placed, x, y)
      const b = pick(written, x, y)
      if (b.atom === null) {
        assert.equal(a.atom, null, `${x} ${y}`)
        continue
      }
      assert.equal(a.atom, b.atom % count, `${x} ${y}`)
      assert.equal(a.piece, b.atom < count ? 1 : 2, `${x} ${y}`)
      assert.ok(Math.abs(a.distance - b.distance) < 1e-4, `${x} ${y}`)
      if (a.piece === 2) copies++
    }
  }
  assert.ok(copies > 20)
})

void test("a copy's sphere is the one the copy written out has, though neither a box's middle nor its reach turns", () => {
  // The chain with a seventh residue of one atom out to one side, so that its box's middle isn't the middle of its atoms
  const atoms = chainAtoms()
  atoms.splice(16, 0, { residueNumber: 7, residueName: 'CYS', labelChain: 'A', element: 'S', atomName: 'SG', x: 44, y: 9, z: 3 })
  const oblique = turn([1, 2, 3], 0.7, [5, -3, 2])
  const structure = structureOf(atoms, assembliesOf([['1', '(1,2)', ['A', 'B']]], [['1', identity], ['2', oblique]]))
  const placed = contentOf(structure, placementsFor(structure, '1'))
  const copy = atoms.map((atom) => {
    const [x, y, z] = applied(oblique, [atom.x ?? 0, atom.y ?? 0, atom.z ?? 0])
    return { ...atom, chain: 'B', labelChain: atom.labelChain === 'A' ? 'C' : 'D', x, y, z }
  })
  const written = contentOf(structureOf([...atoms, ...copy]), null)
  for (const piece of [1, 2]) {
    const at = piece * sphereSize
    assertClose(placed.pieceSpheres.subarray(at, at + sphereSize), written.pieceSpheres.subarray(at, at + sphereSize), 1e-5, `piece ${piece}`)
  }
  // The chain's own sphere placed by the turn is another, about another centre and of another radius, which would
  // size the copy at another depth
  const chain = contentOf(structureOf(atoms), null)
  const own = applied(oblique, Array.from(chain.pieceSpheres.subarray(sphereSize, sphereSize + 3)))
  const at = 2 * sphereSize
  const [x, y, z] = written.pieceSpheres.subarray(at, at + 3)
  assert.ok(Math.hypot(own[0] - x, own[1] - y, own[2] - z) > 0.1)
  assert.ok(Math.abs(chain.pieceSpheres[sphereSize + 3] - written.pieceSpheres[at + 3]) > 0.1)
})

void test("a copy's sphere widens as the copy written out widens its own when its blobs are merged again by layers", () => {
  const atoms = chainAtoms()
  atoms.splice(16, 0, { residueNumber: 7, residueName: 'CYS', labelChain: 'A', element: 'S', atomName: 'SG', x: 44, y: 9, z: 3 })
  const oblique = turn([1, 2, 3], 0.7, [5, -3, 2])
  const structure = structureOf(atoms, assembliesOf([['1', '(1,2)', ['A', 'B']]], [['1', identity], ['2', oblique]]))
  const placed = contentOf(structure, placementsFor(structure, '1'))
  const copy = atoms.map((atom) => {
    const [x, y, z] = applied(oblique, [atom.x ?? 0, atom.y ?? 0, atom.z ?? 0])
    return { ...atom, chain: 'B', labelChain: atom.labelChain === 'A' ? 'C' : 'D', x, y, z }
  })
  const writtenStructure = structureOf([...atoms, ...copy])
  const written = contentOf(writtenStructure, null)
  const grown = Float64Array.from(written.pieceSpheres)
  // The chain's two ends and the atom out to one side kept whole and the rest faded, so that the whole layer's chain
  // blob, long and thin, reaches past the sphere the atoms gave
  const ends = (i: number) => i < 4 || i === 16 || i >= atoms.length - 4
  const relaid = (content: SplatContent, of: Structure, copies: number) => {
    const state = { structure: of, options, models: of.models, model: of.models[0] }
    const shown = shownAtoms(state)
    const layers = new Uint8Array(shown.count)
    for (let i = 0; i < shown.count; i++) layers[i] = ends(i % atoms.length) ? wholeLayer : partLayer
    assert.equal(shown.count, atoms.length * copies)
    assert.ok(content.relayer(mergeLevels(of, shownChoice(state), layers), [0, 0, 0], () => Infinity))
  }
  relaid(placed, structure, 1)
  relaid(written, writtenStructure, 2)
  for (const piece of [1, 2]) {
    const at = piece * sphereSize
    assertClose(placed.pieceSpheres.subarray(at, at + sphereSize), written.pieceSpheres.subarray(at, at + sphereSize), 1e-5, `piece ${piece}`)
  }
  // The copy written out widened its sphere, so the new blob counted
  const at = 2 * sphereSize
  const moved = Math.hypot(...[0, 1, 2].map((k) => written.pieceSpheres[at + k] - grown[at + k]))
  assert.ok(moved + Math.abs(written.pieceSpheres[at + 3] - grown[at + 3]) > 0.1)
})

void test("a copy's sphere places only the shapes that may reach farthest, and is the sphere every shape placed gives", () => {
  // Two hundred ellipsoids of a few shapes along a long helix, as one piece's, turned obliquely
  const count = 200
  const centers = new Float32Array(count * 3)
  const covariances = new Float32Array(count * covarianceSize)
  for (let i = 0; i < count; i++) {
    centers.set([10 * Math.cos(i * 0.4), 10 * Math.sin(i * 0.4), i * 0.5], i * 3)
    covariances.set([2 + (i % 5), 0.3, -0.2, 0.5 + (i % 3) * 0.2, 0.1, 0.4], i * covarianceSize)
  }
  const spans = { first: Uint32Array.of(0, 0, 1), start: Uint32Array.of(0), end: Uint32Array.of(count), sizes: Uint32Array.of(0, count) }
  const level = keptLevel({ spans, centers, covariances })
  const operators = Float64Array.from([...identity, ...turn([1, 2, 3], 0.7, [5, -3, 2])])
  const everyShape: DrawnLevel = {
    spans,
    centreOf: (i, centre) => {
      level.centreOf(i, centre)
      placePoint(operators, 1, centre, 0, centre, 0)
    },
    shapeOf: (i, covariance) => {
      level.shapeOf(i, covariance)
      placeCovariance(operators, 1, covariance, 0, covariance, 0)
    },
  }
  const every = new Float64Array(2 * sphereSize)
  pieceSphere([everyShape], 1, every)
  let shapes = 0
  const counted: DrawnLevel = {
    ...level,
    shapeOf: (i, covariance) => {
      shapes++
      level.shapeOf(i, covariance)
    },
  }
  const placedLevels = [placedLevel(counted)]
  shapes = 0
  const bounded = new Float64Array(2 * sphereSize)
  placedSphere(placedLevels, 1, operators, 1, bounded, sphereSize)
  assert.deepEqual(Array.from(bounded), Array.from(every))
  assert.ok(shapes > 0 && shapes < count / 4, `${shapes} shapes placed`)
})

void test('a piece holding some of its chain’s runs draws a part of its own, its chain blob merged from those runs', () => {
  // The chain under the identity whole, and its polymer alone under the half turn
  const assemblies = assembliesOf(
    [
      ['1', '1', ['A', 'B']],
      ['1', '2', ['A']],
    ],
    [
      ['1', identity],
      ['2', shiftedTurn],
    ],
  )
  const structure = structureOf(chainAtoms(), assemblies)
  const placements = placementsFor(structure, '1')
  assert.deepEqual(placements.pieces.names, ['', 'A', 'A-2'])
  assert.equal(placements.pieces.runs[1], null)
  assert.deepEqual(Array.from(placements.pieces.runs[2] ?? []), [0])
  const content = contentOf(structure, placements)
  assert.equal(content.splits.length, 1)
  assert.equal(content.pieceTotal, 3)
  assert.equal(content.partOf(1), 1)
  assert.equal(content.partOf(2), 2)
  // The part's atoms are the polymer's, the first sixteen shown
  const { atoms } = content
  const spans: number[] = []
  for (let s = atoms.first[2]; s < atoms.first[3]; s++) for (let i = atoms.start[s]; i < atoms.end[s]; i++) spans.push(i)
  assert.deepEqual(spans, Array.from({ length: 16 }, (_, i) => i))
  // Its chain blob is the one the polymer alone would merge into
  const polymer = structureOf(chainAtoms().filter((atom) => atom.labelChain === 'A'))
  const alone = contentOf(polymer, null)
  const chains = content.levels[2]
  const own = alone.levels[2]
  assert.ok(chains?.blobs && own?.blobs)
  const blob = chains.blobs.grouping.count
  assert.equal(chains.blobs.centers.length, (blob + 1) * 3)
  assertClose(chains.blobs.centers.subarray(blob * 3, blob * 3 + 3), own.blobs.centers.subarray(0, 3), 1e-4)
  assertClose(
    chains.blobs.covariances.subarray(blob * covarianceSize, (blob + 1) * covarianceSize),
    own.blobs.covariances.subarray(0, covarianceSize),
    1e-3,
  )
  // A residue of the part grows out of the part's own chain blob, and the chain's whole out of the chain's
  const residues = content.levels[1]
  assert.ok(residues?.parents)
  assert.equal(content.parentAt(1, 2, residues.spans.start[residues.spans.first[2]]), blob)
  assert.equal(content.parentAt(1, 1, residues.spans.start[residues.spans.first[1]]), residues.parents[residues.spans.start[residues.spans.first[1]]])
  // The placed piece's sphere is the polymer's alone, placed by the half turn, which keeps a box's axes
  const at = 2 * sphereSize
  const aloneSphere = Array.from(alone.pieceSpheres.subarray(sphereSize, sphereSize + 3))
  assertClose(content.pieceSpheres.subarray(at, at + 3), applied(shiftedTurn, aloneSphere), 1e-4)
  assert.ok(Math.abs(content.pieceSpheres[at + 3] - alone.pieceSpheres[sphereSize + 3]) < 1e-3)
})

// A chain of one residue off a three-fold axis along z, and a zinc in a label chain of its own at a distance from the
// axis, which the axis's three turns place as an assembly
const third = (k: number) => turn([0, 0, 1], (2 * Math.PI * k) / 3, [0, 0, 0])
const threefold = assembliesOf([['1', '(1,2,3)', ['A', 'B']]], [['1', identity], ['2', third(1)], ['3', third(2)]])

function axisAtoms(offset: number): Partial<AtomRecord>[] {
  return [
    ...['N', 'C', 'C', 'O'].map((element, k) => ({ element, atomName: `${element}${k}`, x: 8 + k * 1.2, y: 1, z: 5 })),
    { labelChain: 'B', polymer: false, residueName: 'ZN', residueNumber: 101, element: 'Zn', atomName: 'ZN', x: offset, y: 0, z: 5 },
  ]
}

// The atoms each piece leaves out of those the options show, as lists
function leftOut(structure: Structure, placements: Placements, given = options) {
  const shown = shownAtoms({ structure, options: given, models: structure.models, model: structure.models[0] })
  return copiesLeftOut(structure, placements, shown.mask).map((left) => (left ? Array.from(left) : null))
}

// The places the surface and the field take the shown atoms from, as the placements place them
function placesOf(structure: Structure, placements: Placements, given = options) {
  const shown = shownAtoms({ structure, options: given, models: structure.models, model: structure.models[0] })
  return placeAtoms(structure, shown, placements)
}

void test('an atom on a three-fold axis is drawn once, by the copy under the earliest operator, and a pick there finds it', () => {
  const structure = structureOf(axisAtoms(0), threefold)
  const placements = placementsFor(structure, '1')
  const zinc = 4
  assert.deepEqual(leftOut(structure, placements), [null, null, [zinc], [zinc]])
  // No atom of its own in the later copies, no residue blob, and no share of their chain blobs
  const content = contentOf(structure, placements)
  assert.equal(content.countAt(0), 3 * 5 - 2)
  assert.equal(content.countAt(1), 3 * 2 - 2)
  for (const piece of [2, 3]) {
    const { atoms } = content
    const part = content.partOf(piece)
    const drawn: number[] = []
    for (let s = atoms.first[part]; s < atoms.first[part + 1]; s++) for (let i = atoms.start[s]; i < atoms.end[s]; i++) drawn.push(i)
    assert.deepEqual(drawn, [0, 1, 2, 3])
  }
  const alone = contentOf(structureOf(axisAtoms(0).slice(0, 4)), null)
  const chains = content.levels[2]
  const own = alone.levels[2]
  assert.ok(chains?.blobs && own?.blobs)
  const blob = chains.spans.start[chains.spans.first[content.partOf(2)]]
  assert.ok(blob >= chains.blobs.grouping.count)
  assertClose(chains.blobs.centers.subarray(blob * 3, blob * 3 + 3), own.blobs.centers.subarray(0, 3), 1e-4)
  // Nor in what the surface and the field are made from
  const places = placesOf(structure, placements)
  assert.equal(places.count, 3 * 5 - 2)
  const zincs = Array.from({ length: places.count }, (_, k) => k).filter((k) => places.shownIndex?.[k] === zinc)
  assert.deepEqual(zincs.map((k) => places.pieces?.[k]), [1])
  // Nor in the bounds, which are those of the copies written out with the zinc once
  const later = [1, 2].flatMap((k) =>
    axisAtoms(0)
      .slice(0, 4)
      .map((atom) => {
        const [x, y, z] = applied(third(k), [atom.x ?? 0, atom.y ?? 0, atom.z ?? 0])
        return { ...atom, chain: `C${k}`, labelChain: `C${k}`, x, y, z }
      }),
  )
  const written = structureOf([...axisAtoms(0), ...later])
  const bounds = placedBounds(structure, defaultAtoms(structure), placements)
  const writtenBounds = measureBounds(written, defaultAtoms(written))
  assertClose(bounds.center, writtenBounds.center, 1e-5)
  assert.ok(Math.abs(bounds.radius - writtenBounds.radius) < 1e-5)
  assertClose(bounds.spread, writtenBounds.spread, 1e-4)
  // A ray down the axis finds the zinc of the first copy
  const camera = new OrthographicCamera()
  camera.updateMatrixWorld()
  const raycaster = new Raycaster(new Vector3(0, 0, 50), new Vector3(0, 0, -1))
  raycaster.camera = camera
  const hit: PickHit = { atom: null, distance: Infinity, piece: 0 }
  content.pickTest(raycaster, hit)
  assert.equal(hit.atom, zinc)
  assert.equal(hit.piece, 1)
})

void test('an atom off the axis by more than the tolerance is drawn in every copy, and one nearer to it once', () => {
  // The copies of an atom a distance from a three-fold axis lie that distance times the square root of three apart
  const far = structureOf(axisAtoms(samePlace * 1.2), threefold)
  assert.deepEqual(leftOut(far, placementsFor(far, '1')), [null, null, null, null])
  assert.equal(contentOf(far, placementsFor(far, '1')).countAt(0), 3 * 5)
  assert.equal(placesOf(far, placementsFor(far, '1')).count, 3 * 5)
  const near = structureOf(axisAtoms(samePlace * 0.5), threefold)
  assert.deepEqual(leftOut(near, placementsFor(near, '1')), [null, null, [4], [4]])
})

void test('two different atoms that an operator lays on each other are drawn once each', () => {
  // Two waters the half turn about z ten ångströms along x swaps, and the chain's residue away from them
  const atoms: Partial<AtomRecord>[] = [
    ...chainAtoms().slice(8, 12),
    { labelChain: 'C', polymer: false, water: true, residueName: 'HOH', residueNumber: 201, element: 'O', atomName: 'O', x: 4.5, y: 0.8, z: 0 },
    { labelChain: 'C', polymer: false, water: true, residueName: 'HOH', residueNumber: 202, element: 'O', atomName: 'O', x: 5.5, y: -0.8, z: 0 },
  ]
  const structure = structureOf(atoms, assembliesOf([['1', '(1,2)', ['A', 'C']]], [['1', identity], ['2', shiftedTurn]]))
  const placements = placementsFor(structure, '1')
  assert.deepEqual(leftOut(structure, placements), [null, null, [4, 5]])
  const places = placesOf(structure, placements)
  assert.equal(places.count, 2 * 6 - 2)
  assert.equal(contentOf(structure, placements).countAt(0), 2 * 6 - 2)
  // Each water's place once
  const waters = Array.from({ length: places.count }, (_, k) => k).filter((k) => (places.shownIndex?.[k] ?? 0) >= 4)
  assert.deepEqual(waters.map((k) => Array.from(places.centers.subarray(k * 3, k * 3 + 2), (value) => Math.round(value * 10) / 10)), [
    [4.5, 0.8],
    [5.5, -0.8],
  ])
})

void test('a copy that leaves an atom out measures its sizes as its chain does, and its atoms by their mean in the chain', () => {
  // Two residues off a three-fold axis and a zinc on it, all of one chain, whose later copies leave the zinc out
  const atoms: Partial<AtomRecord>[] = [
    ...axisAtoms(0).slice(0, 4),
    { residueNumber: 2, element: 'C', atomName: 'C1', x: 8, y: 4, z: 5 },
    { residueNumber: 2, element: 'O', atomName: 'O2', x: 9.4, y: 4, z: 5 },
    { residueName: 'ZN', residueNumber: 101, polymer: false, element: 'Zn', atomName: 'ZN', x: 0, y: 0, z: 5 },
  ]
  const oneChain = assembliesOf([['1', '(1,2,3)', ['A']]], [['1', identity], ['2', third(1)], ['3', third(2)]])
  const structure = structureOf(atoms, oneChain)
  const placements = placementsFor(structure, '1')
  assert.deepEqual(leftOut(structure, placements), [null, null, [6], [6]])
  const content = contentOf(structure, placements)
  const chain = content.partOf(1)
  const part = content.partOf(2)
  assert.notEqual(part, chain)
  assert.equal(content.atoms.sizes[part], content.atoms.sizes[chain] - 1)
  // A sample of its own two residues would take their mean for the three's middle one
  assert.deepEqual(
    Array.from(content.pieceSizes.subarray(part * 2, part * 2 + 2)),
    Array.from(content.pieceSizes.subarray(chain * 2, chain * 2 + 2)),
  )
  const atomVariance = (at: number) => content.pieceVariances[at * levels.length] / (content.atoms.sizes[at] ?? 1)
  assert.ok(Math.abs(atomVariance(part) - atomVariance(chain)) < 1e-9 * atomVariance(chain))
})

void test('a residue only partly on the axis has a blob of its own in the later copies, merged from the atoms they keep', () => {
  // A sulphate whose sulphur lies on the three-fold axis and whose oxygens lie off it, no two copies of them together
  const sulphate: Partial<AtomRecord>[] = [
    [0, 0, 5, 'S'],
    [1.4, 0.2, 5.4, 'O'],
    [-0.5, 1.3, 4.6, 'O'],
    [0.3, -1.1, 4.4, 'O'],
  ].map(([x, y, z, element], k) => ({
    labelChain: 'B',
    polymer: false,
    residueName: 'SO4',
    residueNumber: 101,
    element: String(element),
    atomName: `${String(element)}${k}`,
    x: Number(x),
    y: Number(y),
    z: Number(z),
  }))
  const atoms = [...axisAtoms(0).slice(0, 4), ...sulphate]
  const structure = structureOf(atoms, threefold)
  const placements = placementsFor(structure, '1')
  const sulphur = 4
  assert.deepEqual(leftOut(structure, placements), [null, null, [sulphur], [sulphur]])
  const content = contentOf(structure, placements)
  assert.equal(content.countAt(0), 3 * 8 - 2)
  assert.equal(content.countAt(1), 3 * 2)
  // The later copies' sulphate blob is the one the three oxygens alone merge into, which they grow out of, and which
  // grows out of the copy's own chain blob
  const without = contentOf(structureOf([...axisAtoms(0).slice(0, 4), ...sulphate.slice(1)]), null)
  const residues = content.levels[1]
  const alone = without.levels[1]
  const chains = content.levels[2]
  assert.ok(residues?.blobs && alone?.blobs && residues.carriers && chains?.blobs)
  const ownBlob = residues.blobs.grouping.count
  const part = content.partOf(2)
  assert.equal(content.partOf(3), part)
  const spans: number[] = []
  for (let s = residues.spans.first[part]; s < residues.spans.first[part + 1]; s++) {
    for (let blob = residues.spans.start[s]; blob < residues.spans.end[s]; blob++) spans.push(blob)
  }
  assert.deepEqual(spans, [0, ownBlob])
  assertClose(residues.blobs.centers.subarray(ownBlob * 3, ownBlob * 3 + 3), alone.blobs.centers.subarray(3, 6), 1e-4)
  assertClose(residues.blobs.covariances.subarray(ownBlob * covarianceSize, (ownBlob + 1) * covarianceSize), alone.blobs.covariances.subarray(covarianceSize, 2 * covarianceSize), 1e-3)
  for (const i of [5, 6, 7]) assert.equal(content.parentAt(0, part, i), ownBlob)
  assert.ok([5, 6, 7].includes(residues.carriers[ownBlob]))
  const chainBlob = content.parentAt(1, part, ownBlob)
  assert.ok(chainBlob >= chains.blobs.grouping.count)
  assert.equal(content.parentAt(1, part, 0), chainBlob)
  // The first copy draws the sulphate's own blob
  assert.equal(content.parentAt(0, content.partOf(1), 5), 1)
})

void test("an atom and another copy's alternate at one place are drawn once with every alternate shown, and both with the first", () => {
  // An ethylene glycol's oxygen in two places the half turn about z ten ångströms along x swaps, its first alternate
  // in one and its second in the other
  const atoms: Partial<AtomRecord>[] = [
    ...chainAtoms().slice(8, 12),
    { labelChain: 'C', polymer: false, residueName: 'EDO', residueNumber: 301, element: 'O', atomName: 'O1', altLoc: 'A', x: 4.5, y: 0.8, z: 0 },
    { labelChain: 'C', polymer: false, residueName: 'EDO', residueNumber: 301, element: 'O', atomName: 'O1', altLoc: 'B', firstConformation: false, x: 5.5, y: -0.8, z: 0 },
  ]
  const structure = structureOf(atoms, assembliesOf([['1', '(1,2)', ['A', 'C']]], [['1', identity], ['2', shiftedTurn]]))
  const placements = placementsFor(structure, '1')
  // With the first alternate alone, the second copy's lies where the first copy's second would, which isn't drawn
  assert.deepEqual(leftOut(structure, placements), [null, null, null])
  assert.equal(placesOf(structure, placements).count, 2 * 5)
  const every = { ...options, conformations: 'all' as const }
  assert.deepEqual(leftOut(structure, placements, every), [null, null, [4, 5]])
  assert.equal(placesOf(structure, placements, every).count, 2 * 6 - 2)
  assert.equal(contentOf(structure, placements, every).countAt(0), 2 * 6 - 2)
})

void test("two models' copies at one place are drawn once with every model shown, and both with one model", () => {
  // A water of the first model where the half turn places the second model's, each model's chain otherwise its own
  const atoms: Partial<AtomRecord>[] = [1, 2].flatMap((model) => [
    ...chainAtoms()
      .slice(8, 12)
      .map((atom) => ({ ...atom, model, y: (atom.y ?? 0) + model * 0.3 })),
    { model, labelChain: 'C', polymer: false, water: true, residueName: 'HOH', residueNumber: 201, element: 'O', atomName: 'O', x: model === 1 ? 4 : 6, y: 0, z: 0 },
  ])
  const structure = structureOf(atoms, assembliesOf([['1', '(1,2)', ['A', 'C']]], [['1', identity], ['2', shiftedTurn]]))
  const placements = placementsFor(structure, '1')
  assert.deepEqual(Array.from(placements.pieces.operator), [0, 1, 1, 2, 2])
  assert.deepEqual(leftOut(structure, placements), [null, null, null, null, null])
  const every = { ...options, models: 'all' as const }
  assert.deepEqual(leftOut(structure, placements, every), [null, null, null, [4], [9]])
  assert.equal(placesOf(structure, placements, every).count, 4 * 5 - 2)
  assert.equal(contentOf(structure, placements, every).countAt(0), 4 * 5 - 2)
})

// A structure of the atoms given, in a crystal as its file gives it, and the assemblies its file defines
function crystalOfAtoms(atoms: Partial<AtomRecord>[], crystal: Partial<Crystal>, assemblies: Assemblies = noAssemblies): Structure {
  const builder = new StructureBuilder()
  for (const changes of atoms) builder.add({ ...base, ...changes })
  builder.setAssemblies(assemblies)
  builder.setCrystal({ ...noCrystal, methods: ['X-RAY DIFFRACTION'], ...crystal })
  return builder.finish()
}

// 1BNA's crystal, orthorhombic in P 21 21 21, and a monoclinic one in P 1 21 1 whose c leans from a by 100°
const orthorhombic: Partial<Crystal> = { lengths: [24.87, 40.39, 66.2], angles: [90, 90, 90], spaceGroup: 'P 21 21 21' }
const monoclinic: Partial<Crystal> = { lengths: [30, 40, 50], angles: [90, 100, 90], spaceGroup: 'P 1 21 1' }

void test("a lattice is a copy for each of the group's operators in each cell of the block, the first the entry itself", () => {
  const structure = crystalOfAtoms([{}, { chain: 'B', labelChain: 'B', x: 4 }], orthorhombic)
  const lattice = latticePlacements(structure, [3, 2, 1])
  assert.ok(lattice)
  // Six cells of four operators, each copy holding both chains whole, and an identity for the piece that's none
  assert.equal(lattice.operators.length / operatorSize, 1 + 24)
  assert.equal(lattice.pieces.count, 48)
  assert.equal(lattice.copies, 24)
  assert.equal(lattice.plain, false)
  assert.ok(lattice.pieces.runs.every((runs) => runs === null))
  assert.deepEqual([...lattice.identities.slice(0, 3)], [1, 1, 0])
  // Named as symmetry mates are, by the operator and the cell, 555 the first along each edge
  assert.deepEqual(lattice.pieces.names.slice(0, 5), ['', 'A', 'B', 'A-2_555', 'B-2_555'])
  assert.equal(lattice.pieces.names[48], 'B-4_765')
  // The same object for the same block, and none for a crystal not known
  assert.equal(latticePlacements(structure, [3, 2, 1]), lattice)
  assert.equal(latticePlacements(crystalOfAtoms([{}], { ...orthorhombic, spaceGroup: 'P 21' }), [3, 2, 1]), null)
})

void test("a lattice's operators in ångströms, for an orthorhombic cell and a monoclinic one", () => {
  const [a, b, c] = orthorhombic.lengths ?? []
  const lattice = latticePlacements(crystalOfAtoms([{}], orthorhombic), [3, 2, 1])
  assert.ok(lattice)
  // The block's cells, their place along c changing fastest and along a slowest; within each, the group's operators in
  // the table's order, which the composition of each copy is read from
  const group = crystalOf(crystalOfAtoms([{}], orthorhombic))?.group
  assert.ok(group)
  const point = [1.5, -2.25, 3]
  for (let cell = 0; cell < 6; cell++) {
    const i = Math.floor(cell / 2)
    const j = cell % 2
    group.operators.forEach((operator, o) => {
      const copy = 1 + cell * 4 + o
      // Each axis of the cell is one of the scene's, so the group's operator acts on the coordinates over each edge
      const fraction = [point[0] / a, point[1] / b, point[2] / c]
      const moved = [0, 1, 2].map((row) => operator[row * 3] * fraction[0] + operator[row * 3 + 1] * fraction[1] + operator[row * 3 + 2] * fraction[2] + operator[9 + row])
      const expected = [(moved[0] + i) * a, (moved[1] + j) * b, moved[2] * c]
      assertClose(placedBy(lattice, copy, point), expected, 1e-9, `cell ${i} ${j}, operator ${o}`)
    })
  }
  // P 21 21 21's second operator in the second cell along a, as 1BNA's crystal packs its duplexes: a half turn about
  // c, half a cell along c, and a cell and a half along a
  const second = 1 + 2 * 4 + group.operators.findIndex((operator) => operator.join(' ') === '-1 0 0 0 -1 0 0 0 1 0.5 0 0.5')
  assertClose(Array.from(lattice.operators.subarray(second * operatorSize, (second + 1) * operatorSize)), [-1, 0, 0, 0, -1, 0, 0, 0, 1, 1.5 * a, 0, c / 2], 1e-9)
  // The monoclinic screw in the second cell along b is a half turn about b, and a shift of a cell and a half along it,
  // b lying along y as c leans in the xz plane
  const leaning = latticePlacements(crystalOfAtoms([{}], monoclinic), [1, 2, 1])
  assert.ok(leaning)
  assert.equal(leaning.pieces.count, 4)
  assertClose(Array.from(leaning.operators.subarray(4 * operatorSize, 5 * operatorSize)), [-1, 0, 0, 0, 1, 0, 0, 0, -1, 0, 60, 0], 1e-9)
  // Its cell along b holds the entry moved by b
  assertClose(Array.from(leaning.operators.subarray(3 * operatorSize, 4 * operatorSize)), [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 40, 0], 1e-9)
})

void test("a crystal is known where the entry was solved as one, its group has more than one operator, and its cell has volume, by the file's own transform where it gives one", () => {
  const known = (crystal: Partial<Crystal>) => crystalOf(crystalOfAtoms([{}], crystal))
  assert.ok(known(orthorhombic))
  assert.equal(known({ ...orthorhombic, spaceGroup: '' }), null)
  assert.equal(known({ ...orthorhombic, spaceGroup: 'P 2 2 2 1' }), null)
  // A group of one operator, whose single cell is the entry alone, as an NMR or electron microscopy entry writes
  assert.equal(known({ ...orthorhombic, spaceGroup: 'P 1' }), null)
  assert.equal(known({ ...orthorhombic, methods: ['SOLUTION NMR'] }), null)
  assert.equal(known({ ...orthorhombic, methods: ['ELECTRON MICROSCOPY'] }), null)
  assert.ok(known({ ...orthorhombic, methods: ['X-RAY DIFFRACTION', 'NEUTRON DIFFRACTION'] }))
  assert.ok(known({ ...orthorhombic, methods: ['ELECTRON CRYSTALLOGRAPHY'] }))
  assert.equal(known({ ...orthorhombic, lengths: [24.87, NaN, 66.2] }), null)
  // The file's own transform, here one shifted a tenth of a cell along a, is taken over the cell's
  const fromCell = fractionalOf(orthorhombic.lengths ?? [], orthorhombic.angles ?? [])
  assert.ok(fromCell)
  assert.deepEqual(known(orthorhombic)?.fractional, fromCell)
  const shifted = [...fromCell.slice(0, 9), 0.1, 0, 0]
  const own = known({ ...orthorhombic, fractional: shifted })
  assert.deepEqual(own?.fractional, shifted)
  // so that the half turn about c lies where the file puts the cell's origin, 2.487 Å back along a
  const lattice = latticePlacements(crystalOfAtoms([{}], { ...orthorhombic, fractional: shifted }), [1, 1, 1])
  assert.ok(lattice && own)
  const turned = 1 + own.group.operators.findIndex((operator) => operator.join(' ') === '-1 0 0 0 -1 0 0 0 1 0.5 0 0.5')
  assertClose(placedBy(lattice, turned, [-2.487, 0, 0]), [24.87 / 2 - 2.487, 0, 33.1], 1e-9)
  // A transform the file gives that can't be inverted is passed over for the cell's
  assert.deepEqual(known({ ...orthorhombic, fractional: new Array<number>(12).fill(0) })?.fractional, fromCell)
})

void test('Lattice draws while the entry is on its asymmetric unit, and an assembly offered is drawn over it', () => {
  const structure = crystalOfAtoms([{}], orthorhombic, assembliesOf([['1', '(1,2)', ['A']]], [['1', identity], ['2', shiftedTurn]]))
  assert.equal(placementsFor(structure, ''), plainPlacements(structure))
  assert.equal(placementsFor(structure, '', [2, 1, 1]), latticePlacements(structure, [2, 1, 1]))
  assert.equal(placementsFor(structure, '1', [2, 1, 1]).pieces.count, 2)
  // The same object, whatever the block, so that a hidden Lattice places nothing anew
  assert.equal(placementsFor(structure, '1', [2, 1, 1]), placementsFor(structure, '1', [3, 3, 3]))
  assert.equal(placementsFor(structure, '1'), assemblyPlacements(structure, '1'))
  // An assembly not offered is drawn as the asymmetric unit, so Lattice builds
  assert.equal(placementsFor(structure, '7', [2, 1, 1]), latticePlacements(structure, [2, 1, 1]))
  // A crystal not known draws the entry alone
  const unknown = crystalOfAtoms([{}], { ...orthorhombic, spaceGroup: 'P 1' })
  assert.equal(placementsFor(unknown, '', [3, 3, 3]), plainPlacements(unknown))
})

void test("an atom on a crystal's axis is drawn once, by the earliest operator, and its copies are left out", () => {
  // C 1 2 1's two-fold lies along b through the origin, so an ion on it is its own copy, as it is again with the
  // centring's half of a and b; the protein beside it is not
  const atoms: Partial<AtomRecord>[] = [
    { x: 6, y: 2, z: 7 },
    { x: 7, y: 3, z: 8, atomName: 'CB' },
    { chain: 'B', labelChain: 'B', residueName: 'ZN', element: 'ZN', atomName: 'ZN', polymer: false, x: 0, y: 5, z: 0 },
  ]
  const structure = crystalOfAtoms(atoms, { lengths: [40, 30, 50], angles: [90, 95, 90], spaceGroup: 'C 1 2 1' })
  const lattice = latticePlacements(structure, [1, 1, 1])
  assert.ok(lattice)
  assert.equal(lattice.pieces.count, 8)
  const shown = new Uint8Array(3).fill(1)
  const left = copiesLeftOut(structure, lattice, shown)
  const group = crystalOf(structure)?.group
  assert.ok(group)
  // The ion's pieces under the operators that keep it on the axis, past the first of each pair, leave it out
  const turnsAboutB = (operator: readonly number[]) => operator[0] === -1 && operator[4] === 1 && operator[8] === -1
  group.operators.forEach((operator, o) => {
    const ion = 2 + o * 2
    assert.deepEqual(left[ion - 1], null, `chain A, operator ${o}`)
    assert.deepEqual(left[ion] ? [...left[ion]] : null, turnsAboutB(operator) ? [2] : null, `ion, operator ${o}`)
  })
})

void test("an assembly of a space group's turns about the cell's origin draws Lattice's one cell, and isn't offered", () => {
  // 1SOR's assembly, an aquaporin octamer in P 4 2 2: the group's eight turns, none shifted, written in another order
  // than the group's, with chain A copied by each. 4HK4's dimer in P 1 2 1 is the same in the group's own order
  const quarter = [0, -1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0]
  const turns: [string, number[]][] = [
    ['1', identity],
    ['2', [-1, 0, 0, 0, -1, 0, 0, 0, 1, 0, 0, 0]],
    ['3', quarter],
    ['4', [0, 1, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0]],
    ['5', [-1, 0, 0, 0, 1, 0, 0, 0, -1, 0, 0, 0]],
    ['6', [1, 0, 0, 0, -1, 0, 0, 0, -1, 0, 0, 0]],
    ['7', [0, 1, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0]],
    ['8', [0, -1, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0]],
  ]
  const tetragonal: Partial<Crystal> = { lengths: [65.5, 65.5, 160], angles: [90, 90, 90], spaceGroup: 'P 4 2 2' }
  const octamer = assembliesOf([['1', '1,2,3,4,5,6,7,8', ['A']]], turns)
  const atoms: Partial<AtomRecord>[] = [{ x: 20, y: 5, z: 30 }, { atomName: 'CB', x: 22, y: 6, z: 31 }]
  const structure = crystalOfAtoms(atoms, tetragonal, octamer)
  const assembly = assemblyPlacements(structure, '1')
  const lattice = latticePlacements(structure, [1, 1, 1])
  assert.ok(assembly && lattice)
  assert.equal(assembly.pieces.count, lattice.pieces.count)
  assert.equal(assemblyChoices(structure).length, 0)
  // As a crystal not known, or with a turn shifted by a cell, it draws a picture of its own and is offered
  assert.deepEqual(assemblyChoices(crystalOfAtoms(atoms, { ...tetragonal, spaceGroup: 'P 1' }, octamer)).map((choice) => choice.id), ['1'])
  const shifted = turns.map(([id, matrix]): [string, number[]] => [id, id === '3' ? [...quarter.slice(0, 9), 65.5, 0, 0] : matrix])
  const apart = assembliesOf([['1', '1,2,3,4,5,6,7,8', ['A']]], shifted)
  assert.deepEqual(assemblyChoices(crystalOfAtoms(atoms, tetragonal, apart)).map((choice) => choice.id), ['1'])
  // A dimer by P 1 2 1's two-fold through the cell's origin is its one cell too, and the four copies of its block of two
  // cells along b likewise; a dimer by the same turn shifted half a cell along a, which isn't the group's, is offered
  const twoFold = [-1, 0, 0, 0, 1, 0, 0, 0, -1, 0, 0, 0]
  const twoFolds: Partial<Crystal> = { lengths: [52.7, 38.9, 83.1], angles: [90, 91, 90], spaceGroup: 'P 1 2 1' }
  const dimerOf = (matrices: [string, number[]][], expression: string) => crystalOfAtoms(atoms, twoFolds, assembliesOf([['1', expression, ['A']]], matrices))
  assert.equal(assemblyChoices(dimerOf([['1', identity], ['2', twoFold]], '1,2')).length, 0)
  const upB = (matrix: number[]) => [...matrix.slice(0, 9), matrix[9], matrix[10] + 38.9, matrix[11]]
  assert.equal(assemblyChoices(dimerOf([['1', identity], ['2', twoFold], ['3', upB(identity)], ['4', upB(twoFold)]], '1,2,3,4')).length, 0)
  assert.equal(assemblyChoices(dimerOf([['1', identity], ['2', [...twoFold.slice(0, 9), 26.35, 0, 0]]], '1,2')).length, 1)
})
