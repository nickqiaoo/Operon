// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { registerViewedChat } from './viewed-chats-reporter'

const sent: [string | undefined, number[]][] = []
vi.mock('./chat-api-context', () => ({
  apiOn: (nodeId?: string) => ({
    inboxSetViewing: async ({ chatIds }: { chatIds: number[] }) => {
      sent.push([nodeId, chatIds])
    },
  }),
}))

it('reports and clears each machine independently even when chat IDs coincide', () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const closeLocal = registerViewedChat(42)
  const closeRemote = registerViewedChat(42, 'remote')
  const closeSplit = registerViewedChat(42, 'remote')
  closeRemote()
  closeLocal()
  closeSplit()
  focus.mockRestore()
  expect(sent).toEqual([
    [undefined, [42]],
    ['remote', [42]],
    [undefined, []],
    ['remote', []],
  ])
})
