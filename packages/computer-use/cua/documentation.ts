import { CONFIRMATIONS_POLICY } from "./confirmations.ts";

export interface Documentation {
  core: string;
}

const COMMON_TYPES = `
type Vec2 = [x: number, y: number];
type ObservationOptions = { emit?: boolean }; // emit: false returns the result without showing it
type StateOptions = ObservationOptions & { disableDiffing?: boolean };`;

const APP_TYPES = `
type Direction = "up" | "down" | "left" | "right";
type MouseButton = "left" | "right" | "middle";

interface App {
  getAXState(options?: StateOptions & { query?: string; maxElements?: number; maxDepth?: number }): Promise<string>;
  getScreenshot(options?: ObservationOptions): Promise<Uint8Array>;
  getAXStateAndScreenshot(options?: StateOptions): Promise<{ state: string; screenshot?: Uint8Array }>;

  // A target is an element index from the latest state, or a point in screenshot pixels.
  click(target: number | Vec2, options?: { mouseButton?: MouseButton; clickCount?: number }): Promise<void>;
  drag(from: Vec2, to: Vec2): Promise<void>;
  scroll(target: number | Vec2, direction: Direction, pages?: number): Promise<void>;
  setValue(elementIndex: number, value: string): Promise<void>;
  pressKey(key: string): Promise<void>;
  typeText(text: string): Promise<void>;
  performSecondaryAction(elementIndex: number, action: string): Promise<void>;

  invokeMenu(path: string[]): Promise<void>; // e.g. ["File", "Save"]
  setWindowFrame(frame: { x: number; y: number; width: number; height: number }): Promise<Frame>;
  zoom(from: Vec2, to: Vec2, options?: ObservationOptions): Promise<Uint8Array>; // close-up of part of the window
  verifyState(expect: Expect[], options?: { timeoutMs?: number; stableSamples?: number }): Promise<{ status: string; results?: unknown[] }>;
  bringToFront(): Promise<void>; // last resort: takes the foreground from the user
  kill(): Promise<void>; // force-quit; press "super+q" first
}

type Expect =
  | { element: { selector: { role?: string; label_contains?: string }; exists?: true; value_equals?: string; enabled?: boolean; selected?: boolean } }
  | { window: { exists?: boolean } };
type AppInfo = { id: string; displayName?: string; lastUsedDate?: string; isRunning?: boolean };
type Frame = { x: number; y: number; width: number; height: number };`;

const BROWSER_TYPES = `
type BrowserInfo = { id: string; name: string; type: string };
type TabInfo = { id: string; browserId: string; title?: string; url?: string };

// Everything the selected browser's documentation lists for a tab, plus:
interface Tab {
  getAXState(options?: StateOptions): Promise<string>; // DOM snapshot
  getScreenshot(options?: ObservationOptions): Promise<Uint8Array>;
  getAXStateAndScreenshot(options?: StateOptions): Promise<{ state: string; screenshot: Uint8Array }>;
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
  getBrowser(options?: { id?: string; url?: string }): Promise<Browser>; // opens no tab
  createBrowserTab(browserId: string, url?: string, options?: { visible?: boolean; sessionName?: string }): Promise<Tab>;
  getTab(reference: string | { url: string }, options?: { browser?: string }): Promise<Tab>; // a tab that is already open
  listBrowsers(options?: ObservationOptions): Promise<BrowserInfo[]>;
  listTabs(options?: { browser?: string } & ObservationOptions): Promise<TabInfo[]>;
` : ""}};`;

const workflow = (example: string) => `## Workflow

- Keep the app or tab you get in a variable declared at the top level. It stays valid across calls and turns.
- Getting an app or a tab shows its state. After acting, read the state again before deciding what to do next, and take element indexes from that reading.
- Put several actions whose outcome you can predict, and the state reading after them, into one call. This is the main way to be quick:

\`\`\`js
${example}
\`\`\`

- Readings wait for the UI to settle by themselves. Do not add delays or timers before them. If a page or window is still loading when one returns, read again.
- A reading that reports no changes will report the same again until something is done. Take a screenshot instead when the text does not show what you need.
- Calls that show their result: \`getAXState\`, \`getScreenshot\`, \`getAXStateAndScreenshot\`, and every \`cua.get…\`, \`cua.list…\` and \`cua.createBrowserTab\`. Writing it again repeats it.
- Stop once the requested result is visible. Performing an action is not the same as it having worked: check that the state shows the outcome, and try another way if it does not.`;

const APPS = `## Desktop apps

- **Stay in the background.** Every action reaches its app directly, whether or not it is in front, so the user can keep working. Never raise a window as preparation. \`bringToFront()\` is for a window that really cannot be operated otherwise (minimised, on another Space) once the other ways below have failed.
- **Reading the state.** A row looks like \`- [12] AXButton "Save" = "value" [id=save enabled=false actions=[press]]\`. The number in brackets is the element index. A row without one is text to read. \`(selected)\` follows the role of a selected row. Lines in square brackets above the tree are about the tree itself, such as an input route that this window refuses.
- **Changes only.** A state shows what changed since the last one this conversation read: \`+\` added, \`~\` changed, \`-\` removed. Rows it does not list keep their index unless a \`Renumbered:\` line says otherwise. Pass \`{ disableDiffing: true }\` when you need the whole tree.
- **Large windows.** A reading covers about 250 elements and says \`PARTIAL TREE\` when it stopped early. \`{ query: "text" }\` searches the whole window and returns matching rows with their ancestors; \`maxElements\` and \`maxDepth\` change the limits.
- **Not on screen.** Rows scrolled out of view are usually missing, and acting on one that is listed can fail with \`element_outside_target_window\`. Make the window larger with \`setWindowFrame\`, which shows more rows at once, or scroll, then read again.
- Prefer element indexes to points. Use a screenshot and points when an element is missing from the tree or does not respond. A point is in pixels of the latest screenshot of that window.
- A refused or ineffective click on an element: read the state, then try the same control by point.
- \`setValue\` replaces the value of a field, slider, stepper or pop-up button (the option's title) in one step. \`typeText\` types at the focused field; a newline in it presses Return, which sends or submits in many apps. To change part of a field, write the whole new value with \`setValue\`.
- \`pressKey\` takes xdotool names: \`"a"\`, \`"Return"\`, \`"Tab"\`, \`"Escape"\`, \`"BackSpace"\`, \`"Page_Down"\`, \`"super+c"\`. It goes to the app, so it cannot trigger system-wide shortcuts.
- \`performSecondaryAction\` invokes an action the element's row lists in \`actions\` or \`custom_actions\`, such as \`"showmenu"\`. Do not guess names.
- Menu bar items are not in the window. Use \`invokeMenu(["File", "Save"])\`.
- \`verifyState\` waits for conditions on the window. A \`status\` of \`unknown\` never means success.
- If an app is not found by name, use its id from \`cua.listApps()\`. Do not list apps just to look up a name you already know.`;

const BROWSERS = `## Browsers

- Selecting a browser for the first time shows its documentation, which is the reference for tabs and Playwright locators. Read it before acting on a page.
- \`getAXState()\` of a tab is its DOM snapshot. Act on what it shows with the tab's Playwright locators; tabs have no element indexes.
- The browser and tab objects are the same ones \`agent.browsers\` gives.`;

const APP_EXAMPLE = `await app.click(42);
await app.typeText("hello");
await app.pressKey("Return");
await app.getAXState();`;

const TAB_EXAMPLE = `await tab.playwright.getByRole("textbox", { name: "Search" }).fill("hello");
await tab.playwright.getByRole("button", { name: "Search" }).click();
await tab.getAXState();`;

/** The documentation for what this session can do. */
export function buildDocumentation({ computer, browsers }: { computer: boolean; browsers: boolean }): Documentation {
  const types = [
    COMMON_TYPES,
    ...(computer ? [APP_TYPES] : []),
    ...(browsers ? [BROWSER_TYPES] : []),
    cuaDeclaration(computer, browsers),
  ].join("\n").trim();
  const core = [
    "# cua",
    `\`\`\`ts\n${types}\n\`\`\``,
    workflow(computer ? APP_EXAMPLE : TAB_EXAMPLE),
    ...(computer ? [APPS] : []),
    ...(browsers ? [BROWSERS] : []),
    ...(computer ? [CONFIRMATIONS_POLICY] : []),
  ].join("\n\n");
  return { core };
}
