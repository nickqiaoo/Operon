import { parseCommand } from '../interactive/parse-command.js'
import type { SlashCommand, SlashCommandContext, SlashCommandDeps } from './types.js'

export class SlashCommandRegistry {
  private readonly commands = new Map<string, SlashCommand>()
  constructor(private readonly deps: SlashCommandDeps) {}

  register(cmd: SlashCommand): void {
    if (this.commands.has(cmd.name)) throw new Error('Duplicate command ' + cmd.name)
    this.commands.set(cmd.name, cmd)
  }

  async dispatch(rawText: string, buildCtx: (name: string, args?: string) => SlashCommandContext) {
    const parsed = parseCommand(rawText)
    const cmd = parsed.commandName && this.commands.get(parsed.commandName)
    if (!cmd) return false
    await cmd.handler(buildCtx(cmd.name, parsed.commandArgs), this.deps)
    return true
  }
}
