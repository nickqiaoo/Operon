import { describe, expect, it } from 'vitest'
import { base64ToBytes, bytesToBase64 } from './protocol.js'
import { RecordReader } from './records.js'

describe('base64', () => {
  it('matches the platform for every length', () => {
    for (let n = 0; n < 70; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n * 11) & 0xff)
      const encoded = Buffer.from(bytes).toString('base64')
      expect(bytesToBase64(bytes)).toBe(encoded)
      expect(base64ToBytes(encoded)).toEqual(bytes)
      expect(base64ToBytes(encoded.replace(/=+$/, ''))).toEqual(bytes)
    }
  })

  it('skips whitespace and refuses anything else', () => {
    expect(base64ToBytes(' aG\nVs bG8=\n')).toEqual(Uint8Array.from(Buffer.from('hello')))
    for (const bad of ['a-b_', 'é', 'aG=Vs', '\u{1F600}']) expect(() => base64ToBytes(bad)).toThrow('Invalid base64')
  })
})

describe('RecordReader', () => {
  const readAll = (reader: RecordReader, text: string, step: number): string[] => {
    const records: string[] = []
    for (let i = 0; i < text.length; i += step) {
      reader.push(text.slice(i, i + step))
      for (let r = reader.next(); r !== null; r = reader.next()) records.push(r)
    }
    return records
  }

  it('reads ndjson whatever the chunks', () => {
    for (const step of [1, 2, 3, 100]) {
      expect(readAll(new RecordReader('ndjson'), '{"a":1}\n\n{"b":2}\r\n{"c":', step)).toEqual(['{"a":1}', '{"b":2}'])
    }
  })

  it('reads sse whatever the chunks, past keepalive comments', () => {
    const text = ': keepalive\n\nevent: operon-e2ee\ndata: {"a":1}\n\n: ping\n\ndata: {"b":2}\n\ndata: {'
    for (const step of [1, 2, 5, 100])
      expect(readAll(new RecordReader('sse'), text, step)).toEqual(['{"a":1}', '{"b":2}'])
  })
})
