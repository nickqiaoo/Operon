/**
 * What this device is called on the computer it pairs with: "iPhone", "iPad",
 * "Chrome on Windows". Enough to recognize it in a list; only ever a label.
 */
export function deviceName(userAgent = navigator.userAgent, touchPoints = navigator.maxTouchPoints): string {
  // An iPad asks for desktop sites by default and then calls itself a Mac. No Mac has a touch screen.
  if (/iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)) return 'iPad'
  if (/iPhone|iPod/.test(userAgent)) return 'iPhone'
  if (/Android/.test(userAgent)) return 'Android device'
  const system = /Windows/.test(userAgent)
    ? 'Windows'
    : /Macintosh/.test(userAgent)
      ? 'Mac'
      : /CrOS/.test(userAgent)
        ? 'ChromeOS'
        : /Linux/.test(userAgent)
          ? 'Linux'
          : ''
  // Order matters: Edge also says Chrome, and Chrome also says Safari.
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'Web browser'
  return system ? `${browser} on ${system}` : browser
}
