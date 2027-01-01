import { create } from 'zustand'

/**
 * Requests this phone or browser put away without an answer. Each is still up on
 * the machine it is for, and comes back here when its notification is tapped.
 */
interface DeviceRequestStore {
  putAway: readonly string[]
  hide: (id: string) => void
  showAll: () => void
}

export const useDeviceRequestStore = create<DeviceRequestStore>((set) => ({
  putAway: [],
  hide: (id) => set(({ putAway }) => ({ putAway: [...putAway, id] })),
  showAll: () => set({ putAway: [] }),
}))
