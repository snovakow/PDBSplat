// A reader of BinaryCIF, the PDB's binary form of mmCIF: MessagePack holding data blocks of categories, each column's
// values written as bytes through a chain of encodings, each of which the reader undoes in turn from the last, with a
// mask that marks the values the text form writes as . or ?. Columns are decoded only as they're asked for, as a file
// holds many that a reader of it never needs

// A MessagePack value as BinaryCIF writes them: maps keyed by text, arrays, text, raw bytes, numbers, booleans and nil
export type Packed = null | boolean | number | string | Uint8Array | Packed[] | Map<string, Packed>

// The bytes are taken for text in UTF-8, as MessagePack writes it
const text = new TextDecoder()

// Reads one MessagePack value from the start of the bytes. Numbers of 64 bits are read where a double holds them
// exactly; an extension type, which BinaryCIF never writes, is refused, and so are bytes that end before the value does
export function unpack(bytes: Uint8Array): Packed {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 0
  // The place after a count of bytes from the present one, which must lie within them
  const take = (count: number) => {
    if (at + count > bytes.length) throw new Error('The file ends before its last value does')
    const from = at
    at += count
    return from
  }
  const textAt = (length: number) => {
    const from = take(length)
    return text.decode(bytes.subarray(from, from + length))
  }
  const bytesAt = (length: number) => {
    const from = take(length)
    return bytes.subarray(from, from + length)
  }
  const whole = (value: bigint) => {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new Error(`The file holds an integer of 64 bits, ${value}, past what a number holds exactly`)
    }
    return Number(value)
  }
  const read = (): Packed => {
    const type = view.getUint8(take(1))
    if (type <= 0x7f) return type
    if (type >= 0xe0) return type - 0x100
    if (type <= 0x8f) return mapOf(type & 0x0f)
    if (type <= 0x9f) return arrayOf(type & 0x0f)
    if (type <= 0xbf) return textAt(type & 0x1f)
    switch (type) {
      case 0xc0:
        return null
      case 0xc2:
        return false
      case 0xc3:
        return true
      case 0xc4:
        return bytesAt(view.getUint8(take(1)))
      case 0xc5:
        return bytesAt(view.getUint16(take(2)))
      case 0xc6:
        return bytesAt(view.getUint32(take(4)))
      case 0xca:
        return view.getFloat32(take(4))
      case 0xcb:
        return view.getFloat64(take(8))
      case 0xcc:
        return view.getUint8(take(1))
      case 0xcd:
        return view.getUint16(take(2))
      case 0xce:
        return view.getUint32(take(4))
      case 0xcf:
        return whole(view.getBigUint64(take(8)))
      case 0xd0:
        return view.getInt8(take(1))
      case 0xd1:
        return view.getInt16(take(2))
      case 0xd2:
        return view.getInt32(take(4))
      case 0xd3:
        return whole(view.getBigInt64(take(8)))
      case 0xd9:
        return textAt(view.getUint8(take(1)))
      case 0xda:
        return textAt(view.getUint16(take(2)))
      case 0xdb:
        return textAt(view.getUint32(take(4)))
      case 0xdc:
        return arrayOf(view.getUint16(take(2)))
      case 0xdd:
        return arrayOf(view.getUint32(take(4)))
      case 0xde:
        return mapOf(view.getUint16(take(2)))
      case 0xdf:
        return mapOf(view.getUint32(take(4)))
    }
    if ((type >= 0xc7 && type <= 0xc9) || (type >= 0xd4 && type <= 0xd8)) {
      throw new Error('The file holds a MessagePack extension type, which BinaryCIF never writes')
    }
    throw new Error(`The file holds the byte 0x${type.toString(16)}, which starts no MessagePack value`)
  }
  const arrayOf = (count: number) => {
    const values: Packed[] = []
    for (let k = 0; k < count; k++) values.push(read())
    return values
  }
  const mapOf = (count: number) => {
    const map = new Map<string, Packed>()
    for (let k = 0; k < count; k++) {
      const key = read()
      if (typeof key !== 'string') throw new Error("A MessagePack map's key isn't text")
      map.set(key, read())
    }
    return map
  }
  return read()
}

// The values of a column of numbers, typed by the code BinaryCIF gives each type
export type NumberArray = Int8Array | Int16Array | Int32Array | Uint8Array | Uint16Array | Uint32Array | Float32Array | Float64Array

// The typed arrays by their codes: 1 to 3 signed and 4 to 6 unsigned integers of one, two and four bytes, 32 and 33
// floats of four and eight
function arrayOfType(type: number, length: number): NumberArray {
  switch (type) {
    case 1:
      return new Int8Array(length)
    case 2:
      return new Int16Array(length)
    case 3:
      return new Int32Array(length)
    case 4:
      return new Uint8Array(length)
    case 5:
      return new Uint16Array(length)
    case 6:
      return new Uint32Array(length)
    case 32:
      return new Float32Array(length)
    case 33:
      return new Float64Array(length)
  }
  throw new Error(`A column names the type ${type}, which BinaryCIF has none of`)
}

// Whether this machine keeps numbers least significant byte first, as BinaryCIF writes them
const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1

// One step of a column's chain of encodings, as its writer wrote it: what it took, and how it's undone
export type Encoding =
  | { kind: 'ByteArray'; type: number }
  | { kind: 'FixedPoint'; factor: number; srcType: number }
  | { kind: 'IntervalQuantization'; min: number; max: number; numSteps: number; srcType: number }
  | { kind: 'RunLength'; srcType: number | undefined; srcSize: number }
  | { kind: 'Delta'; origin: number; srcType: number | undefined }
  | { kind: 'IntegerPacking'; byteCount: number; isUnsigned: boolean; srcSize: number }
  | {
      kind: 'StringArray'
      dataEncoding: Encoding[]
      stringData: string
      offsetEncoding: Encoding[]
      offsets: Uint8Array
    }

// A column's values as written: the bytes, and the chain of encodings that wrote them, the first applied first
export interface EncodedData {
  encoding: Encoding[]
  data: Uint8Array
}

// What a step of decoding hands the next: the bytes at first, then numbers, or at the end text
type Stage = Uint8Array | NumberArray | string[]

// The bytes taken as numbers of a type, least significant byte first, copied into an array of their own
function byteArray(bytes: Uint8Array, type: number): NumberArray {
  const size = arrayOfType(type, 0).BYTES_PER_ELEMENT
  if (bytes.length % size !== 0) throw new Error(`A column's ${bytes.length} bytes aren't a whole number of values of ${size}`)
  const values = arrayOfType(type, bytes.length / size)
  if (littleEndian) {
    new Uint8Array(values.buffer).set(bytes)
    return values
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let k = 0; k < values.length; k++) {
    const at = k * size
    values[k] =
      type === 1
        ? view.getInt8(at)
        : type === 2
          ? view.getInt16(at, true)
          : type === 3
            ? view.getInt32(at, true)
            : type === 4
              ? view.getUint8(at)
              : type === 5
                ? view.getUint16(at, true)
                : type === 6
                  ? view.getUint32(at, true)
                  : type === 32
                    ? view.getFloat32(at, true)
                    : view.getFloat64(at, true)
  }
  return values
}

// The numbers a step takes, which every step but the first undone takes: the bytes a ByteArray of single bytes leaves
// are numbers too. They're taken as 32-bit integers, copied where they're of another type, so that each loop over them
// reads one type of array, which keeps it quick
function integersIn(stage: Stage, kind: string): Int32Array {
  if (Array.isArray(stage)) throw new Error(`A column's ${kind} step was given text`)
  if (stage instanceof Int32Array) return stage
  const integers = new Int32Array(stage.length)
  integers.set(stage)
  return integers
}

// Values worked out as 32-bit integers or doubles, as the array of the type a step names
function asType<T extends NumberArray>(values: Int32Array | Float64Array, output: T): T {
  output.set(values)
  return output
}

// Integers packed into bytes or pairs of bytes: each value past what one holds is written as the limit, repeated, and
// what's left, so that the values are the sums of each run of limits and the number after it
function unpackIntegers(packed: Int32Array, { byteCount, isUnsigned, srcSize }: Extract<Encoding, { kind: 'IntegerPacking' }>) {
  if (byteCount !== 1 && byteCount !== 2) return packed
  if (packed.length === srcSize) return packed
  const output = new Int32Array(srcSize)
  const upper = isUnsigned ? (byteCount === 1 ? 0xff : 0xffff) : byteCount === 1 ? 0x7f : 0x7fff
  // A value carries on into the next while it sits at either end of the range, which unsigned has only one of
  const lower = isUnsigned ? upper : -upper - 1
  let from = 0
  let to = 0
  while (from < packed.length && to < srcSize) {
    let value = 0
    let part = packed[from]
    while (part === upper || part === lower) {
      value += part
      from++
      if (from >= packed.length) throw new Error("A column's packed integers end in the middle of a value")
      part = packed[from]
    }
    output[to++] = value + part
    from++
  }
  if (to !== srcSize) throw new Error(`A column's packed integers make ${to} values, where it says ${srcSize}`)
  return output
}

// Undoes one step of a column's encodings
function undo(stage: Stage, encoding: Encoding): Stage {
  switch (encoding.kind) {
    case 'ByteArray': {
      if (!(stage instanceof Uint8Array)) throw new Error("A column's ByteArray step was given what isn't bytes")
      return byteArray(stage, encoding.type)
    }
    case 'FixedPoint': {
      const input = integersIn(stage, encoding.kind)
      const output = new Float64Array(input.length)
      const { factor } = encoding
      for (let k = 0; k < input.length; k++) output[k] = input[k] / factor
      return encoding.srcType === 32 ? asType(output, new Float32Array(output.length)) : output
    }
    case 'IntervalQuantization': {
      const input = integersIn(stage, encoding.kind)
      const output = new Float64Array(input.length)
      const { min } = encoding
      const step = (encoding.max - min) / (encoding.numSteps - 1)
      for (let k = 0; k < input.length; k++) output[k] = min + step * input[k]
      return encoding.srcType === 32 ? asType(output, new Float32Array(output.length)) : output
    }
    case 'RunLength': {
      const input = integersIn(stage, encoding.kind)
      const output = new Int32Array(encoding.srcSize)
      let to = 0
      for (let k = 0; k + 1 < input.length; k += 2) {
        const count = input[k + 1]
        if (count < 0 || to + count > output.length) throw new Error(`A column's runs hold more than its ${output.length} values`)
        output.fill(input[k], to, to + count)
        to += count
      }
      if (to !== output.length) throw new Error(`A column's runs hold ${to} values, where it says ${output.length}`)
      return encoding.srcType === undefined || encoding.srcType === 3 ? output : asType(output, arrayOfType(encoding.srcType, output.length))
    }
    case 'Delta': {
      const input = integersIn(stage, encoding.kind)
      const output = new Int32Array(input.length)
      let value = encoding.origin
      for (let k = 0; k < input.length; k++) {
        value += input[k]
        output[k] = value
      }
      return encoding.srcType === undefined || encoding.srcType === 3 ? output : asType(output, arrayOfType(encoding.srcType, output.length))
    }
    case 'IntegerPacking':
      return unpackIntegers(integersIn(stage, encoding.kind), encoding)
    // The one kind left, a StringArray
    default: {
      if (!(stage instanceof Uint8Array)) throw new Error("A column's StringArray step was given what isn't bytes")
      const offsets = integersIn(decode({ encoding: encoding.offsetEncoding, data: encoding.offsets }), 'offset')
      const indices = integersIn(decode({ encoding: encoding.dataEncoding, data: stage }), 'index')
      // Each string cut from the column's text once, where it's first used
      const strings = new Array<string>(Math.max(offsets.length - 1, 0)).fill('')
      const cut = new Uint8Array(strings.length)
      const output = new Array<string>(indices.length)
      for (let k = 0; k < indices.length; k++) {
        const index = indices[k]
        if (index < 0) {
          output[k] = ''
          continue
        }
        if (index >= strings.length) throw new Error(`A column names its string ${index}, of ${strings.length}`)
        if (cut[index] === 0) {
          strings[index] = encoding.stringData.substring(offsets[index], offsets[index + 1])
          cut[index] = 1
        }
        output[k] = strings[index]
      }
      return output
    }
  }
}

// A column's values, its encodings undone from the last to the first: numbers, or text for a column of strings
export function decode({ encoding, data }: EncodedData): NumberArray | string[] {
  // The step undone first reads the bytes themselves, which only a ByteArray or a StringArray does
  const first = encoding.at(-1)?.kind
  if (first !== 'ByteArray' && first !== 'StringArray') throw new Error("A column's encodings don't start from its bytes")
  let stage: Stage = data
  for (let k = encoding.length - 1; k >= 0; k--) stage = undo(stage, encoding[k])
  return stage
}

// The fields of a value read as BinaryCIF's: each checked for its kind as it's taken
function fieldOf(map: Packed, key: string, what: string): Packed {
  if (!(map instanceof Map)) throw new Error(`The file's ${what} isn't a map`)
  const value = map.get(key)
  if (value === undefined) throw new Error(`The file's ${what} has no ${key}`)
  return value
}

function numberOf(map: Packed, key: string, what: string) {
  const value = fieldOf(map, key, what)
  if (typeof value !== 'number') throw new Error(`The file's ${what}'s ${key} isn't a number`)
  return value
}

// A number a step may leave out, as a ByteArray's writer leaves out the type it read from
function optionalNumber(map: Packed, key: string) {
  const value = map instanceof Map ? map.get(key) : undefined
  return typeof value === 'number' ? value : undefined
}

function textOf(map: Packed, key: string, what: string) {
  const value = fieldOf(map, key, what)
  if (typeof value !== 'string') throw new Error(`The file's ${what}'s ${key} isn't text`)
  return value
}

function listOf(map: Packed, key: string, what: string) {
  const value = fieldOf(map, key, what)
  if (!Array.isArray(value)) throw new Error(`The file's ${what}'s ${key} isn't a list`)
  return value
}

function bytesOf(map: Packed, key: string, what: string) {
  const value = fieldOf(map, key, what)
  if (!(value instanceof Uint8Array)) throw new Error(`The file's ${what}'s ${key} isn't bytes`)
  return value
}

// A chain of encodings as the file writes it
function encodingsOf(list: Packed[]): Encoding[] {
  return list.map((step): Encoding => {
    const kind = textOf(step, 'kind', 'encoding')
    switch (kind) {
      case 'ByteArray':
        return { kind, type: numberOf(step, 'type', kind) }
      case 'FixedPoint':
        return { kind, factor: numberOf(step, 'factor', kind), srcType: numberOf(step, 'srcType', kind) }
      case 'IntervalQuantization':
        return {
          kind,
          min: numberOf(step, 'min', kind),
          max: numberOf(step, 'max', kind),
          numSteps: numberOf(step, 'numSteps', kind),
          srcType: numberOf(step, 'srcType', kind),
        }
      case 'RunLength':
        return { kind, srcType: optionalNumber(step, 'srcType'), srcSize: numberOf(step, 'srcSize', kind) }
      case 'Delta':
        return { kind, origin: optionalNumber(step, 'origin') ?? 0, srcType: optionalNumber(step, 'srcType') }
      case 'IntegerPacking': {
        const unsigned = fieldOf(step, 'isUnsigned', kind)
        return { kind, byteCount: numberOf(step, 'byteCount', kind), isUnsigned: unsigned === true, srcSize: numberOf(step, 'srcSize', kind) }
      }
      case 'StringArray':
        return {
          kind,
          dataEncoding: encodingsOf(listOf(step, 'dataEncoding', kind)),
          stringData: textOf(step, 'stringData', kind),
          offsetEncoding: encodingsOf(listOf(step, 'offsetEncoding', kind)),
          offsets: bytesOf(step, 'offsets', kind),
        }
    }
    throw new Error(`The file encodes a column by ${kind}, which BinaryCIF has no such encoding as`)
  })
}

function encodedOf(value: Packed, what: string): EncodedData {
  return { encoding: encodingsOf(listOf(value, 'encoding', what)), data: bytesOf(value, 'data', what) }
}

// The value a mask gives a value the text form writes: 0 for one written, 1 for . and 2 for ?
export const presentValue = 0

// A column of a category: its values and its mask, each decoded once, when it's first asked for
export class CifColumn {
  readonly name: string
  private readonly data: EncodedData
  private readonly maskData: EncodedData | null
  private decoded: NumberArray | string[] | null = null
  private decodedMask: NumberArray | null = null

  constructor(name: string, data: EncodedData, mask: EncodedData | null) {
    this.name = name
    this.data = data
    this.maskData = mask
  }

  values(): NumberArray | string[] {
    this.decoded ??= decode(this.data)
    return this.decoded
  }

  // Each value's mark, or null where every value is written
  mask(): NumberArray | null {
    if (!this.maskData) return null
    if (!this.decodedMask) {
      const mask = decode(this.maskData)
      if (Array.isArray(mask)) throw new Error(`The mask of ${this.name} is text`)
      this.decodedMask = mask
    }
    return this.decodedMask
  }
}

// A category's columns by name, with its row count
export class CifCategory {
  readonly name: string
  readonly rowCount: number
  private readonly columns: Map<string, CifColumn>

  constructor(name: string, rowCount: number, columns: CifColumn[]) {
    this.name = name
    this.rowCount = rowCount
    this.columns = new Map(columns.map((column) => [column.name, column]))
  }

  has(name: string) {
    return this.columns.has(name)
  }

  // A column's values as numbers, NaN for each the mask marks and each piece of text that isn't one, or null where the
  // category has no such column
  numbers(name: string): ArrayLike<number> | null {
    const column = this.columns.get(name)
    if (!column) return null
    const values = this.checked(column.values(), name)
    const mask = column.mask()
    if (!Array.isArray(values) && !mask) return values
    const numbers = new Float64Array(this.rowCount)
    for (let row = 0; row < this.rowCount; row++) {
      if (mask && mask[row] !== presentValue) {
        numbers[row] = NaN
        continue
      }
      const value = values[row]
      numbers[row] = typeof value === 'number' ? value : value.trim() === '' ? NaN : Number(value)
    }
    return numbers
  }

  // A column's values as text, empty for each the mask marks, as the text form's . and ? read, or null where the
  // category has no such column
  texts(name: string): string[] | null {
    const column = this.columns.get(name)
    if (!column) return null
    const values = this.checked(column.values(), name)
    const mask = column.mask()
    const texts = new Array<string>(this.rowCount)
    for (let row = 0; row < this.rowCount; row++) texts[row] = mask && mask[row] !== presentValue ? '' : String(values[row])
    return texts
  }

  // A column's values, which must be as many as the category's rows
  private checked<T extends ArrayLike<unknown>>(values: T, name: string): T {
    if (values.length !== this.rowCount) {
      throw new Error(`${this.name}.${name} holds ${values.length} values for ${this.rowCount} rows`)
    }
    return values
  }
}

// A data block: its header and its categories, by name, each as the file names it, starting with an underscore
export interface CifBlock {
  header: string
  categories: Map<string, CifCategory>
}

export interface BinaryCif {
  encoder: string
  version: string
  blocks: CifBlock[]
}

// Reads a BinaryCIF file's blocks and categories, leaving every column encoded until it's asked for
export function readBinaryCif(bytes: Uint8Array): BinaryCif {
  const file = unpack(bytes)
  const blocks = listOf(file, 'dataBlocks', 'top level').map((block): CifBlock => {
    const categories = listOf(block, 'categories', 'data block').map((category) => {
      const name = textOf(category, 'name', 'category')
      const columns = listOf(category, 'columns', name).map((column) => {
        const columnName = textOf(column, 'name', `${name} column`)
        const what = `${name}.${columnName}`
        const mask = fieldOf(column, 'mask', what)
        return new CifColumn(columnName, encodedOf(fieldOf(column, 'data', what), what), mask === null ? null : encodedOf(mask, `${what} mask`))
      })
      return new CifCategory(name, numberOf(category, 'rowCount', name), columns)
    })
    return { header: textOf(block, 'header', 'data block'), categories: new Map(categories.map((category) => [category.name, category])) }
  })
  return { encoder: textOf(file, 'encoder', 'top level'), version: textOf(file, 'version', 'top level'), blocks }
}
