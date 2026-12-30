/** Keep full provider labels in the menu. Shorten only familiar prefixes on the toolbar. */
export function composerModelTitle(label: string) {
  return label
    .trim()
    .replace(/^GPT[- ](?=\d+(?:\.\d+)*[- ]\S)/i, '')
    .replace(/^(\d+(?:\.\d+)*)-/, '$1 ')
    .replace(/^Claude (?=(?:Opus|Sonnet|Haiku)\b)/i, '')
}

/** Drawn by ComposerGlyph. Aliases have the same permission semantics across agents. */
export function composerModeSymbol(mode: string, index: number) {
  switch (mode) {
    case 'manual':
    case 'interactive':
    case 'default':
    case 'requestApproval':
      return 'approval'
    case 'approveForMe':
    case 'auto':
      return 'approved'
    case 'plan':
      return 'plan'
    case 'workspace':
      return 'workspace'
    case 'accept-edits':
    case 'acceptEdits':
      return 'edit'
    case 'fullAccess':
    case 'bypassPermissions':
    case 'autopilot':
    case 'yolo':
      return 'warning'
    case 'readOnly':
    case 'read-only':
      return 'read'
    case 'dontAsk':
      return 'preapproved'
    case 'ask':
      return 'ask'
    case 'build':
      return 'model'
    case 'agent':
      return 'agent'
    default:
      return index < 50 ? `${index + 1}.circle` : 'mode'
  }
}
