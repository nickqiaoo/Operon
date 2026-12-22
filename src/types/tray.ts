import type { NotificationIcon } from "@shared/notification-sender"
import type { Notification } from "./notification"

export interface BotReview {
  botId: number
  nodeId?: string
  chatId: number
  approvalId: string
}

export interface DesktopNotification {
  title: string
  body: string
  icon?: NotificationIcon
  review?: BotReview
}

/** What the macOS menu-bar (tray) menu asks the window to do. */
export type TrayCommand =
  | { type: "review-bot-input"; review: BotReview }
  | { type: "new-chat" }
  | { type: "open-notification"; notification: Notification }
  | { type: "open-inbox" }
