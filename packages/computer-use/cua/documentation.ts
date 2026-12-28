import { CONFIRMATIONS_POLICY } from "./confirmations.ts";

export interface Documentation {
  core: string;
}

const COMMON_TYPES = `
type Vec2 = [x: number, y: number];
type ObservationOptions = { emit?: boolean }; // emit: false returns the result without showing it
type StateOptions = ObservationOptions & { disableDiffing?: boolean };
type Direction = "up" | "down" | "left" | "right";
type MouseButton = "left" | "right" | "middle";
type PasteOptions = { format?: "text" | "md" | "html" }; // "md" inserts the Markdown source`;

const appTypes = (mac: boolean) => `
interface App {
  getAXState(options?: StateOptions & { query?: string; maxElements?: number; maxDepth?: number }): Promise<string>;
  getScreenshot(options?: ObservationOptions): Promise<Uint8Array>;
  getAXStateAndScreenshot(options?: StateOptions): Promise<{ state: string; screenshot?: Uint8Array }>;

  // A target is an element index from the latest state, or a point in screenshot pixels.
  click(target: number | Vec2, options?: { mouseButton?: MouseButton; clickCount?: number; key?: string }): Promise<void>;
  drag(from: Vec2, to: Vec2): Promise<void>;
  scroll(target: number | Vec2, direction: Direction, pages?: number): Promise<void>;
  setValue(elementIndex: number, value: string): Promise<void>;
  pressKey(key: string): Promise<void>;
  typeText(text: string, elementIndex?: number): Promise<void>; // at the focused field unless one is given
  paste(text: string): Promise<void>; // plain text, all at once
  performSecondaryAction(elementIndex: number, action: string): Promise<void>;

  invokeMenu(path: string[]): Promise<void>; // e.g. ["File", "Save"]
  setWindowFrame(frame: { x: number; y: number; width: number; height: number }): Promise<Frame>;
  zoom(from: Vec2, to: Vec2, options?: ObservationOptions): Promise<Uint8Array>; // close-up of part of the window
  verifyState(expect: Expect[], options?: { timeoutMs?: number; stableSamples?: number }): Promise<{ status: string; results?: unknown[] }>;
  bringToFront(): Promise<void>; // last resort: takes the foreground from the user
  kill(): Promise<void>; // force-quit; press "${mac ? "super+q" : "alt+F4"}" first
}

type Expect =
  | { element: { selector: { role?: string; label_contains?: string }; exists?: true; value_equals?: string; enabled?: boolean; selected?: boolean } }
  | { window: { exists?: boolean } };
type AppInfo = { id: string; displayName?: string; lastUsedDate?: string; isRunning?: boolean };
type Frame = { x: number; y: number; width: number; height: number };`;

const BROWSER_TYPES = `
type BrowserInfo = { id: string; name: string; family?: string; type: string };
type TabInfo = { id: string; browserId: string; title?: string; url?: string };

// Everything the selected browser's documentation lists for a tab, plus:
interface Tab {
  readonly id: string;
  getAXState(options?: StateOptions): Promise<string>;
  getScreenshot(options?: ObservationOptions): Promise<Uint8Array>;
  getAXStateAndScreenshot(options?: StateOptions): Promise<{ state: string; screenshot: Uint8Array }>;

  // A target is an element index from the latest state, or a point in screenshot pixels.
  click(target: number | Vec2, options?: { mouseButton?: MouseButton; clickCount?: number; key?: string; durationMs?: number }): Promise<void>;
  move(target: number | Vec2): Promise<void>; // hover
  drag(from: Vec2, to: Vec2): Promise<void>;
  scroll(target: number | Vec2, direction: Direction, pages?: number): Promise<void>;
  setValue(elementIndex: number, value: string): Promise<void>;
  selectText(elementIndex: number, text: string, options?: { prefix?: string; suffix?: string; selectionType?: "text" | "cursor_before" | "cursor_after" }): Promise<void>;
  performSecondaryAction(elementIndex: number, action: string): Promise<void>;
  // The element comes first here, and is focused. null: whatever is focused now.
  typeText(elementIndex: number | null, text: string): Promise<void>;
  pressKey(elementIndex: number | null, key: string, options?: { durationMs?: number }): Promise<void>;
  paste(elementIndex: number | null, text: string, options?: PasteOptions): Promise<void>;
}`;

const cuaDeclaration = (computer: boolean, browsers: boolean) => `
declare const cua: {
  getState(options?: ObservationOptions): Promise<{ apps: AppInfo[]; browsers: Array<BrowserInfo & { tabs: TabInfo[] }>; errors?: string[] }>;
  rewriteDocumentation(): Promise<void>;
${computer ? `
  getApp(app: string): Promise<App>; // name, bundle id or path; opened in the background if it is not running
  listApps(options?: ObservationOptions): Promise<AppInfo[]>; // installed apps too; getState lists the running ones
  computer: {
    target: "mac" | "windows" | "linux";
    getScreenSize(): Promise<{ width: number; height: number; scaleFactor: number }>;
    getDesktopState(options?: ObservationOptions): Promise<Uint8Array>; // whole screen; asks the user
    clipboardRead(input?: { includeText?: boolean }): Promise<{ types: string[]; text?: string }>; // includeText asks the user
    clipboardWrite(input: { text?: string; imagePath?: string; filePath?: string }): Promise<{ types: string[] }>; // exactly one; asks the user
  };
` : ""}${browsers ? `
  getBrowser(options?: { id?: string; url?: string }): Promise<Browser>; // by id, family ("chrome", "edge") or type; opens no tab
  createBrowserTab(browserId: string, url?: string, options?: { visible?: boolean; sessionName?: string }): Promise<Tab>;
  getTab(reference: string | { url: string }, options?: { browser?: string }): Promise<Tab>; // a tab that is already open
  listBrowsers(options?: ObservationOptions): Promise<BrowserInfo[]>;
  listTabs(options?: { browser?: string } & ObservationOptions): Promise<TabInfo[]>;
` : ""}};`;

const workflow = (example: string) => `## Workflow

- Keep the app or tab you get in a variable declared at the top level. It stays valid across calls and turns. Element indexes and points do not outlive a turn: read the state again at the start of the next one.
- Getting an app or a tab shows its state. After acting, read the state again before deciding what to do next, and take element indexes from that reading.
- Put several actions whose outcome you can predict, and the state reading after them, into one call. This is the main way to be quick:

\`\`\`js
${example}
\`\`\`

- Readings wait for the UI to settle by themselves. Do not add delays or timers before them. If a page or window is still loading when one returns, read again.
- A reading that reports no changes will report the same again until something is done. Take a screenshot instead when the text does not show what you need.
- Calls that show their result: \`getAXState\`, \`getScreenshot\`, \`getAXStateAndScreenshot\`, and every \`cua.get…\`, \`cua.list…\` and \`cua.createBrowserTab\`. Writing it again repeats it.
- Stop once the requested result is visible. Performing an action is not the same as it having worked: check that the state shows the outcome, and try another way if it does not.`;

const MAC_BACKGROUND = `- **Stay in the background.** Every action reaches its app directly, whether or not it is in front, so the user can keep working. Never raise a window as preparation. \`bringToFront()\` is for a window that really cannot be operated otherwise (minimised, on another Space) once the other ways below have failed.
- **The user goes first.** An action is refused with nothing done while they are using that app, or when they did something in it since your last reading. Wait as long as the error says, read the state again and go on from what it shows: what they changed is what they want. If they pressed Escape there, they stopped you for this turn.`;

/** Windows and Linux: many apps take input only in front, which the engine sees
 *  to, and nothing there tells what the user is doing in an app. */
const OTHER_BACKGROUND = `- **Stay in the background.** Actions reach their app without raising it where the app allows that. Where it does not, the window comes to the front for the moment of the action and the user's window comes back, all by itself. Never raise a window as preparation. \`bringToFront()\` is for a window that really cannot be operated otherwise, such as a minimised one, once the other ways below have failed.
- **Disturb the user little.** They may be typing in another window. Prefer \`setValue\` and clicks on an element index, which most apps take in the background, to keys, typing and points, and \`paste\` to typing a long text.`;

const apps = (mac: boolean) => `## Desktop apps

${mac ? MAC_BACKGROUND : OTHER_BACKGROUND}
- **Reading the state.** A row looks like \`- [12] AXButton "Save" = "value" [id=save enabled=false actions=[press]]\`. The number in brackets is the element index. A row without one is text to read. \`(selected)\` follows the role of a selected row. Lines in square brackets above the tree are about the tree itself, such as an input route that this window refuses.
- **Changes only.** A state shows what changed since the last one this conversation read: \`+\` added, \`~\` changed, \`-\` removed. Rows it does not list keep their index unless a \`Renumbered:\` line says otherwise. Pass \`{ disableDiffing: true }\` when you need the whole tree.
- **Large windows.** A reading covers about 250 elements and says \`PARTIAL TREE\` when it stopped early. \`{ query: "text" }\` searches the whole window and returns matching rows with their ancestors; \`maxElements\` and \`maxDepth\` change the limits.
- **Not on screen.** Rows scrolled out of view are usually missing, and acting on one that is listed can fail with \`element_outside_target_window\`. Make the window larger with \`setWindowFrame\`, which shows more rows at once, or scroll, then read again.
- Prefer element indexes to points. Use a screenshot and points when an element is missing from the tree or does not respond. A point is in pixels of the latest screenshot of that window.
- A refused or ineffective click on an element: read the state, then try the same control by point.
- \`setValue\` replaces the value of a field, slider, stepper or pop-up button (the option's title) in one step. \`typeText\` types at the focused field; a newline in it presses Return, which sends or submits in many apps. \`paste\` inserts several lines without that, and puts the user's clipboard back. To change part of a field, write the whole new value with \`setValue\`.
- \`pressKey\` takes xdotool names: \`"a"\`, \`"Return"\`, \`"Tab"\`, \`"Escape"\`, \`"BackSpace"\`, \`"Page_Down"\`, ${mac ? '\`"super+c"\`' : '\`"ctrl+c"\`, \`"alt+F4"\`'}. ${mac ? "It goes to the app, so it cannot trigger system-wide shortcuts." : "It is for the shortcuts of the app, which use ctrl here and not super, and not for those of the desktop."}
- \`click([x, y], { key: "shift" })\` holds modifier keys around a click, for selecting a range or several items. It takes a point from a screenshot, not an element index, and the window comes to the front for a moment.
- \`performSecondaryAction\` invokes an action the element's row lists in \`actions\` or \`custom_actions\`, such as \`"showmenu"\`. Do not guess names.
- ${mac ? "Menu bar items are not in the window. Use" : "For an item of the menu bar, use"} \`invokeMenu(["File", "Save"])\`.
- \`verifyState\` waits for conditions on the window. A \`status\` of \`unknown\` never means success.
- If an app is not found by name, use its id from \`cua.listApps()\`. Do not list apps just to look up a name you already know.`;

const BROWSERS = `## Browsers

- Selecting a browser for the first time shows its documentation, which is the reference for tabs and Playwright locators. Read it before acting on a page.
- Read a page with \`getAXState()\` and act on it by element index. Reading again shows only what changed: \`+\` added, \`~\` changed, \`Removed:\` gone.
- \`typeText\`, \`pressKey\` and \`paste\` of a tab take the element first, or \`null\` for the one that is focused.
- An MCP App's tab has no element indexes. Its state is a DOM snapshot, and its Playwright locators do the acting.
- A click can open its page in a new tab, and the tab you clicked in then stays as it was. Find the new one with \`cua.listTabs()\` and take it with \`cua.getTab(id)\`.
- Tabs you open close when your turn ends. Call \`tab.markDeliverable()\` on a page the user asked to see or keep, and \`tab.markHandoff()\` on one your next turn has to continue from.
- The browser and tab objects are the same ones \`agent.browsers\` gives.`;

const APP_EXAMPLE = `await app.click(42);
await app.typeText("hello");
await app.pressKey("Return");
await app.getAXState();`;

const TAB_EXAMPLE = `await tab.setValue(12, "hello");
await tab.pressKey(12, "Return");
await tab.getAXState();`;

/** The documentation for what this session can do, on the platform it runs on. */
export function buildDocumentation(
  { computer, browsers, platform = process.platform }: { computer: boolean; browsers: boolean; platform?: NodeJS.Platform },
): Documentation {
  const mac = platform === "darwin";
  const types = [
    COMMON_TYPES,
    ...(computer ? [appTypes(mac)] : []),
    ...(browsers ? [BROWSER_TYPES] : []),
    cuaDeclaration(computer, browsers),
  ].join("\n").trim();
  const core = [
    "# cua",
    `\`\`\`ts\n${types}\n\`\`\``,
    workflow(computer ? APP_EXAMPLE : TAB_EXAMPLE),
    ...(computer ? [apps(mac)] : []),
    ...(browsers ? [BROWSERS] : []),
    CONFIRMATIONS_POLICY,
  ].join("\n\n");
  return { core };
}
