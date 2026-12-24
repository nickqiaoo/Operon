import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installComputerUseSkill, uninstallComputerUseSkill } from './computer-use-skill.js'
import { installBrowserUseSkill, uninstallBrowserUseSkill } from './browser-use-skill.js'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tempHome(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'operon-computer-skill-'))
  tempDirs.push(dir)
  return dir
}

describe('installComputerUseSkill', () => {
  it('installs the managed skill for universal agents, Grok, and Claude Code', async () => {
    const homeDir = await tempHome()
    const result = await installComputerUseSkill({ homeDir })

    const agentsSkill = path.join(homeDir, '.agents/skills/operon-computer-use/SKILL.md')
    const grokSkill = path.join(homeDir, '.grok/skills/operon-computer-use/SKILL.md')
    const claudeSkill = path.join(homeDir, '.claude/skills/operon-computer-use/SKILL.md')
    expect(result.installed).toEqual([agentsSkill, grokSkill, claudeSkill])
    await expect(readFile(agentsSkill, 'utf8')).resolves.toContain('name: operon-computer-use')
    await expect(readFile(grokSkill, 'utf8')).resolves.toContain('name: operon-computer-use')

    const second = await installComputerUseSkill({ homeDir })
    expect(second.unchanged).toEqual([agentsSkill, grokSkill, claudeSkill])
  })

  it('ships operon branding, not the vendored ChatGPT text', async () => {
    // The skill started life as codex's verbatim copy, which told the agent it was
    // ChatGPT. Per project convention every user-visible string says operon.
    const homeDir = await tempHome()
    await installComputerUseSkill({ homeDir })
    const body = await readFile(path.join(homeDir, '.agents/skills/operon-computer-use/SKILL.md'), 'utf8')
    expect(body).toContain('Operon Computer Use')
    expect(body).not.toContain('ChatGPT interact')
    expect(body).not.toContain('xui')
  })

  it('sends the agent to the API that exists, and leaves its documentation to the first call', async () => {
    const homeDir = await tempHome()
    await installComputerUseSkill({ homeDir })
    const body = await readFile(path.join(homeDir, '.agents/skills/operon-computer-use/SKILL.md'), 'utf8')

    expect(body).toContain(
      'description: Control local desktop apps through Operon Computer Use for tasks that require reading or operating app UI. Prefer purpose-built connectors, APIs, or CLIs when available.',
    )
    expect(body).toContain('let app = await cua.getApp("Example App");')
    expect(body).toContain('mcp__operon_cua_repl__js_reset')
    expect(body).toContain('cua.rewriteDocumentation()')
    expect(body).toContain('confirmation policy')
    // The API this replaced, and a setup the agent no longer does.
    expect(body).not.toMatch(/\bcomputer\.\w/)
    expect(body).not.toContain('element_index')
    expect(body).not.toContain('OPERON_COMPUTER_USE_CLIENT_PATH')
    expect(body).not.toContain('node_repl')
  })
})

describe('uninstallComputerUseSkill', () => {
  it('removes the managed skill so agents stop discovering it', async () => {
    const homeDir = await tempHome()
    const installed = await installComputerUseSkill({ homeDir })

    const result = await uninstallComputerUseSkill({ homeDir })
    expect(result.removed).toEqual(installed.installed)
    for (const file of installed.installed) {
      await expect(access(path.dirname(file))).rejects.toThrow()
    }
  })

  it('is a no-op when nothing was ever installed', async () => {
    const homeDir = await tempHome()
    await expect(uninstallComputerUseSkill({ homeDir })).resolves.toEqual({ removed: [], skipped: [] })
  })
})

describe('the two skills are managed independently', () => {
  it('switching one off leaves the other installed', async () => {
    // Per-skill markers exist for exactly this: a shared marker would make either
    // uninstall claim both directories.
    const homeDir = await tempHome()
    await installBrowserUseSkill({ homeDir })
    await installComputerUseSkill({ homeDir })

    await uninstallComputerUseSkill({ homeDir })

    await expect(access(path.join(homeDir, '.agents/skills/operon-browser-use/SKILL.md'))).resolves.toBeUndefined()
    await expect(access(path.join(homeDir, '.agents/skills/operon-computer-use/SKILL.md'))).rejects.toThrow()

    await uninstallBrowserUseSkill({ homeDir })
    await expect(access(path.join(homeDir, '.agents/skills/operon-browser-use/SKILL.md'))).rejects.toThrow()
  })
})
