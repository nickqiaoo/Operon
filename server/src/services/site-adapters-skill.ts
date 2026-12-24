import { siteAdapterFiles } from './site-adapters-runtime.js'
import {
  installManagedSkill,
  syncManagedSkill,
  uninstallManagedSkill,
  type ManagedSkill,
  type ManagedSkillInstallResult,
  type ManagedSkillOptions,
  type ManagedSkillUninstallResult,
} from './managed-skill.js'

export const SITE_ADAPTERS_SKILL: ManagedSkill = {
  dirName: 'operon-site-adapters',
  marker: '<!-- OPERON_MANAGED_SITE_ADAPTERS_SKILL -->',
  sourceFile: () => siteAdapterFiles().skill,
  // The package still names the MCP server as it was called before.
  adapt: (source) => source.replaceAll('operonrepl', 'operon_cua_repl'),
}

export const installSiteAdaptersSkill = (
  options: ManagedSkillOptions = {},
): Promise<ManagedSkillInstallResult> => installManagedSkill(SITE_ADAPTERS_SKILL, options)

export const uninstallSiteAdaptersSkill = (
  options: Pick<ManagedSkillOptions, 'homeDir'> = {},
): Promise<ManagedSkillUninstallResult> => uninstallManagedSkill(SITE_ADAPTERS_SKILL, options)

export const syncSiteAdaptersSkill = (
  enabled: boolean,
  options: ManagedSkillOptions = {},
): Promise<void> => syncManagedSkill(SITE_ADAPTERS_SKILL, enabled, options)
