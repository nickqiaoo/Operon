import "./assistant-avatar.css"
import { create } from "zustand"
import { persist } from "zustand/middleware"

export const avatarStyles = [
  { id: "spark", label: "Spark", color: "#353433", path: "M32 4c7 0 8 6 11 12s7 6 12 9c7 4 7 12 0 16-5 3-9 3-12 9s-4 10-11 10-8-4-11-10-7-6-12-9c-7-4-7-12 0-16 5-3 9-3 12-9s4-12 11-12Z" },
  { id: "notch", label: "Notch", color: "#505aa2", path: "M18 7h20q2 0 2 2 2 11 14 12 3 0 3 4v18q0 14-14 14H20Q7 57 7 44V21Q7 7 18 7Z" },
  { id: "ripple", label: "Ripple", color: "#38877e", path: "M4 34c0-13 9-19 20-16 10 3 14 5 22 2 9-4 15 2 15 13 0 12-6 17-19 17H22C10 50 4 46 4 34Z" },
  { id: "fold", label: "Fold", color: "#ab684f", path: "M27 8q5-6 11 0l18 22q5 6-1 12L38 56q-6 5-12 0L8 41q-5-5-1-11Z" },
  { id: "dip", label: "Dip", color: "#876a98", path: "M6 27c0-12 4-18 11-18 7 0 8 10 16 10s10-8 16-8c8 0 10 9 9 21-1 17-11 24-26 24S6 46 6 27Z" },
] as const

type AvatarId = (typeof avatarStyles)[number]["id"]

export const useAvatarPreference = create<{ avatar: AvatarId; select: (id: AvatarId) => void }>()(
  persist((set) => ({ avatar: "spark", select: (avatar) => set({ avatar }) }), { name: "operon-assistant-avatar" }),
)

export function AssistantAvatar({ working, avatar }: { working: boolean; avatar: AvatarId }) {
  const shape = avatarStyles.find((item) => item.id === avatar) ?? avatarStyles[0]
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className="assistant-avatar-icon size-full" data-working={working}>
      <g className="assistant-glyph">
        <path fill={shape.color} d={shape.path} />
        <path className="assistant-glyph-eyes" d="M28 29v5m8-5v5" fill="none" stroke="#fffaf1" strokeWidth="3.8" strokeLinecap="round" />
      </g>
    </svg>
  )
}
