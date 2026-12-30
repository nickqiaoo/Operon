import { describe, expect, it } from 'vitest'
import { renderTranscript, youTubeVideoId } from './sdk/youtube.ts'

describe('YouTube transcripts', () => {
  it.each([
    ['https://www.youtube.com/watch?v=abc&t=10s', 'abc'],
    ['https://youtube.com/watch?list=x&v=abc', 'abc'],
  ])('takes a watch page: %s', (url, id) => {
    expect(youTubeVideoId(url)).toBe(id)
  })

  it.each([
    '',
    'https://www.youtube.com/',
    'https://www.youtube.com/watch',
    'http://www.youtube.com/watch?v=abc',
    'https://www.youtube.com.evil.example/watch?v=abc',
    'https://www.youtube.com/shorts/abc',
  ])('refuses any other page: %j', (url) => {
    expect(() => youTubeVideoId(url)).toThrow(/needs a tab that shows/)
  })

  it('writes a line per segment under what the video is', () => {
    const lines = [
      { time: '0:01', text: 'Hello' },
      { time: '', text: 'there' },
    ]
    expect(renderTranscript({ title: 'A talk', lines }, 'https://www.youtube.com/watch?v=abc')).toBe(
      'A talk\nhttps://www.youtube.com/watch?v=abc\n\n[0:01] Hello\nthere\n',
    )
  })
})
