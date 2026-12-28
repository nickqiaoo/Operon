import { getFileIcon } from '@/components/FileIcon'
import { useChatNodeId } from '@/lib/chat-api-context'
import { useFileApp } from '@/lib/file-app'
import { AppIcon } from './AppIcon'

/** A file's icon where clicking opens its preview: the app's logo when the preview is an app. */
export function FileAppIcon({ name, className }: { name: string; className?: string }) {
  const app = useFileApp(name, useChatNodeId())
  return app?.icon ? <AppIcon src={app.icon} className={className} /> : getFileIcon(name, className)
}
