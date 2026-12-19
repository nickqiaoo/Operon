import { Loader2 } from 'lucide-react';
import { FormattedMessage } from 'react-intl';

export function ConversationLoading() {
  return (
    <div
      role="status"
      // Follow the chat's animated inset for the desktop Session panel.
      className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background pr-[inherit] text-sm text-muted-foreground animate-in fade-in-0 duration-200"
    >
      <Loader2 className="size-6 animate-spin" />
      <FormattedMessage id="editor.chat.loadingConversation" defaultMessage="Loading conversation…" />
    </div>
  );
}
