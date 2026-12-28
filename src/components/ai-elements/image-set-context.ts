import { createContext } from 'react';

/**
 * Opens the image with this key in the viewer shared by the images around it,
 * which steps through all of them. False when it isn't one of them: the
 * thumbnail then opens a viewer of its own.
 */
export type OpenInImageSet = (key: string, opener: HTMLElement) => boolean;

/** Null outside a conversation (composer, board, channels). */
export const ImageSetContext = createContext<OpenInImageSet | null>(null);

/** A stable short key for an image by its URL: data URLs share their prefix, so take length + tail. */
export function imageSrcKey(src: string): string {
  return `src:${src.length}:${src.slice(-48)}`;
}
