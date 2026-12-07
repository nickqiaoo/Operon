import { memo, useMemo, type ComponentProps } from 'react';
import { usePromptInputController } from '@/components/ai-elements/prompt-input-context';
import { useOperonSkills } from '@/lib/skill-queries';
import type { SlashCommandItem } from '../hooks/useModelManagement';
import { ChatInputArea } from './ChatInputArea';

type ChatComposerProps = Omit<ComponentProps<typeof ChatInputArea>, 'input' | 'setInput' | 'attachments' | 'mentionSkills'> & {
  isOperonProvider: boolean;
  dbChatId: number | undefined;
};

export const ChatComposer = memo(function ChatComposer({ isOperonProvider, dbChatId, slashCommands, ...props }: ChatComposerProps) {
  const { textInput: { value: input, setInput }, attachments } = usePromptInputController();
  const { data: operonSkills } = useOperonSkills(dbChatId, isOperonProvider && input.includes('@'));

  const commandItems = useMemo(
    () => slashCommands.filter((item) => item.type === 'command'),
    [slashCommands],
  );

  const mentionSkills = useMemo(() => {
    const merged: SlashCommandItem[] = [];
    const seen = new Set<string>();
    for (const item of slashCommands) {
      if (item.type !== 'skill' || seen.has(item.name)) continue;
      seen.add(item.name);
      merged.push(item);
    }
    if (isOperonProvider && operonSkills?.length) {
      for (const skill of operonSkills) {
        if (seen.has(skill.name)) continue;
        seen.add(skill.name);
        merged.push({ name: skill.name, description: skill.description, type: 'skill' });
      }
    }
    return merged;
  }, [isOperonProvider, operonSkills, slashCommands]);

  return (
    <ChatInputArea
      {...props}
      input={input}
      setInput={setInput}
      attachments={attachments}
      slashCommands={commandItems}
      mentionSkills={mentionSkills}
    />
  );
});
