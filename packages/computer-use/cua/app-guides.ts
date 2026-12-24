/**
 * What to know about particular Mac apps before operating them: behaviour the
 * accessibility tree does not show and that a first attempt gets wrong. Shown
 * in front of the app's first state in a conversation.
 *
 * Only put here what cannot be read off the window. How to click and type in
 * general belongs in ./documentation.ts.
 */
const GUIDES: Record<string, string> = {
  "com.tinyspeck.slackmacgap": `## Slack

- Text typed while no field has the focus goes into the message box. Check that the field you mean is focused before you type or press Return, or a message can be sent by accident.
- Write a message with \`setValue\` or \`paste\`. A newline in \`typeText\` presses Return, which sends what has been typed so far. Read the box back before sending.
- Markdown written this way stays as plain characters. Press \`"super+shift+f"\` in the message box to turn it into formatting.
- Whether Return or Shift+Return sends is a setting. Once a channel's message box has some text, a hint below it names the keys that add a new line; the other combination sends. Threads and edits show no hint.
- When the state does not match what you expect, trust a screenshot.`,

  "notion.id": `## Notion

- A page is made of blocks. Clicking or Escape can select a whole block instead of placing the cursor; press Return to edit the selected block.
- In a new page, type the title, then press Return to start the body.
- Type one line at a time and press Return after each. Markdown at the start of a line becomes formatting, except that \`>\` makes a toggle and \`|\` makes a quote.
- Return at the end of a list item starts the next one with its marker, so do not type the marker again. Return on an empty item ends the list.
- In a code block Return adds a line and \`"shift+Return"\` leaves the block. In a quote it is the other way round.
- "New page", "List", "To-do" and the text of an empty line are placeholders. Type over them; do not try to select or delete them.
- \`"super+a"\` selects the text of the current block, and pressed again every block of the page. In an empty block it selects the whole page at once: look before you delete or type.`,

  "com.spotify.client": `## Spotify

- Playback and search results update a moment after an action. If the state still shows the old track, "paused" or no results, read it again before repeating the action: a second press undoes the first.
- Focus the search field before pressing Return. Elsewhere, Return and Space control playback.`,

  "com.apple.Music": `## Music

- To search, click Search in the sidebar and use \`setValue\` on its field. It searches by itself; read the state again if the results are not there yet. The filter field above a list only filters that list.
- If Search is missing from the sidebar, scroll the sidebar to the top.
- Double-click a track to play it. "Play Next" and "Play Last" are in its More menu, or in its context menu.
- A sidebar item can open on a page inside it. The back button leads to its first page.`,

  "com.apple.clock": `## Clock

- Timer: look at its state first. If one is running or paused, tell the user before replacing it. For hours, minutes and seconds in turn, click the field and type at most two digits; \`setValue\` does not work there. The longest timer is 23:59:59.
- Alarm: set the time with \`setValue\`, in the format the field already shows. AM and PM follow from it. The seven day toggles are Sunday to Saturday.
- World Clock: the clocks the user has are the list, not the places named on the map.`,

  "com.apple.iWork.Numbers": `## Numbers

- One click selects a cell to type into an empty one or add to its contents. Three clicks (\`clickCount: 3\`) select the old contents, so that typing replaces them.
- A whole row can be typed at once with a tab character between cells. Type one row, or one formula, per call.
- A value is kept as soon as it is typed. A checkbox cell takes 0 or 1.`,

  "com.apple.ScreenContinuity": `## iPhone Mirroring

- \`"super+1"\` is the Home Screen, \`"super+2"\` the App Switcher and \`"super+3"\` Spotlight, which is the quickest way to open an app.
- The phone's screen is an image: work from screenshots and points. Click the middle of an app's icon, not its name.
- Move through lists and pages with \`scroll\`, not \`drag\`.`,
};

/** The guide for an app, by its bundle id. */
export function appGuide(bundleIdentifier: string | undefined): string | undefined {
  return bundleIdentifier != null && Object.hasOwn(GUIDES, bundleIdentifier) ? GUIDES[bundleIdentifier] : undefined;
}
