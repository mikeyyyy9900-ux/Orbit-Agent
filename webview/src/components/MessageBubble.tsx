import { memo, useState } from 'react';
import { AlertCircle, Check, Copy, RefreshCw, User } from 'lucide-react';
import type { ChatMessage, ReasoningBlock, ToolCallView } from '@shared/protocol';
import { rpc } from '@/lib/vscode';
import { formatRelativeTime, formatTokens } from '@/lib/utils';
import {
  rendererFor,
  stepStateForTool,
  thoughtLabelFor,
  thinkingStepFor,
  toolStepFor,
} from '@/lib/agentElementsAdapter';
import { partsOf } from '@/lib/messageParts';
import { AttachmentChip } from './Attachments';
import { OrbitMark } from './orbit/OrbitMark';
import { Markdown } from './agent-elements/markdown';
import { TextShimmer } from './agent-elements/text-shimmer';
import { ToolRowBase } from './agent-elements/tools/tool-row-base';
import { GenericToolRow } from './agent-elements/tools/generic-tool';
import { OrbitEditToolDiffCard } from './OrbitEditToolDiffCard';
import { BashToolTerminalCard } from './agent-elements/tools/bash-tool';
import type { StepState } from './agent-elements/types/timeline';
import { Button } from './ui/button';

/**
 * Upstream's ThinkingCollapsed hardcodes completeLabel="Thought", so the
 * elapsed-seconds label Orbit shows is composed here on the exported
 * ToolRowBase rather than by editing the vendored file.
 */
function ThinkingRow({ block, running }: { block: ReasoningBlock; running: boolean }) {
  const [open, setOpen] = useState(false);
  const step = thinkingStepFor(block, running);
  const state: StepState = running && !block.endedAt ? 'animating' : 'complete';

  return (
    <ToolRowBase
      shimmerLabel="Thinking"
      completeLabel={thoughtLabelFor(block, running)}
      isAnimating={state === 'animating'}
      expandable={Boolean(step.thoughtContent)}
      expanded={open}
      onToggleExpand={() => setOpen((value) => !value)}
    >
      <div className="max-h-[175px] overflow-y-auto">
        <p className="text-sm text-muted-foreground whitespace-pre-wrap">{step.thoughtContent}</p>
      </div>
    </ToolRowBase>
  );
}

const ToolRow = memo(function ToolRow({ tool, running }: { tool: ToolCallView; running: boolean }) {
  const step = toolStepFor(tool);
  const state = stepStateForTool(tool, running);
  const kind = rendererFor(tool);

  if (kind === 'edit') return <OrbitEditToolDiffCard step={step} state={state} onComplete={() => {}} />;
  if (kind === 'bash') return <BashToolTerminalCard step={step} state={state} onComplete={() => {}} />;
  return <GenericToolRow step={step} state={state} onComplete={() => {}} />;
});

function WaitingRow() {
  return (
    <TextShimmer as="span" duration={1.2} className="inline-flex h-4 items-center text-sm leading-none">
      Thinking
    </TextShimmer>
  );
}

function ErrorNotice({ message, onRetry }: { message: ChatMessage; onRetry?: () => void }) {
  if (!message.error) return null;
  return (
    <div className="mt-2 rounded-lg border border-[color-mix(in_srgb,var(--orbit-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--orbit-danger)_6%,transparent)] px-2.5 py-2">
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--orbit-danger)]" />
        <div className="min-w-0 flex-1">
          <div className="text-[11.5px] font-medium text-[var(--orbit-danger)]">{message.error.title}</div>
          <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{message.error.message}</div>
          {onRetry && message.error.retryable !== false ? (
            <Button variant="outline" size="sm" className="mt-2 h-6" onClick={onRetry}>
              <RefreshCw className="h-3 w-3" />
              Retry
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export const MessageBubble = memo(function MessageBubble({ message, onRetry }: { message: ChatMessage; onRetry?: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await rpc('copyText', { text: message.text });
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  if (message.role === 'user') {
    return (
      <article className="mb-4 flex animate-fade-up flex-col items-end">
        <div className="mb-1 flex items-center gap-1.5 pr-0.5 text-[9.5px] text-muted-foreground">
          <span>{formatRelativeTime(message.createdAt)}</span>
          <span className="grid h-4 w-4 place-items-center rounded-full bg-muted">
            <User className="h-2.5 w-2.5" />
          </span>
        </div>
        <div className="max-w-[88%] rounded-2xl rounded-br-md border border-border bg-[color-mix(in_srgb,var(--vscode-foreground)_5%,transparent)] px-3 py-2">
          {message.attachments && message.attachments.length > 0 ? (
            <div className="mb-1.5 flex flex-wrap justify-end gap-1">
              {message.attachments.map((attachment) => (
                <AttachmentChip key={attachment.id} attachment={attachment} />
              ))}
            </div>
          ) : null}
          <div className="whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-foreground">
            {message.text}
          </div>
        </div>
      </article>
    );
  }

  const parts = partsOf(message);
  const running = Boolean(message.streaming);
  return (
    <article className="group mb-5 animate-fade-up">
      <div className="mb-1.5 flex items-center gap-1.5 text-[9.5px] text-muted-foreground">
        <OrbitMark size={16} animated={false} />
        <span className="font-medium text-foreground/85">Orbit</span>
        {message.modelLabel ? (
          <>
            <span className="text-muted-foreground/40">·</span>
            <span className="truncate">{message.modelLabel}</span>
          </>
        ) : null}
        <span className="text-muted-foreground/40">·</span>
        <span>{formatRelativeTime(message.createdAt)}</span>
      </div>

      <div className="min-w-0 space-y-1">
        {parts.map((part) => {
          if (part.kind === 'reasoning') return <ThinkingRow key={part.key} block={part.block} running={running} />;
          if (part.kind === 'tool') {
            // update_plan and update_todos have dedicated surfaces in WorkPanel;
            // only surface them here when they failed so errors stay visible.
            if (
              part.tool.status !== 'error' &&
              (part.tool.name === 'update_plan' || part.tool.name === 'update_todos')
            ) {
              return null;
            }
            return <ToolRow key={part.key} tool={part.tool} running={running} />;
          }
          return (
            <div key={part.key}>
              <Markdown content={part.text} />
              {running && part.isLast ? (
                <span className="ml-0.5 inline-block h-3.5 w-[2px] translate-y-[2px] animate-caret-blink bg-[var(--orbit-accent)]" />
              ) : null}
            </div>
          );
        })}
        {parts.length === 0 && running ? <WaitingRow /> : null}
        <ErrorNotice message={message} onRetry={onRetry} />
        {message.text && !running ? (
          <div className="mt-1.5 flex items-center gap-2 text-[9.5px] text-muted-foreground/80">
            {message.usage ? (
              <span className="font-mono">
                {message.usage.estimated ? '~' : ''}
                {formatTokens(message.usage.inputTokens)} in · {formatTokens(message.usage.outputTokens)} out
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void copy()}
              className="inline-flex items-center gap-1 rounded px-1 py-0.5 opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
              aria-label="Copy response"
            >
              {copied ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        ) : null}
      </div>
    </article>
  );
});
