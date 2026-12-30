import { createModelManager } from 'operon-agents'

/** Read-only built-in catalog, independent of saved keys and custom registrations. */
export const piCatalog = createModelManager().models

/** Providers Settings can set up: everything with models that does not need an OAuth sign-in. */
export function apiKeyCatalogProviders() {
  return piCatalog
    .getProviders()
    .filter((provider) => provider.auth.apiKey && piCatalog.getModels(provider.id).length > 0)
}
