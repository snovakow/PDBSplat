import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  defaultOptions,
  isOption,
  optionKeys,
  viewOptions,
  wholeEntry,
  type Folder,
  type ViewOptions,
} from '../src/options.ts'
import { noBounds, type StructureBounds } from '../src/pdb/bounds.ts'
import type { LoadReport } from '../src/pdb/entryLoad.ts'
import type { EntryReply } from '../src/pdb/entryWorker.ts'
import { setWorkerMaker } from '../src/pdb/fetchEntry.ts'
import type { MergedLevels } from '../src/pdb/merge.ts'
import { assemblyPlacements, latticePlacements, plainPlacements, type Placements } from '../src/pdb/placements.ts'
import {
  emptyStructure,
  noAssemblies,
  noCrystal,
  StructureBuilder,
  type Assemblies,
  type AtomRecord,
  type Crystal,
  type ShownChoice,
  type Structure,
} from '../src/pdb/structure.ts'
import {
  entryHolds,
  examples,
  firstEntry,
  isShown,
  openingOptions,
  shownAtoms,
  shownModel,
  useStore,
} from '../src/store.ts'
import { hasGhosts, hasSolids, isOpaque, styles } from '../src/viewer/styles.ts'

// The store's pure rules: which atoms are shown, which model, the shown atoms' one array, that unchanged options keep
// their object, that the options table gives the defaults, and that the opening look holds together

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

// A structure of the atoms given, each the base atom with its changes, in order, and the assemblies and the crystal its
// file gives
function structureOf(atoms: Partial<AtomRecord>[], assemblies: Assemblies = noAssemblies, crystal: Crystal = noCrystal): Structure {
  const builder = new StructureBuilder()
  for (const changes of atoms) builder.add({ ...base, ...changes })
  builder.setAssemblies(assemblies)
  builder.setCrystal(crystal)
  return builder.finish()
}

// A crystal in P 21 21 21, solved by diffraction, as 1BNA's
const crystal: Crystal = { lengths: [24.87, 40.39, 66.2], angles: [90, 90, 90], spaceGroup: 'P 21 21 21', fractional: null, methods: ['X-RAY DIFFRACTION'] }

// The identity, a half turn about z, and the same turn ten ångströms along x, as a file's operators
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
const halfTurn = [-1, 0, 0, 0, -1, 0, 0, 0, 1, 0, 0, 0]
const shiftedTurn = [-1, 0, 0, 0, -1, 0, 0, 0, 1, 10, 0, 0]

// An assembly 1 of a file, its generators' expressions applied to label chains, its operators those listed
function assemblyOf(generators: [string, string[]][], operators: [string, number[]][] = [['1', identity], ['2', shiftedTurn]]): Assemblies {
  return {
    list: [{ id: '1', oligomers: 'dimeric' }],
    generators: generators.map(([expression, labels]) => ({ assembly: '1', expression, labels })),
    operators: operators.map(([id, matrix]) => ({ id, matrix })),
  }
}

// A chain copied by a half turn ten ångströms along x, which makes a dimer
const dimerOf = (label: string) => assemblyOf([['1,2', [label]]])
const dimer = dimerOf('A')

// What an entry holds under its own placements, or an assembly's
const heldBy = (structure: Structure, placements: Placements = plainPlacements(structure)) => entryHolds({ structure, placements })

// An ideal duplex of four pairs of B-DNA, along an axis through the given x parallel to z: each pair a purine of chain
// P and a pyrimidine of chain Q, in their pair's plane, their facing nitrogens 2.9 Å apart, Q's first residue pairing
// with P's last
function duplexAt(offset: number): Partial<AtomRecord>[] {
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
  const atoms: Partial<AtomRecord>[] = []
  const place = (x: number, y: number, pair: number) => {
    const angle = (pair * 36 * Math.PI) / 180
    return { x: offset + x * Math.cos(angle) - y * Math.sin(angle), y: x * Math.sin(angle) + y * Math.cos(angle), z: pair * 3.38 }
  }
  for (let k = 0; k < 4; k++) {
    for (const [atomName, x, y] of purine) atoms.push({ chain: 'P', labelChain: 'P', residueName: 'DA', residueNumber: k + 1, atomName, ...place(x, y, k) })
  }
  for (let j = 0; j < 4; j++) {
    for (const [name, x, y] of purine) {
      const atomName = name === 'N9' ? 'N1' : name === 'N1' ? 'N3' : name
      atoms.push({ chain: 'Q', labelChain: 'Q', residueName: 'DT', residueNumber: 5 + j, atomName, ...place(-x, y, 3 - j) })
    }
  }
  return atoms
}

// A heavy atom, a hydrogen, a water, an alternate in a later conformation and an atom of the second model, the rows 0
// to 4 of the structure they make in that order
const heavy: Partial<AtomRecord> = {}
const hydrogen: Partial<AtomRecord> = { element: 'H', atomName: 'HA', hydrogen: true }
const water: Partial<AtomRecord> = { residueName: 'HOH', residueNumber: 301, water: true, polymer: false }
const alternate: Partial<AtomRecord> = { atomName: 'CB', altLoc: 'B', firstConformation: false }
const later: Partial<AtomRecord> = { model: 2 }

void test('isShown follows Hydrogens, Waters, Alternates and the model shown', () => {
  const shown = { hydrogens: true, waters: true, conformations: 'all' } as const
  const hidden = { hydrogens: false, waters: false, conformations: 'first' } as const
  const structure = structureOf([heavy, hydrogen, water, alternate, later])
  const is = (atom: number, options: Pick<ViewOptions, 'hydrogens' | 'waters' | 'conformations'>, model: number | null) =>
    isShown(structure, atom, options, model)
  for (const model of [null, 1]) {
    assert.equal(is(0, shown, model), true)
    assert.equal(is(0, hidden, model), true)
    assert.equal(is(1, shown, model), true)
    assert.equal(is(1, hidden, model), false)
    assert.equal(is(1, { ...hidden, hydrogens: true }, model), true)
    assert.equal(is(2, shown, model), true)
    assert.equal(is(2, hidden, model), false)
    assert.equal(is(2, { ...hidden, waters: true }, model), true)
    assert.equal(is(3, shown, model), true)
    assert.equal(is(3, hidden, model), false)
    assert.equal(is(3, { ...hidden, conformations: 'all' }, model), true)
  }
  assert.equal(is(4, shown, null), true)
  assert.equal(is(4, shown, 2), true)
  assert.equal(is(4, shown, 1), false)
  assert.equal(is(0, shown, 2), false)
})

void test('shownModel is the first model, the one playing, or null for every model at once', () => {
  const models = [3, 1, 2]
  const state = (shown: 'first' | 'all' | 'play', model: number) => ({ options: { ...defaultOptions, models: shown }, models, model })
  assert.equal(shownModel(state('first', 2)), 3)
  assert.equal(shownModel(state('play', 2)), 2)
  assert.equal(shownModel(state('all', 2)), null)
  // Without models, as before an entry loads, the first is the one held
  assert.equal(shownModel({ options: defaultOptions, models: [], model: 0 }), 0)
})

void test('setOptions keeps the same options object while nothing changes', (t) => {
  const { setOptions } = useStore.getState()
  t.after(() => setOptions(defaultOptions))
  const before = useStore.getState().options
  assert.equal(before, defaultOptions)
  setOptions({})
  assert.equal(useStore.getState().options, before)
  setOptions({ opacity: before.opacity, style: before.style })
  assert.equal(useStore.getState().options, before)
  setOptions({ opacity: 0.5 })
  const changed = useStore.getState().options
  assert.notEqual(changed, before)
  assert.equal(changed.opacity, 0.5)
  assert.equal(changed.style, before.style)
  setOptions({ opacity: 0.5 })
  assert.equal(useStore.getState().options, changed)
  setOptions({ opacity: 0.5, blend: 'glow' })
  assert.notEqual(useStore.getState().options, changed)
  assert.equal(useStore.getState().options.blend, 'glow')
  // The defaults are untouched
  assert.equal(defaultOptions.opacity, 1)
  assert.equal(defaultOptions.blend, 'normal')
})

void test('shownAtoms gives the same selection while the entry, Hydrogens, Waters, Alternates and the model stand', () => {
  const atoms = [heavy, hydrogen, water, alternate, later]
  const structure = structureOf(atoms)
  const state = (changes: Partial<ViewOptions>, model = 1) => ({ structure, options: { ...defaultOptions, ...changes }, models: [1, 2], model })
  const rows = (selected: ReturnType<typeof shownAtoms>) => [...selected.rows]
  const shown = shownAtoms(state({}))
  assert.deepEqual(rows(shown), [0, 1])
  assert.deepEqual([...shown.mask], [1, 1, 0, 0, 0])
  assert.equal(shown.count, 2)
  // Another state with the same inputs, as every other change to the store leaves them, gives the very same selection
  assert.equal(shownAtoms(state({})), shown)
  assert.equal(shownAtoms(state({ opacity: 0.5, colorBy: 'element', style: 'surface' })), shown)
  assert.equal(shownAtoms(state({ models: 'play' }, 1)), shown)
  // Any of its inputs changing gives a new one
  const fewer = shownAtoms(state({ hydrogens: false }))
  assert.notEqual(fewer, shown)
  assert.deepEqual(rows(fewer), [0])
  assert.deepEqual(rows(shownAtoms(state({ waters: true }))), [0, 1, 2])
  assert.deepEqual(rows(shownAtoms(state({ conformations: 'all' }))), [0, 1, 3])
  assert.deepEqual(rows(shownAtoms(state({ models: 'all' }))), [0, 1, 4])
  assert.deepEqual(rows(shownAtoms(state({ models: 'play' }, 2))), [4])
  const again = shownAtoms(state({}))
  assert.notEqual(again, shown)
  assert.deepEqual(again, shown)
  assert.notEqual(shownAtoms({ ...state({}), structure: structureOf(atoms) }), again)
  // The store's own state selects the same way
  assert.equal(shownAtoms(useStore.getState()).count, 0)
})

void test('an entry holds models, alternates, waters, hydrogens, assemblies, a lattice and a duplex by what its structure holds, and ligands by what its placements place', () => {
  const plain = structureOf([heavy])
  assert.deepEqual(heldBy(plain), {
    models: false,
    alternates: false,
    waters: false,
    hydrogens: false,
    ligands: false,
    assemblies: false,
    lattice: false,
    duplex: false,
  })
  // Before an entry loads it holds none of them
  assert.deepEqual(heldBy(emptyStructure), heldBy(plain))
  const atoms: Partial<AtomRecord>[] = [
    hydrogen,
    water,
    { atomName: 'CB', altLoc: 'A' },
    alternate,
    later,
    { residueName: 'HEM', residueNumber: 142, polymer: false },
    ...duplexAt(100),
  ]
  const full = structureOf(atoms, dimer, crystal)
  const holds = heldBy(full)
  assert.deepEqual(holds, wholeEntry)
  assert.equal(heldBy(full), holds)
  assert.notEqual(heldBy(structureOf(atoms, dimer, crystal)), holds)
  // Each by its own atoms alone
  const alone = (atom: Partial<AtomRecord>) => heldBy(structureOf([atom]))
  assert.equal(alone(hydrogen).hydrogens, true)
  assert.equal(alone(hydrogen).waters, false)
  assert.equal(alone(water).waters, true)
  assert.equal(alone({ altLoc: 'A' }).alternates, true)
  // A water is outside the polymer chains, as a ligand is, and isn't one
  assert.equal(alone(water).ligands, false)
  assert.equal(alone({ residueName: 'HEM', polymer: false }).ligands, true)
  // A ligand only in a later conformation isn't one
  assert.equal(alone({ residueName: 'HEM', polymer: false, altLoc: 'B', firstConformation: false }).ligands, false)
  // An assembly that leaves out the chain holding the ligand holds none, and the same object comes back for it
  const ligandApart = structureOf([heavy, { chain: 'B', labelChain: 'B', residueName: 'HEM', polymer: false }], assemblyOf([['1', ['A']]]))
  const proteinOnly = assemblyPlacements(ligandApart, '1')
  assert.ok(proteinOnly)
  assert.equal(heldBy(ligandApart).ligands, true)
  assert.equal(heldBy(ligandApart, proteinOnly).ligands, false)
  assert.equal(heldBy(ligandApart, proteinOnly), heldBy(ligandApart, proteinOnly))
  assert.equal(heldBy(structureOf([heavy, later])).models, true)
  // An assembly is held where it draws a picture the asymmetric unit doesn't: copying a chain, or leaving one out, but
  // not placing each chain once where it stands, nor moving the whole entry rigidly, which its framing takes away
  const twoChains: Partial<AtomRecord>[] = [heavy, { chain: 'B', labelChain: 'B' }]
  const assembled = (assemblies: Assemblies) => heldBy(structureOf(twoChains, assemblies)).assemblies
  assert.equal(assembled(assemblyOf([['1,2', ['A', 'B']]])), true)
  assert.equal(assembled(assemblyOf([['1', ['A']]])), true)
  assert.equal(assembled(assemblyOf([['1', ['A', 'B']]])), false)
  assert.equal(assembled(assemblyOf([['1', ['A']], ['1', ['B']]])), false)
  assert.equal(assembled(assemblyOf([['2', ['A', 'B']]])), false)
  assert.equal(assembled(assemblyOf([['2', ['A', 'B']]], [['2', halfTurn]])), false)
  // Nor one whose operator isn't given, or that names a chain the entry hasn't
  assert.equal(assembled(assemblyOf([['3', ['A', 'B']]])), false)
  assert.equal(assembled(assemblyOf([['1,2', ['C']]])), false)
  assert.equal(assembled(noAssemblies), false)
  // A lattice where the entry was solved as a crystal in a group of more than one operator, whatever's placed
  const latticed = (given: Crystal) => heldBy(structureOf([heavy], noAssemblies, given)).lattice
  assert.equal(latticed(crystal), true)
  assert.equal(heldBy(structureOf(twoChains, dimer, crystal), assemblyPlacements(structureOf(twoChains, dimer, crystal), '1') ?? undefined).lattice, true)
  assert.equal(latticed({ ...crystal, spaceGroup: 'P 1' }), false)
  assert.equal(latticed({ ...crystal, spaceGroup: 'P 21' }), false)
  assert.equal(latticed({ ...crystal, methods: ['SOLUTION NMR'] }), false)
  assert.equal(latticed(noCrystal), false)
  // A duplex where its copies, laid end to end, keep clear of one another, which an atom on its axis above it doesn't
  assert.equal(heldBy(structureOf(duplexAt(0))).duplex, true)
  assert.equal(heldBy(structureOf([...duplexAt(0), { x: 0, y: 0, z: 14 }])).duplex, false)
  assert.equal(heldBy(structureOf(duplexAt(0).filter((atom) => atom.chain === 'P'))).duplex, false)
})

void test('Copies lays the entry along its duplex and frames the strand, and an assembly or a lattice is drawn over it', () => {
  const structure = structureOf(duplexAt(0), dimerOf('P'), crystal)
  const entryBounds: StructureBounds = { center: [0, 0, 5], radius: 12, spread: [20, 0, 0, 20, 0, 4] }
  useStore.setState({ structure, entryBounds, bounds: entryBounds, options: defaultOptions })
  useStore.getState().setOptions({ copies: 3 })
  const laid = useStore.getState()
  assert.equal(laid.placements.pieces.count, 6)
  assert.deepEqual(laid.placements.pieces.names, ['', 'P', 'Q', 'P-2', 'Q-2', 'P-3', 'Q-3'])
  assert.ok(laid.bounds.radius > entryBounds.radius)
  // An assembly chosen, or Lattice on, is drawn in its place, and Copies, hidden, moves nothing
  useStore.getState().setOptions({ assembly: '1' })
  const assembled = useStore.getState()
  assert.equal(assembled.placements.pieces.count, 2)
  useStore.getState().setOptions({ copies: 9 })
  assert.equal(useStore.getState().placements, assembled.placements)
  useStore.getState().setOptions({ assembly: '', lattice: true })
  assert.equal(useStore.getState().placements.pieces.count, 8)
  // Lattice off, the strand of nine; one copy, the entry alone and its own bounds
  useStore.getState().setOptions({ lattice: false })
  assert.equal(useStore.getState().placements.pieces.count, 18)
  useStore.getState().setOptions({ copies: 1 })
  assert.equal(useStore.getState().placements.plain, true)
  assert.equal(useStore.getState().bounds, entryBounds)
  useStore.setState({ structure: emptyStructure, entryBounds: noBounds, bounds: noBounds, options: defaultOptions })
})

void test("Lattice on builds the crystal's block and frames its bounds, an assembly chosen is drawn over it, and Lattice off draws the entry alone", () => {
  const structure = structureOf([heavy, { atomName: 'CB', x: 3 }], dimer, crystal)
  const entryBounds: StructureBounds = { center: [1.5, 0, 0], radius: 3.2, spread: [2.25, 0, 0, 0, 0, 0] }
  useStore.setState({ structure, entryBounds, bounds: entryBounds, options: defaultOptions })
  useStore.getState().setOptions({ lattice: true })
  const latticed = useStore.getState()
  assert.equal(latticed.placements, latticePlacements(structure, [1, 1, 1]))
  assert.equal(latticed.placements.pieces.count, 4)
  assert.ok(latticed.bounds.radius > entryBounds.radius)
  // More cells, a larger block
  useStore.getState().setOptions({ cellsA: 3, cellsB: 2 })
  assert.equal(useStore.getState().placements, latticePlacements(structure, [3, 2, 1]))
  assert.equal(useStore.getState().placements.pieces.count, 24)
  // An assembly chosen is drawn in its place, where Lattice and its cells, hidden, move nothing, and the asymmetric
  // unit again builds the lattice
  useStore.getState().setOptions({ assembly: '1' })
  const assembled = useStore.getState()
  assert.equal(assembled.placements.pieces.count, 2)
  useStore.getState().setOptions({ lattice: false })
  useStore.getState().setOptions({ lattice: true, cellsC: 2 })
  assert.equal(useStore.getState().placements, assembled.placements)
  assert.equal(useStore.getState().bounds, assembled.bounds)
  useStore.getState().setOptions({ assembly: '', cellsC: 1 })
  assert.equal(useStore.getState().placements.pieces.count, 24)
  // Off, the entry alone and its own bounds, which more cells then leave as they are
  useStore.getState().setOptions({ lattice: false })
  const off = useStore.getState()
  assert.equal(off.placements.plain, true)
  assert.equal(off.bounds, entryBounds)
  useStore.getState().setOptions({ cellsC: 3 })
  assert.equal(useStore.getState().placements, off.placements)
  assert.equal(useStore.getState().bounds, entryBounds)
  useStore.setState({ structure: emptyStructure, entryBounds: noBounds, bounds: noBounds, options: defaultOptions })
})

void test('an assembly chosen places the pieces and frames their bounds, and a new entry starts on the asymmetric unit', () => {
  const structure = structureOf([heavy, { atomName: 'CB', x: 3 }], dimer)
  const entryBounds: StructureBounds = { center: [1.5, 0, 0], radius: 3.2, spread: [2.25, 0, 0, 0, 0, 0] }
  useStore.setState({ structure, entryBounds, bounds: entryBounds, options: defaultOptions })
  useStore.getState().setOptions({ assembly: '1' })
  const placed = useStore.getState()
  assert.equal(placed.placements.plain, false)
  assert.equal(placed.placements.pieces.count, 2)
  assert.deepEqual(placed.placements.pieces.names, ['', 'A', 'A-2'])
  // The copy sits a half turn about z and ten ångströms along x from the first, so the four atoms centre on x = 5
  assert.deepEqual(placed.bounds.center, [5, 0, 0])
  assert.ok(placed.bounds.radius > entryBounds.radius)
  // Back on the asymmetric unit, the entry's own placements and bounds
  useStore.getState().setOptions({ assembly: '' })
  assert.equal(useStore.getState().placements.plain, true)
  assert.equal(useStore.getState().bounds, entryBounds)
  // An assembly the entry doesn't offer draws the asymmetric unit
  useStore.getState().setOptions({ assembly: '7' })
  assert.equal(useStore.getState().placements.plain, true)
  useStore.setState({ structure: emptyStructure, entryBounds: noBounds, bounds: noBounds, options: defaultOptions })
})

void test('the options table gives the defaults, in the panel folders, with every key of the options', () => {
  const folders: Folder[] = ['Look', 'Colour', 'Atoms', 'Scene']
  assert.deepEqual(Object.keys(defaultOptions), Object.keys(viewOptions))
  assert.deepEqual(optionKeys, Object.keys(viewOptions))
  for (const key of optionKeys) {
    const entry = viewOptions[key]
    assert.equal(defaultOptions[key], entry.default, key)
    assert.ok(folders.includes(entry.folder), `${key} is in ${entry.folder}`)
    assert.ok(entry.label.length > 0, key)
    if (entry.kind === 'slider') {
      assert.ok(entry.min < entry.max && entry.step > 0, key)
      assert.ok(entry.default >= entry.min && entry.default <= entry.max, key)
    }
    if (entry.kind === 'choice') assert.ok(Object.values(entry.choices).includes(entry.default), key)
    if (entry.kind === 'style') assert.ok(styles.some((style) => style.id === entry.default), key)
    // A choice the entry offers starts on the one every entry has
    if (entry.kind === 'entry') assert.equal(entry.default, '', key)
    // A control another hides names that control by its key, which is an option of its own
    if (entry.shownWhile && 'option' in entry.shownWhile) {
      assert.ok(isOption(entry.shownWhile.option), `${key} depends on ${entry.shownWhile.option}`)
    }
  }
  assert.equal(isOption('toString'), false)
  assert.equal(isOption('style'), true)
  // No slider reaches an end that draws what another setting already does: Opacity stops short of nothing at all,
  // Fade short of fading nothing, as with every atom in focus, and Clip short of cutting everything away
  assert.ok(viewOptions.opacity.min > 0)
  assert.ok(viewOptions.fade.max < 1)
  assert.ok(viewOptions.clip.max < 1)
  // The values the page opens with
  assert.equal(defaultOptions.style, 'spheres')
  assert.equal(defaultOptions.opacity, 1)
  assert.equal(defaultOptions.colorBy, 'chain')
  assert.equal(defaultOptions.hydrogens, true)
  assert.equal(defaultOptions.waters, false)
  assert.equal(defaultOptions.spin, true)
})

void test('the page opens on the defaults, with Spin off for a visitor whose system asks for reduced motion', () => {
  assert.equal(openingOptions(false), defaultOptions)
  assert.deepEqual(openingOptions(true), { ...defaultOptions, spin: false })
})

void test('the opening look is solid spheres, which its ambient occlusion acts on, on one of the examples', () => {
  // The look leans on ambient occlusion, which acts only while everything drawn is opaque, as the solid spheres are.
  // A default that made some of them see-through, such as Opacity below full or a Focus that fades atoms without
  // hiding them, would turn it off unseen
  assert.equal(hasSolids(defaultOptions), true)
  assert.equal(hasGhosts(defaultOptions, wholeEntry), false)
  assert.equal(isOpaque(defaultOptions, wholeEntry), true)
  assert.ok(defaultOptions.ao > 0)
  // The rest of the look is on: the shadows of depth and burial, and the glow
  assert.ok(defaultOptions.depthCue > 0 && defaultOptions.burial > 0 && defaultOptions.bloom > 0)
  // The Example list shows the entry the page opens on
  assert.equal(firstEntry, '1IGT')
  assert.ok(examples.some((example) => example.id === firstEntry))
})

// Snapshots of a structure of the atoms given as it arrives, a batch at each residue's start
function arriving(atoms: Partial<AtomRecord>[]): Structure[] {
  const source = new StructureBuilder()
  const target = new StructureBuilder()
  const snapshots: Structure[] = []
  for (const changes of atoms) {
    if (source.atomCount > 0) {
      source.callAtNextResidue(() => {
        target.append(source.takeBatch(''), atoms.length)
        snapshots.push(target.snapshot())
      })
    }
    source.add({ ...base, ...changes })
  }
  target.append(source.takeBatch('', true))
  snapshots.push(target.snapshot())
  return snapshots
}

void test('the shown atoms of an entry as it arrives grow on from the last snapshot, as choosing afresh would choose them', () => {
  const atoms: Partial<AtomRecord>[] = []
  for (let residue = 1; residue <= 30; residue++) {
    for (const atom of [heavy, hydrogen, alternate]) atoms.push({ ...atom, residueNumber: residue })
    if (residue % 10 === 0) atoms.push({ ...water, residueNumber: 300 + residue })
  }
  const snapshots = arriving(atoms)
  assert.ok(snapshots.length > 30)
  const choices: Partial<ViewOptions>[] = [{}, { waters: true, hydrogens: false }, { conformations: 'all' }]
  for (const changes of choices) {
    const given: { rows: number[]; count: number }[] = []
    for (const structure of snapshots) {
      const state = { structure, options: { ...defaultOptions, ...changes }, models: structure.models, model: 1 }
      const shown = shownAtoms(state)
      const fresh = shownAtoms({ ...state, structure: { ...structure, arrival: null } })
      assert.deepEqual([...shown.rows], [...fresh.rows])
      assert.deepEqual([...shown.mask], [...fresh.mask])
      assert.equal(shown.count, fresh.count)
      // Asked again for the same snapshot, the same selection comes back
      assert.equal(shownAtoms({ ...state }), shownAtoms({ ...state }))
      given.push({ rows: [...shown.rows], count: shown.count })
    }
    // A selection given earlier stays as it was given, though later ones share its columns
    const last = shownAtoms({ structure: snapshots.at(-1) ?? emptyStructure, options: { ...defaultOptions, ...changes }, models: [1], model: 1 })
    for (const { rows, count } of given) assert.deepEqual(rows, [...last.rows.subarray(0, count)])
  }
})

void test('what an entry holds keeps its object across its snapshots as it arrives, until a snapshot holds more', () => {
  const snapshots = arriving([heavy, { ...heavy, residueNumber: 2 }, { ...heavy, residueNumber: 3 }, { ...water, residueNumber: 4 }])
  const first = heldBy(snapshots[0])
  assert.equal(heldBy(snapshots[1]), first)
  assert.equal(heldBy(snapshots[2]), first)
  const withWaters = heldBy(snapshots[3])
  assert.notEqual(withWaters, first)
  assert.equal(withWaters.waters, true)
})

void test("a load's end keeps the blobs merged for its entry since its last batch arrived, rather than merging twice", async (t) => {
  t.mock.method(console, 'info', () => undefined)
  // A stand-in for the loader's worker, which answers when it's told to
  const replies: ((reply: EntryReply) => void)[] = []
  setWorkerMaker((onReply) => {
    replies.push(onReply)
    return { ask: () => undefined, end: () => undefined }
  })
  const builder = new StructureBuilder()
  for (let i = 0; i < 4; i++) builder.add({ ...base, residueNumber: i + 1 })
  const empty = { count: 0, centers: new Float32Array(0), scatters: new Float32Array(0) }
  const choice: ShownChoice = { hydrogens: true, waters: false, conformations: 'first', model: 1 }
  const report: LoadReport = { gzipped: true, compressed: 1, inflated: 1, sizing: 'trailer', trailer: '1', downloadMilliseconds: 1, readMilliseconds: 1, milliseconds: 1 }
  const loading = useStore.getState().load('1ZZZ')
  // The whole entry in one batch, whose levels the store takes as it arrives
  replies[0]({
    kind: 'batch',
    batch: {
      structure: builder.takeBatch('a test', true),
      merged: { choice, reset: true, residues: { ...empty, from: 0 }, chains: empty },
      bounds: noBounds,
      expected: 4,
      progress: { received: 1, total: 1, atoms: 4 },
      answers: null,
      report,
      placements: null,
    },
  })
  const arrived = useStore.getState()
  assert.ok(arrived.structure.whole && arrived.merged)
  // The page merges it again by layers before the load's end is taken, which keeps that merge
  const layered: MergedLevels = { ...arrived.merged, layers: new Uint8Array(4) }
  useStore.setState({ merged: layered })
  await loading
  assert.equal(useStore.getState().status, 'ready')
  assert.equal(useStore.getState().structure, arrived.structure)
  assert.equal(useStore.getState().merged, layered)
  setWorkerMaker(null)
})
