import {
  driverRefusal, fromBehind, givingBackFront, identifyByProcess, inFront, needsForeground, type CuaPlatform,
} from "./platform.ts";

export const linux: CuaPlatform = {
  name: "linux",
  screenshotArgs: {},
  identify: identifyByProcess,

  async deliver(call, action, args) {
    if (action === "drag") {
      // 2 ms a step. The driver does not count the final release as its own input:
      // more than 10 ms after the last step (default 25) it reads as the user's
      // mouse, and the user's window is not given back.
      return await fromBehind(call, action, { ...args, steps: 200 });
    }
    const send = () => fromBehind(call, action, args, () => {
      const act = () => call(action, inFront(args));
      // The driver holds each key of such a text for 10 ms, takes letting go of the
      // last one for the user's own input, and leaves the window it typed into in
      // front.
      const heldKeys = /[^\x00-\x7f]/u.test(String(args.text ?? args.value ?? ""));
      return heldKeys ? givingBackFront(call, args.window_id, act) : act();
    }, takesItInFront);
    const result = await send();
    // The driver sets a value by selecting what is in the field and typing over it.
    // A busy Chromium can select late, over the first letters typed. The driver
    // reads the field back and says when that is not the value; writing it again
    // starts from nothing, and changes nothing in a field that formats values.
    const lostLetters = action === "set_value" && result.structuredContent?.effect === "suspected_noop";
    return lostLetters ? await send() : result;
  },

  /** The driver takes no name: a click there does what the element is for. */
  elementAction: (action) => (/^(?:press|click|activate|jump|dodefault)$/iu.test(action.trim())
    ? { click: { button: "left" } }
    : { refusal: `Only an element's main action can be invoked by name on Linux, not "${action}". For its menu, take a screenshot and click a point with mouseButton "right".` }),
};

/** Whether what the driver refused from behind is to be done in front. */
function takesItInFront(error: unknown): boolean {
  const details = driverRefusal(error);
  // A shortcut of the desktop. The driver recommends the front for it too, and
  // there it would be pressed for real: lock the screen, or switch windows.
  if (details?.reason === "wm_chord_unavailable") return false;
  // A field with no way to write to it, as in Chromium. In front the driver types
  // the value, but it recommends that only in words.
  if (details?.code === "set_value_unavailable" && details.effect === "refused") return true;
  return needsForeground(error);
}
