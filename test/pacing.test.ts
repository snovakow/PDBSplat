import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Clock } from 'three'
import { arrivingFrameMs, frameDue, holdClock, pacedTime, releaseClock, settleMs } from '../src/viewer/pacing.ts'

// The frames drawn while an entry arrives: one only so often, but every one while a drag holds the view and while it
// settles after one

void test('an arriving entry draws a frame once the time between frames has passed, and every one while the view is held or settling', () => {
  const pacing = { drawn: 1000, held: false, settles: -Infinity }
  // The first frame is due at once
  assert.equal(frameDue({ ...pacing, drawn: -Infinity }, 0), true)
  // The next not before its time, but at the display frame that falls just short of it
  assert.equal(frameDue(pacing, 1000 + arrivingFrameMs / 2), false)
  assert.equal(frameDue(pacing, 1000 + arrivingFrameMs - 1), true)
  // A drag draws every frame, and the view settling after one does until it has settled
  assert.equal(frameDue({ ...pacing, held: true }, 1001), true)
  assert.equal(frameDue({ ...pacing, settles: 1000 + settleMs }, 1000 + settleMs / 2), true)
  assert.equal(frameDue({ ...pacing, settles: 1010 }, 1020), false)
})

void test("each paced frame's delta is the time since the frame before, never less than nought", (t) => {
  // R3F's clock is three's Clock, which three now warns is deprecated as it's made
  t.mock.method(console, 'warn', () => undefined)
  const clock = new Clock()
  // A frame of R3F's under a frame loop of never, timed as its update times one: the time since the clock last ran
  // asked for, then the delta the time given less the elapsed time, which the time given becomes, and the clock's mark
  // left at it in seconds
  const frame = (time: number) => {
    clock.getDelta()
    const delta = time - clock.elapsedTime
    clock.oldTime = clock.elapsedTime
    clock.elapsedTime = time
    return delta
  }
  // The clock as R3F leaves it for a frame loop of never, held, and then a frame of R3F's own loop still drawn, timed by
  // the display's milliseconds
  clock.stop()
  clock.elapsedTime = 0
  holdClock(clock)
  frame(6872.2)
  // The paced frames, at times since the pacing began in milliseconds, two of them at the same display frame
  let last = 0
  const deltas = [16.7, 116.9, 230, 230, 401.5, 1650].map((sinceStart) => {
    const before = last
    last = pacedTime(clock, last, sinceStart)
    const delta = frame(last)
    assert.ok(Math.abs(delta - (last - before)) < 1e-12, `at ${sinceStart}: ${delta} after ${before}`)
    return delta
  })
  assert.ok(deltas.every((delta) => delta >= 0))
  assert.ok(Math.abs(deltas[0] - 0.0167) < 1e-12)
  // A time before the last frame's is taken as the last frame's
  last = pacedTime(clock, last, 1000)
  assert.equal(frame(last), 0)
  // Once R3F's own loop takes over, starting its clock again, its first frame takes the time since, not the page's age
  releaseClock(clock)
  clock.start()
  const first = clock.getDelta()
  assert.ok(first >= 0 && first < 0.05, `${first}`)
})
