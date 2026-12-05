// A whole cell loaded as the page asks for it: its two files fetched at once, their bytes counted as they come for the
// progress, then read whole, as BinaryCIF's columns are each written in one piece, its atoms built and merged as they're
// added, and the cell handed on as one batch, with the bounds of every copy its assembly places, which it's framed by
import { readBinaryCif } from './bcif.ts'
import { measureBounds, type StructureBounds } from './bounds.ts'
import { buildCell, cells } from './cell.ts'
import { LoadError, type EntryBatch, type LoadOptions, type LoadProgress, type LoadReport, type LoadResult } from './entryLoad.ts'
import { StreamMerge, type LoadChoice } from './merge.ts'
import { placedBounds, placementsFor } from './placements.ts'
import { defaultAtoms, type Structure } from './structure.ts'

// How often the progress is told, in milliseconds
const progressEvery = 100

// The bounds a cell is framed by: those of the copies its assembly places, of the atoms at their defaults
export function cellBounds(structure: Structure, placements = placementsFor(structure, '')): StructureBounds {
  const rows = defaultAtoms(structure)
  return placements.plain ? measureBounds(structure, rows) : placedBounds(structure, rows, placements)
}

// Loads a cell by its ID, one of the cells offered, merging its levels under a choice as its atoms are added
export async function loadCell(id: string, choice: LoadChoice, options: LoadOptions): Promise<LoadResult> {
  const source = cells.get(id)
  if (!source) throw new LoadError(`There's no cell ${id}`)
  const now = options.now ?? (() => performance.now())
  const start = now()
  const urls = [source.molecules, source.lipids]
  const responses = await Promise.all(
    urls.map(async (url) => {
      try {
        return await options.fetch(url)
      } catch (error) {
        throw new LoadError(`Couldn't reach GitHub to fetch the cell ${id}: check the network connection`, { cause: error })
      }
    }),
  )
  const lengths = responses.map((response) => Number(response.headers.get('content-length')))
  const total = lengths.every((length) => length > 0) ? lengths.reduce((sum, length) => sum + length, 0) : null
  let received = 0
  let told = -Infinity
  const progressNow = (atoms: number): LoadProgress => ({ received, total, atoms })
  // Each file's bytes, read as they come, counted across both for the progress
  const files = await Promise.all(
    responses.map(async (response, k) => {
      if (!response.ok || !response.body) throw new LoadError(`GitHub couldn't send the cell ${id} (HTTP ${response.status})`)
      const chunks: Uint8Array[] = []
      const reader = response.body.getReader()
      for (;;) {
        let chunk: Awaited<ReturnType<typeof reader.read>>
        try {
          chunk = await reader.read()
        } catch (error) {
          throw new LoadError(`The download of the cell ${id} broke off: check the network connection`, { cause: error })
        }
        if (chunk.done) break
        chunks.push(chunk.value)
        received += chunk.value.length
        if (now() - told >= progressEvery) {
          told = now()
          options.onProgress?.(progressNow(0))
        }
      }
      const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
      let at = 0
      for (const chunk of chunks) {
        bytes.set(chunk, at)
        at += chunk.length
      }
      if (lengths[k] > 0 && bytes.length !== lengths[k]) {
        throw new LoadError(`The download of the cell ${id} broke off: check the network connection`)
      }
      return bytes
    }),
  )
  const downloaded = now()
  options.onProgress?.(progressNow(0))

  // Read whole, the molecules first, and merged as the atoms are added
  const merge = new StreamMerge(choice)
  let structure: Structure
  let batch: EntryBatch['structure']
  try {
    const builder = buildCell(readBinaryCif(files[0]), readBinaryCif(files[1]), merge)
    batch = builder.takeBatch(source.title, true)
    structure = builder.finish(source.title)
  } catch (error) {
    throw new LoadError(`Couldn't read the cell ${id}'s files: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    })
  }
  // The copies its assembly places, which it's framed by and which the batch hands on, so that the page doesn't work them
  // out again. The message takes their buffers, and nothing here reads them after
  const placements = placementsFor(structure, '')
  const bounds = cellBounds(structure, placements)
  const bytes = files.reduce((sum, file) => sum + file.length, 0)
  const report: LoadReport = {
    gzipped: false,
    compressed: bytes,
    inflated: bytes,
    sizing: 'counted',
    trailer: '',
    downloadMilliseconds: downloaded - start,
    readMilliseconds: now() - downloaded,
    milliseconds: now() - start,
  }
  const progress = progressNow(structure.atoms.count)
  options.onProgress?.(progress)
  // A request to merge again in one layer is answered by the batch, merged afresh under its choice
  const requests = options.requests ?? { pending: null }
  let answers: number | null = null
  if (requests.pending && !requests.pending.layers) {
    merge.rechoose(requests.pending.choice, structure)
    answers = requests.pending.serial
    requests.pending = null
  }
  options.onBatch?.({
    structure: batch,
    merged: merge.take(),
    bounds,
    expected: structure.atoms.count,
    progress,
    answers,
    report,
    placements: placements.plain ? null : placements,
  })
  return { structure, merged: merge.finish(), bounds, report }
}
