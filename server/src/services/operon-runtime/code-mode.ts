import { codeMode } from 'operon-code-mode'
import { CUA_REPL_TOOLS } from '../mcp-config.js'

/**
 * Code Mode in its default role (`hide: "catalog"`), see `index.ts`. The app and
 * browser REPL stays a direct tool: a program calling it would be JavaScript in a
 * string inside JavaScript.
 */
export const operonCodeMode = () => codeMode({ exclude: CUA_REPL_TOOLS.map((tool) => `mcp__operon_cua_repl__${tool}`) })
