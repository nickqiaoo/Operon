import type { EncryptedResponseFraming } from './protocol.js'

/** Splits the text of an encrypted response into the JSON of its frames. */
export class RecordReader {
  private buffer = ''
  /** Everything before this is known to hold no record end. */
  private scanned = 0
  private readonly separator: string

  constructor(private readonly framing: EncryptedResponseFraming) {
    this.separator = framing === 'sse' ? '\n\n' : '\n'
  }

  push(text: string): void {
    this.buffer += text
  }

  /** The next whole record, or null until more text arrives. */
  next(): string | null {
    for (;;) {
      const end = this.buffer.indexOf(this.separator, this.scanned)
      if (end < 0) {
        this.scanned = Math.max(0, this.buffer.length - this.separator.length + 1)
        return null
      }
      const block = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(end + this.separator.length)
      this.scanned = 0
      const record = this.framing === 'sse' ? sseData(block) : block.trim()
      // Empty: a keepalive comment (Broker's, or the direct listener's).
      if (record) return record
    }
  }
}

function sseData(block: string): string {
  return block
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart())
    .join('\n')
}
