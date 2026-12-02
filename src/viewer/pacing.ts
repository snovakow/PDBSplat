import { longestFrame } from './spinSpeed.ts'

// How often the page draws while an entry arrives. Every frame drawn takes the processor and the GPU from the loader's
// worker: on a two-core laptop a giant drawn at every frame the display showed took two to three times as long to
// arrive, and drawn ten frames a second no longer than it took to arrive before it was drawn as it arrived. So while
// one arrives the frames are drawn only so often, but for a drag, a turn of the wheel or a pinch, which draws every
// frame while it lasts and while the controls' damping carries the view on after it

// The time between the frames drawn while an entry arrives: the longest frame Spin keeps pace with, so that the
// structure turns at its own speed all the while, as few frames drawn as that allows
export const arrivingFrameMs = longestFrame * 1000
// How long after a drag, a turn of the wheel or a pinch ends the view still draws every frame, while the damping
// carries it on: the controls' damping takes a twentieth of what's left each frame, leaving under 1% of it after 90
// frames, a second and a half at sixty frames a second
export const settleMs = 1500
// A frame that falls due within this of a display frame is drawn at it, rather than at the next
const leadMs = 4

// The pacing's state: when the last frame was drawn, whether the view is held by a drag, and until when it settles
// after one
export interface Pacing {
  drawn: number
  held: boolean
  settles: number
}

// Whether the display frame at a time draws a frame: every one while the view is held or settling, and otherwise
// once the time between frames has passed since the last
export function frameDue({ drawn, held, settles }: Pacing, now: number) {
  return held || now < settles || now - drawn >= arrivingFrameMs - leadMs
}

// R3F's clock, as far as the frames paced here set it
export interface PacedClock {
  autoStart: boolean
  elapsedTime: number
  stop(): void
}

// Holds R3F's clock for the frames paced here. R3F times a frame it's given a time for, under a frame loop of never, as
// that time less its clock's elapsed time, once it has asked the clock for the time since it last ran. A running clock
// adds that to its elapsed time, from a mark R3F overwrites with the frame's time in seconds where the clock keeps it in
// milliseconds, and a frame R3F's own loop still draws as the pacing starts leaves the display's milliseconds as the
// elapsed seconds: either sets a paced frame's delta thousands of seconds below nought, a turn of the view that the
// controls' damping carries on for seconds. Stopped, and kept from starting itself again, the clock adds nothing
export function holdClock(clock: PacedClock) {
  clock.stop()
  clock.autoStart = false
}

// Lets R3F's clock start itself again, once its own loop draws the frames
export function releaseClock(clock: PacedClock) {
  clock.autoStart = true
}

// The time a paced frame is given, in seconds since the pacing began and never before the last one's, with the clock
// set back to the last one's, which a frame R3F's own loop drew in between could have changed, so that the frame's
// delta is the time since the frame before it
export function pacedTime(clock: PacedClock, last: number, sinceStart: number) {
  clock.elapsedTime = last
  return Math.max(last, sinceStart / 1000)
}
