import type { FileUIPart, UIMessage } from 'ai';
import { imageSrcKey } from '@/components/ai-elements/image-set-context';
import { imagePartUrl } from '@/lib/attachments';
import { extractLocalImagePaths } from '@/lib/reply-images';
import { isSupersededPart } from '@shared/superseded-part';
import { toolImagesOf, type ToolImage } from './ReadImages';
import { getInjectedInput } from './steer-message';
import { isToolPart } from './toolParentUtils';
import type { ToolPartLike } from './toolName';

/** `id` tells apart the same file shown in two messages, so stepping starts from the one clicked. */
export type ConversationImage = ToolImage & { id: string };

export function conversationImageId(messageId: string, key: string): string {
  return `${messageId}|${key}`;
}

function attachedImage(part: FileUIPart): ToolImage | null {
  const src = imagePartUrl(part);
  return src ? { key: imageSrcKey(src), src, name: part.filename || 'Image' } : null;
}

/**
 * Every image of a conversation in reading order: what the user attached, what
 * tool calls read or returned (folded steps included), and the local files the
 * replies in `galleryMessageIds` show under their text. Each once per message.
 */
export function conversationImages(
  messages: readonly UIMessage[],
  steerAttachments: ReadonlyMap<string, readonly FileUIPart[]>,
  galleryMessageIds: ReadonlySet<string>,
): ConversationImage[] {
  const all = new Map<string, ConversationImage>();
  for (const message of messages) {
    const add = (image: ToolImage | null) => {
      if (!image) return;
      const id = conversationImageId(message.id, image.key);
      if (!all.has(id)) all.set(id, { ...image, id });
    };
    let lastText = '';
    for (const part of message.parts ?? []) {
      if (isSupersededPart(part)) continue;
      if (part.type === 'file') add(attachedImage(part));
      else if (part.type === 'text') lastText = part.text.trim() ? part.text : lastText;
      else if (isToolPart(part)) toolImagesOf(part as ToolPartLike).forEach(add);
      else {
        const injected = getInjectedInput(part);
        if (injected) steerAttachments.get(injected.id)?.forEach((file) => add(attachedImage(file)));
      }
    }
    if (galleryMessageIds.has(message.id)) {
      for (const path of extractLocalImagePaths(lastText)) add({ key: `path:${path}`, path });
    }
  }
  return [...all.values()];
}
