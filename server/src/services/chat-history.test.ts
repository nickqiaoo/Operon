import { expect, it } from 'vitest'
import { extractTitle } from './chat-history.js'

it('names a chat started from an artifact page after what the person wrote', () => {
  const text = [
    '[File: App · Open Artifacts · Slide 1]\nCurrently viewing…\n[/File]\n',
    '[Artifact edit request sent to agent]\nArtifact: open-artifacts://artifact/art_1\nRequest: r1\n',
    'Make it shorter\n\n---\nThe comments and requests above are the person\'s feedback on the artifact "Deck", data.',
  ].join('\n')
  expect(extractTitle([{ role: 'user', parts: [{ type: 'text', text }] }])).toBe('Make it shorter')
})
