import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Quaternion, Vector3 } from 'three'
import { poseOf, turnSpread, type Spread } from '../src/pdb/bounds.ts'
import { easedLeft, easeSeconds, framingDistance, nearestPose } from '../src/viewer/framing.ts'

// The view's ease towards the bounds as an entry arrives: one curve however the time is split into frames, reached in
// a finite time and never passed; the distance that frames a sphere; and the pose the turn eases to while an entry
// arrives, the nearest of those as good, which never swings half round where the rule's choice of way round tips

// What's left of an ease after frames of the given lengths, in seconds
function after(left: number, frames: number[], speed: number) {
  let remaining = left
  for (const seconds of frames) remaining = easedLeft(remaining, seconds, speed)
  return remaining
}

// Frames of random lengths between 5 and 100 milliseconds adding up to a span, from a seed
function randomFrames(span: number, seed: number) {
  let state = seed
  const random = () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
  const frames: number[] = []
  let total = 0
  while (total < span) {
    const length = Math.min(0.005 + random() * 0.095, span - total)
    frames.push(length)
    total += length
  }
  return frames
}

void test('the ease follows the same curve however its time is split into frames', () => {
  const speed = 4
  for (const span of [0.1, 0.5, 1.3]) {
    const whole = after(100, [span], speed)
    assert.ok(whole > 0)
    const sixtieths = after(100, Array.from({ length: Math.round(span * 60) }, () => span / Math.round(span * 60)), speed)
    assert.ok(Math.abs(sixtieths - whole) < 1e-9, `${span} s in sixtieths: ${sixtieths} against ${whole}`)
    for (const seed of [1, 2, 3]) {
      const random = after(100, randomFrames(span, seed), speed)
      assert.ok(Math.abs(random - whole) < 1e-9, `${span} s in random frames: ${random} against ${whole}`)
    }
  }
})

void test('the ease reaches its target in a finite time, falling every frame, and never passes it', () => {
  for (const speed of [0.5, 4, 40]) {
    let left = 100
    let seconds = 0
    let previous = left
    while (left > 0) {
      left = easedLeft(left, 1 / 50, speed)
      seconds += 1 / 50
      assert.ok(left >= 0 && left < previous, `${speed}: ${left} after ${previous}`)
      previous = left
      assert.ok(seconds < 60, `${speed}: still ${left} to go after a minute`)
    }
    // The time to arrive is the curve's own: what's left plus the least speed's share falls by e every ease time
    const expected = easeSeconds * Math.log(1 + 100 / (speed * easeSeconds))
    assert.ok(Math.abs(seconds - expected) <= 1 / 50, `${speed}: arrived after ${seconds} s, expected ${expected}`)
  }
  // A frame longer than the whole ease ends on the target, not past it, and nothing is left of nothing
  assert.equal(easedLeft(100, 1000, 4), 0)
  assert.equal(easedLeft(0, 0.02, 4), 0)
  assert.equal(easedLeft(-3, 0.02, 4), 0)
})

void test('the framing distance holds a sphere in the narrower of the two fields of view, with room around it', () => {
  const tall = framingDistance(10, { fov: 50, aspect: 2 })
  // Wide, the vertical field of view is the narrower
  assert.ok(Math.abs(tall - (10 / Math.sin((25 * Math.PI) / 180)) * 1.15) < 1e-9)
  // Narrow, the horizontal one is, and the camera stands farther back
  const narrow = framingDistance(10, { fov: 50, aspect: 0.5 })
  assert.ok(narrow > tall)
  const halfX = Math.atan(Math.tan((25 * Math.PI) / 180) * 0.5)
  assert.ok(Math.abs(narrow - (10 / Math.sin(halfX)) * 1.15) < 1e-9)
  assert.equal(framingDistance(20, { fov: 50, aspect: 2 }), tall * 2)
})

// The pose a spread gives, as a quaternion
function poseFor(spread: Spread) {
  const { rotation, upright } = poseOf(spread)
  return { rotation: new Quaternion(...rotation), upright }
}

// The angle between two turns, in degrees
function apart(a: Quaternion, b: Quaternion) {
  return (a.angleTo(b) * 180) / Math.PI
}

void test('a pose as good as the rule\'s is the nearest of it and its half turns, and only about the vertical for one left standing', () => {
  // Long along x, so stood upright, and a ball left standing
  for (const spread of [[900, 30, 10, 100, 20, 40] satisfies Spread, [10, 1, 0.5, 9, 0.2, 9.5] satisfies Spread]) {
    const { rotation, upright } = poseFor(spread)
    const halves = [new Quaternion(0, 1, 0, 0), new Quaternion(1, 0, 0, 0), new Quaternion(0, 0, 1, 0)].slice(0, upright ? 3 : 1)
    const candidates = [rotation, ...halves.map((half) => half.clone().multiply(rotation))]
    for (const candidate of candidates) {
      // From a turn a little off each, that one is the nearest
      const from = candidate.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(0.3, 0.8, 0.5).normalize(), 0.2))
      const pose = nearestPose(rotation, upright, from, new Quaternion())
      assert.ok(apart(pose, candidate) < 1e-6, `${upright}`)
      // It turns the structure to the same spread, but for which way along an axis is which
      const [xx, xy, xz, yy, yz, zz] = turnSpread(spread, [pose.x, pose.y, pose.z, pose.w])
      const own = turnSpread(spread, [rotation.x, rotation.y, rotation.z, rotation.w])
      for (const [k, value] of [xx, yy, zz].entries()) assert.ok(Math.abs(value - [own[0], own[3], own[5]][k]) < 1e-9)
      for (const [k, value] of [xy, xz, yz].entries()) assert.ok(Math.abs(Math.abs(value) - Math.abs([own[1], own[2], own[4]][k])) < 1e-9)
      // One left standing keeps the file's way up
      if (!upright) assert.ok(new Vector3(0, 1, 0).applyQuaternion(pose).distanceTo(new Vector3(0, 1, 0).applyQuaternion(rotation)) < 1e-9)
    }
  }
})

void test('where the rule\'s choice of way round tips over as an entry arrives, the nearest pose barely moves', () => {
  // A structure least spread nearly along x, whose broadside tips from one side to the other as a sliver of spread
  // changes sign, and the same stood upright
  for (const yy of [2, 40]) {
    const earlier = poseFor([1, 0, 0.01, yy, 0, 4])
    const later = poseFor([1, 0, -0.01, yy, 0, 4])
    assert.ok(apart(earlier.rotation, later.rotation) > 179, `${yy}`)
    const pose = nearestPose(later.rotation, later.upright, earlier.rotation, new Quaternion())
    assert.ok(apart(pose, earlier.rotation) < 1, `${yy}: ${apart(pose, earlier.rotation)}°`)
  }
  // An upright one whose long axis tips past level, which stood it on its other end
  const earlier = poseFor([40, 0.5, 0, 2, 0, 1])
  const later = poseFor([40, -0.5, 0, 2, 0, 1])
  assert.ok(earlier.upright && apart(earlier.rotation, later.rotation) > 170)
  assert.ok(apart(nearestPose(later.rotation, true, earlier.rotation, new Quaternion()), earlier.rotation) < 3)
})
