import { describe, expect, it } from 'vitest'
import { UI_GUIDES, UI_GUIDE_EXAMPLES, UI_GUIDE_TOPICS } from '@shared/ui-guide'
import { UI_ICONS, validateUi } from './catalog'
import { parseUi } from './parse'

describe('ui_guide', () => {
  it('teaches only what the catalog accepts', () => {
    for (const topic of UI_GUIDE_TOPICS) {
      for (const example of UI_GUIDE_EXAMPLES[topic]) {
        const [defaults] = example.split('\n---\n')
        const { elements, diagnostics } = validateUi(parseUi(defaults).nodes)
        expect(elements.length).toBeGreaterThan(0)
        expect({ topic, diagnostics }).toEqual({ topic, diagnostics: [] })
        expect(UI_GUIDES[topic]).toContain(example)
      }
    }
  })

  it('lists every icon the catalog allows', () => {
    expect(UI_GUIDES.core).toContain(UI_ICONS.join(', '))
  })
})
