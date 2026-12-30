import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** An installed app as macOS shows it. */
export interface AppIdentity {
  name: string
  /** PNG data URL. */
  icon: string
}

/** Pixels: drawn at 16 to 20 CSS px, so 3x screens stay sharp. */
const ICON_SIZE = 64

/**
 * Asks macOS itself (NSWorkspace) rather than reading the bundle: it also knows
 * apps whose icon exists only in a compiled asset catalog, and apps outside
 * /Applications. The bundle id arrives as an argument, never as script text.
 */
const SCRIPT = `
ObjC.import('AppKit');
function run(argv) {
  const workspace = $.NSWorkspace.sharedWorkspace;
  const url = workspace.URLForApplicationWithBundleIdentifier($(argv[0]));
  if (url.isNil()) return '';
  const size = Number(argv[1]);
  const bitmap = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, size, size, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(bitmap));
  workspace.iconForFile(url.path).drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, size, size), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
  const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
  return JSON.stringify({
    name: $.NSFileManager.defaultManager.displayNameAtPath(url.path).js,
    icon: 'data:image/png;base64,' + png.base64EncodedStringWithOptions(0).js,
  });
}`

export function isBundleId(value: string): boolean {
  return value.length <= 255 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value)
}

const identities = new Map<string, Promise<AppIdentity | null>>()

/** Null when the app is not installed here, or this is not a Mac. */
export function appIdentity(bundleId: string): Promise<AppIdentity | null> {
  if (process.platform !== 'darwin' || !isBundleId(bundleId)) return Promise.resolve(null)
  let identity = identities.get(bundleId)
  if (!identity) {
    identity = readAppIdentity(bundleId).catch((error: unknown) => {
      console.warn('[app-icons] no icon for', bundleId, error)
      return null
    })
    identities.set(bundleId, identity)
    // Not installed, or a failed read: may be there next time.
    void identity.then((found) => {
      if (!found) identities.delete(bundleId)
    })
  }
  return identity
}

async function readAppIdentity(bundleId: string): Promise<AppIdentity | null> {
  const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT, bundleId, String(ICON_SIZE)], {
    timeout: 10_000,
    maxBuffer: 4 * 1024 * 1024,
  })
  return stdout.trim() ? (JSON.parse(stdout) as AppIdentity) : null
}
