import { useEffect, useRef, useState } from 'react';
import { ArrowDown, Bot, Bug, FileSearch, GitPullRequest, Sparkles, TestTube2 } from 'lucide-react';
import type { Conversation, PublicConfig, WorkspaceInfo } from '@shared/protocol';
import { Button } from './ui/button';
import { OrbitMark } from './orbit/OrbitMark';
import { MessageBubble } from './MessageBubble';

const SUGGESTIONS = [
  {
    icon: FileSearch,
    title: 'Explain this codebase',
    prompt: 'Give me a tour of this codebase: the main entry points, the architecture, and where I should start reading.',
  },
  {
    icon: Bug,
    title: 'Find and fix a bug',
    prompt: 'Help me find and fix a bug. Start by asking me what is failing, or inspect the workspace for likely issues.',
  },
  {
    icon: TestTube2,
    title: 'Write tests',
    prompt: 'Identify the most important untested code in this workspace and propose a focused test plan before writing tests.',
  },
  {
    icon: GitPullRequest,
    title: 'Review my changes',
    prompt: 'Review my current Git changes for correctness, regressions, and missing tests. Use git_status and git_diff first.',
  },
];

function EmptyState({
  config,
  workspace,
  onOpenSettings,
  onSuggestion,
}: {
  config: PublicConfig;
  workspace: WorkspaceInfo | null;
  onOpenSettings: () => void;
  onSuggestion: (text: string) => void;
}) {
  const noProviders = config.providers.length === 0;
  const noModels = config.models.length === 0;
  return (
    <div className="flex min-h-full flex-col items-center justify-center px-4 py-8 text-center">
      <div className="relative mb-4">
        <div className="absolute inset-0 -z-10 rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,var(--orbit-accent)_22%,transparent),transparent_68%)] blur-xl" />
        <OrbitMark size={58} />
      </div>
      <h1 className="text-[19px] font-semibold tracking-[-0.02em]">
        <span className="orbit-text-gradient">What should we orbit?</span>
      </h1>
      <p className="mt-1.5 max-w-[330px] text-[11.5px] leading-relaxed text-muted-foreground">
        {workspace?.name
          ? `Working in ${workspace.name}. Pick a mode, choose your model, and describe the task.`
          : 'Open a folder to give Orbit workspace context, then describe the task.'}
      </p>

      {noProviders || noModels ? (
        <div className="mt-5 w-full max-w-[340px] rounded-xl border border-[color-mix(in_srgb,var(--orbit-accent)_28%,transparent)] bg-[color-mix(in_srgb,var(--orbit-accent)_5%,transparent)] p-3 text-left">
          <div className="flex items-center gap-2">
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-[color-mix(in_srgb,var(--orbit-accent)_14%,transparent)] text-[var(--orbit-accent)]">
              <Sparkles className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-medium text-foreground">
                {noProviders ? 'Connect your first provider' : 'Add a model'}
              </div>
              <div className="text-[10.5px] text-muted-foreground">
                {noProviders
                  ? 'OpenRouter, NVIDIA NIM, OpenAI, or any compatible endpoint.'
                  : 'Pick a model from your provider’s catalogue.'}
              </div>
            </div>
          </div>
          <div className="mt-2.5 flex gap-1.5">
            <Button variant="accent" size="sm" onClick={onOpenSettings} className="flex-1">
              <Sparkles className="h-3 w-3" />
              Set up Orbit
            </Button>
          </div>
          <p className="mt-2 text-[9.5px] leading-snug text-muted-foreground">
            Your API key is stored only in VS Code SecretStorage. It never reaches this webview, logs, or exports.
          </p>
        </div>
      ) : null}

      <div className="mt-5 grid w-full max-w-[420px] grid-cols-1 gap-1.5 sm:grid-cols-2">
        {SUGGESTIONS.map((suggestion) => {
          const Icon = suggestion.icon;
          return (
            <button
              key={suggestion.title}
              type="button"
              onClick={() => onSuggestion(suggestion.prompt)}
              className="group flex items-start gap-2 rounded-xl border border-border bg-card px-2.5 py-2 text-left transition-all hover:-translate-y-px hover:border-[color-mix(in_srgb,var(--orbit-accent)_35%,transparent)] hover:bg-accent"
            >
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground transition-colors group-hover:text-[var(--orbit-accent)]">
                <Icon className="h-3 w-3" />
              </span>
              <span className="min-w-0">
                <span className="block text-[11.5px] font-medium text-foreground">{suggestion.title}</span>
                <span className="mt-0.5 block truncate text-[9.5px] text-muted-foreground">
                  {suggestion.title === 'Explain this codebase'
                    ? 'Architecture and entry points'
                    : suggestion.title === 'Find and fix a bug'
                      ? 'Investigate a failure'
                      : suggestion.title === 'Write tests'
                        ? 'Plan coverage first'
                        : 'Correctness and regressions'}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-5 flex items-center gap-1.5 text-[9.5px] text-muted-foreground/70">
        <Bot className="h-3 w-3" />
        Google ADK · provider-agnostic · BYOK
      </div>
    </div>
  );
}

export function Thread({
  conversation,
  config,
  workspace,
  running,
  onOpenSettings,
  onSuggestion,
  onRetry,
}: {
  conversation: Conversation | null;
  config: PublicConfig;
  workspace: WorkspaceInfo | null;
  running: boolean;
  onOpenSettings: () => void;
  onSuggestion: (text: string) => void;
  onRetry: (message: Conversation['messages'][number]) => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const messages = conversation?.messages ?? [];
  const lastMessage = messages[messages.length - 1];
  const streamTick = lastMessage?.text.length ?? 0;

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    if (atBottom) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages.length, streamTick, atBottom]);

  useEffect(() => {
    const element = viewportRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [conversation?.id]);

  const handleScroll = () => {
    const element = viewportRef.current;
    if (!element) return;
    setAtBottom(element.scrollHeight - element.scrollTop - element.clientHeight < 90);
  };

  const jumpToLatest = () => {
    const element = viewportRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    setAtBottom(true);
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={viewportRef}
        onScroll={handleScroll}
        className="orbit-thread h-full overflow-y-auto scrollbar-orbit px-3 py-3"
      >
        {messages.length === 0 ? (
          <EmptyState
            config={config}
            workspace={workspace}
            onOpenSettings={onOpenSettings}
            onSuggestion={onSuggestion}
          />
        ) : (
          <>
            {messages.map((message, index) => {
              const previousUser = [...messages.slice(0, index)]
                .reverse()
                .find((item) => item.role === 'user');
              return (
                <MessageBubble
                  key={message.id}
                  message={message}
                  onRetry={
                    message.role === 'assistant' && previousUser
                      ? () => onRetry(previousUser)
                      : undefined
                  }
                />
              );
            })}
            {running && !lastMessage?.streaming ? (
              <div className="mb-4 flex items-center gap-2 text-[10.5px] text-muted-foreground">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--orbit-accent)]" />
                Orbit is working…
              </div>
            ) : null}
          </>
        )}
      </div>

      {!atBottom && messages.length > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
          <Button
            variant="outline"
            size="sm"
            onClick={jumpToLatest}
            className="pointer-events-auto h-6 rounded-full bg-popover/95 px-2 text-[10px] shadow-panel"
          >
            <ArrowDown className="h-3 w-3" />
            Jump to latest
          </Button>
        </div>
      ) : null}
    </div>
  );
}
