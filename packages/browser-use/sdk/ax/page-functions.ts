/**
 * What runs inside the page, as source text for `Runtime.callFunctionOn`.
 *
 * Text rather than functions so that neither type stripping nor the bundler can
 * change what is sent. Each one is called with the element as `this` and shares
 * the helpers in `PRELUDE`; none of them leaves anything behind on the page.
 */

const PRELUDE = `
const elementOf = (node) => node.nodeType === 1 ? node : node.parentElement;
const parentOf = (node) => node.assignedSlot || node.parentNode || (node.host ?? null);
const isWithin = (inner, outer) => {
  for (let node = inner; node; node = parentOf(node)) if (node === outer) return true;
  return false;
};
const deepest = (doc, x, y) => {
  let hit = doc.elementFromPoint(x, y);
  while (hit && hit.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
};
const activeOf = (doc) => {
  let active = doc.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
  return active;
};
const describe = (el) => {
  const label = (el.getAttribute("aria-label") || el.innerText || "").trim().replace(/\\s+/g, " ").slice(0, 60);
  return el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (label ? ' "' + label + '"' : "");
};
const view = (el) => el.ownerDocument.defaultView;
const isEditable = (el) => el.isContentEditable
  || el.tagName === "TEXTAREA"
  || (el.tagName === "INPUT" && !/^(?:button|submit|reset|image|checkbox|radio|file|hidden|range|color)$/i.test(el.type));
`

const asFunction = (parameters: string, body: string): string => `function (${parameters}) { ${PRELUDE} ${body} }`

/**
 * Where to put the pointer: a point of the element, in its own frame's viewport,
 * that really hits it.
 *
 * Returns `{ point }`, `{ covered }` with what is on top of it, or `{ hidden }`
 * when it has no box at all. `scroll` brings it to the middle first.
 */
export const LOCATE = asFunction(
  'scroll',
  `
  const el = elementOf(this);
  if (!el || !el.isConnected) return { gone: true };
  if (el.matches(":disabled")) return { disabled: true };
  if (scroll) el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  const win = view(el);
  const doc = el.ownerDocument;
  const width = doc.documentElement.clientWidth || win.innerWidth;
  const height = Math.max(doc.documentElement.clientHeight, 0) || win.innerHeight;
  const size = { width: win.innerWidth, height: win.innerHeight };
  const rectsOf = (node) => {
    if (node.nodeType === 1) return [...node.getClientRects()];
    const range = doc.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()];
  };
  const labels = el.labels ? [...el.labels] : [];
  const boxes = (node) => rectsOf(node).filter((r) => r.width > 0 && r.height > 0);
  let rects = boxes(this);
  if (rects.length === 0) rects = labels.flatMap(boxes);
  // An element with display: contents has the boxes of what is in it.
  if (rects.length === 0 && this.nodeType === 1) rects = [...this.children].flatMap(boxes);
  if (rects.length === 0) return { hidden: true, size };
  const accepts = (hit) => {
    if (isWithin(hit, el) || isWithin(el, hit)) return true;
    const label = hit.closest("label");
    return !!label && (labels.includes(label) || label.contains(el));
  };
  let covered;
  let outside = true;
  for (const r of rects.sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 6)) {
    const left = Math.max(r.left, 0), right = Math.min(r.right, width);
    const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, height);
    if (right - left < 1 || bottom - top < 1) continue;
    outside = false;
    for (const [fx, fy] of [[.5, .5], [.25, .5], [.75, .5], [.5, .25], [.5, .75], [.1, .5], [.9, .5]]) {
      const x = left + (right - left) * fx, y = top + (bottom - top) * fy;
      const hit = deepest(doc, x, y);
      if (hit && accepts(hit)) return { point: { x, y }, size };
      if (hit && !covered) covered = describe(hit);
    }
  }
  return outside ? { outside: true, size } : { covered: covered || "something else", size };
`,
)

/** Whether a point of a frame is really that frame, and not something over it. */
export const HITS = asFunction(
  'x, y',
  `
  const hit = deepest(this.ownerDocument, x, y);
  return hit && (isWithin(hit, this) || isWithin(this, hit)) ? null : hit ? describe(hit) : "something else";
`,
)

/** Resolve once the pointer moves in the element's own frame: true, or false after
 *  `limit` ms without. */
export const POINTER_ARRIVES = asFunction(
  'limit',
  `
  const win = view(elementOf(this));
  return new Promise((resolve) => {
    const done = (arrived) => { win.removeEventListener("mousemove", seen, true); clearTimeout(timer); resolve(arrived); };
    const seen = (event) => { if (event.isTrusted) done(true); };
    const timer = setTimeout(() => done(false), limit);
    win.addEventListener("mousemove", seen, true);
  });
`,
)

/** Click without a pointer, for a control the page keeps out of sight. */
export const ACTIVATE = asFunction(
  '',
  `
  const el = elementOf(this);
  if (typeof el.focus === "function") el.focus({ preventScroll: true });
  el.click();
`,
)

/** Focus for typing. False when the element cannot take it. */
export const FOCUS = asFunction(
  '',
  `
  const el = elementOf(this);
  const doc = el.ownerDocument;
  const inside = () => { const active = activeOf(doc); return !!active && active !== doc.body && isWithin(active, el); };
  if (inside()) return true;
  let target = el;
  if (!el.matches("input,textarea,select,button,a[href],[tabindex],[contenteditable]") && !el.isContentEditable) {
    target = el.querySelector("input:not([type=hidden]),textarea,select,[contenteditable=''],[contenteditable=true]") || el;
  }
  target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  target.focus({ preventScroll: true });
  // Focus by script leaves the caret in front of what is there; typing adds to it.
  if (inside()) {
    if (target.isContentEditable) {
      const selection = view(target).getSelection();
      if (!selection.rangeCount || !isWithin(selection.anchorNode, target) || (selection.isCollapsed && selection.anchorOffset === 0)) {
        selection.selectAllChildren(target);
        selection.collapseToEnd();
      }
    } else if (isEditable(target)) {
      try { target.setSelectionRange(target.value.length, target.value.length); } catch {}
    }
  }
  return inside();
`,
)

/**
 * Give a form control a value. Returns what is left for the pointer to do
 * (`{ click }`) or for the keyboard (`{ type }`), or what stands in the way.
 */
export const SET_VALUE = asFunction(
  'value',
  `
  const el = elementOf(this);
  const win = view(el);
  const fire = (type, Type = win.Event, init = {}) =>
    el.dispatchEvent(new Type(type, { bubbles: true, composed: true, ...init }));
  if (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true") return { error: "It is disabled." };
  const role = el.getAttribute("role");
  const wanted = /^(?:1|true|on|yes)$/i.test(value) ? true : /^(?:0|false|off|no)$/i.test(value) ? false : undefined;
  const isCheck = (el.tagName === "INPUT" && /^(?:checkbox|radio)$/.test(el.type)) || /^(?:checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(role || "");
  if (isCheck) {
    if (wanted === undefined) return { error: 'It takes "1" or "0".' };
    const checked = el.tagName === "INPUT" ? el.checked && !el.indeterminate : el.getAttribute("aria-checked") === "true";
    if (checked === wanted) return {};
    if (!wanted && (el.type === "radio" || role === "radio")) return { error: "A radio button is cleared by choosing another one." };
    return { click: true };
  }
  if (role === "tab") {
    if (wanted !== true) return { error: 'It takes "1", to select it.' };
    return el.getAttribute("aria-selected") === "true" ? {} : { click: true };
  }
  if (el.tagName === "SELECT") {
    const options = [...el.options];
    const label = (option) => (option.label || option.text).trim().replace(/\\s+/g, " ");
    const named = value.trim().replace(/\\s+/g, " ");
    let found = options.filter((option) => option.value === value);
    if (found.length !== 1) {
      const byLabel = options.filter((option) => label(option) === named);
      if (byLabel.length > 0) found = byLabel;
    }
    if (found.length === 0) found = options.filter((option) => label(option).toLowerCase() === named.toLowerCase());
    if (found.length !== 1) {
      const known = options.slice(0, 40).map((option) => JSON.stringify(label(option))).join(", ");
      return { error: (found.length === 0 ? "It has no such option." : "Several options are called that.") + " Options: " + known + (options.length > 40 ? ", …" : "") };
    }
    if (found[0].disabled) return { error: "That option is disabled." };
    el.focus({ preventScroll: true });
    if (!found[0].selected || (el.multiple && el.selectedOptions.length !== 1)) {
      if (el.multiple) for (const option of options) option.selected = option === found[0];
      else el.value = found[0].value, el.selectedIndex = found[0].index;
      fire("input"); fire("change");
    }
    return {};
  }
  if (el.isContentEditable) return { type: true };
  let field = el;
  if (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA") {
    field = el.querySelector("input:not([type=hidden]),textarea");
    if (!field) {
      const editable = el.querySelector("[contenteditable=''],[contenteditable=true]");
      return editable ? { type: true } : { error: "It has no value that can be set. Operate it with click or pressKey." };
    }
  }
  if (field.type === "file") return { error: "Files are chosen through tab.playwright.waitForEvent(\\"filechooser\\")." };
  if (field.matches(":disabled")) return { error: "It is disabled." };
  if (field.readOnly) return { error: "It is read-only." };
  field.focus({ preventScroll: true });
  const target = field;
  const send = (type, Type, init) => target.dispatchEvent(new Type(type, { bubbles: true, composed: true, ...init }));
  const keyboard = { key: "Unidentified", cancelable: true };
  const typed = isEditable(target);
  if (typed) send("keydown", win.KeyboardEvent, keyboard);
  // The prototype's own setter: frameworks replace the one on the element to
  // notice changes, and take a value set through it for one they made themselves.
  const proto = target.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(target, value);
  if (value !== "" && target.value === "") {
    if (typed) send("keyup", win.KeyboardEvent, keyboard);
    const format = { date: "2026-01-31", time: "13:45", "datetime-local": "2026-01-31T13:45", month: "2026-01", week: "2026-W05", number: "12.5", color: "#336699" }[target.type];
    return { error: "It did not take that value." + (format ? " It is written like " + format + "." : "") };
  }
  if (typed) send("input", win.InputEvent, { inputType: "insertReplacementText", data: value });
  else send("input", win.Event, {});
  if (typed) send("keyup", win.KeyboardEvent, keyboard);
  send("change", win.Event, {});
  return {};
`,
)

/** Choose an option of a closed native select, which has no box to click. */
export const CHOOSE_OPTION = asFunction(
  '',
  `
  const el = elementOf(this);
  const select = el.tagName === "OPTION" && el.closest("select");
  if (!select) return false;
  if (el.disabled || select.disabled) return "disabled";
  select.focus({ preventScroll: true });
  if (select.multiple) el.selected = !el.selected;
  else if (el.selected) return true;
  else select.selectedIndex = el.index;
  for (const type of ["input", "change"]) select.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  return true;
`,
)

/** Select everything in the focused editor, ready to be replaced. */
export const SELECT_CONTENTS = asFunction(
  '',
  `
  let el = elementOf(this);
  if (!el.isContentEditable) el = el.querySelector("[contenteditable=''],[contenteditable=true]") || el;
  el.focus({ preventScroll: true });
  const selection = view(el).getSelection();
  selection.selectAllChildren(el);
  return !selection.isCollapsed;
`,
)

/** Select text, or put the caret next to it. Returns an error, or null. */
export const SELECT_TEXT = asFunction(
  'text, prefix, suffix, type',
  `
  let el = elementOf(this);
  if (!isEditable(el)) el = el.querySelector("textarea,input,[contenteditable=''],[contenteditable=true]") || el;
  const isField = el.tagName === "INPUT" || el.tagName === "TEXTAREA";
  const doc = el.ownerDocument;
  const nodes = [];
  let content = "";
  if (isField) content = el.value;
  else {
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let block = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      // A new paragraph is a line break to whoever reads it.
      let own = node.parentElement;
      while (own && own !== el && getComputedStyle(own).display.startsWith("inline")) own = own.parentElement;
      if (block && own !== block) content += "\\n";
      block = own;
      nodes.push({ node, start: content.length });
      content += node.data;
    }
  }
  const matches = [];
  const whole = prefix + text + suffix;
  for (let at = content.indexOf(whole); at >= 0; at = content.indexOf(whole, at + 1)) matches.push(at + prefix.length);
  if (matches.length === 0) return "The text is not in this element.";
  if (matches.length > 1) return "The text occurs " + matches.length + " times. Tell them apart with prefix or suffix.";
  let start = matches[0], end = start + text.length;
  if (type === "cursor_before") end = start;
  if (type === "cursor_after") start = end;
  if (isField) {
    el.focus({ preventScroll: true });
    try { el.setSelectionRange(start, end); } catch { return "Text in this kind of field cannot be selected."; }
    return null;
  }
  const locate = (offset, atEnd) => {
    let found = nodes[0];
    for (const entry of nodes) if (atEnd ? entry.start < offset : entry.start <= offset) found = entry;
    return [found.node, Math.min(Math.max(offset - found.start, 0), found.node.length)];
  };
  if (typeof el.focus === "function") el.focus({ preventScroll: true });
  const range = doc.createRange();
  range.setStart(...locate(start, type === "cursor_after"));
  range.setEnd(...locate(end, type !== "cursor_before"));
  const selection = view(el).getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  (range.startContainer.parentElement || el).scrollIntoView({ block: "nearest", behavior: "instant" });
  return null;
`,
)

const SCROLLER = `
  const scrollerOf = (start) => {
    const horizontal = direction === "left" || direction === "right";
    for (let node = start; node; node = parentOf(node)) {
      if (node.nodeType !== 1 || node === node.ownerDocument.scrollingElement || node === node.ownerDocument.body) continue;
      const style = getComputedStyle(node);
      const flow = horizontal ? style.overflowX : style.overflowY;
      const room = horizontal ? node.scrollWidth - node.clientWidth : node.scrollHeight - node.clientHeight;
      if (room > 1 && /auto|scroll|overlay/.test(flow)) return node;
    }
    return start.ownerDocument.scrollingElement || start.ownerDocument.documentElement;
  };
  const measure = (scroller) => {
    const win = view(scroller);
    const page = scroller === scroller.ownerDocument.scrollingElement || scroller === scroller.ownerDocument.documentElement;
    return {
      width: page ? win.innerWidth : scroller.clientWidth,
      height: page ? win.innerHeight : scroller.clientHeight,
      left: scroller.scrollLeft, top: scroller.scrollTop,
    };
  };
`

/** How far a page of scrolling is around this element, and where it stands. */
export const SCROLL_AROUND = asFunction('direction', `${SCROLLER} return measure(scrollerOf(elementOf(this)));`)

/** The same at a point; called on the document. */
export const SCROLL_AT = asFunction(
  'direction, x, y',
  `
  ${SCROLLER}
  const hit = deepest(this, x, y);
  // Inside another frame only that frame could say; a page of this one is close.
  return hit ? { ...measure(scrollerOf(hit)), frame: /^I?FRAME$/.test(hit.tagName) } : null;
`,
)

/** Hand pasted content to the page as a paste event does. True when the page
 *  took it from there. Called on the element, or on the document for whatever is
 *  focused; null when that is inside a frame this cannot reach. */
export const PASTE = asFunction(
  'text, html',
  `
  let target = this;
  let doc = this.nodeType === 9 ? this : this.ownerDocument;
  for (;;) {
    target = activeOf(doc) || doc.body;
    if (!/^I?FRAME$/.test(target.tagName)) break;
    let inner = null;
    try { inner = target.contentDocument; } catch {}
    if (!inner) return null;
    doc = inner;
  }
  const win = view(target);
  const data = new win.DataTransfer();
  data.setData("text/plain", text);
  if (html !== null) data.setData("text/html", html);
  const event = new win.ClipboardEvent("paste", { bubbles: true, cancelable: true, composed: true, clipboardData: data });
  if (!target.dispatchEvent(event)) return true;
  // The page left it to the browser, and a made-up event has no such effect.
  // A page may forbid markup from scripts; its plain text is inserted then.
  try { if (html !== null && target.isContentEditable) return doc.execCommand("insertHTML", false, html); } catch {}
  return false;
`,
)

/** The selected text and markup, for a copy that leaves the system clipboard
 *  alone. The page is asked first, as with a real copy: an editor may have more
 *  to say than its markup. Called on the document. */
export const COPY = asFunction(
  'type',
  `
  let doc = this;
  let active;
  for (;;) {
    active = activeOf(doc);
    if (!active || !/^I?FRAME$/.test(active.tagName)) break;
    let inner = null;
    try { inner = active.contentDocument; } catch {}
    if (!inner) return null;
    doc = inner;
  }
  const win = doc.defaultView;
  const data = new win.DataTransfer();
  const event = new win.ClipboardEvent(type, { bubbles: true, cancelable: true, composed: true, clipboardData: data });
  if (!(active || doc.body).dispatchEvent(event)) {
    return { text: data.getData("text/plain"), html: data.getData("text/html") || null, handled: true };
  }
  const selection = win.getSelection();
  if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
    if (active.type === "password") return { text: "", html: null };
    // An email or number field does not tell what is selected in it, but the
    // selection as text still does.
    const text = active.selectionStart == null ? String(selection) : active.value.slice(active.selectionStart, active.selectionEnd);
    return { text, html: null };
  }
  if (!selection || selection.isCollapsed) return { text: "", html: null };
  const holder = doc.createElement("div");
  for (let i = 0; i < selection.rangeCount; i++) holder.append(selection.getRangeAt(i).cloneContents());
  return { text: selection.toString(), html: holder.innerHTML };
`,
)

/**
 * Resolve once the page has gone `quiet` ms without a change that a reader would
 * notice, or after `limit`. Styles are left out: an animation never stops.
 */
export const waitUntilQuiet = (quiet: number, limit: number): string => `new Promise((resolve) => {
  let timer;
  const done = () => { observer.disconnect(); clearTimeout(timer); clearTimeout(cap); resolve(true); };
  const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, ${quiet}); });
  const cap = setTimeout(done, ${limit});
  observer.observe(document, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ["hidden", "disabled", "open", "value", "class", "aria-expanded", "aria-hidden", "aria-selected",
      "aria-checked", "aria-disabled", "aria-busy", "aria-label"],
  });
  timer = setTimeout(done, ${quiet});
})`
