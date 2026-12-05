import { Color, SRGBColorSpace } from 'three'
import { elementHex } from '../pdb/elements.ts'
import { percentile } from '../pdb/percentile.ts'
import { pieceRuns, type Placements } from '../pdb/placements.ts'
import {
  chainOf,
  defaultAtoms,
  polymerFlag,
  residueKey,
  residueNameOf,
  secondaryStructures,
  waterFlag,
  type SecondaryStructure,
  type ShownAtoms,
  type Structure,
} from '../pdb/structure.ts'
import type { ColorBy } from '../options.ts'
import { lowerBound } from './pieces.ts'

// The chain and rainbow colourings' saturation and lightness, in three's HSL over the working colour space
const saturation = 0.75
const lightness = 0.55

// The rainbow's hues, as fractions of the colour wheel: blue at a chain's first residue to red at its last
const rainbowStart = 240 / 360
const rainbowEnd = 0

// The B-factor colouring spreads from blue to red between these percentiles of the entry's B-factors
const lowPercentile = 0.05
const highPercentile = 0.95

// The secondary-structure colouring's colours, Jmol's: a polymer residue takes its range's, or outside any range,
// DNA's or RNA's, or white for anything else
const structureColors: Record<Exclude<SecondaryStructure, 'none'>, Color> = {
  helix: new Color(0xff0080),
  strand: new Color(0xffc800),
  turn: new Color(0x6080ff),
}
const dnaColor = new Color(0xae00fe)
const rnaColor = new Color(0xfd0162)
const otherColor = new Color(0xffffff)
const dnaResidues = new Set(['DA', 'DC', 'DG', 'DT', 'DU'])
const rnaResidues = new Set(['A', 'C', 'G', 'U'])

// Each element's colour as three reads it, made once: hex is sRGB, which Color converts to the renderer's linear
// working space
const elementColorCache = new Map<string, Color>()
function elementColor(symbol: string) {
  let color = elementColorCache.get(symbol)
  if (!color) {
    color = new Color(elementHex(symbol))
    elementColorCache.set(symbol, color)
  }
  return color
}

// Writes an atom's colour, by its row, into a Color, and gives that Color back
export type AtomColoring = (atom: number, color: Color) => Color

// How each atom is coloured, by element, chain, B-factor, place along its chain or secondary structure, in three's
// working colour space, darkened by Burial's share of how buried the atom is, given by its row, or by none until the
// burial is worked out. The entry sets the B-factor spread, the rainbow's ends and the burial, so that hiding atoms
// recolours none; the chains take their hues in the order the shown atoms first come to them
export function atomColoring(
  structure: Structure,
  shown: ShownAtoms,
  colorBy: ColorBy,
  burialStrength: number,
  burial: Float32Array | null,
): AtomColoring {
  const { atoms } = structure
  const { flags } = atoms
  const elements = structure.elements.map(elementColor)
  const chains = colorBy === 'chain' ? chainColors(structure, shown) : null
  const spread = colorBy === 'bfactor' ? bFactorSpread(structure) : null
  const positions = colorBy === 'rainbow' ? rainbowPositions(structure) : null
  const buried = burialStrength > 0 ? burial : null
  return (atom, color) => {
    const polymer = (flags[atom] & polymerFlag) !== 0
    if (chains) color.copy(chains[chainOf(structure, atom)])
    else if (spread) bFactorColor(color, spread, atoms.bFactor[atom])
    // The structure colouring, like the rainbow, leaves atoms outside polymer chains in their elements' colours
    else if (colorBy === 'structure' && polymer) color.copy(structureColor(structure, atom))
    else {
      // The rainbow leaves ligands, sugars and waters, which are in no polymer chain, in their elements' colours
      const position = positions && polymer ? positions[atoms.residue[atom]] : NaN
      if (Number.isNaN(position)) color.copy(elements[atoms.element[atom]])
      else color.setHSL(rainbowStart + (rainbowEnd - rainbowStart) * position, saturation, lightness)
    }
    if (buried) color.multiplyScalar(1 - burialStrength * buried[atom])
    return color
  }
}

// Each shown atom's colour under a colouring, as r, g, b per atom in the order they're shown
export function atomColors(
  structure: Structure,
  shown: ShownAtoms,
  colorBy: ColorBy,
  burialStrength: number,
  burial: Float32Array | null,
) {
  const colorOf = atomColoring(structure, shown, colorBy, burialStrength, burial)
  const colors = new Float32Array(shown.count * 3)
  const color = new Color()
  for (let i = 0; i < shown.count; i++) {
    colorOf(shown.rows[i], color)
    colors[i * 3] = color.r
    colors[i * 3 + 1] = color.g
    colors[i * 3 + 2] = color.b
  }
  return colors
}

// A modified residue inside a range takes its colour, and a nucleotide outside any range is coloured as DNA or RNA
function structureColor(structure: Structure, atom: number) {
  const structureOf = secondaryStructures[structure.residues.structure[structure.atoms.residue[atom]]]
  if (structureOf !== 'none') return structureColors[structureOf]
  const name = residueNameOf(structure, atom)
  if (dnaResidues.has(name)) return dnaColor
  if (rnaResidues.has(name)) return rnaColor
  return otherColor
}

// Each chain's colour, by its row. Chains take hues a golden angle apart, by name, in the order the shown atoms first
// come to them, so neighbours differ and a chain keeps its hue in every model; the chains none of them reach come after.
// Each chain's first shown atom is found by its runs' places in the shown list, which holds the atoms in the file's
// order, so that a chain's hue never changes as more atoms arrive after it
function chainColors(structure: Structure, shown: ShownAtoms) {
  const { chains, runs } = structure
  const hueOf = huesByName()
  const rows = shown.rows.subarray(0, shown.count)
  const firsts = new Float64Array(chains.count).fill(Infinity)
  for (let run = 0; run < runs.count; run++) {
    const at = lowerBound(rows, runs.firstAtom[run])
    const chain = runs.chain[run]
    if (at < rows.length && rows[at] < runs.firstAtom[run + 1]) firsts[chain] = Math.min(firsts[chain], at)
  }
  const reached: number[] = []
  for (let chain = 0; chain < chains.count; chain++) if (firsts[chain] < Infinity) reached.push(chain)
  reached.sort((a, b) => firsts[a] - firsts[b])
  for (const chain of reached) hueOf(chains.name[chain])
  return chains.name.map(hueOf)
}

// Hues dealt by name, a golden angle apart, in the order the names are first asked for
function huesByName() {
  const hues = new Map<string, Color>()
  return (name: string) => {
    let color = hues.get(name)
    if (!color) {
      color = dealtHue(hues.size, new Color())
      hues.set(name, color)
    }
    return color
  }
}

// The hue dealt a golden angle on from the one before, by its place in the order, written into a colour
function dealtHue(place: number, color: Color) {
  return color.setHSL((place * 0.618034) % 1, saturation, lightness)
}

// Each placements' recolors, with the structure and the shown atoms they were worked out for, as every content that
// draws them under Colour by chain paints with them
const recolorsFound = new WeakMap<Placements, { structure: Structure; shown: ShownAtoms; recolors: Float32Array | null }>()

// Under Colour by chain, what takes each placed piece's paint from its chain's hue to its own: for each piece, its
// chain's hue's red, green and blue, then its own, or null where every piece's is its chain's. The pieces take hues by
// their names, as the chains do, in the pieces' order, those holding shown atoms first, which is the order an
// assembly's copies come in, each copy's chains in the chains' order
export function pieceRecolors(structure: Structure, shown: ShownAtoms, placements: Placements): Float32Array | null {
  const found = recolorsFound.get(placements)
  if (found?.structure === structure && found.shown === shown) return found.recolors
  const recolors = makeRecolors(structure, shown, placements)
  recolorsFound.set(placements, { structure, shown, recolors })
  return recolors
}

function makeRecolors(structure: Structure, shown: ShownAtoms, placements: Placements): Float32Array | null {
  const chains = chainColors(structure, shown)
  const { pieces } = placements
  const { runs } = structure
  const rows = shown.rows.subarray(0, shown.count)
  // Each name's place in the order the hues are dealt in
  const places = new Map<string, number>()
  const placeOf = (name: string) => {
    let place = places.get(name)
    if (place === undefined) {
      place = places.size
      places.set(name, place)
    }
    return place
  }
  // Whether each run holds a shown atom, and so each piece
  const runShows = new Uint8Array(runs.count)
  for (let run = 0; run < runs.count; run++) {
    const at = lowerBound(rows, runs.firstAtom[run])
    runShows[run] = at < rows.length && rows[at] < runs.firstAtom[run + 1] ? 1 : 0
  }
  const shows = (piece: number) => {
    const held = pieceRuns(structure, pieces, piece)
    for (let k = 0; k < held.length; k++) if (runShows[held[k]] === 1) return true
    return false
  }
  for (let piece = 1; piece <= pieces.count; piece++) if (shows(piece)) placeOf(pieces.names[piece])
  const recolors = new Float32Array((pieces.count + 1) * 6)
  const to = new Color()
  let differs = false
  for (let piece = 1; piece <= pieces.count; piece++) {
    const from = chains[pieces.chain[piece]]
    dealtHue(placeOf(pieces.names[piece]), to)
    from.toArray(recolors, piece * 6)
    to.toArray(recolors, piece * 6 + 3)
    differs ||= !from.equals(to)
  }
  return differs ? recolors : null
}

interface Spread {
  low: number
  high: number
}

// Each entry's spread, kept beside its tables, which are never changed
const spreads = new WeakMap<Structure, Spread>()

// The spread of an entry still arriving, whose percentiles would shift as the rest came: none, so that every atom is
// white until they're known
const spreadToCome: Spread = { low: 0, high: 0 }

// The low and high percentiles of the B-factors of the entry's atoms other than waters, whose B-factors run high.
// They're taken from the atoms shown at the defaults, so that showing more models or conformations recolours none,
// and once the entry has all arrived
export function bFactorSpread(structure: Structure): Spread {
  if (!structure.whole) return spreadToCome
  let spread = spreads.get(structure)
  if (!spread) {
    const { flags, bFactor } = structure.atoms
    const values = Float64Array.from(
      defaultAtoms(structure).filter((atom) => (flags[atom] & waterFlag) === 0),
      (atom) => bFactor[atom],
    ).sort()
    spread = { low: percentile(values, lowPercentile), high: percentile(values, highPercentile) }
    spreads.set(structure, spread)
  }
  return spread
}

// Blue at the low percentile and below, through white, to red at the high one and above, mixed in sRGB.
// Where the two percentiles meet, every atom is white
function bFactorColor(color: Color, { low, high }: Spread, bFactor: number) {
  if (!(high > low)) return color.setRGB(1, 1, 1, SRGBColorSpace)
  const t = Math.min(Math.max((bFactor - low) / (high - low), 0), 1)
  const fade = t < 0.5 ? 2 * t : 2 * (1 - t)
  return t < 0.5 ? color.setRGB(fade, fade, 1, SRGBColorSpace) : color.setRGB(1, fade, fade, SRGBColorSpace)
}

// Each entry's residues' places along their chains, kept beside its tables
const rainbows = new WeakMap<Structure, Float64Array>()

// Each residue's place along its chain, by its row, from 0 at the chain's first polymer residue to 1 at its last, or
// NaN for a residue in no polymer. A chain's polymer residues, modified ones such as selenomethionine included, are
// those shown at the defaults, in the file's order, and a residue of another model or conformation takes the place of
// the one with its chain's name, its number and its insertion code, so it takes the same place in every model. A
// chain's length is known once the entry has all arrived, and until then there are no places, null
export function rainbowPositions(structure: Structure): Float64Array | null {
  if (!structure.whole) return null
  let positions = rainbows.get(structure)
  if (!positions) {
    const { atoms, residues, chains } = structure
    const placed = new Float64Array(residues.count).fill(NaN)
    const chainResidues = new Map<string, number[]>()
    let last = -1
    for (const atom of defaultAtoms(structure)) {
      const residue = atoms.residue[atom]
      if ((atoms.flags[atom] & polymerFlag) === 0 || residue === last) continue
      last = residue
      const name = chains.name[chainOf(structure, atom)]
      let listed = chainResidues.get(name)
      if (!listed) {
        listed = []
        chainResidues.set(name, listed)
      }
      if (listed.at(-1) !== residue) listed.push(residue)
    }
    for (const listed of chainResidues.values()) {
      listed.forEach((residue, i) => {
        placed[residue] = listed.length > 1 ? i / (listed.length - 1) : 0
      })
    }
    // The other models' residues meet the first model's by their keys
    if (structure.models.length > 1) {
      const byKey = new Map<string, number>()
      for (const listed of chainResidues.values()) for (const residue of listed) byKey.set(residueKey(structure, residue), placed[residue])
      const firstModel = structure.models[0]
      for (let residue = 0; residue < residues.count; residue++) {
        if (chains.model[structure.runs.chain[residues.run[residue]]] === firstModel) continue
        placed[residue] = byKey.get(residueKey(structure, residue)) ?? NaN
      }
    }
    rainbows.set(structure, placed)
    positions = placed
  }
  return positions
}
