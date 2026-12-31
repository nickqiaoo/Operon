import { useState } from 'react'
import { Brain, Database, Wand2 } from 'lucide-react'
import { useIntl } from 'react-intl'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { EmbeddingSettings } from './EmbeddingSettings'
import { MemoryFacts } from './MemoryFacts'
import { MemoryMaintenanceSettings } from './MemoryMaintenanceSettings'

export function MemorySettings() {
  const intl = useIntl()
  const [tab, setTab] = useState<'embedding' | 'memory' | 'maintenance'>('embedding')

  return (
    <div className="space-y-6">
      <SegmentedControl
        aria-label={intl.formatMessage({ id: 'settings.tab.memory', defaultMessage: 'Memory' })}
        value={tab}
        onValueChange={setTab}
        options={[
          {
            value: 'embedding',
            label: intl.formatMessage({ id: 'settings.memory.tab.embedding', defaultMessage: 'Embedding' }),
            icon: Database,
          },
          {
            value: 'memory',
            label: intl.formatMessage({ id: 'settings.memory.tab.memory', defaultMessage: 'Memory' }),
            icon: Brain,
          },
          {
            value: 'maintenance',
            label: intl.formatMessage({ id: 'settings.memory.tab.maintenance', defaultMessage: 'Maintenance' }),
            icon: Wand2,
          },
        ]}
      />
      {tab === 'embedding' && <EmbeddingSettings />}
      {tab === 'memory' && <MemoryFacts />}
      {tab === 'maintenance' && <MemoryMaintenanceSettings />}
    </div>
  )
}
