import { create } from 'zustand'
import { createContext, useContext } from 'react'
import { apiOn } from '@/lib/chat-api-context'
import { queryClient } from '@/lib/query-client'
import { invalidateBots } from '@/lib/bot-queries'
import { channelUnreadKey, removeChannelUnread } from '@/lib/channel-queries'
import type { Agent, AgentSessionStatus, Channel, ChannelMember, ChannelMessage, AgentSession, CreateAgentInput } from '@/types/channel'

interface ChannelStore {
  agents: Agent[]
  channels: Channel[]
  archivedChannels: Channel[]
  activeChannelId: number | null
  threadRootId: number | null
  threadRoots: ChannelMessage[]               // messages with replyCount > 0
  members: Record<number, ChannelMember[]>   // channelId -> members
  sessions: AgentSession[]                    // every project's (agent, project) sessions

  loadAgents: () => Promise<void>
  /** null → every project's channels. */
  loadChannels: (projectId: number | null) => Promise<void>
  loadMembers: (channelId: number) => Promise<void>
  loadSessions: (projectId: number | null) => Promise<void>

  createChannel: (projectId: number | null, name: string, description?: string) => Promise<Channel>
  setChannelArchived: (id: number, archived: boolean) => Promise<void>
  createAgent: (input: CreateAgentInput) => Promise<Agent>
  updateAgent: (id: number, updates: Partial<Agent>) => Promise<void>
  deleteAgent: (id: number) => Promise<void>
  addMember: (channelId: number, agentId: number) => Promise<void>
  removeMember: (channelId: number, agentId: number) => Promise<void>
  setThreadRoots: (threads: ChannelMessage[]) => void

  updateSessionStatus: (agentId: number, projectId: number, status: AgentSessionStatus) => void

  setActiveChannel: (id: number | null) => void
  setThreadRootId: (id: number | null) => void
}

export const remoteChannelsKey = (nodeId: string) => ['sidebar-channels', nodeId] as const

export function createChannelStore(nodeId?: string, client = queryClient) {
  const api = apiOn(nodeId)
  return create<ChannelStore>((set, get) => ({
      agents: [],
      channels: [],
      archivedChannels: [],
      activeChannelId: null,
      threadRootId: null,
      threadRoots: [],
      members: {},
      sessions: [],

      loadAgents: async () => {
        const { agents } = await api.agentList()
        set({ agents })
      },

      loadChannels: async (projectId) => {
        const { channels, archivedChannels = [] } = await api.channelList(projectId)
        set({ channels, archivedChannels })
        if (archivedChannels.some(c => c.id === get().activeChannelId)) get().setActiveChannel(null)
      },

      loadMembers: async (channelId) => {
        const { members } = await api.channelMemberList(channelId)
        set((s) => ({ members: { ...s.members, [channelId]: members } }))
      },

      loadSessions: async (projectId) => {
        const { sessions } = await api.channelAgentSessions(projectId)
        set({ sessions })
      },

      createChannel: async (projectId, name, description) => {
        const { channel } = await api.channelCreate({ projectId, name, description })
        set((s) => ({ channels: [...s.channels, channel] }))
        if (nodeId) void queryClient.invalidateQueries({ queryKey: remoteChannelsKey(nodeId) })
        return channel
      },

      setChannelArchived: async (id, archived) => {
        await api.channelSetArchived(id, archived)
        if (nodeId) void queryClient.invalidateQueries({ queryKey: remoteChannelsKey(nodeId) })
        if (archived) {
          removeChannelUnread(client, id)
          if (get().activeChannelId === id) get().setActiveChannel(null)
        } else {
          void client.invalidateQueries({ queryKey: channelUnreadKey })
        }
        set((s) => {
          const from = archived ? 'channels' : 'archivedChannels'
          const to = archived ? 'archivedChannels' : 'channels'
          const channel = s[from].find(c => c.id === id)
          if (!channel) return s
          return {
            [from]: s[from].filter(c => c.id !== id),
            [to]: [...s[to], channel].sort((a, b) => a.createdAt - b.createdAt),
          }
        })
      },

      createAgent: async (input) => {
        const { agent } = await api.agentCreate(input)
        set((s) => ({ agents: [...s.agents, agent] }))
        void invalidateBots()
        return agent
      },

      updateAgent: async (id, updates) => {
        const { agent } = await api.agentUpdate(id, updates)
        set((s) => ({ agents: s.agents.map((a) => (a.id === id ? agent : a)) }))
        void invalidateBots()
      },

      deleteAgent: async (id) => {
        await api.agentDelete(id)
        set((s) => ({ agents: s.agents.filter((a) => a.id !== id) }))
        void invalidateBots()
      },

      addMember: async (channelId, agentId) => {
        await api.channelMemberAdd(channelId, agentId)
        await get().loadMembers(channelId)
      },

      removeMember: async (channelId, agentId) => {
        await api.channelMemberRemove(channelId, agentId)
        set((s) => ({
          members: {
            ...s.members,
            [channelId]: (s.members[channelId] ?? []).filter((m) => m.agentId !== agentId),
          },
        }))
      },

      setThreadRoots: (threads) => {
        const prev = get().threadRoots
        // Shallow compare: skip update if same ids and replyCounts
        if (
          prev.length === threads.length &&
          prev.every((p, i) => p.id === threads[i].id && p.replyCount === threads[i].replyCount)
        ) return
        set({ threadRoots: threads })
      },

      updateSessionStatus: (agentId, projectId, status) => {
        set((s) => ({
          sessions: s.sessions.map((session) =>
            session.agentId === agentId && session.projectId === projectId ? { ...session, status } : session
          ),
        }))
      },

      setActiveChannel: (id) => set({ activeChannelId: id, threadRootId: null, threadRoots: id === null ? [] : get().threadRoots }),
      setThreadRootId: (id) => set({ threadRootId: id }),
    }))
}

export const useChannelStore = createChannelStore()
export const ChannelStoreContext = createContext(useChannelStore)

export function useScopedChannelStore<T>(select: (state: ChannelStore) => T) {
  const useStore = useContext(ChannelStoreContext)
  return useStore(select)
}
