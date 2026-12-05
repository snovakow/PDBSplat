import type { Raycaster } from 'three'
import { create } from 'zustand'
import { shallow } from 'zustand/shallow'
import { defaultOptions, type EntryHolds, type ViewOptions } from './options.ts'
import { noBounds, type StructureBounds } from './pdb/bounds.ts'
import type { Burial } from './pdb/burial.ts'
import type { LoadProgress } from './pdb/entryLoad.ts'
import { fetchEntry, isAbort, mergeEntry, settleMerges, type Entry, type Loaded } from './pdb/fetchEntry.ts'
import { remergeChanged, type MergedLevels } from './pdb/merge.ts'
import { assemblyChoices, crystalOf, placedBounds, placementsFor, type Block, type Placements, type Strand } from './pdb/placements.ts'
import { duplexOf } from './pdb/screw.ts'
import {
  defaultAtoms,
  emptyStructure,
  modelOf,
  roomToGrow,
  sameChoice,
  selectAtoms,
  shownBy,
  type ShownAtoms,
  type ShownChoice,
  type Structure,
} from './pdb/structure.ts'
import { hasLigands, whenSiteFound } from './viewer/focus.ts'
import { tooManyPlaced } from './viewer/placedAtoms.ts'

// How many atoms the chains a change of layers touches may hold for their blobs to be merged again on the page itself,
// rather than by the loader's worker: a few hundredths of a second's work, as the chains of every example up to the
// ribosome are, and as a pick under a picked Focus touches on any entry. A new Focus on a giant touches every chain,
// which the worker merges
const quickMergeAtoms = 1 << 18

// Entries the panel offers, smallest first, each of which tests something the others don't. The two after the HIV
// capsid are giants, streamed as they download, and the last is a whole cell, which only this list loads
export const examples: readonly { id: string; name: string }[] = [
  // 566 atoms: a dozen base pairs of DNA, two strands with phosphorus and 80 waters, long enough to stand upright
  { id: '1BNA', name: 'B-DNA' },
  // 1,231 atoms in each of an NMR entry's ten models
  { id: '1D3Z', name: 'ubiquitin NMR' },
  // 1,810 atoms at 0.92 Å: two insulin molecules of two chains each, with two zinc ions, their hydrogens, 220 waters,
  // and 2,009 atoms with every alternate conformation, 1,109 of them with the directions they move in
  { id: '5E7W', name: 'insulin' },
  // 4,779 atoms: four chains, four hemes with their iron, and 221 waters
  { id: '4HHB', name: 'haemoglobin' },
  // 9,829 atoms: a ring of nine pairs of light-harvesting proteins, a photosynthetic antenna, holding 27
  // bacteriochlorophylls, each with its magnesium
  { id: '2FKW', name: 'light-harvesting ring' },
  // 12,956 atoms: an intact antibody, four protein chains in a Y with two sugar chains
  { id: '1IGT', name: 'antibody' },
  // 16,755 atoms: two strands of DNA wrapped almost twice around a core of eight histones
  { id: '1KX5', name: 'nucleosome' },
  // 101,059 atoms: the sixty coat proteins of a small virus, closed into a shell
  { id: '4V4M', name: 'virus capsid' },
  // 149,338 atoms: a bacterial ribosome, its RNAs and its proteins in 56 chains
  { id: '7K00', name: 'ribosome' },
  // 2,440,800 atoms in 1,356 chains: the whole cone of HIV's capsid
  { id: '3J3Q', name: 'HIV capsid' },
  // 4,527,365 atoms in 1,574 chains: a 96 nm repeat of the doublet microtubules in a bovine sperm's tail
  { id: '9FQR', name: 'sperm axoneme' },
  // 11,167,649 atoms in 2,888 chains: the jumbo bacteriophage Goslar, whole
  { id: '36ZA', name: 'jumbo phage' },
  // 2,969,548 atoms of 572 kinds of molecule, placed 131,518 times over: a whole Mycoplasma genitalium cell, with its
  // genome, ribosomes, proteins and membrane, as cellPACK modelled it
  { id: 'MGEN', name: 'whole cell' },
]

// The antibody, whose four chains make a Y of three lobes, each chain in its own colour, the most striking shape among
// the examples, and the one the presets were chosen on. It's one of the examples, so that the Example list shows it
export const firstEntry: string = '1IGT'

export type Status = 'idle' | 'loading' | 'ready' | 'failed'

// The options the page opens with: the defaults, with Spin off for a visitor whose system asks for reduced motion, as a
// view that moves by itself is the motion that setting asks a page to leave out
export function openingOptions(reducedMotion: boolean): ViewOptions {
  return reducedMotion ? { ...defaultOptions, spin: false } : defaultOptions
}

// Whether the visitor's system asks for reduced motion. The tests run with no window to ask
const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

// Whether an atom of the structure, by its row, is drawn, by Hydrogens, Waters and Conformations, and by the model
// shown, or every model for null
export function isShown(
  structure: Structure,
  atom: number,
  options: Pick<ViewOptions, 'hydrogens' | 'waters' | 'conformations'>,
  model: number | null,
) {
  const { hydrogens, waters, conformations } = options
  return shownBy(structure.atoms.flags[atom], modelOf(structure, atom), { hydrogens, waters, conformations, model })
}

// The model Models shows: the first, or the one playing, or null for every model at once
export function shownModel(state: { options: ViewOptions; models: readonly number[]; model: number }): number | null {
  if (state.options.models === 'all') return null
  return state.options.models === 'play' ? state.model : (state.models[0] ?? state.model)
}

// The atoms Hydrogens, Waters, Alternates and the model shown choose
export function shownChoice(state: Pick<State, 'options' | 'models' | 'model'>): ShownChoice {
  const { hydrogens, waters, conformations } = state.options
  return { hydrogens, waters, conformations, model: shownModel(state) }
}

// What the shown atoms were last selected from, and the selection, so that the same one comes back while they stand.
// While a structure arrives, its selection is kept in columns with room to grow, which each batch's shown atoms are
// added to
interface LastShown {
  structure: Structure
  hydrogens: boolean
  waters: boolean
  conformations: ViewOptions['conformations']
  model: number | null
  shown: ShownAtoms
  growing: { mask: Uint8Array; rows: Uint32Array } | null
}
let lastShown: LastShown | null = null
// The atoms another choice chose last, and the choice, so that the same selection comes back while they stand
let lastChosen: { structure: Structure; choice: ShownChoice; shown: ShownAtoms } | null = null

// The atoms drawn: the structure's atoms that isShown keeps under Hydrogens, Waters, Alternates and the model shown.
// The same selection comes back while those stand, so that the panel's count and the drawing components, which each
// read it from the store, select once for every change of it and not at all for any other change, such as of the atom
// under the pointer. A later snapshot of a structure as it arrives keeps every atom the last one's selection chose,
// and the atoms after them are tested alone
export function shownAtoms(state: Pick<State, 'structure' | 'options' | 'models' | 'model'>): ShownAtoms {
  const { structure } = state
  const choice = shownChoice(state)
  const { hydrogens, waters, conformations, model } = choice
  const last = lastShown
  const same =
    last !== null &&
    last.hydrogens === hydrogens &&
    last.waters === waters &&
    last.conformations === conformations &&
    last.model === model
  if (same && last.structure === structure) return last.shown
  // A choice given up for another is kept for chosenAtoms, as what's drawn may stay with it a while, and what was kept
  // of another structure goes, so that an entry no longer shown isn't held
  if (last && !same && !last.growing && last.structure === structure) {
    const { hydrogens: h, waters: w, conformations: c, model: m } = last
    lastChosen = { structure, choice: { hydrogens: h, waters: w, conformations: c, model: m }, shown: last.shown }
  } else if (lastChosen && lastChosen.structure !== structure) lastChosen = null
  const { flags } = structure.atoms
  const keep = (atom: number) => shownBy(flags[atom], modelOf(structure, atom), choice)
  if (!structure.arrival) {
    const shown = selectAtoms(structure, keep)
    lastShown = { structure, hydrogens, waters, conformations, model, shown, growing: null }
    return shown
  }
  // Grown on from the last selection where it's of an earlier snapshot of the same structure
  const onward =
    same &&
    last.growing !== null &&
    last.structure.arrival === structure.arrival &&
    last.structure.atoms.count <= structure.atoms.count
  const from = onward ? last.structure.atoms.count : 0
  let kept = onward ? last.shown.count : 0
  const count = structure.atoms.count
  let growing = onward ? last.growing : null
  if (!growing || growing.mask.length < count) {
    const capacity = roomToGrow(count, structure.arrival.expectedAtoms, growing?.mask.length ?? 0)
    const mask = new Uint8Array(capacity)
    const rows = new Uint32Array(capacity)
    if (growing) {
      mask.set(growing.mask.subarray(0, from))
      rows.set(growing.rows.subarray(0, kept))
    }
    growing = { mask, rows }
  }
  for (let atom = from; atom < count; atom++) {
    if (!keep(atom)) continue
    growing.mask[atom] = 1
    growing.rows[kept++] = atom
  }
  const shown: ShownAtoms = { mask: growing.mask.subarray(0, count), rows: growing.rows.subarray(0, kept), count: kept }
  lastShown = { structure, hydrogens, waters, conformations, model, shown, growing }
  return shown
}

// The style the entry is too large to be drawn in, which Status names: the surface or the field, where more atoms are
// placed than either is made from, or null
export function tooLargeStyle(
  state: Pick<State, 'structure' | 'options' | 'models' | 'model' | 'placements'>,
): 'surface' | 'field' | null {
  const { style } = state.options
  if (style !== 'surface' && style !== 'field') return null
  return tooManyPlaced(state.structure, shownAtoms(state), state.placements) ? style : null
}

// The atoms a choice other than the one shown chooses, as the blobs the loader last merged may have been merged for
// while a newer choice's are on their way
export function chosenAtoms(structure: Structure, choice: ShownChoice): ShownAtoms {
  if (lastChosen?.structure === structure && sameChoice(lastChosen.choice, choice)) return lastChosen.shown
  const { flags } = structure.atoms
  const shown = selectAtoms(structure, (atom) => shownBy(flags[atom], modelOf(structure, atom), choice))
  lastChosen = { structure, choice, shown }
  return shown
}

// What the entry was last found to hold, so that the same object comes back while its structure and placements stand,
// or while what it holds does
let lastHeld: { structure: Structure; placements: Placements; holds: EntryHolds } | null = null

// What the entry holds that a control acts on: more than one model, atoms recorded in alternate positions, waters and
// hydrogens, as its structure counted them; ligands among the atoms its placements place; assemblies that draw a
// picture of their own, which its file defines, and a crystal whose lattice draws one, which its file gives; and a
// nucleic-acid duplex. A structure holds the last three once all of it has arrived. Before an entry loads it holds none
// of them
export function entryHolds({ structure, placements }: Pick<State, 'structure' | 'placements'>): EntryHolds {
  if (lastHeld && lastHeld.structure === structure && lastHeld.placements === placements) return lastHeld.holds
  const { tallies } = structure
  const alone = structure.assemblies.only === undefined
  const holds: EntryHolds = {
    models: structure.models.length > 1,
    alternates: tallies.alternates > 0,
    waters: tallies.waters > 0,
    hydrogens: tallies.hydrogens > 0,
    ligands: hasLigands(structure, placements),
    assemblies: assemblyChoices(structure).length > 0,
    // An entry always drawn as one assembly is drawn so whatever Lattice and Copies are set to
    lattice: alone && crystalOf(structure) !== null,
    duplex: alone && duplexOf(structure) !== null,
  }
  // A later snapshot of an entry as it arrives mostly holds what the one before did, which then comes back as it was
  const held = structure.arrival !== null && lastHeld?.structure.arrival === structure.arrival ? lastHeld.holds : undefined
  const same =
    held !== undefined &&
    held.models === holds.models &&
    held.alternates === holds.alternates &&
    held.waters === holds.waters &&
    held.hydrogens === holds.hydrogens &&
    held.ligands === holds.ligands &&
    held.assemblies === holds.assemblies &&
    held.lattice === holds.lattice &&
    held.duplex === holds.duplex
  const kept = same ? held : holds
  lastHeld = { structure, placements, holds: kept }
  return kept
}

// The nearest atom a ray has met so far, by its row, how far along the ray, or null and Infinity before any, and the
// piece it was met in where the entry's placements aren't the plain entry's, or 0
export interface PickHit {
  atom: number | null
  distance: number
  piece: number
}

// A drawing component's test of a ray against the atoms it draws, which writes its nearest hit into hit when that's
// nearer than the one already there
export type PickTest = (raycaster: Raycaster, hit: PickHit) => void

interface State {
  // The entry shown, which stays until the next one's first batch arrives, and then grows as the rest of it does
  id: string
  title: string
  // Every model's atoms in every conformation, and its residues, runs and chains
  structure: Structure
  // The entry's models, in the file's order, and the one shown while Models plays them
  models: readonly number[]
  model: number
  // Moves playback on to the next model, and from the last back to the first
  nextModel: () => void
  // The bounds of what's drawn: the entry's own, as far as it has arrived and exactly once it has, or those of the
  // copies its placements place, which the view is framed by; and the entry's own
  bounds: StructureBounds
  entryBounds: StructureBounds
  // Where the entry's pieces are placed: the plain entry's chains where they stand, an assembly Assembly chooses, a
  // block of the crystal's lattice Lattice builds, or the copies along its duplex Copies lays
  placements: Placements
  // The latest load, and its message if it failed, and how far it has come while it's under way
  status: Status
  error: string | null
  progress: LoadProgress | null
  // Loads an entry by its PDB ID, or a cell by its own where the Example list asks for it, as listed says
  load: (id: string, listed?: boolean) => Promise<void>
  // The shown entry's residues and chains merged into blobs, under the choice of atoms and the layers they were merged
  // for, which the loader merges again on request; and its burial, null until the loader has worked it out
  merged: MergedLevels | null
  requestMerge: (choice: ShownChoice, layers: Uint8Array | null) => void
  burial: Burial | null
  // How many binding sites searched for between frames have landed, each painting again what the ligands' Focus keeps
  sitesFound: number
  options: ViewOptions
  setOptions: (changes: Partial<ViewOptions>) => void
  // The atom under the pointer and the one last clicked, both by their rows in the shown entry, which a new entry
  // clears, with the pieces they're in where those are placed, or 0
  hovered: number | null
  picked: number | null
  hoveredPiece: number
  pickedPiece: number
  hover: (atom: number | null, piece?: number) => void
  pick: (atom: number | null, piece?: number) => void
  // A pick for each drawing component's atoms while they're drawn, which the pointer's ray is tested against
  picks: readonly PickTest[]
  // Adds a pick, and returns what removes it
  registerPick: (pick: PickTest) => () => void
}

// Each load's number, so that a superseded load's progress, which may still be on its way, changes nothing
let loads = 0

// The options that choose where the pieces are placed
type Placing = Pick<ViewOptions, 'assembly' | 'lattice' | 'cellsA' | 'cellsB' | 'cellsC' | 'copies'>

// The block of cells Lattice builds, or null while it's off
function latticeBlock({ lattice, cellsA, cellsB, cellsC }: Placing): Block | null {
  return lattice ? [cellsA, cellsB, cellsC] : null
}

// Whether two sets of options place the pieces alike
function samePlacing(a: Placing, b: Placing) {
  return (
    a.assembly === b.assembly &&
    a.lattice === b.lattice &&
    a.cellsA === b.cellsA &&
    a.cellsB === b.cellsB &&
    a.cellsC === b.cellsC &&
    a.copies === b.copies
  )
}

// The copies Copies lays along the structure's duplex, or null for one copy or a structure without a duplex
function strandOf(structure: Structure, { copies }: Placing): Strand | null {
  const duplex = copies > 1 ? duplexOf(structure) : null
  return duplex ? { next: duplex.next, copies } : null
}

// The placements Assembly, Lattice and Copies draw for a structure
function placementsOf(structure: Structure, placing: Placing) {
  return placementsFor(structure, placing.assembly, latticeBlock(placing), strandOf(structure, placing))
}

// The bounds of what placements draw: the entry's own for the plain entry's, and for an entry always drawn as one
// assembly, whose own the loader works out as those of its copies; and otherwise those of the copies of its atoms at
// their defaults
function boundsOf(structure: Structure, placements: Placements, entryBounds: StructureBounds) {
  if (placements.plain || structure.assemblies.only !== undefined) return entryBounds
  return placedBounds(structure, defaultAtoms(structure), placements)
}

// The placements Assembly, Lattice and Copies draw for a structure, and the bounds of what they draw
function placedState(structure: Structure, placing: Placing, entryBounds: StructureBounds) {
  const placements = placementsOf(structure, placing)
  return { placements, bounds: boundsOf(structure, placements, entryBounds) }
}

// The store's entry once a load has given it, whole or as far as it has arrived. A later batch of the entry shown keeps
// the model played, the atoms hovered and picked, the burial and the assembly; any other entry starts on its first
// model with none, on its asymmetric unit, with Lattice as it was, built where the entry gives a crystal, and Copies as
// it was, laid where the entry holds a duplex. The entry already shown, as the load's end gives the last batch again,
// keeps the blobs merged for it since, and its placements
function arrivedState(state: State, { entry, merged, bounds, burial }: Loaded): Partial<State> {
  const { models } = entry
  const grown = entry.arrival !== null && state.structure.arrival === entry.arrival
  const assembly = grown || state.structure === entry ? state.options.assembly : ''
  const placed =
    state.structure === entry && state.entryBounds === bounds
      ? { placements: state.placements, bounds: state.bounds }
      : placedState(entry, { ...state.options, assembly }, bounds)
  return {
    id: entry.id,
    title: entry.title,
    structure: entry,
    models,
    model: grown && models.includes(state.model) ? state.model : (models[0] ?? 0),
    merged: state.structure === entry && state.merged ? state.merged : merged,
    entryBounds: bounds,
    ...placed,
    burial: grown ? (state.burial ?? burial) : burial,
    ...(grown ? {} : { hovered: null, picked: null, hoveredPiece: 0, pickedPiece: 0 }),
    ...(assembly === state.options.assembly ? {} : { options: { ...state.options, assembly } }),
  }
}

export const useStore = create<State>()((set, get) => ({
  id: '',
  title: '',
  structure: emptyStructure,
  bounds: noBounds,
  entryBounds: noBounds,
  placements: placementsFor(emptyStructure, ''),
  models: [],
  model: 0,
  status: 'idle',
  error: null,
  progress: null,
  merged: null,
  burial: null,
  sitesFound: 0,
  options: openingOptions(reducedMotion),
  hovered: null,
  picked: null,
  hoveredPiece: 0,
  pickedPiece: 0,
  picks: [],
  // Unchanged values keep the same options object, so the scene doesn't rebuild for nothing. A new assembly, lattice or
  // count of copies places the pieces anew, and the atoms hovered and picked are no longer in the pieces they were; a
  // change of Lattice, its cells or Copies that leaves the placements as they were, as while an assembly is drawn,
  // places nothing
  setOptions: (changes) =>
    set((state) => {
      const options = { ...state.options, ...changes }
      if (shallow(options, state.options)) return state
      if (samePlacing(options, state.options)) return { options }
      const placements = placementsOf(state.structure, options)
      if (placements === state.placements) return { options }
      const bounds = boundsOf(state.structure, placements, state.entryBounds)
      return { options, placements, bounds, hoveredPiece: 0, pickedPiece: 0 }
    }),
  nextModel: () =>
    set((state) => {
      const { models, model } = state
      const next = models[(models.indexOf(model) + 1) % models.length]
      return next === undefined || next === model ? state : { model: next }
    }),
  hover: (hovered, hoveredPiece = 0) =>
    set((state) => (state.hovered === hovered && state.hoveredPiece === hoveredPiece ? state : { hovered, hoveredPiece })),
  pick: (picked, pickedPiece = 0) =>
    set((state) => (state.picked === picked && state.pickedPiece === pickedPiece ? state : { picked, pickedPiece })),
  registerPick: (pick) => {
    set((state) => ({ picks: [...state.picks, pick] }))
    return () => set((state) => ({ picks: state.picks.filter((registered) => registered !== pick) }))
  },
  load: async (id, listed = false) => {
    const load = ++loads
    set({ status: 'loading', error: null, progress: null })
    const { hydrogens, waters, conformations, models: shownModels } = get().options
    try {
      const loaded = await fetchEntry(
        id,
        { hydrogens, waters, conformations, allModels: shownModels === 'all' },
        {
          progress: (progress) => {
            if (load === loads) set({ progress })
          },
          // Each batch puts the entry as it stands on screen, the first in place of the entry shown before
          arrived: (arrived) => {
            if (load === loads) set(arrivedState(get(), arrived))
          },
          // The burial lands on the entry it was worked out for, while that's the one shown
          burial: (of: Entry, landed: Burial) => {
            if (get().structure === of) set({ burial: landed })
          },
        },
        listed,
      )
      // A later call for the same entry shares its load, and the latest call alone takes it
      if (load !== loads) return
      const { entry } = loaded
      set({ ...arrivedState(get(), loaded), status: 'ready', progress: null })
      // The counts are of the atoms shown at the defaults, then of the models and conformations beyond them
      const { models, atoms, tallies } = entry
      const { defaults } = tallies
      console.info(
        `PDBSplat: ${entry.id}, "${entry.title}": ${defaults.atoms} atoms, ` +
          `${defaults.waters} of them waters, ${defaults.hydrogens} hydrogens, ` +
          `${defaults.alternates} with alternate locations; ` +
          `${atoms.count} atoms across ${models.length} ${models.length === 1 ? 'model' : 'models'}, ` +
          `${tallies.later} of them in later conformations`,
      )
    } catch (error) {
      // A newer load aborted this one, and owns the status now
      if (isAbort(error)) return
      const message = error instanceof Error ? error.message : String(error)
      set({ status: 'failed', error: message, progress: null })
      console.warn(`PDBSplat: ${message}`)
    }
  },
  // The levels merged again for the entry shown, once the loader has them, unless another entry is shown by then. New
  // layers for the choice already merged, where they touch few atoms, are merged here and now, from the levels as
  // they stand
  requestMerge: (choice, layers) => {
    const state = get()
    const { structure } = state
    const standing = state.merged
    if (standing && structure.whole && sameChoice(standing.choice, choice) && sameChoice(shownChoice(state), choice)) {
      const shown = shownAtoms(state)
      const again = remergeChanged(structure, shown.rows, shown.count, standing, layers, quickMergeAtoms)
      if (again) {
        settleMerges()
        set({ merged: again })
        return
      }
    }
    mergeEntry(structure, choice, layers).then(
      (merged) => {
        if (get().structure === structure) set({ merged })
      },
      (error: unknown) => {
        if (!isAbort(error)) console.warn(`PDBSplat: ${error instanceof Error ? error.message : String(error)}`)
      },
    )
  },
}))

// A binding site that lands after its search went on between frames has what the ligands' Focus keeps painted again
whenSiteFound(() => useStore.setState((s) => ({ sitesFound: s.sitesFound + 1 })))
