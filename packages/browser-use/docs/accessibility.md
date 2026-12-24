# Reading and Operating a Page

`tab.ax` shows a page as numbered elements and acts on them by number. Use it first, for reading and for acting. A tab you got from `cua` has the same methods on the tab itself: `tab.getAXState()`, `tab.click(12)`.

## Reading

```js
await tab.ax.write();             // show the page
await tab.ax.write("screenshot"); // show a picture of it
await tab.ax.write("both");
const text = await tab.ax.get();  // the same, returned instead of shown
```

- Each row starts with the element's number, then its role, its name, and its state or value. Indentation shows what contains what.
- After the first reading of a page you get only what changed: `+` added, `~` changed, `Removed:` numbers that are gone. An unlisted element is still there under the same number. A row without a mark is there to show where a change is. `write("state", { disableDiffing: true })` shows the whole page again.
- An element keeps its number for as long as the page is loaded, and a number is never given to another element. After a navigation, use numbers from the new page only.
- A reading waits for the page to settle. Do not add timers in front of it. If the page is still loading when it returns, read again.
- The text covers the whole document, including what is scrolled out of view and what is inside frames. Take a screenshot when appearance matters, or for a canvas, a map or an image.

## Acting

```js
await tab.ax.setValue(12, "hello@example.com");
await tab.ax.click(15);
await tab.ax.write();
```

- Put actions whose result you can predict, and the reading after them, into one call.
- `click` scrolls the element into view and refuses when something covers it, naming what does. Deal with that first, such as by closing the dialog.
- `setValue(index, value)` replaces the value of a field, slider or date, and picks an option of a pop-up button by its label. It is the quickest way to fill a form. `typeText(index, text)` types key by key at the cursor, for pages that react to typing.
- `typeText`, `pressKey` and `paste` take the element first and focus it. `null` means what is focused now.
- `pressKey` takes xdotool names: `"Return"`, `"Tab"`, `"Escape"`, `"Down"`, `"super+a"`. A newline in `typeText` does not press Return.
- `paste(index, text, { format })` inserts all at once. `format: "html"` keeps formatting in a rich editor, and `"md"` inserts the Markdown source. The user's clipboard is not touched. Copying inside the page and pasting it elsewhere in the same tab works too.
- `selectText(index, text, { prefix, suffix, selectionType })` selects part of a field, or puts the cursor before or after it.
- `scroll(target, direction, pages)` scrolls the area an element is in. `move(target)` hovers.
- `performSecondaryAction(index, name)` runs an action the row lists. Do not guess names.
- An alert, confirm or prompt shows up as a dialog whose buttons have numbers. The page waits until it is answered.
- A target can be a point `[x, y]` in screenshot pixels. Use one when an element is missing from the text or does not respond.

After acting, check that the page shows the result. An action that ran is not the same as one that worked.

## When this is not enough

`tab.playwright` finds elements by selector or role, waits for a condition, handles downloads and file choosers, and reads many values at once with `evaluate(...)`. Read the `playwright` document before using it. Do not use it to repeat what the text already shows.
