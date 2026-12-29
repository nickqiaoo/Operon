"use client";

import {
  Attachment as AttachmentRoot,
  AttachmentAction,
  AttachmentActions,
  AttachmentMedia,
} from "@/components/ui/attachment";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { ImageSetContext, imageSrcKey } from "@/components/ai-elements/image-set-context";
import { ImageViewer } from "@/components/ai-elements/image-viewer";
import { cn } from "@/lib/utils";
import { getAttachmentThumbnail } from "@/lib/attachment-thumbnails";
import { imagePartUrl, isAttachmentUrl, resolveAttachmentUrl } from "@/lib/attachments";
import { getBaseUrl, getBaseUrlSync, type ApiTransport } from "@/lib/api-client";
import { useChatTransport } from "@/lib/chat-api-context";
import { useAuthedObjectUrl } from "@/hooks/useAuthedObjectUrl";
import type { FileUIPart, SourceDocumentUIPart } from "ai";
import {
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  Music2Icon,
  PaperclipIcon,
  VideoIcon,
  XIcon,
} from "lucide-react";
import type { ComponentProps, HTMLAttributes, ReactNode } from "react";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { useIntl } from "react-intl";

/**
 * Attachment thumbnails, built on shadcn/ui Attachment
 * (https://ui.shadcn.com/docs/ai-elements/radix/attachment): each file is a
 * small vertical card whose media slot holds the image (opens the viewer), a
 * text excerpt, or the file-type icon, with the remove action in its corner.
 */

// ============================================================================
// Types
// ============================================================================

export type AttachmentData =
  | (FileUIPart & { id: string; content?: string })
  | (SourceDocumentUIPart & { id: string });

export type AttachmentMediaCategory =
  | "image"
  | "video"
  | "audio"
  | "document"
  | "source"
  | "unknown";

// ============================================================================
// Utility Functions
// ============================================================================

export const getMediaCategory = (
  data: AttachmentData
): AttachmentMediaCategory => {
  if (data.type === "source-document") {
    return "source";
  }

  const mediaType = data.mediaType ?? "";

  if (mediaType.startsWith("image/")) {
    return "image";
  }
  if (mediaType.startsWith("video/")) {
    return "video";
  }
  if (mediaType.startsWith("audio/")) {
    return "audio";
  }
  if (mediaType.startsWith("application/") || mediaType.startsWith("text/")) {
    return "document";
  }

  return "unknown";
};

export const getAttachmentLabel = (data: AttachmentData): string => {
  if (data.type === "source-document") {
    return data.title || data.filename || "Source";
  }

  const category = getMediaCategory(data);
  return data.filename || (category === "image" ? "Image" : "Attachment");
};

const getImageAttachmentSrc = (data: AttachmentData, transport: ApiTransport): string | null => {
  const url = data.type === "file" ? imagePartUrl(data) : null;
  // A stored attachment is a node-relative path that needs the current base URL.
  // Null while the base URL is still being resolved — the preview falls back to
  // its icon for that one frame rather than requesting a broken src.
  return url && resolveAttachmentUrl(url, transport);
};

// ============================================================================
// Context
// ============================================================================

interface AttachmentContextValue {
  data: AttachmentData;
  mediaCategory: AttachmentMediaCategory;
  onRemove?: () => void;
}

const AttachmentContext = createContext<AttachmentContextValue | null>(null);

const useAttachmentContext = () => {
  const ctx = useContext(AttachmentContext);
  if (!ctx) {
    throw new Error("Attachment components must be used within <Attachment>");
  }
  return ctx;
};

// ============================================================================
// Attachments - Container
// ============================================================================

export type AttachmentsProps = HTMLAttributes<HTMLDivElement>;

/** Wraps onto more rows; sits at the end of the row (the person's side) by default. */
export const Attachments = ({ className, ...props }: AttachmentsProps) => (
  <div
    data-slot="attachments"
    className={cn("ml-auto flex w-fit flex-wrap items-start gap-2", className)}
    {...props}
  />
);

// ============================================================================
// Attachment - Item
// ============================================================================

export type AttachmentProps = HTMLAttributes<HTMLDivElement> & {
  data: AttachmentData;
  onRemove?: () => void;
};

export const Attachment = ({
  data,
  onRemove,
  className,
  children,
  ...props
}: AttachmentProps) => {
  const mediaCategory = getMediaCategory(data);

  const contextValue = useMemo<AttachmentContextValue>(
    () => ({ data, mediaCategory, onRemove }),
    [data, mediaCategory, onRemove]
  );

  return (
    <AttachmentContext.Provider value={contextValue}>
      <AttachmentRoot orientation="vertical" className={cn("w-24", className)} {...props}>
        {children}
      </AttachmentRoot>
    </AttachmentContext.Provider>
  );
};

// ============================================================================
// AttachmentPreview - Media preview
// ============================================================================

export type AttachmentPreviewProps = HTMLAttributes<HTMLDivElement> & {
  fallbackIcon?: ReactNode;
};

const ICONS: Record<AttachmentMediaCategory, typeof ImageIcon> = {
  image: ImageIcon,
  video: VideoIcon,
  audio: Music2Icon,
  source: GlobeIcon,
  document: FileTextIcon,
  unknown: PaperclipIcon,
};

export const AttachmentPreview = ({
  fallbackIcon,
  className,
}: AttachmentPreviewProps) => {
  const intl = useIntl();
  const { data, mediaCategory } = useAttachmentContext();
  const [imageOpen, setImageOpen] = useState(false);
  const openInSet = useContext(ImageSetContext);
  // Re-render once the base URL lands, so a stored attachment rendered before
  // the desktop port was known still gets its src.
  const [baseUrlReady, setBaseUrlReady] = useState(() => getBaseUrlSync() !== null);
  // A stored attachment is in the attachment store of the chat's machine.
  const transport = useChatTransport();
  const resolvedImageSrc = getImageAttachmentSrc(data, transport);
  // On web a stored attachment is served through the broker, which requires a
  // bearer header that an <img src> cannot carry (it never touches the patched
  // window.fetch, so the request arrives unauthenticated and gets a 401). Those
  // are downloaded and handed to the <img> as a blob: URL instead. Desktop talks
  // to localhost and keeps using the URL directly — its api token rides the
  // query string (resolveAttachmentUrl), which an <img src> can carry.
  const brokerMediaSrc =
    __APP_TARGET__ === "web" && data.type === "file" && isAttachmentUrl(data.url)
      ? resolvedImageSrc
      : null;
  const objectUrl = useAuthedObjectUrl(brokerMediaSrc);
  const localThumbnail = data.type === "file" && isAttachmentUrl(data.url) ? getAttachmentThumbnail(data.url) : undefined;
  const mediaSrc = (brokerMediaSrc ? objectUrl : resolvedImageSrc) ?? localThumbnail;

  useEffect(() => {
    if (baseUrlReady) return;
    let active = true;
    void getBaseUrl()
      .then(() => {
        if (active) setBaseUrlReady(true);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [baseUrlReady]);

  const textFile = mediaCategory === "document" && data.type === "file" ? data : undefined;
  const inlineText = textFile?.content;
  const textUrl = textFile?.mediaType?.startsWith("text/") ? textFile.url : undefined;
  const preview = useQuery({
    queryKey: ["attachment-text-preview", transport.nodeId ?? "local", textUrl],
    enabled: typeof inlineText !== "string" && !!textUrl && !textUrl.startsWith("file:"),
    queryFn: async () => {
      if (!textUrl) return "";
      const read = window.electronAPI?.readRemoteAttachment;
      if (read && /^https?:\/\//i.test(textUrl)) {
        const { bytes } = await read(textUrl, "text");
        return new TextDecoder().decode(bytes).slice(0, 200);
      }
      await transport.baseUrl();
      const resolved = resolveAttachmentUrl(textUrl, transport);
      if (!resolved) throw Error("Attachment unavailable");
      const response = await fetch(resolved);
      if (!response.ok) throw Error("Attachment unavailable");
      return (await response.text()).slice(0, 200);
    },
  });
  const textPreview = typeof inlineText === "string" ? inlineText.slice(0, 200) : preview.data;

  if (mediaCategory === "image" && mediaSrc) {
    return (
      <AttachmentMedia variant="image" className={className}>
        <Dialog open={imageOpen} onOpenChange={setImageOpen}>
          <DialogTrigger
            asChild
            onClick={(event) => {
              const url = data.type === "file" ? imagePartUrl(data) : null;
              if (url && openInSet?.(imageSrcKey(url), event.currentTarget)) event.preventDefault();
            }}
          >
            <button
              aria-label={intl.formatMessage(
                { id: "editor.images.preview", defaultMessage: "Preview {name}" },
                { name: data.filename || intl.formatMessage({ id: "channel.image.fallbackName", defaultMessage: "Image" }) },
              )}
              className="size-full cursor-zoom-in"
              type="button"
            >
              <img
                alt={data.filename || intl.formatMessage({ id: "channel.image.fallbackName", defaultMessage: "Image" })}
                className="size-full object-cover"
                height={96}
                loading="lazy"
                src={mediaSrc}
                width={96}
              />
            </button>
          </DialogTrigger>
          {imageOpen && <ImageViewer src={mediaSrc} filename={data.filename} />}
        </Dialog>
      </AttachmentMedia>
    );
  }

  if (mediaCategory === "video" && data.type === "file" && mediaSrc) {
    return (
      <AttachmentMedia variant="image" className={className}>
        <video className="size-full object-cover" muted src={mediaSrc} />
      </AttachmentMedia>
    );
  }

  if (mediaCategory === "document" && textPreview) {
    return (
      <AttachmentMedia className={cn("items-start justify-start p-1.5", className)}>
        <div className="size-full overflow-hidden font-mono text-[10px] leading-tight break-words whitespace-pre-wrap text-muted-foreground">
          {textPreview}
        </div>
      </AttachmentMedia>
    );
  }

  const Icon = ICONS[mediaCategory];
  return (
    <AttachmentMedia className={cn("text-muted-foreground", className)}>
      {fallbackIcon ?? <Icon />}
    </AttachmentMedia>
  );
};

// ============================================================================
// AttachmentRemove - Remove button
// ============================================================================

export type AttachmentRemoveProps = ComponentProps<typeof AttachmentAction> & {
  label?: string;
};

export const AttachmentRemove = ({
  label = "Remove",
  className,
  children,
  ...props
}: AttachmentRemoveProps) => {
  const { onRemove } = useAttachmentContext();

  if (!onRemove) {
    return null;
  }

  return (
    <AttachmentActions className="top-2.5 right-2.5">
      <AttachmentAction
        aria-label={label}
        className={cn(
          "rounded-full bg-background/80 opacity-0 backdrop-blur-sm transition-opacity group-hover/attachment:opacity-100 focus-visible:opacity-100 hover:bg-background",
          className
        )}
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        {...props}
      >
        {children ?? <XIcon />}
      </AttachmentAction>
    </AttachmentActions>
  );
};
