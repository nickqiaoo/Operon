import { computer as computerClient, type AppInfo } from '../computer/index.ts'
import { appGuide } from './app-guides.ts'
import { createApp, type App } from './app.ts'
import { createBrowserApi, type BrowserInfo, type BrowserType, type SdkBrowsers, type TabInfo } from './browsers.ts'
import { buildDocumentation } from './documentation.ts'
import { CuaOutput, type ObservationOptions } from './output.ts'

export interface CuaState {
  apps: AppInfo[]
  browsers: Array<BrowserInfo & { tabs: TabInfo[] }>
  /** What could not be listed; the rest is still good. */
  errors?: string[]
}

export interface CreateCuaOptions {
  /** Whether desktop apps can be controlled in this session. */
  computer: boolean
  /** `agent.browsers`, when browsers can, and which of them. */
  browsers?: SdkBrowsers
  browserTypes?: readonly BrowserType[]
  /** Replaced by tests. */
  client?: typeof computerClient
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Build the `cua` object of one conversation.
 *
 * The names and shapes follow the API ChatGPT's computer use exposes, so that
 * what a model knows of one carries over to the other. Where the engine here can
 * do more, the extra methods are added in the same style; where it can do less,
 * the method says so (see `unavailable`).
 */
export function createCua({ computer, browsers, browserTypes = [], client = computerClient }: CreateCuaOptions) {
  const output = new CuaOutput(buildDocumentation({ computer, browsers: browsers != null }))
  const browserApi = browsers == null ? undefined : createBrowserApi(browsers, output, browserTypes)

  const common = {
    /** Apps, browsers and tabs, in one call. */
    async getState(options?: ObservationOptions): Promise<CuaState> {
      const errors: string[] = []
      const [apps, listed] = await Promise.all([
        computer
          ? client.listApps().catch((error: unknown) => {
              errors.push(`Apps: ${messageOf(error)}`)
              return []
            })
          : [],
        browserApi?.listInfos().catch((error: unknown) => {
          errors.push(`Browsers: ${messageOf(error)}`)
          return []
        }) ?? [],
      ])
      const withTabs = await Promise.all(
        listed.map(async (info) => {
          try {
            const tabs = await browserApi!.tabsOf(await browserApi!.select(info.id))
            return { ...info, tabs }
          } catch (error) {
            errors.push(`Tabs of ${info.name}: ${messageOf(error)}`)
            return { ...info, tabs: [] }
          }
        }),
      )
      // Running apps only: every installed app would be a screenful of names,
      // and `getApp` finds and opens one that is not running by its name.
      const running = apps.filter((app) => app.isRunning !== false)
      const state: CuaState = {
        apps: running,
        // Always connected, and only worth a mention while an app is open.
        browsers: withTabs.filter((info) => info.type !== 'mcpapps' || info.tabs.length > 0),
        ...(errors.length > 0 ? { errors } : {}),
      }
      await output.introduce()
      output.show(state, options)
      return state
    },

    /** Show the documentation again, and start from whole trees. */
    async rewriteDocumentation(): Promise<void> {
      output.repeat()
      if (computer) await client.forgetTrees()
    },
  }

  const apps = {
    async getApp(app: string): Promise<App> {
      if (typeof app !== 'string' || app.trim() === '') {
        throw new Error("getApp takes an app's name, bundle id or path.")
      }
      const state = await client.getAppState({ app, disableDiff: true })
      await output.introduce()
      output.guide(appGuide(state.bundleIdentifier))
      output.show(state.text)
      // Bound to the approved identifier, which unlike a display name is the
      // same whether or not the app is running and in whatever language.
      return createApp(state.app, client, output)
    },

    async listApps(options?: ObservationOptions): Promise<AppInfo[]> {
      const list = await client.listApps()
      await output.introduce()
      output.show(list, options)
      return list
    },

    /** What is not about one app. */
    computer: {
      target:
        process.platform === 'win32'
          ? ('windows' as const)
          : process.platform === 'linux'
            ? ('linux' as const)
            : ('mac' as const),

      /** In points, with the factor that turns them into screenshot pixels. */
      async getScreenSize(options?: ObservationOptions) {
        const size = await client.getScreenSize()
        output.show(size, options)
        return size
      },

      async getDesktopState(options?: ObservationOptions): Promise<Uint8Array> {
        const image = await client.getDesktopState()
        if (image == null) throw new Error('A screenshot of the desktop is not available.')
        await output.showImage(image, options)
        return image
      },

      async clipboardRead(input?: { includeText?: boolean } & ObservationOptions) {
        const contents = await client.clipboardRead({ includeText: input?.includeText })
        output.show(contents, input)
        return contents
      },

      async clipboardWrite(input: { text?: string; imagePath?: string; filePath?: string }) {
        return await client.clipboardWrite(input)
      },
    },
  }

  return {
    ...common,
    ...(computer ? apps : {}),
    ...(browserApi?.api ?? {}),
  }
}

export type Cua = ReturnType<typeof createCua>
