import { pickWindow, type CuaPlatform } from './platform.ts'

/** The actions the driver waits after. */
const WAITED_FOR = new Set(['click', 'type_text', 'press_key', 'scroll', 'set_value', 'drag'])

/** Input reaches a window behind others, so a refusal means something else than
 *  "not in front", and stays one. */
export const macos: CuaPlatform = {
  name: 'darwin',
  screenshotArgs: { screenshot_format: 'jpeg' },
  identify: (app) => app,
  pickWindow,

  /**
   * An action returns as soon as its input is delivered. The wait for the UI to
   * react belongs to the read that follows, and is paid once however many actions
   * came before it; the driver's own is up to 300 ms for each.
   */
  deliver: (call, action, args) => call(action, WAITED_FOR.has(action) ? { ...args, post_action_wait: 'none' } : args),

  elementAction: (action) => ({ click: { action } }),
}
