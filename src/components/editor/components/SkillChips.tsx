import { X } from 'lucide-react'
import { useIntl } from 'react-intl'
import { SkillIcon } from '@/components/icons/SkillIcon'

interface SkillChipsProps {
  skills: { name: string }[]
  onRemove: (name: string) => void
}

export function SkillChips({ skills, onRemove }: SkillChipsProps) {
  const intl = useIntl()
  if (skills.length === 0) return null

  return (
    <>
      {skills.map((skill) => (
        <span
          key={skill.name}
          className="inline-flex h-6 max-w-full items-center gap-1 rounded-md px-0.5 text-base font-medium leading-6 text-status-info transition-colors hover:bg-status-info/10 md:text-sm"
        >
          <SkillIcon className="size-4 shrink-0" />
          <span className="min-w-0 max-w-[200px] truncate">{skill.name}</span>
          <button
            type="button"
            onClick={() => onRemove(skill.name)}
            aria-label={intl.formatMessage(
              { id: 'common.removeNamed', defaultMessage: 'Remove {name}' },
              { name: skill.name },
            )}
            className="flex size-4 shrink-0 items-center justify-center rounded text-status-info/55 transition-colors hover:bg-status-info/15 hover:text-status-info"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
    </>
  )
}
