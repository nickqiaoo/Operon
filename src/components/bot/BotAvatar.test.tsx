import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { botAvatarId, BOT_AVATAR_IDS, isBotAvatarId } from "@shared/bot-avatars"
import { BotAvatar } from "@/components/icons/BotAvatar"

describe("Bot avatars", () => {
  it("renders distinct vector artwork for each picker option", () => {
    const drawings = BOT_AVATAR_IDS.map(id => {
      const html = renderToStaticMarkup(<BotAvatar bot={id} />)
      expect(html).toContain(`data-bot-avatar="${id}"`)
      expect(html).toContain("<path")
      return html.slice(html.indexOf(">") + 1)
    })
    expect(new Set(drawings).size).toBe(12)
  })

  it("keeps the same fallback when an existing bot is renamed or the model changes", () => {
    const old = { id: 2, name: "Pip", model: "one" }
    const renamed = { ...old, name: "Scout", model: "two" }
    expect(botAvatarId(old)).toBe("fox")
    expect(botAvatarId(renamed)).toBe("fox")
    expect(botAvatarId({ id: 14 })).toBe("fox")
    expect(botAvatarId({ ...renamed, avatarId: "bear" })).toBe("bear")
    expect(isBotAvatarId("unrecognized")).toBe(false)
  })
})
