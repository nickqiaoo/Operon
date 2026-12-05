/** Read a remote attachment for the trusted desktop renderer. No cookies, auth headers or file URLs. */
export async function readRemoteAttachment(rawUrl: string, kind: 'image' | 'text') {
  const url = new URL(rawUrl)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('Invalid attachment URL')
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(15000) })
  const mime = response.headers.get('content-type')?.split(';')[0].toLowerCase() ?? ''
  if (!response.ok || !mime.startsWith(kind + '/') || !response.body) {
    await response.body?.cancel()
    throw Error('Unable to read attachment')
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  const limit = kind === 'text' ? 1024 : 32 * 1024 * 1024
  let size = 0
  try {
    while (size < limit || kind === 'image') {
      const { done, value } = await reader.read()
      if (done) break
      if (kind === 'image' && size + value.byteLength > limit) throw Error('Image exceeds clipboard limit')
      const chunk = Buffer.from(value.subarray(0, limit - size))
      chunks.push(chunk)
      size += chunk.length
    }
    const bytes = Buffer.concat(chunks)
    return { mime, bytes: Uint8Array.from(bytes).buffer }
  } finally {
    await reader.cancel()
  }
}
