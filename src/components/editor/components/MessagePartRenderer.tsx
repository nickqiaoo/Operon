import type { UIMessage } from 'ai';
import { readUiPrograms } from '@shared/ui-program';
import type { PermissionDecide } from './permission-utils';
import { useCallback, type ReactElement } from 'react';
import { useIntl } from 'react-intl';
import { CheckIcon, CopyIcon, HistoryIcon } from 'lucide-react';
import { SkillIcon } from '@/components/icons/SkillIcon';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/components/ai-elements/reasoning';
import {
  Message,
  MessageContent,
  MessageResponse,
  PHONE_REPLY_TEXT_MD,
  MessageActions,
  MessageAction,
} from '@/components/ai-elements/message';
import { Attachment, AttachmentPreview, Attachments } from '@/components/ai-elements/attachments';
import { cn } from '@/lib/utils';
import { PlanRenderer } from './PlanRenderer';
import { ShareButton } from './ShareButton';
import { SubAgentRenderer } from './SubAgentRenderer';
import { CompactToolCall } from './compact-tool/CompactToolCall';
import { AskUserQuestionRenderer, isAskUserQuestionTool } from './AskUserQuestionRenderer';
import { DispatchConfirmRenderer } from './DispatchConfirmRenderer';
import { isDispatchConfirmForm } from './dispatch-confirm';
import { TodoWriteRenderer, isTodoWriteTool } from './TodoWriteRenderer';
import { WorkflowToolRenderer, isWorkflowTool } from './WorkflowToolRenderer';
import { SpecNoticeMessage, WorkflowResultMessage, isSpecWorkflowResult, isWorkflowResultMessage, parseSpecNotice } from './WorkflowResultMessage';
import { SteerNoticeMessage, parseSteerNotice } from './SteerNoticeMessage';
import { BackgroundNoticeList } from './MonitorNotices';
import { parseBackgroundNotices } from './background-notice';
import { getInjectedInput, getInjectedNotice } from './steer-message';
import { InjectedSteerMessage } from './InjectedSteerMessage';
import {
  ExternalAgentToolRenderer,
  extractExternalAgentTaskId,
  type ExternalAgentResultMetadata,
  hasExternalAgentResult,
  isExternalAgentResultMessage,
} from './ExternalAgentRenderer';
import { isCodexCollabAgentTool } from './CodexCollabAgentRenderer';
import { isOpencodeSubtaskTool } from './OpencodeSubtaskRenderer';
import { getSubagentProgress, convertSubagentToChildParts, mapSubagentState } from './gemini-subagent-utils';
import { getToolDisplayName, type ToolPartLike } from './toolName';
import { TaskCreatedRenderer, createdTaskNumber } from './TaskCreatedRenderer';
import { WorkspaceCreatedRenderer, createdWorkspace } from './WorkspaceCreatedRenderer';
import { HandoffRenderer, handoffStep } from './HandoffRenderer';
import { ScheduleTaskRenderer, isScheduleTaskResult } from './ScheduleTaskRenderer';
import { HtmlRenderRenderer, isHtmlRenderResult } from './HtmlRenderFrame';
import { ImageReadRenderer, imageReadPathOf, toolImagesOf } from './ImageReadRenderer';
import { CodeProgramRenderer } from './CodeProgramRenderer';
import { isCodeProgramTool } from './codeProgram';
import type { DisplayMessage } from './voice-messages';
import { UserMessageText } from './UserMessageText';
import { PeerMessage } from './PeerMessage';
import { extractPeerMessage } from '../utils/chatMetadata';
import { UserContextBlocks, UserMentionTags } from './UserContextBlocks';
import { parseContextBlocks, partitionContextBlocks, stripSystemReminders } from '@/lib/context-blocks';
import type { SendToModel } from '../SendToButton';
import { useTransientFlag } from '@/hooks/useTransientFlag'
import { QuestionForm } from '@/components/ai-elements/question-form';
import { textPartQuestion, textPartQuestionAnswer } from './textPartQuestion';
import { isSupersededPart } from '@shared/superseded-part';

const skillTagPattern = /\[skill:([\w-]+)\]/g;

function parseSkillTags(text: string): { skills: string[]; cleanText: string } {
  const skills: string[] = [];
  const cleanText = text.replace(skillTagPattern, (_, name: string) => {
    skills.push(name);
    return '';
  }).trim();
  return { skills, cleanText };
}

function SkillTag({ name }: { name: string }) {
  // items-baseline + a self-centered icon keeps the tag's baseline on its text,
  // so it still lines up with the message text beside it (the parent row is
  // baseline-aligned, and a leading svg would otherwise set the baseline).
  return (
    <span className="inline-flex max-w-full items-baseline gap-1 text-[0.9rem] font-medium leading-relaxed text-status-info phone:text-[17px] phone:leading-[1.4]">
      <SkillIcon className="size-4 shrink-0 self-center" />
      <span className="min-w-0 max-w-[240px] truncate">{name}</span>
    </span>
  );
}

function CopyButton({ text, onCopy }: { text: string; onCopy: (text: string) => void }) {
  const intl = useIntl();
  const [copied, flashCopied] = useTransientFlag(1500);
  const handleClick = useCallback(() => {
    onCopy(text);
    flashCopied();
  }, [text, onCopy]);

  return (
    <MessageAction onClick={handleClick} label={intl.formatMessage({ id: 'common.copy', defaultMessage: 'Copy' })}>
      {copied ? <CheckIcon className="size-3 text-status-ok" /> : <CopyIcon className="size-3" />}
    </MessageAction>
  );
}

/**
 * Assistant message action row (send-to / copy / share). Rendered at the message
 * level — after every part — so it always sits at the very bottom of the turn,
 * even when the turn ends on a tool call rather than a trailing text block.
 */
export function AssistantMessageActions({
  text,
  onCopy,
  onSendToTab,
  currentChatId,
  SendToChatButton,
}: {
  text: string;
  onCopy: (text: string) => void;
  onSendToTab: (chatId: string, text: string) => void;
  currentChatId: string;
  SendToChatButton: (props: { onSendTo: (tabId: string) => void; currentChatId: string }) => ReactElement | null;
}) {
  if (!text) return null;
  return (
    <MessageActions className="-ml-2.5">
      <SendToChatButton
        currentChatId={currentChatId}
        onSendTo={(targetId: string) => onSendToTab(targetId, text)}
      />
      <CopyButton text={text} onCopy={onCopy} />
      {__APP_TARGET__ === 'web' && <ShareButton text={text} />}
    </MessageActions>
  );
}

type MessagePart = UIMessage['parts'][number];

interface MessagePartRendererProps {
  message: DisplayMessage;
  part: MessagePart;
  partIndex: number;
  isStreamingMessage: boolean;
  onPermissionDecide: PermissionDecide;
  onCopy: (text: string) => void;
  onSendTo: (modelId: string, providerId: string, text: string) => void;
  availableModels: SendToModel[];
  onSendToOpen?: () => void;
  getMessageText: (m: UIMessage) => string;
  firstAttachmentIndex: number;
  attachmentParts: MessagePart[];
  lastTextPartIndex: number;
  SendToButton: (props: { availableModels: SendToModel[]; onSendTo: (modelId: string, providerId: string) => void; onOpen?: () => void }) => ReactElement;
  childParts?: MessagePart[];
  externalAgentNotificationsByTaskId?: ReadonlyMap<string, ExternalAgentResultMetadata>;
  /**
   * Rewind files to the checkpoint taken just before this user message was sent.
   * Only set on user messages whose turn (or a later one) has a checkpoint.
   */
  onRewindToHere?: () => void;
  /** Send the user's answer to a question the agent asked. */
  onAnswerQuestion?: (questionKey: string, text: string) => void;
  questionAnswers?: Readonly<Record<string, string>>;
  /** What the user said after this message; unset while it is the newest one. */
  questionAnswer?: string;
}

export function MessagePartRenderer(props: MessagePartRendererProps) {
  const {
    message,
    part,
    partIndex,
    isStreamingMessage,
    onPermissionDecide,
    onCopy,
    onSendTo,
    availableModels,
    onSendToOpen,
    getMessageText,
    firstAttachmentIndex,
    attachmentParts,
    lastTextPartIndex,
    SendToButton,
    childParts,
    externalAgentNotificationsByTaskId,
    onRewindToHere,
    onAnswerQuestion,
    questionAnswer,
    questionAnswers,
  } = props;
  const intl = useIntl();
  // Handle tool invocations
  if (part.type === 'dynamic-tool' || (part.type as string).startsWith('tool-')) {
    const toolPart = part as ToolPartLike;
    const rawInput = (toolPart.args || toolPart.input || {}) as {
      title?: string;
      toolName?: string;
      rawInput?: { plan?: string };
      args?: { plan?: string };
      plan?: string;
    };
    const toolName = getToolDisplayName(toolPart);

    const isExitPlanToolName = (name?: string) =>
      name === 'ExitPlanMode' ||
      name === 'tool-ExitPlanMode' ||
      name === 'Ready to code?' ||
      name === 'tool-Ready to code?' ||
      name === 'exit_plan_mode';

    // Detect ExitPlanMode (plan review) tool call
    const isExitPlan =
      isExitPlanToolName(toolName) ||
      isExitPlanToolName(rawInput?.title) ||
      isExitPlanToolName(rawInput?.toolName);
    // CC embeds plan markdown directly; Gemini provides plan_path
    const planMarkdown =
      rawInput?.rawInput?.plan || rawInput?.args?.plan || rawInput?.plan;
    const planPath = (rawInput as Record<string, unknown>)?.plan_path as string | undefined;

    if (isExitPlan) {
      return (
        <PlanRenderer
          toolPart={toolPart}
          planMarkdown={planMarkdown}
          planPath={planPath}
          messageId={message.id}
          partIndex={partIndex}
          onPermissionDecide={onPermissionDecide}
          isGemini={!!planPath && !planMarkdown}
        />
      );
    }

    // A taskboard tool that created a task renders as a card linking to its detail
    // page. Gated on the task actually existing, not merely on the tool name: a
    // streaming or failed create has nothing to link to, and must fall through to
    // the default tool rendering rather than render as nothing. (The streaming
    // case reaches here despite isCompactEligible, because segmentMessageParts
    // always keeps the active part as its own segment.)
    // A chat moving to another agent: the previous agent's handoff note.
    const handoff = handoffStep(toolPart);
    if (handoff) {
      return <HandoffRenderer step={handoff} />;
    }

    if (createdTaskNumber(toolPart) !== null) {
      return <TaskCreatedRenderer toolPart={toolPart} />;
    }

    // A workspace a conversation made: its branch, and the way into it. Same gating
    // as the task card: a streaming or failed call falls through.
    const workspace = createdWorkspace(toolPart);
    if (workspace) {
      return <WorkspaceCreatedRenderer workspace={workspace} />;
    }

    // A schedule tool that created or changed a task renders its editor inline.
    if (isScheduleTaskResult(toolPart)) {
      return <ScheduleTaskRenderer toolPart={toolPart} />;
    }

    // A visual reply (html_render) draws its page in place of the call. Same gating:
    // only once the page was published, so a streaming or failed call stays a tool row.
    if (isHtmlRenderResult(toolPart)) {
      return <HtmlRenderRenderer toolPart={toolPart} />;
    }

    // A Read of an image shows the picture under its row, read again from disk by path.
    const imageReadPath = imageReadPathOf(toolPart);
    if (imageReadPath !== null) {
      return (
        <ImageReadRenderer
          toolPart={toolPart}
          images={toolImagesOf(toolPart)}
          messageId={message.id}
          partIndex={partIndex}
          onPermissionDecide={onPermissionDecide}
        />
      );
    }

    // Render Workflow tool with dedicated card (phases skeleton + highlighted script +
    // live sub-agent progress). WorkflowToolRenderer reads isSubagentProgress itself.
    if (isWorkflowTool(toolPart)) {
      return (
        <WorkflowToolRenderer
          toolPart={toolPart}
          messageId={message.id}
          partIndex={partIndex}
          childParts={childParts?.map((cp) => {
            if (cp.type === 'tool-invocation' && 'toolInvocation' in cp) {
              return (cp as unknown as { toolInvocation: ToolPartLike }).toolInvocation;
            }
            return cp as unknown as ToolPartLike;
          })}
          onPermissionDecide={onPermissionDecide}
        />
      );
    }

    // A main chat asking who runs the threads it is about to start: Operon's own
    // form, answered through the approval round-trip like AskUserQuestion.
    if (isDispatchConfirmForm(toolPart)) {
      return <DispatchConfirmRenderer toolPart={toolPart} parts={message.parts} onPermissionDecide={onPermissionDecide} />;
    }

    // Render AskUserQuestion tool with special UI for questions
    if (isAskUserQuestionTool(toolPart)) {
      return (
        <AskUserQuestionRenderer
          toolPart={toolPart}
          messageId={message.id}
          partIndex={partIndex}
          onPermissionDecide={onPermissionDecide}
        />
      );
    }

    // Render TodoWrite tool with dedicated Queue-based UI
    if (isTodoWriteTool(toolPart)) {
      return (
        <TodoWriteRenderer
          toolPart={toolPart}
          messageId={message.id}
          partIndex={partIndex}
        />
      );
    }

    // Render external agent run tool with compact card (only when result is available)
    if (hasExternalAgentResult(toolPart)) {
      const taskId = extractExternalAgentTaskId(
        toolPart as ToolPartLike & { result?: unknown; output?: unknown },
      )
      return (
        <ExternalAgentToolRenderer
          toolPart={toolPart}
          notificationInfo={taskId ? externalAgentNotificationsByTaskId?.get(taskId) : undefined}
        />
      );
    }

    // Render Codex collab agent tool — use SubAgentRenderer if progress data available
    if (isCodexCollabAgentTool(toolPart)) {
      const codexProgress = getSubagentProgress(
        toolPart as ToolPartLike & { result?: unknown; output?: unknown },
      );
      const codexInput = (toolPart.args ?? toolPart.input ?? {}) as Record<string, unknown>;
      // A sub-agent spawned through `subAgentActivity` runs on past its turn: its
      // card shows from the start and follows the session's task list after that.
      const codexBackground = codexInput.run_in_background === true;
      if (codexBackground || (codexProgress && codexProgress.recentActivity.length > 0)) {
        const codexChildParts = convertSubagentToChildParts(codexProgress?.recentActivity ?? []);
        const codexWrapped = {
          ...toolPart,
          ...(codexProgress ? { state: mapSubagentState(codexProgress.state) } : {}),
          args: {
            ...codexInput,
            ...(codexProgress ? { description: codexProgress.agentName } : {}),
          },
        };
        return (
          <SubAgentRenderer
            toolPart={codexWrapped}
            childParts={codexChildParts}
            messageId={message.id}
            partIndex={partIndex}
            onPermissionDecide={onPermissionDecide}
          />
        );
      }
      // Hide collab agent tool until sub-thread work begins (activities > 0)
      return null;
    }

    // Render OpenCode task (subagent) — reuse SubAgentRenderer
    if (isOpencodeSubtaskTool(toolPart)) {
      return (
        <SubAgentRenderer
          toolPart={toolPart}
          childParts={(childParts ?? []).map((cp) => {
            if (cp.type === 'tool-invocation' && 'toolInvocation' in cp) {
              return (cp as unknown as { toolInvocation: ToolPartLike }).toolInvocation;
            }
            return cp as unknown as ToolPartLike;
          })}
          messageId={message.id}
          partIndex={partIndex}
          onPermissionDecide={onPermissionDecide}
        />
      );
    }

    // A Code Mode program holds the calls it made; each renders as it would on its own
    // (cards, approvals), through this same renderer.
    if (isCodeProgramTool(toolPart)) {
      return (
        <CodeProgramRenderer
          toolPart={toolPart}
          childParts={(childParts ?? []) as Array<MessagePart & ToolPartLike>}
          renderChild={(child) => (
            <MessagePartRenderer
              {...props}
              part={child}
              partIndex={message.parts.indexOf(child)}
              childParts={undefined}
            />
          )}
        />
      );
    }

    // Render Agent tool — all providers (CC, OpenCode, operon/custom, …) nest their
    // sub-agent tool steps into the main stream as child parts (bound via
    // providerMetadata.operon.parentToolCallId), rendered inline by SubAgentRenderer.
    // Also with no child parts yet: a background agent's steps arrive after its turn
    // has ended, and the card reads them itself.
    if (toolName === 'Agent') {
      return (
        <SubAgentRenderer
          toolPart={toolPart}
          childParts={(childParts ?? []).map((cp) => {
            if (cp.type === 'tool-invocation' && 'toolInvocation' in cp) {
              return (cp as unknown as { toolInvocation: ToolPartLike }).toolInvocation;
            }
            return cp as unknown as ToolPartLike;
          })}
          messageId={message.id}
          partIndex={partIndex}
          onPermissionDecide={onPermissionDecide}
        />
      );
    }

    // Render Gemini subagent progress — reuse SubAgentRenderer with converted data
    {
      const subagentProgress = getSubagentProgress(
        toolPart as ToolPartLike & { result?: unknown; output?: unknown },
      );
      if (subagentProgress) {
        const subagentChildParts = convertSubagentToChildParts(
          subagentProgress.recentActivity,
        );
        const wrappedToolPart = {
          ...toolPart,
          state: mapSubagentState(subagentProgress.state),
          args: {
            ...((toolPart.args ?? {}) as Record<string, unknown>),
            description: subagentProgress.agentName,
          },
        };
        return (
          <SubAgentRenderer
            toolPart={wrappedToolPart}
            childParts={subagentChildParts}
            messageId={message.id}
            partIndex={partIndex}
            onPermissionDecide={onPermissionDecide}
          />
        );
      }
    }

    // A call that returned pictures (a screenshot tool) shows them beside its
    // row, as a Read of an image does.
    const outputImages = toolImagesOf(toolPart);
    if (outputImages.length > 0) {
      return (
        <ImageReadRenderer
          toolPart={toolPart}
          images={outputImages}
          messageId={message.id}
          partIndex={partIndex}
          onPermissionDecide={onPermissionDecide}
        />
      );
    }

    // Same one-line row the finished call collapses into, so a running tool
    // doesn't render as a card and then jump to a row when it completes.
    return (
      <CompactToolCall
        toolPart={toolPart}
        messageId={message.id}
        partIndex={partIndex}
        onPermissionDecide={onPermissionDecide}
      />
    );
  }

  // Handle reasoning
  if (part.type === 'reasoning') {
    if (isSupersededPart(part)) return null;
    return (
      <Reasoning
        key={`${message.id}-${partIndex}`}
        className="w-full"
        defaultOpen={false}
        isStreaming={
          isStreamingMessage &&
          partIndex === message.parts.length - 1
        }
        empty={!part.text.trim()}
      >
        <ReasoningTrigger />
        <ReasoningContent>{part.text}</ReasoningContent>
      </Reasoning>
    );
  }

  // Handle attachments
  if (part.type === 'file' || part.type === 'source-document') {
    if (partIndex !== firstAttachmentIndex) return null;
    const attachmentsWithId = attachmentParts
      .filter((item): item is Extract<MessagePart, { type: 'file' | 'source-document' }> =>
        item.type === 'file' || item.type === 'source-document'
      )
      .map((item, index) => ({
        ...item,
        id: `${message.id}-attachment-${index}`,
      }));

    return (
      <Message key={`${message.id}-${partIndex}`} from={message.role}>
        {/* The cards are their own surface: no bubble around them. */}
        <MessageContent variant="none">
          <Attachments className={cn(message.role === 'assistant' && 'ml-0')}>
            {attachmentsWithId.map((file) => (
              <Attachment key={file.id} data={file}>
                <AttachmentPreview />
              </Attachment>
            ))}
          </Attachments>
        </MessageContent>
      </Message>
    );
  }

  // A follow-up the user sent mid-turn, at the point the agent read it: what
  // the reply says above it was written without it, what follows takes it in.
  const injected = getInjectedInput(part);
  if (injected) {
    return <InjectedSteerMessage key={`${message.id}-${partIndex}`} injected={injected} />;
  }

  // An automated event the agent read mid-turn, where it read it: the same step
  // line it gets when it starts a turn of its own.
  const injectedNotice = getInjectedNotice(part);
  if (injectedNotice) {
    const key = `${message.id}-${partIndex}`;
    const notices = parseBackgroundNotices(injectedNotice);
    if (notices) return <BackgroundNoticeList key={key} notices={notices} />;
    const steerNotice = parseSteerNotice(injectedNotice);
    if (steerNotice) return <SteerNoticeMessage key={key} notice={steerNotice} />;
    return (
      <p key={key} className="whitespace-pre-wrap text-xs text-muted-foreground" data-testid="injected-notice">
        {injectedNotice}
      </p>
    );
  }

  // Handle text
  if (part.type !== 'text') return null;
  if (isSupersededPart(part)) return null;
  const displayText = part.text || '';
  if (!displayText.trim()) return null;
  const question = message.role === 'assistant' ? textPartQuestion(message.parts, partIndex) : undefined;
  if (question?.hidden) return null;
  const questionKey = question ? `${message.id}:${question.sourceIndex}` : '';
  const answer = question
    ? questionAnswers?.[questionKey] ?? textPartQuestionAnswer(message.parts, question.sourceIndex) ?? questionAnswer
    : undefined;

  // Notices a background task wrote into the conversation: Claude Code's
  // `<task-notification>`s (a command or sub-agent settling, every Monitor event)
  // and operon's Monitor events / settles. User-role on the wire, but nobody typed
  // them — one step line each, and a run of one monitor's events folds into one.
  const backgroundNotices = message.role === 'user' ? parseBackgroundNotices(displayText) : undefined;
  if (backgroundNotices) {
    return <BackgroundNoticeList key={`${message.id}-${partIndex}`} notices={backgroundNotices} />;
  }

  // An external agent's result is how its answer reaches the model; the agent's
  // own card already shows it finished (and links to it), so a second
  // "completed" strip under it only repeats that. chat-derived still reads the
  // message to link the card to the child conversation.
  if (message.role === 'user' && isExternalAgentResultMessage(displayText)) {
    return null;
  }

  // A workflow result the node delivered. It is a user-role message because that
  // is how the result reaches the model, but nobody typed it — render it as a
  // result card, not as something the user said.
  if (message.role === 'user' && isWorkflowResultMessage(displayText)) {
    if (isSpecWorkflowResult(displayText)) return null;
    return <WorkflowResultMessage key={`${message.id}-${partIndex}`} text={displayText} />;
  }

  // A spec that needs the user, said in the chat it was started from.
  const specNotice = message.role === 'user' ? parseSpecNotice(displayText) : undefined;
  if (specNotice) {
    return <SpecNoticeMessage key={`${message.id}-${partIndex}`} notice={specNotice} />;
  }

  // Runtime-injected events (background task settled, extension spoke, external delivery).
  // Same story again: user-role on the wire because that is how text reaches the model
  // mid-turn, but the framework stamps them "NOT a message from the user" itself. Rendering
  // them as user bubbles is what makes the user see messages they never sent.
  const steerNotice = message.role === 'user' ? parseSteerNotice(displayText) : undefined;
  if (steerNotice) {
    return <SteerNoticeMessage key={`${message.id}-${partIndex}`} notice={steerNotice} />;
  }

  // A teammate's message, delivered through the Teams hub. Same story as the workflow
  // result above — user-role on the wire, but another agent wrote it.
  const peer = extractPeerMessage(message);
  if (peer) {
    return <PeerMessage key={`${message.id}-${partIndex}`} from={peer.from} text={displayText} />;
  }

  const text = displayText;

  // Split the context the user attached (selected text, line comments…) off
  // the front of the prompt, then parse skill tags from what remains.
  const { blocks: contextBlocks, body: userText } = message.role === 'user'
    ? parseContextBlocks(stripSystemReminders(displayText))
    : { blocks: [], body: displayText };
  const { cards: contextCards, mentions: mentionTags } = message.role === 'user'
    ? partitionContextBlocks(contextBlocks)
    : { cards: [], mentions: [] };
  const { skills: skillTags, cleanText } = message.role === 'user'
    ? parseSkillTags(userText)
    : { skills: [], cleanText: displayText };
  const hasInlineTags = mentionTags.length > 0 || skillTags.length > 0;
  const botReply = message.botBubble && message.role === 'assistant';
  const phonePrompt = message.botBubble === 'phone' && message.role === 'user';

  return (
    <Message
      key={`${message.id}-${partIndex}`}
      from={message.role}
      className={cn(
        botReply && ['gap-1', message.botBubble === 'phone' ? 'max-w-[92%]' : 'max-w-[85%]'],
        phonePrompt && 'max-w-[85%]',
      )}
    >
      {question?.text !== '' && <MessageContent
        variant={botReply ? 'muted' : phonePrompt ? 'brand' : undefined}
        className={cn((botReply || phonePrompt) && 'px-3.5 py-2.5', phonePrompt && 'text-[17px] leading-[1.4]')}
      >
        {message.role === 'user' && <UserContextBlocks cards={contextCards} />}
        {message.role === 'user' && hasInlineTags ? (
          <div className="flex items-baseline flex-wrap gap-x-1.5 gap-y-1">
            {mentionTags.length > 0 && <UserMentionTags views={mentionTags} />}
            {skillTags.map((name) => (
              <SkillTag key={name} name={name} />
            ))}
            {cleanText && <UserMessageText text={cleanText} />}
          </div>
        ) : message.role === 'user' ? (
          userText && (message.botBubble
            ? <span className="whitespace-pre-wrap">{userText}</span>
            : <UserMessageText text={userText} />)
        ) : (
          <MessageResponse
            className={PHONE_REPLY_TEXT_MD} mode="streaming" isAnimating={isStreamingMessage} parseIncompleteMarkdown={isStreamingMessage}
            uiPrograms={message.role === 'assistant' && !question ? readUiPrograms(part.providerMetadata?.operonUI) : undefined}
          >
            {question?.text ?? displayText}
          </MessageResponse>
        )}
      </MessageContent>}
      {question && !question.hidden && (
        <QuestionForm
          questions={question.questions}
          body={question.text}
          answer={answer}
          disabled={!onAnswerQuestion || answer !== undefined}
          onSubmit={(text) => onAnswerQuestion?.(questionKey, text)}
        />
      )}
      {/* Assistant action row + turn footer render at the message level (see
          MessagesList) so they stay at the bottom even when the turn ends on a
          tool call. Only the user action row is anchored to its text part. */}
      {message.role === 'user' && !message.botBubble && !message.voiceLine && partIndex === lastTextPartIndex && (
        <MessageActions className="flex-row-reverse">
          <CopyButton text={text} onCopy={onCopy} />
          <SendToButton
            availableModels={availableModels}
            onSendTo={(modelId: string, providerId: string) => onSendTo(modelId, providerId, getMessageText(message))}
            onOpen={onSendToOpen}
          />
          {onRewindToHere ? (
            <MessageAction
              onClick={onRewindToHere}
              tooltip={intl.formatMessage({ id: 'editor.rewind.toHere', defaultMessage: 'Rewind to here' })}
            >
              <HistoryIcon className="size-3" />
            </MessageAction>
          ) : null}
        </MessageActions>
      )}
    </Message>
  );
}
