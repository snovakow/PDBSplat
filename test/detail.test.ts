import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Matrix4, PerspectiveCamera } from 'three'
import { covarianceSize, startScale, writeRound } from '../src/viewer/ellipsoidGeometry.ts'
import {
  bandStart,
  detailBands,
  detailOf,
  floorShare,
  levelPixels,
  levels,
  PieceCosts,
  quadPixels,
  rasterPixels,
  vertexPixels,
} from '../src/viewer/levels.ts'
import { grownShape, writeStart } from '../src/viewer/morph.ts'
import { planesSize, sidePlanes, viewMargin, viewShare, visibleShare } from '../src/viewer/pieces.ts'

// The detail per piece: a continuous, monotone rule from a piece's size on screen to how far its residues have grown
// out of its chain's blobs and its atoms out of its residues, and the threshold solved so that what's drawn fits a
// budget of quad pixels

// A fixed sequence of numbers between 0 and 1
function sequence(seed: number) {
  let state = seed
  return () => (state = (state * 16807) % 2147483647) / 2147483647
}

// Atoms' and residues' typical sizes, in ångströms, as entries give them, with residues of one atom, residues hardly
// larger than their atoms, and a chain of one residue whose blob is its residue's
const sizes: [number, number][] = [
  [3.4, 8.5],
  [3.1, 5.2],
  [3.4, 3.4],
  [3.4, 4.5],
  [2.55, 9.8],
  [1.7, 30],
  [3.4, 3.0],
]

void test("a piece's detail rises continuously, never falls, and moves by a bounded share of a small change of size", () => {
  // A size on screen changed by a share ε moves the detail by at most ε over the band's narrowest relative width
  const bound = 1 / (1 - Math.sqrt(bandStart))
  for (const [atomSize, residueSize] of sizes) {
    let previous = 0
    for (let scale = 1e-3; scale < 10; scale *= 1.0001) {
      const detail = detailOf(scale, atomSize, residueSize)
      assert.ok(detail >= previous, `${atomSize}, ${residueSize} at ${scale}`)
      assert.ok(detail - previous <= 1e-4 * bound + 1e-12, `${atomSize}, ${residueSize} at ${scale}: ${detail - previous}`)
      assert.ok(detail >= 0 && detail <= 2)
      previous = detail
    }
    assert.equal(detailOf(0, atomSize, residueSize), 0)
    assert.equal(detailOf(Infinity, atomSize, residueSize), 2)
  }
})

void test('each band lies below the threshold, and the atoms band never starts before the residues band ends', () => {
  const bands = new Float64Array(4)
  for (const [atomSize, residueSize] of sizes) {
    detailBands(bands, atomSize, residueSize)
    const [residuesFrom, residuesTo, atomsFrom, atomsTo] = bands
    const residue = Math.max(atomSize, residueSize)
    // The residues start growing at two thirds of the threshold, and are whole by the time they reach it
    assert.equal(residuesFrom, bandStart / residue)
    assert.ok(residuesTo > residuesFrom && residuesTo <= 1 / residue)
    // The atoms are whole once they reach the threshold, and start no sooner than two thirds of it, nor before the
    // residues are whole
    assert.equal(atomsTo, 1 / atomSize)
    assert.ok(atomsFrom >= residuesTo && atomsFrom >= bandStart / atomSize && atomsFrom < atomsTo)
    // The detail is the residues' growth within their band, 1 between the bands, and 1 plus the atoms' growth in theirs
    const middle = (residuesFrom + residuesTo) / 2
    assert.ok(Math.abs(detailOf(middle, atomSize, residueSize) - 0.5) < 1e-12)
    assert.equal(detailOf(residuesTo, atomSize, residueSize), 1)
    assert.equal(detailOf(atomsFrom, atomSize, residueSize), 1)
    assert.ok(Math.abs(detailOf((atomsFrom + atomsTo) / 2, atomSize, residueSize) - 1.5) < 1e-12)
    // So whatever a rule of one level drawn where its typical size reaches the threshold draws, is drawn whole here
    assert.equal(detailOf(1 / atomSize, atomSize, residueSize), 2)
    assert.ok(detailOf(1 / residue, atomSize, residueSize) >= 1)
    assert.equal(detailOf(residuesFrom, atomSize, residueSize), 0)
  }
})

// Pieces at random distances, with random sizes and counts, each wholly in view
function randomCosts(count: number, seed: number) {
  const next = sequence(seed)
  const costs = new PieceCosts(count)
  costs.count = count
  for (let k = 0; k < count; k++) {
    costs.pieces[k] = k + 1
    costs.weights[k] = 1
    costs.visible[k] = 1
    costs.pixels[k] = 0.2 + next() * 3
    const [atomSize, residueSize] = sizes[k % sizes.length]
    costs.size(k, atomSize, residueSize)
    costs.finest[k] = 2
    const residues = 20 + Math.floor(next() * 300)
    const atoms = residues * (4 + Math.floor(next() * 6))
    const at = k * levels.length
    costs.instances[at] = atoms
    costs.instances[at + 1] = residues
    costs.instances[at + 2] = 1 + Math.floor(next() * 2)
    costs.variances[at] = atoms * (atomSize / 4) ** 2
    costs.variances[at + 1] = residues * (residueSize / 4) ** 2
    // A chain's blob spans its residues, packed into a ball
    costs.variances[at + 2] = ((residueSize * Math.cbrt(residues)) / 4) ** 2
  }
  return costs
}

void test("a piece's price never falls as its detail rises, rises within each band, and covers what the morph draws", () => {
  const costs = randomCosts(40, 3)
  for (let k = 0; k < costs.count; k++) {
    let previous = costs.price(k, 0)
    for (let step = 1; step <= 2000; step++) {
      const price = costs.price(k, step / 1000)
      assert.ok(price > previous, `piece ${k} at ${step / 1000}`)
      previous = price
    }
  }

  // A parent blob of three children at the residues' band, as soft splats, priced against the rectangles the morph
  // draws at each t, each a square four standard deviations of its mean variance across, widened by about a pixel,
  // with each instance's corners, at a scale of three pixels an ångström
  const pixels = 3
  const children = [
    [0, 0, 0, 1.2],
    [2.5, 0.5, 0, 0.9],
    [-1, 2, 1, 1.4],
  ]
  const centres = new Float32Array(children.flatMap(([x, y, z]) => [x, y, z]))
  const own = new Float32Array(children.length * covarianceSize)
  children.forEach(([, , , sigma], i) => writeRound(own, i * covarianceSize, sigma))
  const parentCentre = new Float32Array([0.5, 0.8, 0.3])
  const parentShape = new Float32Array(covarianceSize)
  writeRound(parentShape, 0, 2.6)
  const one = new PieceCosts(1)
  one.count = 1
  one.raster = rasterPixels.soft
  one.weights[0] = 1
  one.visible[0] = 1
  one.pixels[0] = pixels
  one.finest[0] = 1
  const mean = (shape: ArrayLike<number>, at: number) => (shape[at] + shape[at + 3] + shape[at + 5]) / 3
  one.instances.set([0, children.length, 1])
  one.variances.set([0, children.reduce((sum, _, i) => sum + mean(own, i * covarianceSize), 0), mean(parentShape, 0)])
  const start = new Float32Array(3 + covarianceSize)
  const ownShape = new Float32Array(3 + covarianceSize)
  const drawn = new Float64Array(3 + covarianceSize)
  for (let t = 0.001; t <= 1; t += 0.001) {
    let cost = 0
    children.forEach((_, i) => {
      // The first child carries its parent, the others start tiny inside it
      const carries = i === 0
      ownShape.set(centres.subarray(i * 3, i * 3 + 3), 0)
      ownShape.set(own.subarray(i * covarianceSize, (i + 1) * covarianceSize), 3)
      writeStart(start, 0, ownShape, 0, ownShape, 3, parentCentre, 0, parentShape, 0, carries)
      grownShape(ownShape, start, t, carries, drawn)
      cost += quadPixels * (pixels * pixels * mean(drawn, 3) + 0.3) + vertexPixels
    })
    assert.ok(cost <= one.price(0, t) + 1e-9, `t ${t}: drawn ${cost}, priced ${one.price(0, t)}`)
  }
  assert.ok(startScale > 0)
})

// What the pieces listed cost at their chain's blobs
function blobsOf(costs: PieceCosts) {
  let blobs = 0
  for (let k = 0; k < costs.count; k++) blobs += costs.price(k, 0)
  return blobs
}

// The least threshold, no less than the level threshold, under which the pieces listed and those left unlisted cost
// no more than a limit, found by halving the scale far past where the solve stops, as the rule with no floor finds it
function leastMeeting(costs: PieceCosts, limit: number, unlisted = 0) {
  if (costs.total(levelPixels) + unlisted <= limit) return levelPixels
  let low = 0
  let high = 1 / levelPixels
  for (let step = 0; step < 200; step++) {
    const middle = (low + high) / 2
    if (costs.total(1 / middle) + unlisted <= limit) low = middle
    else high = middle
  }
  return 1 / low
}

void test('the threshold is the least that meets the budget, or the blobs and the floor where that is more, and the level threshold with no budget', () => {
  for (const seed of [1, 2, 3, 4]) {
    const costs = randomCosts(60, seed)
    const whole = costs.total(levelPixels)
    const blobs = blobsOf(costs)
    assert.equal(costs.thresholdFor(Infinity), levelPixels)
    assert.equal(costs.thresholdFor(whole), levelPixels)
    for (const budget of [whole * 0.9, whole * 0.5, whole * 0.2, whole * 0.05, blobs, blobs * 0.5, blobs * 0.01]) {
      const limit = Math.max(budget, blobs + floorShare * budget)
      const threshold = costs.thresholdFor(budget)
      if (whole <= limit) {
        assert.equal(threshold, levelPixels)
        continue
      }
      assert.ok(threshold > levelPixels && threshold < Infinity, `seed ${seed} at ${budget}`)
      assert.ok(costs.total(threshold) <= limit * (1 + 1e-12), `seed ${seed} at ${budget}`)
      // A threshold a hair lower costs more than the limit
      assert.ok(costs.total(threshold * (1 - 1e-6)) > limit, `seed ${seed} at ${budget}: ${threshold}`)
    }
  }
})

void test('the threshold is the least that meets the limit, the same from whichever range the halving closed in from', () => {
  for (const seed of [5, 6, 7, 8]) {
    const costs = randomCosts(200, seed)
    const whole = costs.total(levelPixels)
    const blobs = blobsOf(costs)
    for (const share of [0.9, 0.6, 0.3, 0.1]) {
      const budget = whole * share
      const limit = Math.max(budget, blobs + floorShare * budget)
      if (whole <= limit) continue
      const threshold = costs.thresholdFor(budget)
      // The least threshold that meets the limit, to far under a pixel's change: a hair lower costs more
      assert.ok(costs.total(threshold) <= limit * (1 + 1e-12), `seed ${seed} at ${share}`)
      assert.ok(costs.total(threshold * (1 - 1e-9)) > limit, `seed ${seed} at ${share}: ${threshold}`)
      // Started from other lowest thresholds, the halving takes other paths to the root and finds the same one
      for (const lowest of [threshold * 0.5, threshold * 0.9, threshold * 0.99]) {
        const from = costs.thresholdFor(budget, 0, Math.max(levelPixels, lowest))
        assert.ok(Math.abs(from / threshold - 1) <= 1e-9, `seed ${seed} at ${share} from ${lowest}: ${from / threshold}`)
      }
    }
  }
})

void test('the threshold is the one with no floor wherever the blobs price under three quarters of the budget, with pieces left unlisted too', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const costs = randomCosts(60, seed)
    const blobs = blobsOf(costs)
    for (const unlisted of [0, blobs * 0.3, blobs * 2]) {
      for (const over of [1.001, 1.1, 1.5, 3, 10]) {
        const budget = ((blobs + unlisted) / (1 - floorShare)) * over
        const threshold = costs.thresholdFor(budget, unlisted)
        const unfloored = leastMeeting(costs, budget, unlisted)
        assert.ok(Math.abs(threshold - unfloored) <= unfloored * 1e-9, `seed ${seed}, unlisted ${unlisted}, ${over}: ${threshold} against ${unfloored}`)
      }
    }
  }
})

void test("the threshold moves continuously as the blobs' price crosses three quarters of the budget and the whole of it", () => {
  for (const seed of [1, 2, 3]) {
    const costs = randomCosts(60, seed)
    costs.raster = rasterPixels.soft
    const blobs = blobsOf(costs)
    const budget = blobs * 4
    // The pieces left unlisted price the blobs at three quarters of the budget, and at the whole of it, at these
    for (const crossing of [budget * (1 - floorShare) - blobs, budget - blobs]) {
      let previous = costs.thresholdFor(budget, crossing - budget * 1e-4)
      let largest = 0
      for (let step = -999; step <= 1000; step++) {
        const threshold = costs.thresholdFor(budget, crossing + budget * 1e-7 * step)
        assert.ok(threshold < Infinity)
        largest = Math.max(largest, Math.abs(threshold - previous) / previous)
        previous = threshold
      }
      assert.ok(largest < 1e-4, `seed ${seed} across ${crossing}: a step of ${largest}`)
    }
  }
})

void test('what the finer levels add is never more than the budget left beside the blobs, or the floor where that is more', () => {
  for (const seed of [1, 2, 3, 4]) {
    const costs = randomCosts(60, seed)
    const blobs = blobsOf(costs)
    for (const unlisted of [0, blobs]) {
      for (let share = 0.05; share < 4; share *= 1.3) {
        const budget = (blobs + unlisted) * share
        const threshold = costs.thresholdFor(budget, unlisted)
        const added = costs.total(threshold) - blobs
        assert.ok(added <= Math.max(budget - blobs - unlisted, floorShare * budget) * (1 + 1e-9), `seed ${seed} at ${share}`)
      }
    }
  }
})

void test('where the floor holds, what the pieces left unlisted cost changes nothing', () => {
  for (const seed of [1, 2, 3]) {
    const costs = randomCosts(60, seed)
    const blobs = blobsOf(costs)
    const budget = blobs * 2
    const threshold = costs.thresholdFor(budget, budget)
    for (const unlisted of [budget * (1 - floorShare) - blobs + 1, budget * 0.9, budget * 3, budget * 1e3]) {
      assert.equal(costs.thresholdFor(budget, unlisted), threshold)
    }
  }
})

void test('a threshold solved from a lowest one is the same where it lies above it, and the lowest where it would lie below', () => {
  for (const seed of [1, 2, 3]) {
    const costs = randomCosts(60, seed)
    const budget = costs.total(levelPixels) * 0.3
    const threshold = costs.thresholdFor(budget)
    for (const lowest of [levelPixels * 1.01, threshold * 0.5, threshold * 0.99]) {
      assert.ok(Math.abs(costs.thresholdFor(budget, 0, lowest) - threshold) <= threshold * 1e-9)
    }
    assert.equal(costs.thresholdFor(budget, 0, threshold * 1.5), threshold * 1.5)
  }
})

void test("the threshold and every detail move continuously as a piece crosses the margin around the view", () => {
  // A camera looking down −z from 300 Å, and a piece's sphere moving out of the view to the right through the margin
  const camera = new PerspectiveCamera(50, 1200 / 713, 0.1, 5000)
  camera.position.set(0, 0, 300)
  camera.updateMatrixWorld()
  const clip = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  const planes = new Float64Array(planesSize)
  const widened = new Float64Array(planesSize)
  sidePlanes(clip.elements, 0, planes)
  sidePlanes(clip.elements, viewMargin, widened)
  // Soft splats, whose instances cost little beyond their pixels, so that the threshold moves between the steps up
  // where a piece starts a band
  const costs = randomCosts(30, 9)
  costs.raster = rasterPixels.soft
  const budget = costs.total(levelPixels) * 0.4
  const radius = 20
  const solve = (x: number) => {
    costs.weights[0] = viewShare(planes, widened, x, 0, 0, radius)
    costs.visible[0] = visibleShare(planes, x, 0, 0, radius)
    return costs.thresholdFor(budget)
  }
  // The view's edge at the depth of the origin lies about 230 Å out, and the margin's about 275 Å
  assert.equal(viewShare(planes, widened, 0, 0, 0, radius), 1)
  assert.equal(visibleShare(planes, 0, 0, 0, radius), 1)
  assert.equal(viewShare(planes, widened, 400, 0, 0, radius), 0)
  assert.equal(visibleShare(planes, 400, 0, 0, radius), 0)
  // Halving the step halves the largest change, as a continuous function's would
  const largest = (steps: number) => {
    let previous = solve(150)
    let details = Array.from({ length: costs.count }, (_, k) => costs.detail(k, previous))
    let jump = 0
    for (let step = 1; step <= steps; step++) {
      const threshold = solve(150 + (250 * step) / steps)
      const now = Array.from({ length: costs.count }, (_, k) => costs.detail(k, threshold))
      jump = Math.max(jump, Math.abs(threshold - previous) / previous, ...now.map((detail, k) => Math.abs(detail - details[k])))
      previous = threshold
      details = now
    }
    return jump
  }
  const coarse = largest(1000)
  const fine = largest(4000)
  assert.ok(coarse < 0.05, `${coarse}`)
  assert.ok(fine < coarse * 0.5, `${fine} against ${coarse}`)
  // And the piece's leaving the view frees its cost for the others, whose threshold never rises as it goes
  let previous = solve(150)
  for (let x = 150; x <= 400; x += 0.5) {
    const threshold = solve(x)
    assert.ok(threshold <= previous * (1 + 1e-9), `at ${x}: ${threshold} after ${previous}`)
    previous = threshold
  }
})
