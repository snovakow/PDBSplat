import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CifCategory, CifColumn, type BinaryCif, type EncodedData } from '../src/pdb/bcif.ts'
import { buildCell, cells, lipidChain } from '../src/pdb/cell.ts'
import { loadCell } from '../src/pdb/cellLoad.ts'
import { LoadError } from '../src/pdb/entryLoad.ts'
import { assemblyChoices, copiesLeftOut, placementsFor } from '../src/pdb/placements.ts'
import { entryHolds } from '../src/store.ts'
import { selectAtoms } from '../src/pdb/structure.ts'

// A whole cell read from its two files' tables, built here: each kind of molecule written once and named by its
// entity, placed by the operators its assembly lists with any that hold a number missing left out, and its lipids, in
// one chain, placed a group at a time, the two files' operators kept apart; drawn only as its assembly, so that no
// generator offers a choice and no copies are left out, and loaded from the files as the worker fetches them

// A file's tables as plain values, by category and column, a column of numbers or of text as its values are, and the
// masks of those columns that have one, each value's mark, 2 for ?
type Tables = Record<string, Record<string, readonly (number | string)[]>>
type Masks = Record<string, Record<string, readonly number[]>>

// A column's values and mask as a file encodes them: numbers in doubles, text as a StringArray, a mask in bytes
function encodedOf(values: readonly (number | string)[], mask: readonly number[] | undefined) {
  const numeric = values.every((value) => typeof value === 'number')
  const texts = values.map(String)
  const offsets = [0]
  for (const value of texts) offsets.push(offsets[offsets.length - 1] + value.length)
  const data: EncodedData = numeric
    ? { encoding: [{ kind: 'ByteArray', type: 33 }], data: new Uint8Array(Float64Array.from(values.map(Number)).buffer) }
    : {
        encoding: [
          {
            kind: 'StringArray',
            dataEncoding: [{ kind: 'ByteArray', type: 3 }],
            stringData: texts.join(''),
            offsetEncoding: [{ kind: 'ByteArray', type: 3 }],
            offsets: new Uint8Array(Int32Array.from(offsets).buffer),
          },
        ],
        data: new Uint8Array(Int32Array.from(texts, (_, k) => k).buffer),
      }
  const marks: EncodedData | null = mask ? { encoding: [{ kind: 'ByteArray', type: 4 }], data: Uint8Array.from(mask) } : null
  return { data, marks }
}

// The tables as the reader gives them
function fileOf(tables: Tables, masks: Masks = {}): BinaryCif {
  const categories = Object.entries(tables).map(([name, columns]) => {
    const made = Object.entries(columns).map(([column, values]) => {
      const { data, marks } = encodedOf(values, masks[name]?.[column])
      return new CifColumn(column, data, marks)
    })
    return new CifCategory(name, Object.values(columns)[0].length, made)
  })
  return { encoder: 'by hand', version: '0.3.0', blocks: [{ header: 'cell', categories: new Map(categories.map((c) => [c.name, c])) }] }
}

// A value as MessagePack holds it: a plain object is a map
type Value = null | number | string | Uint8Array | Value[] | { [key: string]: Value }

// Writes a value as MessagePack, numbers as doubles and every length in its widest header
function pack(value: Value): number[] {
  const length = (code: number, size: number) => [code, ...[24, 16, 8, 0].map((shift) => (size >>> shift) & 0xff)]
  if (value === null) return [0xc0]
  if (typeof value === 'number') {
    const view = new DataView(new ArrayBuffer(8))
    view.setFloat64(0, value)
    return [0xcb, ...new Uint8Array(view.buffer)]
  }
  if (typeof value === 'string') {
    const bytes = new TextEncoder().encode(value)
    return [...length(0xdb, bytes.length), ...bytes]
  }
  if (value instanceof Uint8Array) return [...length(0xc6, value.length), ...value]
  if (Array.isArray(value)) return [...length(0xdd, value.length), ...value.flatMap(pack)]
  const entries = Object.entries(value)
  return [...length(0xdf, entries.length), ...entries.flatMap(([key, item]) => [...pack(key), ...pack(item)])]
}

// An encoding chain as a file writes it
function encodingValue(encoding: EncodedData['encoding']): Value[] {
  return encoding.map((step): Value =>
    step.kind === 'StringArray'
      ? { ...step, dataEncoding: encodingValue(step.dataEncoding), offsetEncoding: encodingValue(step.offsetEncoding) }
      : step.kind === 'ByteArray'
        ? { kind: step.kind, type: step.type }
        : { kind: step.kind },
  )
}

// The tables as a BinaryCIF file's bytes
function bytesOf(tables: Tables, masks: Masks = {}) {
  const categories = Object.entries(tables).map(([name, columns]) => ({
    name,
    rowCount: Object.values(columns)[0].length,
    columns: Object.entries(columns).map(([column, values]) => {
      const { data, marks } = encodedOf(values, masks[name]?.[column])
      return {
        name: column,
        data: { encoding: encodingValue(data.encoding), data: data.data },
        mask: marks && { encoding: encodingValue(marks.encoding), data: marks.data },
      }
    }),
  }))
  return Uint8Array.from(pack({ encoder: 'by hand', version: '0.3.0', dataBlocks: [{ header: 'cell', categories }] }))
}

// Operators that turn nothing, with the shifts along x given
function operators(ids: readonly string[], shifts: readonly number[]) {
  const columns: Record<string, readonly (number | string)[]> = { id: ids }
  for (const row of [1, 2, 3]) for (const column of [1, 2, 3]) columns[`matrix[${row}][${column}]`] = ids.map(() => (row === column ? 1 : 0))
  columns['vector[1]'] = shifts
  columns['vector[2]'] = ids.map(() => 0)
  columns['vector[3]'] = ids.map(() => 0)
  return columns
}

// Three kinds of molecule, KINASE and two that share the last part of their names, so keep their entities' IDs, and
// the operators that place them: the copy by the fourth, whose shift is missing, is left out
const moleculeTables: Tables = {
  _entity: {
    id: ['1', '2', '3'],
    type: ['polymer', 'polymer', 'polymer'],
    pdbx_description: ['root.cell.interior.proteins.KINASE', 'root.cell.interior.proteins.SAME', 'root.cell.surface.proteins.SAME'],
  },
  _atom_site: {
    type_symbol: ['N', 'C', 'C', 'O', 'S'],
    label_atom_id: ['N', 'CA', 'CA', 'O', 'SG'],
    label_comp_id: ['ALA', 'ALA', 'GLY', 'SER', 'CYS'],
    label_asym_id: ['A', 'A', 'A', 'B', 'C'],
    auth_asym_id: ['A', 'A', 'A', 'B', 'C'],
    label_entity_id: ['1', '1', '1', '2', '3'],
    auth_seq_id: ['ALA', 'ALA', 'GLY', 'SER', 'CYS'],
    Cartn_x: [0, 1, 2, 0, 0],
    Cartn_y: [0, 0, 0, 1, 2],
    Cartn_z: [0, 0, 0, 0, 0],
  },
  _pdbx_struct_assembly: { id: ['1'], oligomeric_details: ['cell'] },
  _pdbx_struct_assembly_gen: { assembly_id: ['1', '1'], oper_expression: ['(1-2)', '(3,4)'], asym_id_list: ['A', 'B,C'] },
  _pdbx_struct_oper_list: operators(['1', '2', '3', '4'], [0, 100, 200, 0]),
}
const moleculeMasks: Masks = { _pdbx_struct_oper_list: { 'vector[1]': [0, 0, 0, 2] } }

// Two lipids, each in a label chain of its own, placed twice by the same operator, so that their copies coincide
const lipidTables: Tables = {
  _atom_site: {
    type_symbol: ['C', 'P', 'C', 'P'],
    label_atom_id: ['C1', 'P', 'C1', 'P'],
    label_comp_id: ['POPC', 'POPC', 'POPC', 'POPC'],
    label_asym_id: ['L1', 'L1', 'L2', 'L2'],
    Cartn_x: [300, 301, 300, 301],
    Cartn_y: [0, 0, 5, 5],
    Cartn_z: [0, 0, 0, 0],
  },
  _pdbx_struct_assembly: { id: ['1'], oligomeric_details: ['cell'] },
  _pdbx_struct_assembly_gen: { assembly_id: ['1'], oper_expression: ['(1-2)'], asym_id_list: ['L1,L2'] },
  _pdbx_struct_oper_list: operators(['1', '2'], [0, 0]),
}

const molecules = fileOf(moleculeTables, moleculeMasks)
const lipids = fileOf(lipidTables)

void test('a cell names each kind of molecule by its entity, numbers residues by their place, and puts every lipid in one chain', () => {
  const structure = buildCell(molecules, lipids).finish('cell')
  const { atoms, residues, chains, runs } = structure
  assert.equal(atoms.count, 9)
  assert.deepEqual(chains.name, ['KINASE', '2', '3', lipidChain])
  // ALA's two atoms are one residue, GLY the next, numbered by their place in the label chain
  assert.deepEqual(Array.from(residues.number.subarray(0, 3)), [1, 2, 1])
  assert.equal(runs.count, 5)
  // The molecules are polymers, by their entities' type, and the lipids ligands
  assert.equal(structure.tallies.ligands, 4)
  assert.equal(structure.assemblies.only, '1')
  // The lipids' operators follow the molecules', their expression moved with them
  assert.deepEqual(
    structure.assemblies.operators.map((operator) => operator.id),
    ['1', '2', '3', '4', '5', '6'],
  )
  assert.deepEqual(
    structure.assemblies.generators.map((generator) => generator.expression),
    ['(1-2)', '(3,4)', '(5-6)'],
  )
  assert.ok(Number.isNaN(structure.assemblies.operators[3].matrix[9]))
})

void test('a cell is placed by its assembly alone, each kind by its copies, offers no generator, and leaves no copy out', () => {
  const structure = buildCell(molecules, lipids).finish('cell')
  const placements = placementsFor(structure, '')
  assert.equal(placements.plain, false)
  // The fourth operator's copy is left out; the lipids' group is one piece a copy, holding both label chains
  assert.deepEqual(placements.pieces.names.slice(1), ['KINASE', 'KINASE-2', '2-3', '3-3', `${lipidChain}-5`, `${lipidChain}-6`])
  assert.deepEqual(placements.pieces.runs.slice(1), [null, null, null, null, null, null])
  assert.deepEqual(Array.from(placements.operators.subarray(12 + 9, 12 + 10)), [0])
  assert.deepEqual(Array.from(placements.operators.subarray(24 + 9, 24 + 10)), [100])
  // Every choice draws the assembly, so none is offered
  assert.deepEqual(assemblyChoices(structure), [])
  assert.equal(placementsFor(structure, '1'), placements)
  const holds = entryHolds({ structure, placements })
  assert.equal(holds.assemblies, false)
  assert.equal(holds.lattice, false)
  assert.equal(holds.duplex, false)
  assert.equal(holds.ligands, true)
  // The two copies of the lipids lie at one place, and both stand
  const shown = selectAtoms(structure, () => true)
  assert.deepEqual(copiesLeftOut(structure, placements, shown.mask), new Array(7).fill(null))
})

void test('a cell loads from its two files, fetched at once, and is framed by every copy its assembly places', async (t) => {
  t.mock.method(console, 'info', () => undefined)
  const source = cells.get('MGEN')
  assert.ok(source)
  const bodies = new Map([
    [source.molecules, bytesOf(moleculeTables, moleculeMasks)],
    [source.lipids, bytesOf(lipidTables)],
  ])
  const requested: string[] = []
  const serve = (missing: string) => (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString()
    requested.push(url)
    const body = url === missing ? undefined : bodies.get(url)
    return Promise.resolve(body ? new Response(body, { headers: { 'content-length': String(body.length) } }) : new Response(null, { status: 404 }))
  }
  const choice = { hydrogens: true, waters: false, conformations: 'first' as const, allModels: false }
  const batches: number[] = []
  const result = await loadCell('MGEN', choice, { fetch: serve(''), onBatch: (batch) => batches.push(batch.expected) })
  assert.deepEqual(requested, [source.molecules, source.lipids])
  for (const url of requested) assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/ccsb-scripps\/MycoplasmaGenitalium\/[0-9a-f]{40}\/Models\//)
  assert.equal(result.structure.atoms.count, 9)
  assert.equal(result.structure.title, source.title)
  assert.deepEqual(batches, [9])
  assert.equal(result.report.sizing, 'counted')
  assert.equal(result.report.compressed, [...bodies.values()].reduce((sum, body) => sum + body.length, 0))
  // Framed by the copies, from the molecules at x 0 to the lipids at 301, not by the atoms as written
  assert.ok(result.bounds.center[0] > 100, String(result.bounds.center[0]))
  assert.ok(result.bounds.radius > 150, String(result.bounds.radius))
  await assert.rejects(loadCell('MGEN', choice, { fetch: serve(source.lipids) }), (error) => error instanceof LoadError && /HTTP 404/.test(error.message))
  await assert.rejects(loadCell('NONE', choice, { fetch: serve('') }), LoadError)
})
