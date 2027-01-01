/**
 * The app's body-level stacking layers, lowest first. Everything that portals to
 * `<body>` competes on these numbers alone, so each layer gets its own band:
 *
 * - `HOST_SURFACE` (40): the Electron `<webview>` and xterm containers. They sit
 *   over in-tree placeholders, and must stay under every host overlay so a menu
 *   or dialog covers them through plain stacking (no "hide on overlay" hack).
 * - `FULL_PAGE` (41): Settings, above host surfaces and below its dialogs.
 * - 50: Radix overlays (dialog, popover, select, dropdown, tooltip, hover card),
 *   set as `z-50` in `src/components/ui/*`. Several of them open from inside a
 *   dialog; equal z-index plus later portal order puts the newer one on top, so
 *   call sites never need their own `z-[80]`.
 * - 60+: web-build chrome that floats above everything (the update prompt, the
 *   sign-in footer, the request progress bar). The install prompt is at 49: it
 *   can wait, and must not cover a dialog's buttons.
 */
export const Z_HOST_SURFACE = 40
/** Base of the page stack; with at most a handful of page kinds it never reaches 50. */
export const Z_FULL_PAGE = 41
