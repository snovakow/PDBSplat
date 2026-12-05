import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decode, readBinaryCif, unpack, type Encoding } from '../src/pdb/bcif.ts'

// The BinaryCIF reader on bytes written by hand: MessagePack's types, each encoding undone, the chains of them the
// files use, a column's mask, and files that hold what BinaryCIF never writes or end too soon

// A value as the writer below writes it: a plain object is a MessagePack map
type Value = null | boolean | number | string | Uint8Array | Value[] | { [key: string]: Value }

// A number's bytes, most significant first, as MessagePack writes its headers and numbers
function bigEndian(size: 1 | 2 | 4, value: number) {
  const view = new DataView(new ArrayBuffer(size))
  if (size === 1) view.setUint8(0, value)
  else if (size === 2) view.setUint16(0, value)
  else view.setUint32(0, value)
  return [...new Uint8Array(view.buffer)]
}

// Writes a value as MessagePack: integers in 32 bits where a fixint doesn't hold them, other numbers as doubles
function pack(value: Value): number[] {
  if (value === null) return [0xc0]
  if (typeof value === 'boolean') return [value ? 0xc3 : 0xc2]
  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= -32 && value < 128) return [value & 0xff]
    if (Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff) {
      const view = new DataView(new ArrayBuffer(4))
      view.setInt32(0, value)
      return [0xd2, ...new Uint8Array(view.buffer)]
    }
    const view = new DataView(new ArrayBuffer(8))
    view.setFloat64(0, value)
    return [0xcb, ...new Uint8Array(view.buffer)]
  }
  if (typeof value === 'string') {
    const bytes = [...new TextEncoder().encode(value)]
    if (bytes.length < 32) return [0xa0 | bytes.length, ...bytes]
    if (bytes.length < 0x100) return [0xd9, bytes.length, ...bytes]
    return [0xda, ...bigEndian(2, bytes.length), ...bytes]
  }
  if (value instanceof Uint8Array) {
    if (value.length < 0x100) return [0xc4, value.length, ...value]
    return [0xc5, ...bigEndian(2, value.length), ...value]
  }
  if (Array.isArray(value)) {
    const items = value.flatMap(pack)
    return value.length < 16 ? [0x90 | value.length, ...items] : [0xdc, ...bigEndian(2, value.length), ...items]
  }
  const entries = Object.entries(value)
  const items = entries.flatMap(([key, item]) => [...pack(key), ...pack(item)])
  return entries.length < 16 ? [0x80 | entries.length, ...items] : [0xde, ...bigEndian(2, entries.length), ...items]
}

// Numbers as a BinaryCIF column's bytes, least significant byte first, by its type's code
function littleEndian(type: number, values: readonly number[]) {
  const size = type === 1 || type === 4 ? 1 : type === 2 || type === 5 ? 2 : type === 33 ? 8 : 4
  const view = new DataView(new ArrayBuffer(values.length * size))
  values.forEach((value, k) => {
    const at = k * size
    if (type === 1) view.setInt8(at, value)
    else if (type === 2) view.setInt16(at, value, true)
    else if (type === 3) view.setInt32(at, value, true)
    else if (type === 4) view.setUint8(at, value)
    else if (type === 5) view.setUint16(at, value, true)
    else if (type === 6) view.setUint32(at, value, true)
    else if (type === 32) view.setFloat32(at, value, true)
    else view.setFloat64(at, value, true)
  })
  return new Uint8Array(view.buffer)
}

// The values a chain of encodings gives, as plain numbers or text
function decoded(encoding: Encoding[], data: Uint8Array) {
  return [...decode({ encoding, data })]
}

void test("reads MessagePack's types from their bytes", () => {
  const cases: [number[], unknown][] = [
    [[0xc0], null],
    [[0xc2], false],
    [[0xc3], true],
    [[0x05], 5],
    [[0x7f], 127],
    [[0xff], -1],
    [[0xe0], -32],
    [[0xcc, 0xff], 255],
    [[0xcd, 0x12, 0x34], 0x1234],
    [[0xce, 0xff, 0xff, 0xff, 0xff], 0xffffffff],
    [[0xd0, 0x80], -128],
    [[0xd1, 0x80, 0x00], -32768],
    [[0xd2, 0xff, 0xff, 0xff, 0xfe], -2],
    [[0xca, 0x3f, 0xc0, 0x00, 0x00], 1.5],
    [[0xcb, 0x40, 0x09, 0x21, 0xfb, 0x54, 0x44, 0x2d, 0x18], Math.PI],
    [[0xa3, 0x61, 0x62, 0x63], 'abc'],
    [[0xd9, 0x03, 0xc3, 0xa5, 0x41], 'åA'],
    [[0xda, 0x00, 0x01, 0x7a], 'z'],
    [[0x92, 0x01, 0xa1, 0x78], [1, 'x']],
    [[0xdc, 0x00, 0x02, 0xc0, 0xc3], [null, true]],
  ]
  for (const [bytes, value] of cases) assert.deepEqual(unpack(Uint8Array.from(bytes)), value, bytes.join(' '))
  assert.deepEqual(unpack(Uint8Array.of(0xc4, 0x02, 0x09, 0x08)), Uint8Array.of(9, 8))
  assert.deepEqual(unpack(Uint8Array.of(0xc5, 0x00, 0x01, 0x07)), Uint8Array.of(7))
  assert.deepEqual(
    unpack(Uint8Array.of(0x82, 0xa1, 0x61, 0x01, 0xa1, 0x62, 0x91, 0x02)),
    new Map<string, unknown>([
      ['a', 1],
      ['b', [2]],
    ]),
  )
  assert.deepEqual(unpack(Uint8Array.of(0xde, 0x00, 0x01, 0xa1, 0x6b, 0xc2)), new Map([['k', false]]))
  assert.throws(() => unpack(Uint8Array.of(0x81, 0x01, 0x02)), /key isn't text/)
  assert.throws(() => unpack(Uint8Array.of(0xc1)), /0xc1, which starts no MessagePack value/)
})

void test('reads a 64-bit integer where a number holds it exactly and refuses one past that', () => {
  assert.equal(unpack(Uint8Array.of(0xcf, 0, 0, 0x01, 0, 0, 0, 0, 0)), 2 ** 40)
  assert.equal(unpack(Uint8Array.of(0xcf, 0, 0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff)), Number.MAX_SAFE_INTEGER)
  assert.equal(unpack(Uint8Array.of(0xd3, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe)), -2)
  assert.equal(unpack(Uint8Array.of(0xd3, 0xff, 0xe0, 0, 0, 0, 0, 0, 0x01)), Number.MIN_SAFE_INTEGER)
  assert.throws(() => unpack(Uint8Array.of(0xcf, 0, 0x20, 0, 0, 0, 0, 0, 0)), /integer of 64 bits, 9007199254740992/)
  assert.throws(() => unpack(Uint8Array.of(0xd3, 0x80, 0, 0, 0, 0, 0, 0, 0)), /integer of 64 bits, -9223372036854775808/)
})

void test('refuses an extension type, which BinaryCIF never writes', () => {
  // A fixext 1, a fixext 16 and an ext 8, each of type 1
  for (const bytes of [[0xd4, 0x01, 0x00], [0xd8, 0x01, ...new Array<number>(16).fill(0)], [0xc7, 0x01, 0x01, 0x00]]) {
    assert.throws(() => unpack(Uint8Array.from(bytes)), /extension type, which BinaryCIF never writes/)
  }
})

void test('a value cut short is an error, not a value', () => {
  for (const bytes of [[0xcd, 0x01], [0xa3, 0x61], [0x92, 0x01], [0xc4, 0x05, 0x01], [0xcb, 0x40, 0x09]]) {
    assert.throws(() => unpack(Uint8Array.from(bytes)), /The file ends before its last value does/, bytes.join(' '))
  }
})

void test('ByteArray reads each type BinaryCIF names, least significant byte first', () => {
  assert.deepEqual(decoded([{ kind: 'ByteArray', type: 1 }], Uint8Array.of(0xff, 0x01, 0x80)), [-1, 1, -128])
  assert.deepEqual(decoded([{ kind: 'ByteArray', type: 2 }], Uint8Array.of(0x00, 0x80, 0x34, 0x12)), [-32768, 0x1234])
  assert.deepEqual(decoded([{ kind: 'ByteArray', type: 3 }], Uint8Array.of(0xfe, 0xff, 0xff, 0xff)), [-2])
  assert.deepEqual(decoded([{ kind: 'ByteArray', type: 4 }], Uint8Array.of(0xff, 0x01)), [255, 1])
  assert.deepEqual(decoded([{ kind: 'ByteArray', type: 5 }], Uint8Array.of(0xff, 0xff)), [65535])
  assert.deepEqual(decoded([{ kind: 'ByteArray', type: 6 }], Uint8Array.of(0xff, 0xff, 0xff, 0xff)), [0xffffffff])
  assert.deepEqual(decoded([{ kind: 'ByteArray', type: 32 }], Uint8Array.of(0x00, 0x00, 0xc0, 0x3f)), [1.5])
  assert.deepEqual(decoded([{ kind: 'ByteArray', type: 33 }], littleEndian(33, [-0.1])), [-0.1])
  assert.ok(decode({ encoding: [{ kind: 'ByteArray', type: 32 }], data: new Uint8Array(4) }) instanceof Float32Array)
  assert.throws(() => decode({ encoding: [{ kind: 'ByteArray', type: 2 }], data: new Uint8Array(3) }), /aren't a whole number of values of 2/)
  assert.throws(() => decode({ encoding: [{ kind: 'ByteArray', type: 7 }], data: new Uint8Array(4) }), /the type 7/)
})

void test('FixedPoint and IntervalQuantization give numbers of the type they were read from', () => {
  const fixed = decode({ encoding: [{ kind: 'FixedPoint', factor: 100, srcType: 33 }, { kind: 'ByteArray', type: 3 }], data: littleEndian(3, [1234, -567, 0]) })
  assert.ok(fixed instanceof Float64Array)
  assert.deepEqual(Array.from(fixed), [12.34, -5.67, 0])
  const single = decode({ encoding: [{ kind: 'FixedPoint', factor: 1000, srcType: 32 }, { kind: 'ByteArray', type: 3 }], data: littleEndian(3, [1600]) })
  assert.ok(single instanceof Float32Array)
  assert.deepEqual(Array.from(single), [Math.fround(1.6)])
  const quantized = decoded(
    [{ kind: 'IntervalQuantization', min: -1, max: 1, numSteps: 5, srcType: 33 }, { kind: 'ByteArray', type: 4 }],
    Uint8Array.of(0, 1, 2, 4),
  )
  assert.deepEqual(quantized, [-1, -0.5, 0, 1])
})

void test('RunLength repeats each value its count of times, and refuses runs that miss the size it gives', () => {
  const runs: Encoding[] = [{ kind: 'RunLength', srcType: 3, srcSize: 5 }, { kind: 'ByteArray', type: 3 }]
  assert.deepEqual(decoded(runs, littleEndian(3, [7, 3, -2, 2])), [7, 7, 7, -2, -2])
  const bytes = decode({ encoding: [{ kind: 'RunLength', srcType: 4, srcSize: 3 }, { kind: 'ByteArray', type: 1 }], data: littleEndian(1, [9, 3]) })
  assert.ok(bytes instanceof Uint8Array)
  assert.deepEqual(Array.from(bytes), [9, 9, 9])
  assert.throws(() => decode({ encoding: runs, data: littleEndian(3, [7, 6]) }), /runs hold more than its 5 values/)
  assert.throws(() => decode({ encoding: runs, data: littleEndian(3, [7, 2]) }), /runs hold 2 values, where it says 5/)
})

void test('Delta adds each step to the last value from the origin', () => {
  assert.deepEqual(decoded([{ kind: 'Delta', origin: 10, srcType: 3 }, { kind: 'ByteArray', type: 1 }], littleEndian(1, [0, 1, 1, 5, -20])), [10, 11, 12, 17, -3])
  const short = decode({ encoding: [{ kind: 'Delta', origin: 0, srcType: 2 }, { kind: 'ByteArray', type: 1 }], data: littleEndian(1, [100, 100]) })
  assert.ok(short instanceof Int16Array)
  assert.deepEqual(Array.from(short), [100, 200])
})

void test('IntegerPacking sums each run of limits with the number after it, signed and unsigned, in one and two bytes', () => {
  // Signed in one byte: 200 is 127 and 73, -200 is -128 and -72, and a value at a limit is followed by a 0
  assert.deepEqual(
    decoded(
      [{ kind: 'IntegerPacking', byteCount: 1, isUnsigned: false, srcSize: 5 }, { kind: 'ByteArray', type: 1 }],
      littleEndian(1, [1, 127, 73, -128, -72, 127, 0, -128, 0]),
    ),
    [1, 200, -200, 127, -128],
  )
  // Unsigned in one byte: 255 is 255 and 0, 300 is 255 and 45, and 600 is two limits and 90
  assert.deepEqual(
    decoded(
      [{ kind: 'IntegerPacking', byteCount: 1, isUnsigned: true, srcSize: 4 }, { kind: 'ByteArray', type: 4 }],
      littleEndian(4, [3, 255, 0, 255, 45, 255, 255, 90]),
    ),
    [3, 255, 300, 600],
  )
  // Signed in two bytes: 40,000 is 32,767 and 7,233, -40,000 is -32,768 and -7,232
  assert.deepEqual(
    decoded(
      [{ kind: 'IntegerPacking', byteCount: 2, isUnsigned: false, srcSize: 3 }, { kind: 'ByteArray', type: 2 }],
      littleEndian(2, [32767, 7233, -32768, -7232, 5]),
    ),
    [40000, -40000, 5],
  )
  // Unsigned in two bytes: 70,000 is 65,535 and 4,465
  assert.deepEqual(
    decoded([{ kind: 'IntegerPacking', byteCount: 2, isUnsigned: true, srcSize: 2 }, { kind: 'ByteArray', type: 5 }], littleEndian(5, [65535, 4465, 1])),
    [70000, 1],
  )
  // Packed in four bytes, or with no value at a limit, the values are as written
  assert.deepEqual(
    decoded([{ kind: 'IntegerPacking', byteCount: 4, isUnsigned: false, srcSize: 2 }, { kind: 'ByteArray', type: 3 }], littleEndian(3, [70000, -3])),
    [70000, -3],
  )
  assert.throws(
    () => decode({ encoding: [{ kind: 'IntegerPacking', byteCount: 1, isUnsigned: false, srcSize: 1 }, { kind: 'ByteArray', type: 1 }], data: littleEndian(1, [127, 127]) }),
    /end in the middle of a value/,
  )
  assert.throws(
    () => decode({ encoding: [{ kind: 'IntegerPacking', byteCount: 1, isUnsigned: true, srcSize: 3 }, { kind: 'ByteArray', type: 4 }], data: littleEndian(4, [1, 2]) }),
    /make 2 values, where it says 3/,
  )
})

void test('chains of encodings as the files use them: a StringArray with Delta over RunLength offsets, and FixedPoint over Delta', () => {
  // The offsets 0, 3, 6, 9 and 11 as steps of 0, 3, 3, 3 and 2, the three 3s one run, the runs' numbers in bytes
  const offsetEncoding: Encoding[] = [
    { kind: 'Delta', origin: 0, srcType: 3 },
    { kind: 'RunLength', srcType: 3, srcSize: 5 },
    { kind: 'IntegerPacking', byteCount: 1, isUnsigned: true, srcSize: 6 },
    { kind: 'ByteArray', type: 4 },
  ]
  const names: Encoding[] = [
    {
      kind: 'StringArray',
      dataEncoding: [{ kind: 'ByteArray', type: 1 }],
      stringData: 'ALAGLYSERCA',
      offsetEncoding,
      offsets: littleEndian(4, [0, 1, 3, 3, 2, 1]),
    },
  ]
  assert.deepEqual(decoded(names, littleEndian(1, [1, 0, 2, 2, -1, 3])), ['GLY', 'ALA', 'SER', 'SER', '', 'CA'])
  assert.throws(() => decode({ encoding: names, data: littleEndian(1, [4]) }), /names its string 4, of 4/)

  // Coordinates of 1.5, 1.6 and -0.25 in thousandths, as steps from 1,500, the last step packed in one byte: -1,850 is
  // fourteen limits of -128 and -58
  const coordinates: Encoding[] = [
    { kind: 'FixedPoint', factor: 1000, srcType: 32 },
    { kind: 'Delta', origin: 1500, srcType: 3 },
    { kind: 'IntegerPacking', byteCount: 1, isUnsigned: false, srcSize: 3 },
    { kind: 'ByteArray', type: 1 },
  ]
  const values = decode({ encoding: coordinates, data: littleEndian(1, [0, 100, ...new Array<number>(14).fill(-128), -58]) })
  assert.ok(values instanceof Float32Array)
  assert.deepEqual(Array.from(values), [1.5, Math.fround(1.6), -0.25])
  assert.throws(() => decode({ encoding: [{ kind: 'Delta', origin: 0, srcType: 3 }], data: new Uint8Array(4) }), /don't start from its bytes/)
})

// A column of numbers as a file writes it, in 32-bit integers
const int32Column = (values: readonly number[]) => ({ encoding: [{ kind: 'ByteArray', type: 3 }], data: littleEndian(3, values) })

// A column of text as a file writes it, each value its own string
function textColumn(values: readonly string[]) {
  const offsets = [0]
  for (const value of values) offsets.push(offsets[offsets.length - 1] + value.length)
  return {
    encoding: [
      {
        kind: 'StringArray',
        dataEncoding: [{ kind: 'ByteArray', type: 3 }],
        stringData: values.join(''),
        offsetEncoding: [{ kind: 'ByteArray', type: 3 }],
        offsets: littleEndian(3, offsets),
      },
    ],
    data: littleEndian(
      3,
      values.map((_, k) => k),
    ),
  }
}

// A file of one data block holding one category of three rows
function oneCategory(columns: Value[]) {
  return Uint8Array.from(
    pack({
      encoder: 'by hand',
      version: '0.3.0',
      dataBlocks: [{ header: 'TEST', categories: [{ name: '_atom_site', rowCount: 3, columns }] }],
    }),
  )
}

void test("a column's mask marks values as . and ?, which read as no number and as empty text", () => {
  const file = readBinaryCif(
    oneCategory([
      { name: 'id', data: int32Column([5, 0, 7]), mask: { encoding: [{ kind: 'ByteArray', type: 4 }], data: Uint8Array.of(0, 1, 2) } },
      { name: 'label', data: textColumn(['CA', 'x', '12.5']), mask: { encoding: [{ kind: 'ByteArray', type: 4 }], data: Uint8Array.of(0, 2, 0) } },
      { name: 'plain', data: int32Column([1, 2, 3]), mask: null },
      { name: 'short', data: int32Column([1, 2]), mask: null },
    ]),
  )
  assert.equal(file.encoder, 'by hand')
  assert.equal(file.version, '0.3.0')
  assert.equal(file.blocks.length, 1)
  assert.equal(file.blocks[0].header, 'TEST')
  const table = file.blocks[0].categories.get('_atom_site')
  assert.ok(table)
  assert.equal(table.rowCount, 3)
  assert.ok(table.has('id'))
  assert.ok(!table.has('missing'))
  assert.equal(table.numbers('missing'), null)
  assert.equal(table.texts('missing'), null)
  assert.deepEqual(Array.from(table.numbers('id') ?? []), [5, NaN, NaN])
  assert.deepEqual(table.texts('id'), ['5', '', ''])
  assert.deepEqual(table.texts('label'), ['CA', '', '12.5'])
  assert.deepEqual(Array.from(table.numbers('label') ?? []), [NaN, NaN, 12.5])
  // A column with no mask reads as its own numbers
  assert.deepEqual(Array.from(table.numbers('plain') ?? []), [1, 2, 3])
  assert.throws(() => table.numbers('short'), /_atom_site.short holds 2 values for 3 rows/)
})

void test("a file cut short, or one that encodes a column by what BinaryCIF has no such encoding as, isn't read", () => {
  const whole = oneCategory([{ name: 'id', data: int32Column([5, 0, 7]), mask: null }])
  assert.equal(readBinaryCif(whole).blocks[0].categories.get('_atom_site')?.numbers('id')?.[2], 7)
  for (const length of [1, 20, whole.length - 1]) {
    assert.throws(() => readBinaryCif(whole.subarray(0, length)), /The file ends before its last value does/, String(length))
  }
  const unknown = oneCategory([{ name: 'id', data: { encoding: [{ kind: 'Huffman' }], data: new Uint8Array(0) }, mask: null }])
  assert.throws(() => readBinaryCif(unknown), /by Huffman, which BinaryCIF has no such encoding as/)
  assert.throws(() => readBinaryCif(Uint8Array.from(pack({ encoder: 'x', version: '0' }))), /The file's top level has no dataBlocks/)
})
