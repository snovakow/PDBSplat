import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMmcif } from '../src/pdb/mmcif.ts'
import {
  altLocOf,
  atomNameOf,
  chainOf,
  defaultAtoms,
  elementOf,
  emptyStructure,
  firstConformationFlag,
  hydrogenFlag,
  insertionOf,
  modelOf,
  polymerFlag,
  residueKey,
  residueNameOf,
  secondaryStructures,
  tensorOf,
  waterFlag,
  type Structure,
} from '../src/pdb/structure.ts'

// The parser, on mmCIF text written here, read back from the structure's tables

// The atom table's columns, in the order most entries write them
const columns = [
  'group_PDB',
  'id',
  'type_symbol',
  'label_atom_id',
  'label_alt_id',
  'label_comp_id',
  'label_asym_id',
  'label_seq_id',
  'pdbx_PDB_ins_code',
  'Cartn_x',
  'Cartn_y',
  'Cartn_z',
  'occupancy',
  'B_iso_or_equiv',
  'auth_seq_id',
  'auth_asym_id',
  'pdbx_PDB_model_num',
] as const

type Column = (typeof columns)[number]
type Row = Partial<Record<Column, string>>

// A row's values in the table's order, over a carbon alpha of alanine 1 in chain A
function atomRow(row: Row, order: readonly Column[] = columns) {
  const values: Record<Column, string> = {
    group_PDB: 'ATOM',
    id: '1',
    type_symbol: 'C',
    label_atom_id: 'CA',
    label_alt_id: '.',
    label_comp_id: 'ALA',
    label_asym_id: 'A',
    label_seq_id: '1',
    pdbx_PDB_ins_code: '?',
    Cartn_x: '0',
    Cartn_y: '0',
    Cartn_z: '0',
    occupancy: '1.00',
    B_iso_or_equiv: '20.0',
    auth_seq_id: row.label_seq_id ?? '1',
    auth_asym_id: 'A',
    pdbx_PDB_model_num: '1',
    ...row,
  }
  return order.map((column) => values[column]).join(' ')
}

function loop(category: string, names: readonly string[], rows: string[]) {
  return `loop_\n${names.map((name) => `${category}.${name}`).join('\n')}\n${rows.join('\n')}\n`
}

function atomTable(rows: Row[], order: readonly Column[] = columns) {
  return loop('_atom_site', order, rows.map((row, i) => atomRow({ id: String(i + 1), ...row }, order)))
}

// Six values in a covariance's order from a tensor's U11, U22, U33, U12, U13 and U23
function covariance(u11: number, u22: number, u33: number, u12: number, u13: number, u23: number) {
  return [u11, u12, u13, u22, u23, u33]
}

// An atom of the structure, by its row, as the tables give it
function atomAt(structure: Structure, atom: number) {
  const { atoms, residues, chains } = structure
  const residue = atoms.residue[atom]
  const flags = atoms.flags[atom]
  const tensor = tensorOf(structure, atom)
  return {
    element: elementOf(structure, atom),
    x: atoms.positions[atom * 3],
    y: atoms.positions[atom * 3 + 1],
    z: atoms.positions[atom * 3 + 2],
    chain: chains.name[chainOf(structure, atom)],
    residueName: residueNameOf(structure, atom),
    residueNumber: residues.number[residue],
    insertion: insertionOf(structure, residue),
    atomName: atomNameOf(structure, atom),
    altLoc: altLocOf(structure, atom),
    occupancy: atoms.occupancy[atom],
    bFactor: atoms.bFactor[atom],
    model: modelOf(structure, atom),
    firstConformation: (flags & firstConformationFlag) !== 0,
    polymer: (flags & polymerFlag) !== 0,
    hydrogen: (flags & hydrogenFlag) !== 0,
    water: (flags & waterFlag) !== 0,
    structure: secondaryStructures[residues.structure[residue]],
    u: structure.tensors && tensor >= 0 ? structure.tensors.values.subarray(tensor, tensor + 6) : null,
  }
}

// Every atom of the structure, in order
function atomsOf(structure: Structure) {
  return Array.from({ length: structure.atoms.count }, (_, atom) => atomAt(structure, atom))
}

// The text's structure, and its atoms as the tables give them
function parsed(text: string) {
  const structure = parseMmcif(text)
  return { ...structure, structure, atoms: atomsOf(structure) }
}

function assertTensor(u: Float32Array | null, expected: number[], tolerance: number) {
  assert.ok(u)
  assert.equal(u.length, 6)
  for (let k = 0; k < 6; k++) assert.ok(Math.abs(u[k] - expected[k]) <= tolerance, `value ${k}: ${u[k]} for ${expected[k]}`)
}

void test('reads quoted and text-field tokens, skips comments, and reads unquoted ? and . as empty', () => {
  const text = `data_test
# A comment before the title
_struct.title
;  A title
  over two lines
;
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_alt_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.pdbx_PDB_ins_code
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.auth_seq_id
_atom_site.auth_asym_id
# A comment among the rows
ATOM 1 O "O5'" . 'DA' A 1 ? 1.5 -2.25 3 1 A
ATOM 2 C CA .
;ALA
;
A 2 ? 0 0 0 2 A
ATOM 3 C CA A ALA A 3 '?' 0 0 0 3 A # a comment ending a row
`
  const { title, atoms } = parsed(text)
  assert.equal(title, 'A title over two lines')
  assert.equal(atoms.length, 3)
  assert.equal(atoms[0].atomName, "O5'")
  assert.equal(atoms[0].residueName, 'DA')
  assert.equal(atoms[0].altLoc, '')
  assert.equal(atoms[0].insertion, '')
  assert.deepEqual([atoms[0].x, atoms[0].y, atoms[0].z], [1.5, -2.25, 3])
  assert.equal(atoms[1].residueName, 'ALA')
  assert.equal(atoms[1].residueNumber, 2)
  // A quoted ? is a value
  assert.equal(atoms[2].altLoc, 'A')
  assert.equal(atoms[2].insertion, '?')
})

void test('finds columns by name whatever their order', () => {
  const shuffled: Column[] = [
    'Cartn_z',
    'auth_asym_id',
    'B_iso_or_equiv',
    'Cartn_x',
    'label_atom_id',
    'pdbx_PDB_model_num',
    'type_symbol',
    'auth_seq_id',
    'label_comp_id',
    'id',
    'Cartn_y',
    'occupancy',
    'group_PDB',
    'label_asym_id',
    'label_seq_id',
    'label_alt_id',
    'pdbx_PDB_ins_code',
  ]
  const { atoms } = parsed(
    atomTable(
      [{ Cartn_x: '1', Cartn_y: '2', Cartn_z: '3', type_symbol: 'N', label_atom_id: 'N', B_iso_or_equiv: '12.5', occupancy: '0.5' }],
      shuffled,
    ),
  )
  assert.equal(atoms.length, 1)
  const [atom] = atoms
  assert.deepEqual([atom.x, atom.y, atom.z], [1, 2, 3])
  assert.equal(atom.element, 'N')
  assert.equal(atom.atomName, 'N')
  assert.equal(atom.bFactor, 12.5)
  assert.equal(atom.occupancy, 0.5)
})

void test("reads each atom's fields, with their defaults", () => {
  const { atoms, models } = parsed(
    atomTable([
      { type_symbol: 'FE', label_atom_id: 'FE', label_comp_id: 'HEM', label_seq_id: '.', auth_seq_id: '142', group_PDB: 'HETATM' },
      { type_symbol: 'D', label_atom_id: 'D', label_comp_id: 'DOD', label_seq_id: '.', auth_seq_id: '201', group_PDB: 'HETATM' },
      { type_symbol: 'H', label_atom_id: 'HA', label_seq_id: '3', pdbx_PDB_ins_code: 'B' },
      { type_symbol: 'O', label_atom_id: 'O', label_comp_id: 'HOH', label_seq_id: '.', auth_seq_id: '301', group_PDB: 'HETATM' },
    ]),
  )
  assert.deepEqual(models, [1])
  const [iron, deuterium, hydrogen, water] = atoms
  assert.equal(iron.element, 'Fe')
  assert.equal(iron.residueNumber, 142)
  assert.equal(iron.polymer, false)
  assert.equal(iron.water, false)
  assert.equal(iron.hydrogen, false)
  assert.equal(iron.u, null)
  assert.equal(iron.structure, 'none')
  assert.equal(deuterium.hydrogen, true)
  assert.equal(deuterium.water, true)
  assert.equal(hydrogen.hydrogen, true)
  assert.equal(hydrogen.insertion, 'B')
  assert.equal(hydrogen.residueNumber, 3)
  assert.equal(water.water, true)
  assert.equal(water.polymer, false)
  for (const atom of atoms) {
    assert.equal(atom.model, 1)
    assert.equal(atom.firstConformation, true)
    assert.equal(atom.chain, 'A')
  }
})

void test('falls back between the label and author columns, and to defaults without either', () => {
  const text = loop(
    '_atom_site',
    ['group_PDB', 'type_symbol', 'auth_atom_id', 'auth_comp_id', 'label_asym_id', 'label_seq_id', 'Cartn_x', 'Cartn_y', 'Cartn_z'],
    ['ATOM N N GLY B 7 1 2 3', 'ATOM O O HOH C . 4 5 6'],
  )
  const { atoms, models } = parsed(text)
  assert.equal(atoms[0].atomName, 'N')
  assert.equal(atoms[0].residueName, 'GLY')
  assert.equal(atoms[0].chain, 'B')
  // The author's number falls back to the place in the sequence, and a water without either gets 0
  assert.equal(atoms[0].residueNumber, 7)
  assert.equal(atoms[1].residueNumber, 0)
  assert.equal(atoms[0].altLoc, '')
  assert.equal(atoms[0].insertion, '')
  assert.equal(atoms[0].occupancy, 1)
  assert.equal(atoms[0].bFactor, 0)
  assert.equal(atoms[0].model, 1)
  assert.deepEqual(models, [1])
})

void test("marks each residue's first conformation per model", () => {
  const residue = { label_comp_id: 'SER', label_seq_id: '10' }
  const { atoms } = parsed(
    atomTable([
      { ...residue, label_atom_id: 'CA' },
      { ...residue, label_atom_id: 'OG', label_alt_id: 'A', occupancy: '0.6' },
      { ...residue, label_atom_id: 'OG', label_alt_id: 'B', occupancy: '0.4' },
      // Another residue with the same number in another chain lists B first
      { ...residue, label_atom_id: 'OG', label_alt_id: 'B', label_asym_id: 'B', auth_asym_id: 'B' },
      { ...residue, label_atom_id: 'OG', label_alt_id: 'A', label_asym_id: 'B', auth_asym_id: 'B' },
      // The second model lists B first
      { ...residue, label_atom_id: 'OG', label_alt_id: 'B', pdbx_PDB_model_num: '2' },
      { ...residue, label_atom_id: 'OG', label_alt_id: 'A', pdbx_PDB_model_num: '2' },
    ]),
  )
  assert.deepEqual(
    atoms.map((atom) => atom.firstConformation),
    [true, true, false, true, false, true, false],
  )
  assert.deepEqual(
    atoms.map((atom) => atom.altLoc),
    ['', 'A', 'B', 'B', 'A', 'B', 'A'],
  )
  // Occupancies and B-factors are kept in single precision
  assert.equal(atoms[1].occupancy, Math.fround(0.6))
})

void test('keeps every model in file order, and defaultAtoms gives the first model in its first conformations once', () => {
  const { atoms, models, structure } = parsed(
    atomTable([
      { label_atom_id: 'CA', pdbx_PDB_model_num: '3', Cartn_x: '1' },
      { label_atom_id: 'CB', pdbx_PDB_model_num: '3', label_alt_id: 'A' },
      { label_atom_id: 'CB', pdbx_PDB_model_num: '3', label_alt_id: 'B' },
      { label_atom_id: 'CA', pdbx_PDB_model_num: '1', Cartn_x: '2' },
      { label_atom_id: 'CB', pdbx_PDB_model_num: '1', label_alt_id: 'A' },
      { label_atom_id: 'CB', pdbx_PDB_model_num: '1', label_alt_id: 'B' },
    ]),
  )
  assert.deepEqual(models, [3, 1])
  assert.deepEqual(
    atoms.map((atom) => atom.model),
    [3, 3, 3, 1, 1, 1],
  )
  const defaults = defaultAtoms(structure)
  assert.deepEqual([...defaults], [0, 1])
  assert.equal(defaultAtoms(structure), defaults)
  assert.deepEqual([...defaultAtoms(emptyStructure)], [])
  // Each model's chain is a chain of its own, and a residue's alternates stay in it
  assert.equal(structure.chains.count, 2)
  assert.deepEqual([...structure.atoms.residue], [0, 0, 0, 1, 1, 1])
})

void test('reads polymer from the place in the sequence, or from the record type without that column', () => {
  const sequenced = parsed(
    atomTable([
      { group_PDB: 'ATOM', label_comp_id: 'ALA', label_seq_id: '4' },
      { group_PDB: 'HETATM', label_comp_id: 'MSE', label_seq_id: '5', type_symbol: 'SE', label_atom_id: 'SE' },
      { group_PDB: 'HETATM', label_comp_id: 'HEM', label_seq_id: '.', auth_seq_id: '142' },
      { group_PDB: 'HETATM', label_comp_id: 'HOH', label_seq_id: '.', auth_seq_id: '201', type_symbol: 'O' },
    ]),
  )
  assert.deepEqual(
    sequenced.atoms.map((atom) => atom.polymer),
    [true, true, false, false],
  )
  const unsequenced = parsed(
    atomTable(
      [
        { group_PDB: 'ATOM', label_comp_id: 'ALA', auth_seq_id: '4' },
        { group_PDB: 'HETATM', label_comp_id: 'MSE', auth_seq_id: '5' },
        { group_PDB: 'HETATM', label_comp_id: 'HEM', auth_seq_id: '142' },
      ],
      columns.filter((column) => column !== 'label_seq_id'),
    ),
  )
  assert.deepEqual(
    unsequenced.atoms.map((atom) => atom.polymer),
    [true, false, false],
  )
})

void test('gives each residue its secondary structure by label numbering, a strand over a helix, and either over a turn', () => {
  // The author numbers the residues from 101 with an insertion at 104A, which lies in no range, and calls the chain X;
  // the ranges name the chain's label, A, and the residues' places in its sequence
  const authNumbers = ['101', '102', '103', '104', '104', '105', '106', '107', '108']
  const rows: Row[] = authNumbers.map((auth, i) => ({
    label_seq_id: String(i + 1),
    auth_seq_id: auth,
    auth_asym_id: 'X',
    pdbx_PDB_ins_code: i === 4 ? 'A' : '?',
  }))
  rows.push({ label_comp_id: 'HOH', label_seq_id: '.', auth_seq_id: '201', auth_asym_id: 'X', group_PDB: 'HETATM', type_symbol: 'O' })
  const text =
    atomTable(rows) +
    loop(
      '_struct_conf',
      ['conf_type_id', 'id', 'beg_label_asym_id', 'beg_label_seq_id', 'end_label_asym_id', 'end_label_seq_id'],
      [
        'HELX_P HELX_P1 A 2 A 4',
        'STRN STRN1 A 3 A 3',
        'TURN_P TURN_P1 A 4 A 4',
        'TURN_P TURN_P2 A 9 A 9',
        // A range across chains, and one in a chain the atoms don't have, are left out
        'HELX_P HELX_P2 A 1 B 9',
        'HELX_P HELX_P3 B 1 B 9',
      ],
    ) +
    // A one-row table written as a tag and value per column
    `_struct_sheet_range.sheet_id A
_struct_sheet_range.id 1
_struct_sheet_range.beg_label_asym_id A
_struct_sheet_range.beg_label_seq_id 6
_struct_sheet_range.end_label_asym_id A
_struct_sheet_range.end_label_seq_id 7
`
  const { atoms } = parsed(text)
  assert.deepEqual(
    atoms.map((atom) => atom.structure),
    ['none', 'helix', 'strand', 'helix', 'none', 'strand', 'strand', 'none', 'turn', 'none'],
  )
  assert.equal(atoms[4].insertion, 'A')
  assert.equal(atoms[4].residueNumber, 104)
  assert.equal(atoms[4].chain, 'X')
})

void test('a range reaches an inserted residue by its place in the sequence', () => {
  const { atoms, structure } = parsed(
    atomTable([
      { label_seq_id: '1', auth_seq_id: '52' },
      { label_seq_id: '2', auth_seq_id: '52', pdbx_PDB_ins_code: 'A' },
      { label_seq_id: '3', auth_seq_id: '53' },
    ]) +
      `_struct_conf.conf_type_id HELX_P
_struct_conf.beg_label_asym_id A
_struct_conf.beg_label_seq_id 2
_struct_conf.end_label_asym_id A
_struct_conf.end_label_seq_id 2
`,
  )
  assert.deepEqual(
    atoms.map((atom) => atom.structure),
    ['none', 'helix', 'none'],
  )
  assert.deepEqual(
    [...structure.atoms.residue].map((residue) => residueKey(structure, residue)),
    ['A 52 ', 'A 52 A', 'A 53 '],
  )
})

void test('reads anisotropic tensors as U or B, in a loop or a one-row table, skipping a row missing a value', () => {
  const atoms = atomTable([{ id: '1' }, { id: '2' }, { id: '3' }])
  const names = ['id', 'U[1][1]', 'U[2][2]', 'U[3][3]', 'U[1][2]', 'U[1][3]', 'U[2][3]']
  const tolerance = 1e-7
  const uLoop = parsed(
    atoms +
      loop('_atom_site_anisotrop', names, ['1 0.11 0.22 0.33 0.12 0.13 0.23', '2 0.1 0.2 0.3 ? 0.1 0.1', '3 0.4 0.5 0.6 -0.01 -0.02 -0.03']),
  )
  assertTensor(uLoop.atoms[0].u, covariance(0.11, 0.22, 0.33, 0.12, 0.13, 0.23), tolerance)
  assert.equal(uLoop.atoms[1].u, null)
  assertTensor(uLoop.atoms[2].u, covariance(0.4, 0.5, 0.6, -0.01, -0.02, -0.03), tolerance)

  // The tensors may come before the atoms, as B, which is 8π² times U
  const bPerU = 8 * Math.PI * Math.PI
  const bLoop = parsed(
    loop('_atom_site_anisotrop', names.map((name) => name.replace('U', 'B')), ['2 7.9 15.8 23.7 0.79 -1.58 2.37']) + atoms,
  )
  assert.equal(bLoop.atoms[0].u, null)
  assertTensor(bLoop.atoms[1].u, covariance(7.9, 15.8, 23.7, 0.79, -1.58, 2.37).map((b) => b / bPerU), tolerance)
  assert.equal(bLoop.atoms[2].u, null)

  const single = parsed(
    atoms +
      `_atom_site_anisotrop.id 3
_atom_site_anisotrop.U[1][1] 0.01
_atom_site_anisotrop.U[2][2] 0.02
_atom_site_anisotrop.U[3][3] 0.03
_atom_site_anisotrop.U[1][2] 0.001
_atom_site_anisotrop.U[1][3] 0.002
_atom_site_anisotrop.U[2][3] 0.003
`,
  )
  assert.equal(single.atoms[0].u, null)
  assertTensor(single.atoms[2].u, covariance(0.01, 0.02, 0.03, 0.001, 0.002, 0.003), tolerance)

  const incomplete = parsed(
    atoms +
      `_atom_site_anisotrop.id 1
_atom_site_anisotrop.U[1][1] 0.01
_atom_site_anisotrop.U[2][2] 0.02
_atom_site_anisotrop.U[3][3] 0.03
_atom_site_anisotrop.U[1][2] ?
_atom_site_anisotrop.U[1][3] 0.002
_atom_site_anisotrop.U[2][3] 0.003
`,
  )
  assert.equal(incomplete.atoms[0].u, null)
})

// The operator table's columns, and a row of them: an ID, its type and name, and its twelve numbers
const operatorNames = [
  'id',
  'type',
  'name',
  'symmetry_operation',
  ...['[1][1]', '[1][2]', '[1][3]', '[2][1]', '[2][2]', '[2][3]', '[3][1]', '[3][2]', '[3][3]'].map((at) => `matrix${at}`),
  ...['[1]', '[2]', '[3]'].map((at) => `vector${at}`),
]

function operatorRow(id: string, numbers: string[]) {
  return `${id} 'point symmetry operation' ? ? ${numbers.join(' ')}`
}

void test('reads the assemblies, their generators and their operators, in loops or one-row tables', () => {
  const atoms = atomTable([{}, { id: '2', label_asym_id: 'B' }])
  const identityNumbers = ['1.000000', '0.000000', '0.000000', '0.000000', '1.000000', '0.000000', '0.000000', '0.000000', '1.000000', '0.00000', '0.00000', '0.00000']
  const turnNumbers = ['-1.0', '0.0', '0.0', '0.0', '-1.0', '0.0', '0.0', '0.0', '1.0', '12.5', '-3', '0.25']
  const loops = parsed(
    loop('_pdbx_struct_assembly', ['id', 'details', 'method_details', 'oligomeric_details', 'oligomeric_count'], [
      '1 author_defined_assembly ? 60-meric 60',
      'P software_defined_assembly PISA dimeric 2',
    ]) +
      loop('_pdbx_struct_assembly_gen', ['assembly_id', 'oper_expression', 'asym_id_list'], [
        "1 '(1-5)(61-88)' A,B",
        // A long expression may run across lines in a text field, and a list may have spaces after its commas
        '1\n;(1,2,\n3)\n;\n"A, B"',
        'P P B',
      ]) +
      loop('_pdbx_struct_oper_list', operatorNames, [
        operatorRow('1', identityNumbers),
        // Numbers may be quoted, and one may be missing
        operatorRow('P', turnNumbers.map((number) => `'${number}'`)),
        operatorRow('3', [...turnNumbers.slice(0, 11), '?']),
      ]) +
      atoms,
  )
  assert.deepEqual(loops.assemblies.list, [
    { id: '1', oligomers: '60-meric' },
    { id: 'P', oligomers: 'dimeric' },
  ])
  assert.deepEqual(loops.assemblies.generators, [
    { assembly: '1', expression: '(1-5)(61-88)', labels: ['A', 'B'] },
    { assembly: '1', expression: '(1,2,3)', labels: ['A', 'B'] },
    { assembly: 'P', expression: 'P', labels: ['B'] },
  ])
  const [identity, turn, missing] = loops.assemblies.operators
  assert.deepEqual(identity, { id: '1', matrix: identityNumbers.map(Number) })
  assert.deepEqual(turn, { id: 'P', matrix: turnNumbers.map(Number) })
  assert.equal(missing.id, '3')
  assert.deepEqual(missing.matrix.slice(0, 11), turnNumbers.slice(0, 11).map(Number))
  assert.ok(Number.isNaN(missing.matrix[11]))

  // Each table of one row may be written as a tag and value per column, after the atoms
  const tags = (category: string, names: string[], values: string[]) => names.map((name, k) => `${category}.${name} ${values[k]}\n`).join('')
  const single = parsed(
    atoms +
      tags('_pdbx_struct_assembly', ['id', 'details', 'oligomeric_details', 'oligomeric_count'], ['1', 'author_and_software_defined_assembly', 'dimeric', '2']) +
      tags('_pdbx_struct_assembly_gen', ['assembly_id', 'oper_expression', 'asym_id_list'], ['1', '1,2', 'A']) +
      tags('_pdbx_struct_oper_list', operatorNames, ['2', "'crystal symmetry operation'", '2_555', '-x,-y,z', ...turnNumbers]),
  )
  assert.deepEqual(single.assemblies, {
    list: [{ id: '1', oligomers: 'dimeric' }],
    generators: [{ assembly: '1', expression: '1,2', labels: ['A'] }],
    operators: [{ id: '2', matrix: turnNumbers.map(Number) }],
  })
  // A file without them has none
  assert.deepEqual(parsed(atoms).assemblies, { list: [], generators: [], operators: [] })
})

void test("reads the crystal: its cell, its space group, its file's own fractional transform and its methods", () => {
  const atoms = atomTable([{}])
  const matrix = ['0.014789', '0.002568', '0.002603', '0.000000', '0.014897', '0.002200', '0.000000', '0.000000', '0.014639']
  const vector = ['0.00000', '0.10000', '0.00000']
  const transform = [
    ...['[1][1]', '[1][2]', '[1][3]', '[2][1]', '[2][2]', '[2][3]', '[3][1]', '[3][2]', '[3][3]'].map((at, k) => `_atom_sites.fract_transf_matrix${at} ${matrix[k]}\n`),
    ...['[1]', '[2]', '[3]'].map((at, k) => `_atom_sites.fract_transf_vector${at} ${vector[k]}\n`),
  ].join('')
  // As the PDB writes them, a tag and value per column, the cell's with columns the reader passes by
  const single = parsed(
    `_cell.entry_id 10CH\n_cell.length_a 67.618\n_cell.length_b 68.133\n_cell.length_c 69.809\n_cell.angle_alpha 96.730\n` +
      `_cell.angle_beta 98.460\n_cell.angle_gamma 99.850\n_cell.Z_PDB 1\n_cell.length_a_esd ?\n` +
      `_symmetry.entry_id 10CH\n_symmetry.space_group_name_H-M 'P 1'\n_symmetry.Int_Tables_number 1\n` +
      `_exptl.entry_id 10CH\n_exptl.method 'X-RAY DIFFRACTION'\n` +
      transform +
      atoms,
  )
  assert.deepEqual(single.crystal, {
    lengths: [67.618, 68.133, 69.809],
    angles: [96.73, 98.46, 99.85],
    spaceGroup: 'P 1',
    fractional: [...matrix, ...vector].map(Number),
    methods: ['X-RAY DIFFRACTION'],
  })
  // An entry solved by two methods lists them in a loop, and a transform missing a number isn't kept
  const looped = parsed(
    atoms +
      loop('_exptl', ['entry_id', 'method'], ["1ABC 'X-RAY DIFFRACTION'", "1ABC 'NEUTRON DIFFRACTION'"]) +
      transform.replace('fract_transf_vector[3] 0.00000', 'fract_transf_vector[3] ?'),
  )
  assert.deepEqual(looped.crystal.methods, ['X-RAY DIFFRACTION', 'NEUTRON DIFFRACTION'])
  assert.equal(looped.crystal.fractional, null)
  // A file without them has none
  const none = parsed(atoms).crystal
  assert.equal(none.spaceGroup, '')
  assert.equal(none.fractional, null)
  assert.deepEqual(none.methods, [])
  assert.ok([...none.lengths, ...none.angles].every(Number.isNaN))
})

void test("collapses the title's whitespace", () => {
  const { title } = parsed(`_struct.title '  CRAMBIN   AT\t0.54 A  '\n${atomTable([{}])}`)
  assert.equal(title, 'CRAMBIN AT 0.54 A')
  assert.equal(parsed(atomTable([{}])).title, '')
})

void test('throws without an atom table, and without a coordinate column', () => {
  assert.throws(() => parsed('data_empty\n_struct.title Nothing\n'), /no atom table/)
  assert.throws(
    () => parsed(atomTable([{}], columns.filter((column) => column !== 'Cartn_y'))),
    /Cartn_y/,
  )
})

void test('residueKey names the chain, the number and the insertion code', () => {
  const { structure } = parsed(
    atomTable([
      { auth_asym_id: 'B', auth_seq_id: '52', pdbx_PDB_ins_code: 'A' },
      { auth_asym_id: 'B', auth_seq_id: '52' },
      { auth_seq_id: '7' },
    ]),
  )
  assert.equal(structure.residues.count, 3)
  assert.equal(residueKey(structure, 0), 'B 52 A')
  assert.equal(residueKey(structure, 1), 'B 52 ')
  assert.equal(residueKey(structure, 2), 'A 7 ')
})

void test('a residue breaks at a new model, chain, label chain, number or insertion code, and a run at a new model, chain or label chain', () => {
  const { structure } = parsed(
    atomTable([
      { label_atom_id: 'N' },
      { label_atom_id: 'CA' },
      { label_seq_id: '2' },
      { label_seq_id: '2', pdbx_PDB_ins_code: 'A' },
      // A heme in chain A under its own label chain, then a water of chain A under another
      { label_comp_id: 'HEM', label_asym_id: 'C', label_seq_id: '.', auth_seq_id: '142', group_PDB: 'HETATM' },
      { label_comp_id: 'HOH', label_asym_id: 'D', label_seq_id: '.', auth_seq_id: '201', group_PDB: 'HETATM' },
      { auth_asym_id: 'B', label_asym_id: 'B' },
      { pdbx_PDB_model_num: '2' },
    ]),
  )
  assert.deepEqual([...structure.atoms.residue], [0, 0, 1, 2, 3, 4, 5, 6])
  assert.deepEqual([...structure.residues.run], [0, 0, 0, 1, 2, 3, 4])
  assert.deepEqual(structure.runs.label, ['A', 'C', 'D', 'B', 'A'])
  assert.deepEqual([...structure.runs.chain], [0, 0, 0, 1, 2])
  assert.deepEqual(structure.chains.name, ['A', 'B', 'A'])
  assert.deepEqual([...structure.chains.model], [1, 1, 2])
})
