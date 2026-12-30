import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { api } from '@/lib/api'
import { providerKeys, type ProviderModelsResponse } from '@/lib/provider-queries'
import { useModelManagement } from '../hooks/useModelManagement'
import { ModelSelectorPanel } from './ModelSelectorPanel'

vi.mock('@/hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useIsMobile')>()),
  useIsMobileShell: () => false,
}))

function Picker() {
  const { selectedModel, availableModels, model, setModel, modelRefresh } = useModelManagement('saved', 'antigravity')
  return (
    <ModelSelectorPanel {...{ selectedModel, availableModels, model, setModel, modelRefresh }} buttonClassName="" />
  )
}

test('retries on open, preserves the selection and updates the open menu on manual refresh', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const client = new QueryClient()
  const key = providerKeys.models('antigravity')
  const fallback: ProviderModelsResponse = {
    modelsPending: true,
    modelSource: 'fallback',
    models: [{ modelId: 'default', name: 'Default' }],
  }
  client.setQueryData(key, fallback)
  const request = vi.spyOn(api, 'getProviderModels').mockResolvedValueOnce(fallback)
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IntlProvider locale="en">
            <Picker />
          </IntlProvider>
        </QueryClientProvider>,
      ),
    )
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="chat-model-selector"]')!
    expect(trigger.textContent).toContain('saved')
    await act(async () => trigger.click())
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith('antigravity', true))
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Refresh models"]')!
    await vi.waitFor(() => expect(button.disabled).toBe(false))
    expect(document.body.textContent).toContain('Showing default models')
    request.mockResolvedValueOnce({
      models: [
        { modelId: 'other', name: 'Other' },
        { modelId: 'saved', name: 'Saved model' },
      ],
    })
    await act(async () => button.click())
    await vi.waitFor(() => expect(trigger.textContent).toContain('Saved model'))
    expect(document.querySelector('[data-testid="model-selector-list"]')?.textContent).toContain('Other')
    expect(document.body.textContent).not.toContain('Showing default models')
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    await act(async () => root.unmount())
    client.clear()
    request.mockRestore()
    host.remove()
  }
})
