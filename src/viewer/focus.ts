import { neighbourGrid } from '../pdb/neighbours.ts'
import { operatorKey, operatorSize, pieceRuns, placePoint, relativeOperator, type Placements } from '../pdb/placements.ts'
import {
  chainOf,
  firstConformationFlag,
  insertionOf,
  polymerFlag,
  waterFlag,
  type Arrival,
  type Structure,
} from '../pdb/structure.ts'
import type { Focus } from '../options.ts'

// Which atoms a Focus keeps, so the splat styles can fade the rest

// A residue with an atom this close to a ligand's, in ångströms, belongs to its binding site
const bindingDistance = 5

// The backbone's atoms by name: a protein's main chain, and a nucleic acid's sugar-phosphate chain. mmCIF writes the
// sugar's primes as ASCII apostrophes
const proteinBackbone = new Set(['N', 'CA', 'C', 'O', 'OXT'])
const nucleicBackbone = new Set([
  'P', 'OP1', 'OP2', 'OP3', "O5'", "C5'", "C4'", "O4'", "C3'", "O3'", "C2'", "O2'", "C1'",
])

// The sugar atom that joins a nucleotide's base to its backbone, which no amino acid has
const nucleotideAtom = "C1'"

// The key a picked focus takes: the row of the picked atom's residue for the picked residue, or of its chain for the
// picked chain, which focusTest matches atoms to by name. It's null for the other choices and without a pick, so that
// a pick changes the splats only when a picked focus shows it
export function pickedKey(structure: Structure, focus: Focus, picked: number | null): number | null {
  if (picked === null) return null
  if (focus === 'residue') return structure.atoms.residue[picked]
  if (focus === 'chain') return chainOf(structure, picked)
  return null
}

// A test for whether an atom of the structure, by its row, is in focus, or null when every atom is. The backbone and
// the ligands are found within each atom's own model, the ligands' binding site among the copies the placements given
// place, or the entry's own atoms without them. A picked focus takes its key from pickedKey, and without one keeps
// every atom. The picked residue and chain are matched by name, which names no model, so that they stay in focus in
// every model shown
export function focusTest(
  structure: Structure,
  focus: Focus,
  picked: number | null,
  placements: Placements | null = null,
): ((atom: number) => boolean) | null {
  const { atoms, residues, chains } = structure
  if (focus === 'backbone') {
    const nucleotides = nucleotideResidues(structure)
    const protein = structure.atomNames.map((name) => proteinBackbone.has(name))
    const nucleic = structure.atomNames.map((name) => nucleicBackbone.has(name))
    return (atom) => {
      const name = atoms.name[atom]
      return (
        (atoms.flags[atom] & polymerFlag) !== 0 &&
        (protein[name] || (nucleic[name] && nucleotides[atoms.residue[atom]] === 1))
      )
    }
  }
  if (focus === 'ligands') {
    // A model without ligands keeps all its atoms in focus, as an entry without any does
    const site = bindingSite(structure, placements)
    return site && ((atom) => site[atoms.residue[atom]] === 1)
  }
  if (picked === null) return null
  if (focus === 'residue') {
    const name = chains.name[structure.runs.chain[residues.run[picked]]]
    const number = residues.number[picked]
    const insertion = insertionOf(structure, picked)
    const kept = new Uint8Array(residues.count)
    for (let residue = 0; residue < residues.count; residue++) {
      kept[residue] = Number(
        residues.number[residue] === number &&
          chains.name[structure.runs.chain[residues.run[residue]]] === name &&
          insertionOf(structure, residue) === insertion,
      )
    }
    return (atom) => kept[atoms.residue[atom]] === 1
  }
  if (focus === 'chain') {
    const name = chains.name[picked]
    const kept = chains.name.map((chain) => chain === name)
    return (atom) => kept[chainOf(structure, atom)]
  }
  return null
}

// Each entry's nucleotides, kept beside its tables, which are never changed, and those of the entry arriving, kept as
// its atoms come in a column with room to grow: how many atoms they're found among so far
const nucleotideSets = new WeakMap<Structure, Uint8Array>()
let arrivingNucleotides: { arrival: Arrival; atoms: number; residues: Uint8Array } | null = null

// How much room the nucleotides of an entry arriving grow by once their column is full
const nucleotideGrowth = 1.5

// Marks the nucleotides among the atoms from one row up to another
function markNucleotides(structure: Structure, residues: Uint8Array, from: number, to: number) {
  const { atoms } = structure
  const sugar = structure.atomNames.indexOf(nucleotideAtom)
  const polymer = polymerFlag | firstConformationFlag
  for (let atom = from; atom < to; atom++) {
    if (atoms.name[atom] === sugar && (atoms.flags[atom] & polymer) === polymer) residues[atoms.residue[atom]] = 1
  }
}

// Whether each residue, by its row, is a polymer residue with the sugar atom a base joins in its first conformation, so
// that a phosphorylated amino acid's side-chain phosphorus isn't taken for a nucleic acid's backbone. A residue's atoms
// arrive together, so an entry arriving has its later atoms' residues marked as they come
function nucleotideResidues(structure: Structure) {
  const { arrival } = structure
  if (!arrival) {
    let residues = nucleotideSets.get(structure)
    if (!residues) {
      residues = new Uint8Array(structure.residues.count)
      markNucleotides(structure, residues, 0, structure.atoms.count)
      nucleotideSets.set(structure, residues)
    }
    return residues
  }
  let arriving = arrivingNucleotides
  if (!arriving || arriving.arrival !== arrival || arriving.atoms > structure.atoms.count) {
    arriving = { arrival, atoms: 0, residues: new Uint8Array(0) }
  }
  const count = structure.residues.count
  if (arriving.residues.length < count) {
    const grown = new Uint8Array(Math.max(count, Math.ceil(arriving.residues.length * nucleotideGrowth)))
    grown.set(arriving.residues)
    arriving.residues = grown
  }
  markNucleotides(structure, arriving.residues, arriving.atoms, structure.atoms.count)
  arriving.atoms = structure.atoms.count
  arrivingNucleotides = arriving
  return arriving.residues.subarray(0, count)
}

// Whether an atom is a ligand's: of a residue outside the polymer chains, other than a water
function isLigand(flags: number) {
  return (flags & (polymerFlag | waterFlag)) === 0
}

// Each entry's runs as its file places them: each run's ligand atoms in their first conformations, those from its
// start to the next run's, and the boxes of its atoms and of its ligands' atoms in their first conformations, six
// numbers to a run, the low corner and the high, and empty where it has none
interface RunsFound {
  starts: Int32Array
  ligands: Int32Array
  boxes: Float64Array
  ligandBoxes: Float64Array
}

// Each entry's runs, kept beside its tables
const runsFound = new WeakMap<Structure, RunsFound>()

function runsOf(structure: Structure): RunsFound {
  const known = runsFound.get(structure)
  if (known) return known
  const { runs, atoms } = structure
  const { flags, positions } = atoms
  const starts = new Int32Array(runs.count + 1)
  const ligands: number[] = []
  const boxes = emptyBoxes(runs.count)
  const ligandBoxes = emptyBoxes(runs.count)
  for (let run = 0; run < runs.count; run++) {
    for (let atom = runs.firstAtom[run]; atom < runs.firstAtom[run + 1]; atom++) {
      if ((flags[atom] & firstConformationFlag) === 0) continue
      widenBox(boxes, run, positions, atom)
      if (!isLigand(flags[atom])) continue
      widenBox(ligandBoxes, run, positions, atom)
      ligands.push(atom)
    }
    starts[run + 1] = ligands.length
  }
  const found = { starts, ligands: Int32Array.from(ligands), boxes, ligandBoxes }
  runsFound.set(structure, found)
  return found
}

// Boxes for a count of runs, each empty
function emptyBoxes(count: number) {
  const boxes = new Float64Array(count * 6)
  for (let run = 0; run < count; run++) {
    boxes.fill(Infinity, run * 6, run * 6 + 3)
    boxes.fill(-Infinity, run * 6 + 3, run * 6 + 6)
  }
  return boxes
}

// Widens a run's box to take in an atom
function widenBox(boxes: Float64Array, run: number, positions: ArrayLike<number>, atom: number) {
  for (let axis = 0; axis < 3; axis++) {
    boxes[run * 6 + axis] = Math.min(boxes[run * 6 + axis], positions[atom * 3 + axis])
    boxes[run * 6 + 3 + axis] = Math.max(boxes[run * 6 + 3 + axis], positions[atom * 3 + axis])
  }
}

// Whether an entry has ligands, in any of its models, for the ligands' Focus to keep: among the atoms the placements
// given place, or among its own without them. One without has no binding site
export function hasLigands(structure: Structure, placements: Placements | null = null) {
  if (structure.tallies.ligands === 0) return false
  if (!placements || placements.plain) return true
  const { starts } = runsOf(structure)
  for (let piece = 1; piece <= placements.pieces.count; piece++) {
    const runs = pieceRuns(structure, placements.pieces, piece)
    for (let k = 0; k < runs.length; k++) if (starts[runs[k] + 1] > starts[runs[k]]) return true
  }
  return false
}

// Each entry's binding sites, kept beside its tables, which are never changed
const bindingSites = new WeakMap<Structure, Uint8Array | null>()

// Whether each residue, by its row, is kept by the ligands' Focus: in a model with ligands, the ligands, its residues
// outside polymer chains other than waters, and every residue with an atom within the binding distance of one of
// theirs, all in their first conformations; and every residue of a model without ligands. Null for an entry without
// ligands, and for one still arriving, whose ligands may have neighbours yet to come, so that it keeps every atom
// until it's all there. Placements other than the entry's own find it among the copies they place
export function bindingSite(structure: Structure, placements: Placements | null = null) {
  if (!structure.whole) return null
  if (placements && !placements.plain) return placedBindingSite(structure, placements)
  let site = bindingSites.get(structure)
  if (site === undefined) {
    const { atoms, residues, chains, models } = structure
    const { flags, positions } = atoms
    // Each model's atoms in their first conformations, which a residue's alternates share its focus with
    const modelAtoms: number[][] = models.map(() => [])
    const chainModels = chains.model.map((model) => models.indexOf(model))
    for (let atom = 0; atom < atoms.count; atom++) {
      if ((flags[atom] & firstConformationFlag) !== 0) modelAtoms[chainModels[chainOf(structure, atom)]].push(atom)
    }
    const kept = new Uint8Array(residues.count)
    const withLigands = modelAtoms.map((members) => {
      const ligands = members.filter((atom) => isLigand(flags[atom]))
      if (ligands.length === 0) return false
      const grid = neighbourGrid(positions, bindingDistance, members)
      for (const ligand of ligands) {
        grid.forEachWithin(positions[ligand * 3], positions[ligand * 3 + 1], positions[ligand * 3 + 2], (atom) => {
          kept[atoms.residue[atom]] = 1
        })
      }
      return true
    })
    if (withLigands.some(Boolean)) {
      for (let residue = 0; residue < residues.count; residue++) {
        if (!withLigands[chainModels[structure.runs.chain[residues.run[residue]]]]) kept[residue] = 1
      }
      site = kept
    } else {
      site = null
    }
    bindingSites.set(structure, site)
  }
  return site
}

// Each assembly's binding site, kept beside its placements, with the entry they place
const placedSites = new WeakMap<Placements, { structure: Structure; site: Uint8Array | null }>()

// The binding site among the copies the placements place: a residue is kept where any copy of it has an atom within
// the binding distance of any copy of a ligand, in the same model, so that a residue holding another copy's ligand is
// kept as the assembly's own file would keep it. It stays one flag for each residue's row, which every copy of it is
// drawn by: exact for every copy of an assembly whose copies are all alike, as a closed one's are, while an end copy of
// an open one keeps what only the copies further in hold. Two copies then matter only by how one lies in the other's
// frame, so each pair of parts placed alike is searched once: the ligands of the first taken into the frame of the
// second, and looked for among the atoms the second holds there
function placedBindingSite(structure: Structure, placements: Placements) {
  const found = placedSites.get(placements)
  if (found && found.structure === structure) return found.site
  const { atoms, residues, runs, chains, models } = structure
  const { flags, positions } = atoms
  const { pieces } = placements
  const { starts, ligands, boxes, ligandBoxes } = runsOf(structure)
  const chainModels = chains.model.map((model) => models.indexOf(model))
  // Each piece's sphere and its ligands', placed, and the runs the pieces hold
  const middles = new Float64Array((pieces.count + 1) * 3)
  const reaches = new Float64Array(pieces.count + 1)
  const ligandMiddles = new Float64Array((pieces.count + 1) * 3)
  const ligandReaches = new Float64Array(pieces.count + 1)
  const reaching: number[] = []
  const held = new Uint8Array(runs.count)
  let farthest = 0
  let farthestLigands = 0
  for (let piece = 1; piece <= pieces.count; piece++) {
    const own = pieceRuns(structure, pieces, piece)
    for (let k = 0; k < own.length; k++) held[own[k]] = 1
    reaches[piece] = placedReach(boxes, own, placements, piece, middles)
    ligandReaches[piece] = placedReach(ligandBoxes, own, placements, piece, ligandMiddles)
    if (reaches[piece] >= 0) reaching.push(piece)
    farthest = Math.max(farthest, reaches[piece])
    farthestLigands = Math.max(farthestLigands, ligandReaches[piece])
  }
  const members: number[] = []
  for (let run = 0; run < runs.count; run++) {
    if (held[run] === 0) continue
    for (let atom = runs.firstAtom[run]; atom < runs.firstAtom[run + 1]; atom++) {
      if ((flags[atom] & firstConformationFlag) !== 0) members.push(atom)
    }
  }
  // The atoms in their chains' own frame, and the pieces by their placed middles
  const grid = neighbourGrid(positions, bindingDistance, members)
  const near = neighbourGrid(middles, farthest + farthestLigands + bindingDistance, reaching)
  // Each piece's part, which pieces holding the same runs share, and whether a piece holds a run
  const parts = Array.from({ length: pieces.count + 1 }, (_, piece) => pieces.runs[piece]?.join(' ') ?? `chain ${pieces.chain[piece]}`)
  const holds = (piece: number, run: number) => pieces.runs[piece]?.includes(run) ?? runs.chain[run] === pieces.chain[piece]
  const kept = new Uint8Array(residues.count)
  const withLigands = new Uint8Array(models.length)
  const searched = new Set<string>()
  const relative = new Float64Array(operatorSize)
  const back = new Float64Array(3)
  for (let piece = 1; piece <= pieces.count; piece++) {
    if (ligandReaches[piece] < 0) continue
    const model = chainModels[pieces.chain[piece]]
    withLigands[model] = 1
    const own = pieceRuns(structure, pieces, piece)
    const at = piece * 3
    near.forEachWithin(ligandMiddles[at], ligandMiddles[at + 1], ligandMiddles[at + 2], (other, distanceSquared) => {
      const reach = reaches[other] + ligandReaches[piece] + bindingDistance
      if (distanceSquared > reach * reach || chainModels[pieces.chain[other]] !== model) return
      relativeOperator(placements, pieces.operator[piece], pieces.operator[other], relative)
      const pair = `${parts[piece]}|${parts[other]}|${operatorKey(relative)}`
      if (searched.has(pair)) return
      searched.add(pair)
      for (let k = 0; k < own.length; k++) {
        for (let ligand = starts[own[k]]; ligand < starts[own[k] + 1]; ligand++) {
          placePoint(relative, 0, positions, ligands[ligand] * 3, back, 0)
          grid.forEachWithin(back[0], back[1], back[2], (neighbour) => {
            const residue = atoms.residue[neighbour]
            if (kept[residue] === 0 && holds(other, residues.run[residue])) kept[residue] = 1
          })
        }
      }
    })
  }
  let site: Uint8Array | null = null
  if (withLigands.some(Boolean)) {
    for (let residue = 0; residue < residues.count; residue++) {
      if (!withLigands[chainModels[runs.chain[residues.run[residue]]]]) kept[residue] = 1
    }
    site = kept
  }
  placedSites.set(placements, { structure, site })
  return site
}

// The sphere around the boxes of a piece's runs, placed by its operator: its middle written among the middles at the
// piece's place, and how far it reaches, or -1 where the boxes are empty
function placedReach(
  boxes: Float64Array,
  runs: ArrayLike<number>,
  placements: Placements,
  piece: number,
  middles: Float64Array,
) {
  const low = [Infinity, Infinity, Infinity]
  const high = [-Infinity, -Infinity, -Infinity]
  for (let k = 0; k < runs.length; k++) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], boxes[runs[k] * 6 + axis])
      high[axis] = Math.max(high[axis], boxes[runs[k] * 6 + 3 + axis])
    }
  }
  if (low[0] > high[0]) return -1
  const middle = [0, 1, 2].map((axis) => (low[axis] + high[axis]) / 2)
  placePoint(placements.operators, placements.pieces.operator[piece], middle, 0, middles, piece * 3)
  return Math.hypot(high[0] - middle[0], high[1] - middle[1], high[2] - middle[2])
}
