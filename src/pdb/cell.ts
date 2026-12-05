// A whole cell, as cellPACK builds one: a model of every molecule in it, each kind written once about its own origin
// and placed by operators as many times as the cell holds it, with its membrane's lipids written as a patch and placed
// a group at a time, both read from BinaryCIF. The structure holds each kind's atoms once, its assembly every copy, and
// the cell is always drawn as that assembly, as the atoms as written lie piled at the origin and are no picture

import type { BinaryCif, CifCategory } from './bcif.ts'
import type { AtomVisitor } from './mmcif.ts'
import { StructureBuilder, type Assemblies, type AtomRecord } from './structure.ts'

// Where a cell's files are fetched from: the repository of the Center for Computational Structural Biology's model of
// Mycoplasma genitalium, at a commit of its own, so that the example can't change under the page. The files are MIT
// licensed, and fetched as the page asks for them
const repository = 'https://raw.githubusercontent.com/ccsb-scripps/MycoplasmaGenitalium'
const commit = 'b2e9b4e8534539b3f97e9680b83e10713349f69b'

// A cell the page offers: its title, and the files of its molecules and of its membrane's lipids
export interface CellSource {
  title: string
  molecules: string
  lipids: string
}

// The cells by the IDs the panel lists them by, which lie outside the PDB's pattern of a digit and three more
export const cells: ReadonlyMap<string, CellSource> = new Map([
  [
    'MGEN',
    {
      title: 'A whole Mycoplasma genitalium cell, modelled with cellPACK',
      molecules: `${repository}/${commit}/Models/cellpack_atom_instances_1189_curated.bcif`,
      lipids: `${repository}/${commit}/Models/lipid_1189.bcif`,
    },
  ],
])

// The chain every lipid of a membrane is in, so that each group of them its file places together is one piece
export const lipidChain = 'LIPIDS'

const waterNames = new Set(['HOH', 'WAT', 'H2O', 'DOD'])

// The tables of a file's first data block, by name
function categoriesOf(file: BinaryCif) {
  const block = file.blocks.at(0)
  if (!block) throw new Error('The file holds no data block')
  return block.categories
}

// A category's column of text, or of empty text where it has no such column
function textsOr(category: CifCategory, name: string) {
  return category.texts(name) ?? new Array<string>(category.rowCount).fill('')
}

// An element's symbol as the text form's reader takes it: its first letter upper case and the rest lower
function elementOf(symbol: string) {
  return symbol.charAt(0).toUpperCase() + symbol.slice(1).toLowerCase()
}

// The name of each entity a file's _entity table describes, by its ID, and whether it's a polymer. cellPACK names each
// kind of molecule by a path, such as root.mge.interior.proteins.RNA_POLYMERASE, whose last part names it
function entitiesOf(categories: Map<string, CifCategory>) {
  const table = categories.get('_entity')
  const named = new Map<string, { name: string; polymer: boolean }>()
  if (!table) return named
  const ids = textsOr(table, 'id')
  const types = textsOr(table, 'type')
  const descriptions = textsOr(table, 'pdbx_description')
  const names = descriptions.map((description) => description.split('.').at(-1) ?? '')
  ids.forEach((id, k) => {
    // A kind whose name another shares, or that has none, keeps its ID
    const unique = names[k] !== '' && names.indexOf(names[k]) === names.lastIndexOf(names[k])
    named.set(id, { name: unique ? names[k] : id, polymer: types[k] === 'polymer' })
  })
  return named
}

// The operators' columns: the rotation's nine numbers by rows, then the shift's three
const operatorColumns = [
  ...['[1][1]', '[1][2]', '[1][3]', '[2][1]', '[2][2]', '[2][3]', '[3][1]', '[3][2]', '[3][3]'].map((at) => `matrix${at}`),
  ...['[1]', '[2]', '[3]'].map((at) => `vector${at}`),
]

// An operator's ID, or each in an expression, moved past the IDs another file took, where they're numbers, so that
// the two files' operators stay apart once they're one list
function shifted(text: string, by: number) {
  return by === 0 ? text : text.replace(/\d+/g, (digits) => String(Number(digits) + by))
}

// Adds a file's assemblies to those gathered so far: its assemblies that aren't listed yet, each of its generators,
// and its operators, each read with Number, a number missing or not one reading as NaN, which places nothing. Its
// operators' IDs, and the expressions naming them, are moved past the largest ID gathered so far
function addAssemblies(categories: Map<string, CifCategory>, assemblies: Assemblies) {
  const listed = categories.get('_pdbx_struct_assembly')
  const generators = categories.get('_pdbx_struct_assembly_gen')
  const operators = categories.get('_pdbx_struct_oper_list')
  let largest = 0
  for (const { id } of assemblies.operators) if (/^\d+$/.test(id)) largest = Math.max(largest, Number(id))
  if (listed) {
    const ids = textsOr(listed, 'id')
    const oligomers = textsOr(listed, 'oligomeric_details')
    ids.forEach((id, k) => {
      if (id !== '' && !assemblies.list.some((assembly) => assembly.id === id)) assemblies.list.push({ id, oligomers: oligomers[k] })
    })
  }
  if (generators) {
    const assembly = textsOr(generators, 'assembly_id')
    const expressions = textsOr(generators, 'oper_expression')
    const lists = textsOr(generators, 'asym_id_list')
    for (let row = 0; row < generators.rowCount; row++) {
      assemblies.generators.push({
        assembly: assembly[row],
        expression: shifted(expressions[row].replace(/\s+/g, ''), largest),
        labels: lists[row]
          .split(',')
          .map((label) => label.trim())
          .filter((label) => label !== ''),
      })
    }
  }
  if (operators) {
    const ids = textsOr(operators, 'id')
    const columns = operatorColumns.map((name) => operators.numbers(name))
    for (let row = 0; row < operators.rowCount; row++) {
      if (ids[row] === '') continue
      assemblies.operators.push({ id: shifted(ids[row], largest), matrix: columns.map((column) => (column ? column[row] : NaN)) })
    }
  }
}

// Adds a file's atoms to the builder, telling each to a visitor as the text form's reader does. cellPACK writes no
// residue's place in its sequence, and puts the residue's name where its number would be, so each stretch of atoms of
// one residue name in one label chain is a residue, numbered by its place in that chain: two residues of one name side
// by side read as one. A molecule's polymer flag is its entity's, and the lipids, which have no entity, are no polymer
// and so are ligands. Each molecule's chain is named by its kind, and every lipid is in the one lipid chain
function addAtoms(categories: Map<string, CifCategory>, builder: StructureBuilder, visitor: AtomVisitor | undefined, lipids: boolean) {
  const table = categories.get('_atom_site')
  if (!table) throw new Error('The file has no atom table')
  const [x, y, z] = ['Cartn_x', 'Cartn_y', 'Cartn_z'].map((name) => {
    const column = table.numbers(name)
    if (!column) throw new Error(`The atom table has no ${name} column`)
    return column
  })
  const entities = entitiesOf(categories)
  const symbols = textsOr(table, 'type_symbol')
  const atomNames = table.texts('label_atom_id') ?? textsOr(table, 'auth_atom_id')
  const residueNames = table.texts('label_comp_id') ?? textsOr(table, 'auth_comp_id')
  const labels = textsOr(table, 'label_asym_id')
  const authors = table.texts('auth_asym_id') ?? labels
  const entityIds = textsOr(table, 'label_entity_id')
  const occupancies = table.numbers('occupancy')
  const bFactors = table.numbers('B_iso_or_equiv')
  const models = table.numbers('pdbx_PDB_model_num')
  // One record serves every row, which the builder copies from
  const atom: AtomRecord = {
    x: 0,
    y: 0,
    z: 0,
    element: '',
    atomName: '',
    altLoc: '',
    occupancy: 1,
    bFactor: 0,
    model: 1,
    chain: '',
    labelChain: '',
    residueName: '',
    residueNumber: 0,
    insertion: '',
    hydrogen: false,
    water: false,
    firstConformation: true,
    polymer: false,
  }
  const elements = new Map<string, string>()
  let place = 0
  for (let row = 0; row < table.rowCount; row++) {
    const label = labels[row]
    const residueName = residueNames[row]
    if (row === 0 || label !== labels[row - 1]) place = 1
    else if (residueName !== residueNames[row - 1]) place++
    let element = elements.get(symbols[row])
    if (element === undefined) {
      element = elementOf(symbols[row])
      elements.set(symbols[row], element)
    }
    const entity = entities.get(entityIds[row])
    atom.x = x[row]
    atom.y = y[row]
    atom.z = z[row]
    atom.element = element
    atom.atomName = atomNames[row]
    const occupancy = occupancies ? occupancies[row] : NaN
    atom.occupancy = Number.isFinite(occupancy) ? occupancy : 1
    const bFactor = bFactors ? bFactors[row] : NaN
    atom.bFactor = Number.isFinite(bFactor) ? bFactor : 0
    const model = models ? models[row] : NaN
    atom.model = Number.isFinite(model) ? model : 1
    atom.chain = lipids ? lipidChain : (entity?.name ?? authors[row])
    atom.labelChain = label
    atom.residueName = residueName
    atom.residueNumber = place
    atom.hydrogen = element === 'H' || element === 'D'
    atom.water = waterNames.has(residueName)
    atom.polymer = !lipids && entity?.polymer === true
    const added = builder.add(atom)
    visitor?.atom(atom, added, builder.residueCount - 1, builder.chainRow)
  }
}

// The assembly a cell is drawn as: the one its molecules' file lists, which its lipids' file lists as well
const cellAssembly = '1'

// Builds a cell's structure from its molecules' and its lipids' files, the molecules first, telling each atom to a
// visitor as it's added: its atoms, and its assembly of every copy of every molecule and every group of lipids, which
// it's always drawn as
export function buildCell(molecules: BinaryCif, lipids: BinaryCif, visitor?: AtomVisitor): StructureBuilder {
  const files = [categoriesOf(molecules), categoriesOf(lipids)]
  const rows = files.reduce((sum, categories) => sum + (categories.get('_atom_site')?.rowCount ?? 0), 0)
  const builder = new StructureBuilder(rows)
  const assemblies: Assemblies = { list: [], generators: [], operators: [] }
  files.forEach((categories, k) => {
    addAtoms(categories, builder, visitor, k === 1)
    addAssemblies(categories, assemblies)
  })
  const only = assemblies.list.some((assembly) => assembly.id === cellAssembly) ? cellAssembly : assemblies.list.at(0)?.id
  builder.setAssemblies(only === undefined ? assemblies : { ...assemblies, only })
  return builder
}
