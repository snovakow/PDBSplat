// A uniform grid over points in space, which finds every point within a fixed radius of a place

export interface NeighbourGrid {
  // Calls visit with the index and squared distance of each point within the radius of (x, y, z), itself included
  forEachWithin(x: number, y: number, z: number, visit: (index: number, distanceSquared: number) => void): void
}

// The most cells a grid holds, so that a sparse entry spread across a large box can't take a huge array. Beyond it the
// cells widen, which keeps the search to the 27 cells around a point and only adds points to test: twice as wide, eight
// times as many. The bacteriophage 36ZA's 1,300 × 1,300 × 3,600 Å takes 6.4 million cells of burial's 10 Å, a 26 MB
// array; at twice the width its burial took 19 minutes in the loader's worker on a 2014 Mac mini while the page drew,
// and at 10 Å under 4
const maxCells = 1 << 23

// A grid over points given as x, y, z triples, each known by its index among them: those whose indices are listed, or
// every one where no list is given. Cells are at least as wide as the radius, so every point within it of a place lies
// in the 27 cells around that place's
export function neighbourGrid(positions: ArrayLike<number>, radius: number, members?: ArrayLike<number>): NeighbourGrid {
  const count = members ? members.length : Math.floor(positions.length / 3)
  const indexOf = (member: number) => (members ? members[member] : member)
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let member = 0; member < count; member++) {
    const at = indexOf(member) * 3
    minX = Math.min(minX, positions[at])
    minY = Math.min(minY, positions[at + 1])
    minZ = Math.min(minZ, positions[at + 2])
    maxX = Math.max(maxX, positions[at])
    maxY = Math.max(maxY, positions[at + 1])
    maxZ = Math.max(maxZ, positions[at + 2])
  }
  if (count === 0) return { forEachWithin: () => undefined }

  const spanX = maxX - minX
  const spanY = maxY - minY
  const spanZ = maxZ - minZ
  let size = Math.max(radius, Number.EPSILON)
  const cellsFor = (s: number) => (Math.floor(spanX / s) + 1) * (Math.floor(spanY / s) + 1) * (Math.floor(spanZ / s) + 1)
  while (cellsFor(size) > maxCells) size *= 2
  const nx = Math.floor(spanX / size) + 1
  const ny = Math.floor(spanY / size) + 1
  const nz = Math.floor(spanZ / size) + 1
  const cellOf = (x: number, y: number, z: number) =>
    (Math.floor((z - minZ) / size) * ny + Math.floor((y - minY) / size)) * nx + Math.floor((x - minX) / size)

  // Each cell's points' indices, stored contiguously: cell c's run starts at starts[c] and ends at starts[c + 1]
  const starts = new Int32Array(nx * ny * nz + 1)
  const cells = new Int32Array(count)
  for (let member = 0; member < count; member++) {
    const at = indexOf(member) * 3
    cells[member] = cellOf(positions[at], positions[at + 1], positions[at + 2])
    starts[cells[member] + 1]++
  }
  for (let c = 1; c < starts.length; c++) starts[c] += starts[c - 1]
  const filled = starts.slice(0, -1)
  const indices = new Int32Array(count)
  for (let member = 0; member < count; member++) indices[filled[cells[member]]++] = indexOf(member)

  const radiusSquared = radius * radius
  return {
    // Only the cells the box around the radius meets are looked in, which are fewer than the 27 around the place's own
    // where the cells are wider than the radius, and the points within it come in the same order
    forEachWithin(x, y, z, visit) {
      const lowX = Math.max(Math.floor((x - radius - minX) / size), 0)
      const highX = Math.min(Math.floor((x + radius - minX) / size), nx - 1)
      if (lowX > highX) return
      const highY = Math.min(Math.floor((y + radius - minY) / size), ny - 1)
      const highZ = Math.min(Math.floor((z + radius - minZ) / size), nz - 1)
      for (let k = Math.max(Math.floor((z - radius - minZ) / size), 0); k <= highZ; k++) {
        for (let j = Math.max(Math.floor((y - radius - minY) / size), 0); j <= highY; j++) {
          const row = (k * ny + j) * nx
          const first = starts[row + lowX]
          const last = starts[row + highX + 1]
          for (let m = first; m < last; m++) {
            const index = indices[m]
            const at = index * 3
            const dx = positions[at] - x
            const dy = positions[at + 1] - y
            const dz = positions[at + 2] - z
            const distanceSquared = dx * dx + dy * dy + dz * dz
            if (distanceSquared <= radiusSquared) visit(index, distanceSquared)
          }
        }
      }
    },
  }
}

// A grid over spheres, each known by its index, which finds every sphere that meets a given one
export interface SphereGrid {
  // Calls visit once with the index of each sphere that meets the one of the given reach about (x, y, z), and the
  // squared distance between their middles
  forEachMeeting(x: number, y: number, z: number, reach: number, visit: (index: number, distanceSquared: number) => void): void
}

// A grid over the spheres whose indices are listed, given by their middles as x, y, z triples and their reaches. Each
// sphere is listed in every cell its box meets, so that cells as wide as a typical sphere's box serve all of them: a
// grid of points would have to look as far as the largest sphere reaches around every one, which in a cell, whose
// largest molecules reach sixteen times as far as most, is most of them
export function sphereGrid(middles: ArrayLike<number>, reaches: ArrayLike<number>, members: ArrayLike<number>): SphereGrid {
  const steps = sphereGridSteps(middles, reaches, members)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

// How many spheres the grid lists between the points its making may stop at
const spheresAStep = 4096

// The sphere grid made a step at a time, so that a search that makes one can go on between frames
export function* sphereGridSteps(
  middles: ArrayLike<number>,
  reaches: ArrayLike<number>,
  members: ArrayLike<number>,
): Generator<void, SphereGrid> {
  const count = members.length
  if (count === 0) return { forEachMeeting: () => undefined }
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let highest = 0
  const sorted = new Float64Array(count)
  for (let member = 0; member < count; member++) {
    const index = members[member]
    const at = index * 3
    const reach = reaches[index]
    minX = Math.min(minX, middles[at] - reach)
    minY = Math.min(minY, middles[at + 1] - reach)
    minZ = Math.min(minZ, middles[at + 2] - reach)
    maxX = Math.max(maxX, middles[at] + reach)
    maxY = Math.max(maxY, middles[at + 1] + reach)
    maxZ = Math.max(maxZ, middles[at + 2] + reach)
    highest = Math.max(highest, index)
    sorted[member] = reach
  }
  sorted.sort()
  const spanX = maxX - minX
  const spanY = maxY - minY
  const spanZ = maxZ - minZ
  // As wide as the middling sphere's box, or wider where that would take too many cells
  let size = Math.max(2 * sorted[count >> 1], Number.EPSILON)
  const cellsFor = (s: number) => (Math.floor(spanX / s) + 1) * (Math.floor(spanY / s) + 1) * (Math.floor(spanZ / s) + 1)
  while (cellsFor(size) > maxCells) size *= 2
  const nx = Math.floor(spanX / size) + 1
  const ny = Math.floor(spanY / size) + 1
  const nz = Math.floor(spanZ / size) + 1
  const cellX = (x: number) => Math.min(Math.max(Math.floor((x - minX) / size), 0), nx - 1)
  const cellY = (y: number) => Math.min(Math.max(Math.floor((y - minY) / size), 0), ny - 1)
  const cellZ = (z: number) => Math.min(Math.max(Math.floor((z - minZ) / size), 0), nz - 1)
  // Calls visit with each cell the box of a sphere meets
  const eachCell = (x: number, y: number, z: number, reach: number, visit: (cell: number) => void) => {
    const highX = cellX(x + reach)
    const highY = cellY(y + reach)
    const highZ = cellZ(z + reach)
    for (let k = cellZ(z - reach); k <= highZ; k++) {
      for (let j = cellY(y - reach); j <= highY; j++) {
        for (let i = cellX(x - reach); i <= highX; i++) visit((k * ny + j) * nx + i)
      }
    }
  }

  // Each cell's spheres' indices, stored contiguously as the points' are
  const starts = new Int32Array(nx * ny * nz + 1)
  for (let member = 0; member < count; member++) {
    const at = members[member] * 3
    eachCell(middles[at], middles[at + 1], middles[at + 2], reaches[members[member]], (cell) => starts[cell + 1]++)
    if (member % spheresAStep === 0) yield
  }
  for (let c = 1; c < starts.length; c++) starts[c] += starts[c - 1]
  const filled = starts.slice(0, -1)
  const indices = new Int32Array(starts[starts.length - 1])
  for (let member = 0; member < count; member++) {
    const index = members[member]
    const at = index * 3
    eachCell(middles[at], middles[at + 1], middles[at + 2], reaches[index], (cell) => {
      indices[filled[cell]++] = index
    })
    if (member % spheresAStep === 0) yield
  }

  // The search each sphere was last met in, so that one listed in several cells is visited once
  const met = new Uint32Array(highest + 1)
  let search = 0
  return {
    forEachMeeting(x, y, z, reach, visit) {
      search++
      eachCell(x, y, z, reach, (cell) => {
        for (let m = starts[cell]; m < starts[cell + 1]; m++) {
          const index = indices[m]
          if (met[index] === search) continue
          met[index] = search
          const at = index * 3
          const dx = middles[at] - x
          const dy = middles[at + 1] - y
          const dz = middles[at + 2] - z
          const distanceSquared = dx * dx + dy * dy + dz * dz
          const within = reach + reaches[index]
          if (distanceSquared <= within * within) visit(index, distanceSquared)
        }
      })
    },
  }
}
