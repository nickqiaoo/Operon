import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { apiFor } from '@/lib/api'
import { channelUnreadKey } from '@/lib/channel-queries'
import { createChannelStore } from './channel-store'

afterEach(() => vi.restoreAllMocks())

it('keeps late channel responses, member changes and unread writes on the originating machine', async () => {
  const left = new QueryClient()
  const right = new QueryClient()
  const air = createChannelStore('air', left)
  const studio = createChannelStore('studio', right)
  const channel = { id: 1, projectId: 1, name: 'test', description: '', createdAt: 1 }
  let resolve!: (value: { channels: (typeof channel)[] }) => void
  const pending = new Promise<{ channels: (typeof channel)[] }>((done) => {
    resolve = done
  })
  vi.spyOn(apiFor('air'), 'channelList').mockReturnValue(pending)
  vi.spyOn(apiFor('studio'), 'channelList').mockResolvedValue({ channels: [{ ...channel, description: 'Studio' }] })
  const first = air.getState().loadChannels(null)
  await studio.getState().loadChannels(null)
  studio.getState().setActiveChannel(1)
  resolve({ channels: [{ ...channel, description: 'Air' }] })
  await first
  expect(air.getState().channels[0].description).toBe('Air')
  expect(studio.getState().channels[0].description).toBe('Studio')
  const remove = vi.spyOn(apiFor('air'), 'channelMemberRemove').mockResolvedValue({ success: true })
  await air.getState().removeMember(1, 7)
  expect(remove).toHaveBeenCalledWith(1, 7)
  for (const client of [left, right]) client.setQueryData(channelUnreadKey, [{ channelId: 1 }])
  const archive = vi.spyOn(apiFor('air'), 'channelSetArchived').mockResolvedValue({ success: true })
  air.getState().setActiveChannel(1)
  air.getState().setThreadRootId(42)
  await air.getState().setChannelArchived(1, true)
  expect(archive).toHaveBeenCalledWith(1, true)
  expect(air.getState()).toMatchObject({
    channels: [],
    activeChannelId: null,
    threadRootId: null,
    archivedChannels: [{ id: 1 }],
  })
  await air.getState().setChannelArchived(1, false)
  expect(archive).toHaveBeenCalledWith(1, false)
  expect(air.getState()).toMatchObject({ channels: [{ id: 1 }], archivedChannels: [] })
  expect(left.getQueryData(channelUnreadKey)).toEqual([])
  expect(right.getQueryData(channelUnreadKey)).toEqual([{ channelId: 1 }])
  expect(studio.getState().activeChannelId).toBe(1)
})
