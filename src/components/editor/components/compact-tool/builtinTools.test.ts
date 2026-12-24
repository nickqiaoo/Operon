import { describe, expect, it } from 'vitest';
import { BotIcon, BracesIcon } from 'lucide-react';
import { unwrapToolEnvelope } from '../toolName';
import { builtinTool, describeBuiltinTool } from './builtinTools';

describe('builtinTool', () => {
  it('reads every provider spelling of the same call', () => {
    for (const name of [
      'mcp__external_agent__external_agent_list',
      'tool-mcp__external_agent__external_agent_list',
      'external_agent_external_agent_list',
    ]) {
      const spec = builtinTool(name);
      expect(spec?.icon).toBe(BotIcon);
      expect(spec?.label?.defaultMessage).toBe('Look up threads');
    }
    expect(builtinTool('operon_cua_repl__js')?.icon).toBe(BracesIcon);
    expect(builtinTool('operon_cua_repl_js')?.label?.defaultMessage).toBe('Run JavaScript');
    // Conversations saved before the server was renamed.
    expect(builtinTool('mcp__operonrepl__js')?.label?.defaultMessage).toBe('Run JavaScript');
    // Codex's own Computer Use runs the same titled scripts.
    expect(builtinTool('mcp__cua_repl__js')?.script).toBe(true);
  });

  it('keeps the server icon for a tool it does not list yet', () => {
    const spec = builtinTool('mcp__schedule__schedule_something_new');
    expect(spec?.label).toBeUndefined();
    expect(spec?.fields).toBeUndefined();
  });

  it('leaves plugins and lookalike names alone', () => {
    expect(builtinTool('mcp__plugin_linear__list_issues')).toBeUndefined();
    expect(builtinTool('memory_something_else')).toBeUndefined();
    expect(builtinTool('Bash')).toBeUndefined();
  });

  it('describes a call by its chosen args only', () => {
    const send = builtinTool('mcp__external_agent__external_agent_send')!;
    expect(describeBuiltinTool(send, { agent_id: 'a1', prompt: 'Please\n retry' })).toBe('Please retry');
    const status = builtinTool('mcp__external_agent__external_agent_status')!;
    expect(describeBuiltinTool(status, { agent_id: 'a1' })).toBeUndefined();
  });
});

describe('unwrapToolEnvelope', () => {
  it('unwraps a Codex MCP call that carries no arguments', () => {
    expect(unwrapToolEnvelope('mcp__external_agent__external_agent_list', {
      server: 'external_agent', tool: 'external_agent_list',
    })).toEqual({ toolName: 'mcp__external_agent__external_agent_list', input: {} });
  });
});
