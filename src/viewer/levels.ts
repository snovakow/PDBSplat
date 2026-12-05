// Levels of detail: the atoms merged into one Gaussian per residue or per chain, each level's typical drawn diameter,
// and the rule that picks the level to draw by how large its Gaussians are on screen
import type { Detail } from '../options.ts'
import { hiddenLayer, wholeLayer } from '../pdb/merge.ts'
import { chainOf, type ShownAtoms, type Structure } from '../pdb/structure.ts'

// A level the splat styles can draw, finest first: the atoms themselves, one Gaussian per residue, or one per chain
export type Level = Exclude<Detail, 'auto'>
export const levels: readonly Level[] = ['atoms', 'residues', 'chains']

// Items grouped: each item's group, numbered in the order the groups first appear, and how many groups there are
export interface Grouping {
  groups: Uint32Array
  count: number
}

// The group of an item in none, as a hidden atom is at a merged level
export const noGroup = 0xffffffff

// The layers a merged level's blob may be drawn in, whole and in part
const drawnLayers = 2

// Items grouped by their keys, each a whole number below the key count, such as a row of a table
export function groupBy(keys: ArrayLike<number>, keyCount: number): Grouping {
  const groups = new Uint32Array(keys.length)
  const numbers = new Int32Array(keyCount).fill(-1)
  let count = 0
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    if (numbers[key] < 0) numbers[key] = count++
    groups[i] = numbers[key]
  }
  return { groups, count }
}

// The shown atoms grouped as a merged level merges them: by residue, or by chain, each within its own model, so that
// every model drawn at once keeps its own blobs, and by the layer each is drawn in, given by its place among the shown
// atoms, or all in one where none are given. A residue's blobs are numbered in the order of the residues, its whole one
// before its one in part, and a chain's in each layer as its first residue in that layer comes; a hidden atom is in
// none, as the loader merges them
export function levelGroups(
  structure: Structure,
  shown: ShownAtoms,
  level: Exclude<Level, 'atoms'>,
  layers: Uint8Array | null = null,
): Grouping {
  const { residue } = structure.atoms
  const groups = new Uint32Array(shown.count)
  const chainBlobs = new Int32Array(level === 'chains' ? structure.chains.count * drawnLayers : 0).fill(-1)
  const blobs = new Int32Array(drawnLayers)
  let count = 0
  for (let start = 0; start < shown.count; ) {
    const row = residue[shown.rows[start]]
    let end = start
    blobs.fill(-1)
    for (; end < shown.count && residue[shown.rows[end]] === row; end++) {
      const layer = layers ? layers[end] : wholeLayer
      if (layer !== hiddenLayer) blobs[layer] = 0
    }
    for (let layer = 0; layer < drawnLayers; layer++) {
      if (blobs[layer] < 0) continue
      if (level === 'residues') {
        blobs[layer] = count++
        continue
      }
      const key = chainOf(structure, shown.rows[start]) * drawnLayers + layer
      if (chainBlobs[key] < 0) chainBlobs[key] = count++
      blobs[layer] = chainBlobs[key]
    }
    for (let i = start; i < end; i++) {
      const layer = layers ? layers[i] : wholeLayer
      groups[i] = layer === hiddenLayer ? noGroup : blobs[layer]
    }
    start = end
  }
  return { groups, count }
}

// One Gaussian per group: its centre, its covariance in the order [xx, xy, xz, yy, yz, zz], its members' summed
// weight and how many members it has
export interface MergedGaussians {
  centers: Float32Array
  covariances: Float32Array
  weights: Float64Array
  counts: Uint32Array
}

// Merges Gaussians into one per group by matching moments: each group's centre is the weighted mean of its members'
// centres, and its covariance the weighted mean of their covariances plus the scatter of their centres about the mean,
// so that a group spread along a line becomes an ellipsoid along it. Each weight must be above 0, and a member in no
// group is left out
export function mergeGaussians(
  centers: Float32Array,
  covariances: Float32Array,
  weights: ArrayLike<number>,
  { groups, count }: Grouping,
): MergedGaussians {
  const members = groups.length
  const totals = new Float64Array(count)
  const means = new Float64Array(count * 3)
  for (let i = 0; i < members; i++) {
    const group = groups[i]
    if (group === noGroup) continue
    const weight = weights[i]
    totals[group] += weight
    means[group * 3] += weight * centers[i * 3]
    means[group * 3 + 1] += weight * centers[i * 3 + 1]
    means[group * 3 + 2] += weight * centers[i * 3 + 2]
  }
  for (let group = 0; group < count; group++) {
    means[group * 3] /= totals[group]
    means[group * 3 + 1] /= totals[group]
    means[group * 3 + 2] /= totals[group]
  }

  // The scatter is taken about the mean itself, rather than as the mean of squares less the square of the mean, which
  // loses precision far from the origin
  const sums = new Float64Array(count * 6)
  const counts = new Uint32Array(count)
  for (let i = 0; i < members; i++) {
    const group = groups[i]
    if (group === noGroup) continue
    const weight = weights[i]
    const dx = centers[i * 3] - means[group * 3]
    const dy = centers[i * 3 + 1] - means[group * 3 + 1]
    const dz = centers[i * 3 + 2] - means[group * 3 + 2]
    sums[group * 6] += weight * (covariances[i * 6] + dx * dx)
    sums[group * 6 + 1] += weight * (covariances[i * 6 + 1] + dx * dy)
    sums[group * 6 + 2] += weight * (covariances[i * 6 + 2] + dx * dz)
    sums[group * 6 + 3] += weight * (covariances[i * 6 + 3] + dy * dy)
    sums[group * 6 + 4] += weight * (covariances[i * 6 + 4] + dy * dz)
    sums[group * 6 + 5] += weight * (covariances[i * 6 + 5] + dz * dz)
    counts[group]++
  }

  const merged: MergedGaussians = {
    centers: new Float32Array(count * 3),
    covariances: new Float32Array(count * 6),
    weights: totals,
    counts,
  }
  for (let group = 0; group < count; group++) {
    for (let k = 0; k < 3; k++) merged.centers[group * 3 + k] = means[group * 3 + k]
    for (let k = 0; k < 6; k++) merged.covariances[group * 6 + k] = sums[group * 6 + k] / totals[group]
  }
  return merged
}

// The covariances of a merged level's blobs, each the scatter of its members' centres about its own, as the loader
// merged them, plus the weighted mean of its members' own covariances, which follow Size, Thermal and Ellipsoids. It
// is what mergeGaussians gives for the same members, with the part that their places alone set made elsewhere
export function blobCovariances(
  scatters: Float32Array,
  covariances: Float32Array,
  weights: ArrayLike<number>,
  { groups, count }: Grouping,
): Float32Array {
  const sums = new Float64Array(count * 6)
  const totals = new Float64Array(count)
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]
    if (group === noGroup) continue
    const weight = weights[i]
    totals[group] += weight
    for (let k = 0; k < 6; k++) sums[group * 6 + k] += weight * covariances[i * 6 + k]
  }
  const blobs = new Float32Array(count * 6)
  for (let group = 0; group < count; group++) {
    for (let k = 0; k < 6; k++) blobs[group * 6 + k] = scatters[group * 6 + k] + sums[group * 6 + k] / totals[group]
  }
  return blobs
}

// The bits of a double, high word and low word, as the histograms below read them. Two doubles at or above 0 are in
// the same order as their bits read as whole numbers, high word first
const double = new Float64Array(1)
const words = new Uint32Array(double.buffer)
const [lowWord, highWord] = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? [0, 1] : [1, 0]

// The digits a double's bits are read in, sixteen bits each from the highest, and how many values a digit takes
const digitCount = 4
const digitValues = 1 << 16

// One of a double's four digits, from the highest
function digitOf(value: number, digit: number) {
  double[0] = value
  const word = words[digit < 2 ? highWord : lowWord]
  return digit % 2 === 0 ? word >>> 16 : word & 0xffff
}

// The value at a rank among values at or above 0, as a sort would place it, without sorting them: a histogram of
// their highest digit finds the digit the ranked value has, and each lower digit's histogram, over the values that
// share the digits found so far, the next, until a few values are left to sort, or every digit is found and the values
// left are all the same
function ranked(values: Float64Array, rank: number) {
  const counts = new Uint32Array(digitValues)
  // The values whose digits so far match, as their digits are found
  let matching = values
  for (let digit = 0; digit < digitCount; digit++) {
    if (matching.length <= digitValues) return Float64Array.from(matching).sort()[rank]
    counts.fill(0)
    for (let i = 0; i < matching.length; i++) counts[digitOf(matching[i], digit)]++
    let found = 0
    while (rank >= counts[found]) rank -= counts[found++]
    const next = new Float64Array(counts[found])
    for (let i = 0, k = 0; i < matching.length; i++) if (digitOf(matching[i], digit) === found) next[k++] = matching[i]
    matching = next
  }
  return matching[0]
}

// The diameter a Gaussian with a covariance at an offset is drawn at, as a round one of the same mean variance is: twice
// the cutoff in standard deviations times the root of a third of the covariance's trace
export function drawnDiameter(covariances: ArrayLike<number>, at: number, cutoff: number) {
  const trace = covariances[at] + covariances[at + 3] + covariances[at + 5]
  return 2 * cutoff * Math.sqrt(trace / 3)
}

// The median of values at or above 0, or 0 for none
export function medianOf(values: Float64Array) {
  const count = values.length
  if (count === 0) return 0
  const middle = count >> 1
  return count % 2 === 1 ? ranked(values, middle) : (ranked(values, middle - 1) + ranked(values, middle)) / 2
}

// The typical drawn diameter of a set of Gaussians, in the covariances' units: the median over them of the diameter
// each is drawn at. It's 0 for no Gaussians
export function typicalDiameter(covariances: Float32Array, cutoff: number) {
  const count = covariances.length / 6
  const diameters = new Float64Array(count)
  for (let i = 0; i < count; i++) diameters[i] = drawnDiameter(covariances, i * 6, cutoff)
  return medianOf(diameters)
}

// How many pixels across a level's typical Gaussian must be for that level to be drawn whole, at the least, chosen by
// eye on the GroEL–GroES complex: a splat drawn smaller costs its draw for nothing the eye can use. Where a budget
// binds, the threshold rises above it
export const levelPixels = 4

// The pixels a unit of length spans on screen at a view depth: the viewport's height over the height the view spans
// there, from the camera's vertical field of view in degrees
export function pixelsPerUnit(viewportHeight: number, fov: number, depth: number) {
  return pixelsAcross(viewportHeight, halfViewTangent(fov), depth)
}

// The tangent of half a vertical field of view in degrees, which the pixels a unit spans are worked out from
export function halfViewTangent(fov: number) {
  return Math.tan((fov * Math.PI) / 360)
}

// The pixels a unit of length spans at a view depth, given the viewport's height and the tangent of half its field of
// view, so that a frame that works them out for every piece takes the tangent once
export function pixelsAcross(viewportHeight: number, tangent: number, depth: number) {
  return viewportHeight / (2 * depth * tangent)
}

// The level a fixed Detail draws, by its place in levels: that level, or the finest one past it that's offered where
// it isn't. A level is offered only where all its instances fit its pool, and the coarsest always is
export function fixedLevel(detail: Level, offered: readonly boolean[]) {
  const coarsest = levels.length - 1
  let level = levels.indexOf(detail)
  while (level < coarsest && !offered[level]) level++
  return level
}

// A piece's detail runs from 0, its chain's blobs, through 1, its residues' blobs, to 2, its atoms, and a level grows
// out of the one coarser as its typical size on screen rises from this share of the threshold to the threshold itself.
// The bands lie below the threshold, so that a part whose typical size reaches it is drawn wholly at that level, as a
// rule of one level for the whole structure would draw it
export const bandStart = 2 / 3

// How far a value has come through a band, from 0 at its start or below to 1 at its end or above
function throughBand(value: number, start: number, end: number) {
  if (value <= start) return 0
  if (value >= end) return 1
  return (value - start) / (end - start)
}

// Writes into target the scales, in pixels a unit spans for each pixel of the threshold, between which a piece's
// residues grow out of its chain's blobs, and its atoms out of its residues, given its atoms' and its residues' typical
// diameters: each from where its typical size is two thirds of the threshold to where it's the threshold. Residues are
// taken as no smaller than their atoms, and where they're less than half as large again, so that the two bands would
// overlap, the residues' band ends, and the atoms' starts, where the two meet, at the mean of the residues' start and
// the atoms' end by ratio, so that each band keeps a width
export function detailBands(target: Float64Array, atomSize: number, residueSize: number) {
  const residue = Math.max(residueSize, atomSize)
  const residuesFrom = bandStart / residue
  const atomsTo = 1 / atomSize
  const split = Math.min(1 / residue, Math.sqrt(residuesFrom * atomsTo))
  target[0] = residuesFrom
  target[1] = split
  target[2] = Math.max(bandStart / atomSize, split)
  target[3] = atomsTo
}

// The bands of the piece the detail is taken for
const pieceBands = new Float64Array(4)

// A piece's detail, given the pixels a unit spans at its distance for each pixel of the threshold, and its atoms' and
// its residues' typical diameters: how far its residues have grown through their band, plus how far its atoms have
// through theirs. It rises continuously and never falls as the scale grows, and it's 2 at an infinite scale
export function detailOf(scale: number, atomSize: number, residueSize: number) {
  detailBands(pieceBands, atomSize, residueSize)
  return throughBand(scale, pieceBands[0], pieceBands[1]) + throughBand(scale, pieceBands[2], pieceBands[3])
}

// The scales of a piece's bands, as detailBands writes them, kept four to a piece
export const bandsSize = 4

// The square pixels a splat's rectangle covers for each square of its standard deviation in pixels: it reaches two
// deviations out on each side of its centre, so it's four deviations across
export const quadPixels = 16

// What a drawn instance costs beyond its own size, in the square pixels of the rectangle it's priced as. Each costs
// the work of its corners wherever it is, and one on screen the pixel or so the vertex stage widens it by, and for
// the spheres, which write each pixel's depth into every sample of a multisampled target, the work of rasterising it,
// which an instance a few pixels across costs far more of than its own pixels. Measured on a 2014 Mac mini's Intel Iris
// at 1200 by 713 against the frame time of 1AON, 4V4M and 7K00 drawn whole at their opening views and twice as near:
// about 1.7 ns a square pixel of rectangle, 60 ns an instance's corners, and a further microsecond for each sphere
export const vertexPixels = 40
export const rasterPixels = { layered: 600, soft: quadPixels * 0.3 }

// The quad pixels the pieces drawn under auto may cost a frame, as they're priced, for the spheres, layered by depth,
// and for the soft splats, summed or glowing: on a 2014 Mac mini's Intel Iris at 1200 by 713, what the opening look
// draws at about fifteen frames a second, ambient occlusion's depth pass and bloom included, which the antibody the
// page opens on fits whole, and what the soft splats draw at about twenty
export const quadBudgets = { layered: 10e6, soft: 19e6 }

// The share of the budget the pieces' finer levels may always add to what they cost at their chain's blobs, so that
// where the blobs alone price at the budget or above, as a whole cell's do at every zoom and the largest entries'
// do zoomed in, the nearest pieces still grow out of them. The budget a frame solves its threshold against is never
// less than the blobs' price and this share of it, so nothing changes wherever the blobs price under the rest of the
// budget, as they do at every example's opening view. A quarter of the layered budget buys a few thousand atoms of
// the nearest molecules, as every instance costs at least its corners and its rasterising
export const floorShare = 0.25

// How much more than the level coarser a level is priced at, at the least, where its own instances would cost no
// more, so that a piece's price rises all through its bands and a threshold's cost is never flat while a detail moves
export const levelRise = 0.05

// What a piece costs at its chain's blobs, in square pixels, as PieceCosts prices it: their rectangles, each the size
// of its covariance at the piece's distance, given as the pixels a unit spans there, at the piece's share on screen,
// and each blob's corners at the piece's share of them and its rasterising at its share on screen
export function chainsPrice(pixels: number, weight: number, visible: number, raster: number, variance: number, count: number) {
  return quadPixels * pixels * pixels * visible * variance + (vertexPixels * weight + raster * visible) * count
}

// What the pieces in view cost at their details, kept in arrays made for as many pieces as there are so that pricing
// them allocates nothing. What an instance on screen costs to rasterise, beyond its corners and its pixels, as the
// composite drawn sets it. For each piece listed: which piece it is; its share of its instances' corners, which fades
// from nothing at the edge of the margin around the view to all of it once its sphere reaches into the view; its share
// of what's on screen, the share of its sphere that lies within the view, as nothing off screen is rasterised; the
// pixels a unit spans at its distance; the scales its bands run between, from its atoms' and residues' typical
// diameters, as detailBands writes them, so that a frame works out none of them for each piece; the finest detail it
// may take; and for each level, in the levels' order, how many instances it draws there and the sum of their mean
// variances, a third of each covariance's trace
export class PieceCosts {
  count = 0
  raster = rasterPixels.layered
  readonly pieces: Uint32Array
  readonly weights: Float64Array
  readonly visible: Float64Array
  readonly pixels: Float64Array
  readonly bands: Float64Array
  readonly finest: Uint8Array
  readonly instances: Float64Array
  readonly variances: Float64Array
  // The pieces whose detail may still move while the threshold is solved, and the scales between which each moves
  private readonly active: Uint32Array
  private readonly from: Float64Array
  private readonly to: Float64Array
  // While a threshold is solved: the cost of the pieces set aside, and how many of the listed ones may still move
  private fixed = 0
  private moving = 0

  constructor(capacity: number) {
    this.pieces = new Uint32Array(capacity)
    this.weights = new Float64Array(capacity)
    this.visible = new Float64Array(capacity)
    this.pixels = new Float64Array(capacity)
    this.bands = new Float64Array(capacity * bandsSize)
    this.finest = new Uint8Array(capacity)
    this.instances = new Float64Array(capacity * levels.length)
    this.variances = new Float64Array(capacity * levels.length)
    this.active = new Uint32Array(capacity)
    this.from = new Float64Array(capacity)
    this.to = new Float64Array(capacity)
  }

  get capacity() {
    return this.pieces.length
  }

  // Sets a listed piece's bands from its atoms' and its residues' typical diameters
  size(k: number, atomSize: number, residueSize: number) {
    detailBands(pieceBands, atomSize, residueSize)
    this.bands.set(pieceBands, k * bandsSize)
  }

  // A listed piece's detail under a threshold, as detailOf gives it from the piece's sizes
  detail(k: number, threshold: number) {
    const scale = this.pixels[k] / threshold
    const at = k * bandsSize
    const { bands } = this
    return Math.min(this.finest[k], throughBand(scale, bands[at], bands[at + 1]) + throughBand(scale, bands[at + 2], bands[at + 3]))
  }

  // What a listed piece costs at a detail, in square pixels: its levels' instances priced at their rectangles, each the
  // size of its covariance at the piece's distance, at the share of the piece on screen, and each instance's corners at
  // the piece's share of them and its rasterising at its share on screen; a piece between two levels at the finer
  // level's instances, its rectangles' pixels mixed from the coarser's to the finer's. That's no less than what's
  // drawn, as the morph's carrier shrinks from its parent's rectangle to its own and the others grow from almost
  // nothing, and it never falls as the detail rises
  price(k: number, detail: number) {
    const at = k * levels.length
    const { instances, variances } = this
    if (detail <= 0) return chainsPrice(this.pixels[k], this.weights[k], this.visible[k], this.raster, variances[at + 2], instances[at + 2])
    const scale = quadPixels * this.pixels[k] * this.pixels[k] * this.visible[k]
    const chains = scale * variances[at + 2]
    const residues = Math.max(scale * variances[at + 1], chains * (1 + levelRise))
    const atoms = Math.max(scale * variances[at], residues * (1 + levelRise))
    const work = vertexPixels * this.weights[k] + this.raster * this.visible[k]
    const chainCount = instances[at + 2]
    const residueCount = Math.max(instances[at + 1], chainCount)
    const atomCount = Math.max(instances[at], residueCount)
    if (detail <= 1) return chains + detail * (residues - chains) + work * residueCount
    return residues + (detail - 1) * (atoms - residues) + work * atomCount
  }

  // What the pieces listed cost under a threshold
  total(threshold: number) {
    let sum = 0
    for (let k = 0; k < this.count; k++) sum += this.price(k, this.detail(k, threshold))
    return sum
  }

  // The least threshold, no less than the lowest given, levelPixels by default, under which the pieces listed cost no
  // more than a budget, or, where the budget less what the pieces left unlisted cost is less, than their price at
  // their chain's blobs and the floor's share of the budget. The cost rises continuously with the scale, the
  // threshold's inverse, but for a step up where a piece starts a band, and strictly wherever a detail moves, so that
  // the threshold found moves continuously with the pieces' distances and shares, and the floor's limit meets the
  // budget's where the blobs price at the rest of it. It's found by halving the range of the scale, the pieces whose
  // detail can no longer move within it set aside at their cost. Pieces left unlisted, whose detail is 0 under any
  // threshold from the lowest up, add what they cost there; where the floor holds they drop out, so that a lower
  // bound on their cost that already makes it hold gives the same threshold
  thresholdFor(budget: number, unlisted = 0, lowest = levelPixels) {
    if (!(budget < Infinity)) return lowest
    // One pass over the pieces prices them at the lowest threshold and at their chain's blobs, and for each finds the
    // scales below which its detail is 0 and from which it's its finest, setting aside those whose detail can't move
    // between no scale and the lowest threshold's, as settle would. Their sums are kept with the pieces unlisted, as
    // the budget takes them, and without, as the floor does
    const { active, from, to, bands, count } = this
    let low = 0
    let high = 1 / lowest
    let whole = unlisted
    let wholeListed = 0
    let chains = 0
    let fixed = unlisted
    let fixedListed = 0
    let moving = 0
    for (let k = 0; k < count; k++) {
      const price = this.price(k, this.detail(k, lowest))
      whole += price
      wholeListed += price
      const blobs = this.price(k, 0)
      chains += blobs
      const finest = this.finest[k]
      const at = k * bandsSize
      from[k] = (finest <= 0 ? Infinity : bands[at]) / this.pixels[k]
      to[k] = (finest <= 0 ? Infinity : finest >= 2 ? bands[at + 3] : bands[at + 1]) / this.pixels[k]
      if (to[k] > low && from[k] < high) {
        active[moving++] = k
        continue
      }
      const aside = to[k] <= low ? this.price(k, finest) : blobs
      fixed += aside
      fixedListed += aside
    }
    const floored = chains + floorShare * budget
    const floor = budget - unlisted < floored
    const limit = floor ? floored : budget
    if ((floor ? wholeListed : whole) <= limit) return lowest
    this.fixed = floor ? fixedListed : fixed
    this.moving = moving
    // The cost at each end of the range, as found, so that once no detail turns within it, where the cost runs in a
    // straight line, the scale wanted is read off that line
    let lowCost = NaN
    let highCost = floor ? wholeListed : whole
    for (let step = 0; step < 60 && high - low > high * 1e-12; step++) {
      const middle = (low + high) / 2
      const cost = this.costAt(middle)
      if (cost <= limit) {
        low = middle
        lowCost = cost
      } else {
        high = middle
        highCost = cost
      }
      if (this.settle(low, high) && lowCost <= limit) return 1 / (low + ((limit - lowCost) / (highCost - lowCost)) * (high - low))
    }
    return low > 0 ? 1 / low : Infinity
  }

  // Sets aside, at their cost, the pieces whose detail can't move while the scale lies between two values, and says
  // whether no other's detail turns there: no band of any starts or ends between them
  private settle(low: number, high: number) {
    const { active, from, to, bands, pixels } = this
    let kept = 0
    let straight = true
    for (let i = 0; i < this.moving; i++) {
      const k = active[i]
      if (to[k] <= low) this.fixed += this.price(k, this.finest[k])
      else if (from[k] >= high) this.fixed += this.price(k, 0)
      else {
        active[kept++] = k
        const lowest = low * pixels[k]
        const highest = high * pixels[k]
        for (let b = k * bandsSize; b < (k + 1) * bandsSize; b++) straight &&= !(bands[b] >= lowest && bands[b] <= highest)
      }
    }
    this.moving = kept
    return straight
  }

  // What the pieces cost at a scale, those set aside at the cost they were set aside at
  private costAt(scale: number) {
    let sum = this.fixed
    for (let i = 0; i < this.moving; i++) {
      const k = this.active[i]
      sum += this.price(k, this.detail(k, 1 / scale))
    }
    return sum
  }
}
