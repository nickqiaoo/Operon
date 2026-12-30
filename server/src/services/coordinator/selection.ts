import type { DispatchConfirmInput, DispatchConfirmRow, DispatchInput } from '@shared/coordinators'

type Catalog = Pick<DispatchConfirmInput, 'bots' | 'providers'>
type Assignee = DispatchInput['assignee']
type Selection = { direct?: Assignee; locked: DispatchConfirmRow['locked'] }

const normalize = (value: string) =>
  value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')

export function sameAssignmentName(a: string, b: string) {
  return normalize(a) === normalize(b)
}
function mentions(text: string, name: string, prefix = false) {
  const key = normalize(name)
  if (!key) return false
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp((prefix ? '^' : '(^|[^a-z0-9])') + escaped + '(?![a-z0-9]|\\.\\d)').test(text)
}

const uncertain =
  /[?？"'“”‘’`<>]|不要|不用|别让|先别|暂不|别派|别用|不让|不派|不需要|取消|禁止|讨论|假设|如果|能否|是否|还是|或者|可以吗|好吗|举例|\b(?:not|never|avoid|instead|unless|if|or|discuss|compare)\b/i

// A clearly addressed task can itself be a question. Keep the complete text
// for conflict checks, and only separate a single, explicitly labelled brief.
function addressedBrief(text: string, catalog: Catalog) {
  const parts = text.trim().split(/[。；;\n]\s*任务(?:为|内容)?[：:]\s*/u)
  if (parts.length !== 2 || !parts[1]) return
  const [header, brief] = parts
  const match = header.match(
    /^(?:请你?|麻烦|帮我)?(?:现在)?(?:把|将)(?:下面|以下|这项|这个)的?[\p{L}]*?(?:任务|工作)(?:交给|指派给|派给|分给)\s*(?:已关联的)?\s*(?:bot\s*)?(?:「([^」]+)」|([^，,。；;\n]+))(?=[，,。；;\n]|$)/iu,
  )
  if (!match) return
  const bot = catalog.bots.find((b) => sameAssignmentName(match[1] ?? match[2], b.name))
  if (!bot) return
  const instruction = header.replace(/不要自己(?:代做|执行|处理)(?=[，,。；;]|$)/gu, '')
  if (
    /[不别停缓]|稍后|暂时|以后|暂且/u.test(instruction) ||
    uncertain.test(instruction) ||
    uncertain.test(brief.replace(/[?？]/g, ''))
  )
    return
  const rest = header.slice(match[0].length)
  if (/改派|改用|改为|换成|交给|派给|分给|指派|让|另|待定|等我|先不|确认|再说|[「」]/u.test(rest + brief)) return
  return '派给 ' + normalize([bot.name, rest, brief].join(' '))
}

// Only a positive assignment in the user's own words can skip the form. A quoted
// instruction, question, comparison or uncertain mapping stays a suggestion.
function assignmentClauses(text: string, rows: DispatchConfirmRow[]) {
  if (!text || uncertain.test(text)) return []
  const clauses = text
    .split(/[,，。;；\n]|\s+and\s+|另外|然后/iu)
    .map(normalize)
    .filter(Boolean)
  if (rows.length === 1 && clauses.length === 1) return clauses
  // With several pieces of work, the title must identify one unique clause.
  const matches = rows.map((row) => clauses.filter((c) => c.includes(normalize(row.description))))
  return matches.map((match) =>
    match.length === 1 && matches.filter((other) => other.includes(match[0])).length === 1 ? match[0] : '',
  )
}

// The tool's target_node_id alone never authorizes a cross-machine launch.
// Only consume a machine name next to the assignment, not a mention in the task.
function remoteAssignment(clause: string, label: string) {
  const name = normalize(label).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!name) return clause
  return clause
    .replace(
      new RegExp(`^((?:请|麻烦|帮我|please )?)(?:在|on ) *${name} *(?:上)? *(?=让|用|使用|ask |use |have )`),
      '$1',
    )
    .replace(new RegExp(`^((?:请|麻烦|帮我)?(?:让|交给|派给|指派给|用|使用) *)${name}(?: *上的| *的| +)`), '$1')
    .replace(
      new RegExp(
        `^((?:请|麻烦|帮我|please )?(?:让|交给|派给|指派给|用|使用|ask |use |have ) *[^ ]+?) *(?:在 *${name} *上| on ${name}(?= |$))`,
      ),
      '$1 ',
    )
}

export function resolveSelections(
  text: string,
  rows: DispatchConfirmRow[],
  catalog: Catalog,
  nodeId: string,
  remoteLabel?: string,
): Selection[] {
  const addressed = rows.length === 1 && remoteLabel === undefined ? addressedBrief(text, catalog) : undefined
  const clauses = addressed ? [addressed] : assignmentClauses(text, rows)
  return rows.map((row, index) => {
    const original = clauses[index]
    const ask = { locked: {} }
    if (!original) return ask
    const clause = remoteLabel ? remoteAssignment(original, remoteLabel) : original
    const machineChosen = remoteLabel === undefined || clause !== original
    const target = clause.replace(
      /^(?:(?:请|麻烦|帮我|请你|先|再|please\s+)\s*)*(?:让|交给|派给|分给|指派给|使用|用|请|ask\s+|have\s+|assign\s+to\s+|use\s+|delegate\s+to\s+|@)\s*@?/i,
      '',
    )
    if (target === clause && !/^@/.test(clause) && !/^[^\s:]+:/.test(clause)) {
      // A bare name is only meaningful as the addressee of an imperative.
      if (!/^[^\s]+\s+(?:帮|去|负责|执行|修|做|测|写|检查|审|review\b|fix\b|run\b|check\b|test\b)/i.test(clause))
        return ask
    }
    const startsWith = (name: string) => mentions(target, name, true)
    const bots = catalog.bots.filter((bot) => mentions(target, bot.name))
    const agents = catalog.providers.filter((p) => [p.providerId, p.name].some((name) => mentions(target, name)))
    if (bots.length) {
      if (
        !machineChosen ||
        bots.length !== 1 ||
        agents.length ||
        !startsWith(bots[0].name) ||
        row.suggested.providerId ||
        row.suggested.model ||
        (row.suggested.botId && row.suggested.botId !== bots[0].botId)
      )
        return ask
      return { direct: { kind: 'bot', nodeId, botId: bots[0].botId }, locked: {} }
    }
    if (agents.length > 1) return ask
    const provider = agents[0]
    const agentName = provider && [provider.name, provider.providerId].map(normalize).find(startsWith)
    if (provider && !agentName) return ask
    // A model mentioned in the task itself (e.g. "review the GPT-6 docs") is not a selection.
    const afterAgent = target
      .slice(agentName?.length ?? 0)
      .trimStart()
      .replace(/^(?:with |使用|用|的)\s*/, '')
    const candidates = (provider ? [provider] : catalog.providers).flatMap((p) =>
      p.models.flatMap((m) =>
        [m.name, m.id].flatMap((name) =>
          name && mentions(afterAgent, name, true) ? [{ model: m, name: normalize(name) }] : [],
        ),
      ),
    )
    candidates.sort((a, b) => b.name.length - a.name.length)
    const first = candidates[0]
    if (first && candidates.some((c) => c.name === first.name && c.model.id !== first.model.id)) return ask
    const model = first?.model.id
    const providerId = provider?.providerId
    const levels = first?.model.efforts ?? provider?.efforts ?? []
    const afterModel = afterAgent.slice(first?.name.length ?? 0).trimStart()
    const effort = levels.find((value) => mentions(afterModel, value, true))
    const locked = { providerId, model, effort }
    if (
      !machineChosen ||
      !providerId ||
      !model ||
      row.suggested.botId ||
      (row.suggested.providerId && providerId !== row.suggested.providerId) ||
      (row.suggested.model && model !== row.suggested.model) ||
      (row.suggested.effort && row.suggested.effort !== effort)
    )
      return { locked }
    return { direct: { kind: 'provider', providerId, model, effort }, locked }
  })
}
