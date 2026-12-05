import { burialSteps } from './burial.ts'
import { cells } from './cell.ts'
import { loadCell } from './cellLoad.ts'
import { LoadError, loadEntry, type EntryBatch, type LoadProgress, type MergeRequest } from './entryLoad.ts'
import { buffersOf, type EntryReply, type EntryRequest } from './entryWorker.ts'
import { mergeLevels } from './merge.ts'
import type { AtomPlaces, Structure } from './structure.ts'

// Loads one entry, or holds one handed to it, and answers for it: what it reads, in batches, each sent with its
// arrays transferred, then its burial, worked out a stretch at a time so that a request to merge again is answered
// between stretches. It keeps the columns of the structure it read that place the atoms, which no batch took, as each
// sent a copy of its rows
let places: AtomPlaces | null = null
// Whether its chains stand apart, each buried by its own atoms alone, as a whole cell's molecules are
let apart = false
// While it reads, the request to merge again that its next batch answers
let requests: { pending: MergeRequest | null } | null = null
// Once it holds an entry, the latest request to merge again not yet answered, and whether its answer is due. A request
// that comes while another is still waiting takes its place, so that requests made faster than a merge takes, as the
// models playing make them, are answered by the latest alone
let waiting: MergeRequest | null = null
let due = false

const post = (reply: EntryReply, transfer: ArrayBuffer[] = []) => self.postMessage(reply, { transfer })

self.onmessage = (event: MessageEvent<EntryRequest>) => {
  const request = event.data
  if (request.kind === 'load') void load(request.id, request.choice)
  else if (request.kind === 'hold') {
    places = request.places
    apart = request.apart
    if (request.burial) void bury()
  } else {
    const asked: MergeRequest = { serial: request.serial, choice: request.choice, layers: request.layers }
    if (places) answerLatest(asked)
    else if (requests) requests.pending = asked
  }
}

// Answers the latest request to merge again, once the messages already come have been read
function answerLatest(request: MergeRequest) {
  waiting = request
  if (due) return
  due = true
  setTimeout(() => {
    due = false
    const latest = waiting
    waiting = null
    if (latest) answer(latest)
  }, 0)
}

function answer({ serial, choice, layers }: MergeRequest) {
  if (!places) return
  const merged = mergeLevels(places, choice, layers)
  post({ kind: 'merged', serial, merged }, buffersOf(merged))
}

async function load(id: string, choice: Extract<EntryRequest, { kind: 'load' }>['choice']) {
  const asked: { pending: MergeRequest | null } = { pending: null }
  requests = asked
  try {
    const options = {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
      onProgress: (progress: LoadProgress) => post({ kind: 'progress', progress }),
      onBatch: (batch: EntryBatch) => post({ kind: 'batch', batch }, buffersOf(batch)),
      requests: asked,
    }
    const result = cells.has(id) ? await loadCell(id, choice, options) : await loadEntry(id, choice, options)
    places = placesOf(result.structure)
    apart = result.structure.assemblies.only !== undefined
  } catch (error) {
    const message = error instanceof LoadError ? error.message : `Couldn't load ${id}: ${String(error)}`
    post({ kind: 'failed', message })
    return
  } finally {
    requests = null
  }
  // A request that came once the last batch had gone is answered as any later one is
  const pending: MergeRequest | null = asked.pending
  if (pending) answerLatest(pending)
  await bury()
}

// The columns of a structure that place its atoms, kept without the rest
function placesOf({ models, elements, atoms, residues, runs, chains }: Structure): AtomPlaces {
  const { count, positions, element, flags, residue } = atoms
  return { models, elements, atoms: { count, positions, element, flags, residue }, residues, runs, chains }
}

async function bury() {
  if (!places) return
  const start = performance.now()
  const steps = burialSteps(places, apart)
  for (let step = steps.next(); ; step = steps.next()) {
    if (step.done) {
      post({ kind: 'burial', burial: step.value, milliseconds: performance.now() - start }, buffersOf(step.value))
      return
    }
    // Lets a request to merge again be answered
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}
