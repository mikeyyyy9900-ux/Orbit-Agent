import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  ChevronUp,
  Loader2,
  Paperclip,
  Shield,
  ShieldCheck,
  Square,
  Zap,
  Terminal,
  Sparkles,
} from 'lucide-react';
import type {
  ApprovalMode,
  ContextAttachment,
  MemoryFact,
  Mode,
  ModelDefinition,
  PublicConfig,
  SkillView,
  WorkspaceInfo,
} from '@shared/protocol';
import { MODE_HINTS } from '@shared/protocol';
import { rpc } from '@/lib/vscode';
import { cn, formatTokens, providerFor } from '@/lib/utils';
import { AttachmentChip, ATTACHMENT_OPTIONS } from './Attachments';
import { ModeSwitcher } from './ModeSwitcher';
import { ModelPicker } from './ModelPicker';
import { Button } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Tooltip } from './ui/tooltip';
import { filterSlashCommands, isSlashBuiltin, slashCommands, slashQuery, type SlashCommand } from './slashCommands';

const APPROVAL_OPTIONS: Array<{
  value: ApprovalMode;
  label: string;
  description: string;
  icon: typeof Shield;
}> = [
  {
    value: 'ask',
    label: 'Ask first',
    description: 'Approve every file write and terminal command.',
    icon: Shield,
  },
  {
    value: 'review',
    label: 'Auto-edit',
    description: 'Apply file edits automatically; approve commands.',
    icon: ShieldCheck,
  },
  {
    value: 'trusted',
    label: 'Trusted',
    description: 'Auto-run allowlisted commands. Destructive actions still ask.',
    icon: Zap,
  },
];

function ApprovalMenu({
  value,
  onChange,
  disabled,
}: {
  value: ApprovalMode;
  onChange: (mode: ApprovalMode) => void;
  disabled?: boolean;
}) {
  const current = APPROVAL_OPTIONS.find((option) => option.value === value) ?? APPROVAL_OPTIONS[0];
  const Icon = current.icon;
  return (
    <DropdownMenu>
      <Tooltip content={`Approval policy: ${current.label}`}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            className="h-6 gap-1 rounded-md px-1.5 text-[10.5px] text-muted-foreground"
          >
            <Icon className={cn('h-3 w-3', value === 'trusted' && 'text-[var(--orbit-warning)]')} />
            <span className="orbit-hide-sm">{current.label}</span>
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-[260px]">
        <DropdownMenuLabel>Approval policy</DropdownMenuLabel>
        {APPROVAL_OPTIONS.map((option) => {
          const OptionIcon = option.icon;
          return (
            <DropdownMenuItem
              key={option.value}
              onSelect={() => onChange(option.value)}
              className="items-start py-2"
            >
              <OptionIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
                  {option.label}
                  {option.value === value ? <Check className="h-3 w-3 text-[var(--orbit-accent)]" /> : null}
                </span>
                <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">
                  {option.description}
                </span>
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface ContextSnapshotUi {
  utilization?: number;
  contextWindowTokens?: number;
  usageSource?: string;
  cacheStatus?: string;
  cacheHitRate?: number;
  requestCacheHitRate?: number;
  current?: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; cacheCreationTokens?: number; totalTokens?: number; requests: number };
  byAgent?: Record<string, { inputTokens?: number; outputTokens?: number; requests: number }>;
  budget?: { known: boolean; level: string; utilization?: number; inputBudget?: number; remainingInputTokens?: number };
}

export function Composer({
  config,
  workspace,
  mode,
  onModeChange,
  selectedModelId,
  modelPickerOpen,
  onModelPickerOpenChange,
  onSelectModel,
  onManageModels,
  approvalMode,
  onApprovalModeChange,
  running,
  ready,
  focusSignal,
  injectText,
  injectSignal,
  memoryFacts,
  skills,
  onSend,
  onStop,
  onToast,
}: {
  config: PublicConfig;
  workspace: WorkspaceInfo | null;
  mode: Mode;
  onModeChange: (mode: Mode) => void;
  selectedModelId?: string;
  modelPickerOpen: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  onSelectModel: (id: string) => void;
  onManageModels: () => void;
  approvalMode: ApprovalMode;
  onApprovalModeChange: (mode: ApprovalMode) => void;
  running: boolean;
  ready: boolean;
  focusSignal: number;
  injectText?: string;
  injectSignal?: number;
  memoryFacts?: MemoryFact[];
  skills?: SkillView[];
  onSend: (text: string, attachments: ContextAttachment[]) => Promise<boolean>;
  onStop: () => void;
  onToast: (level: 'info' | 'success' | 'warning' | 'error', message: string) => void;
}) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<ContextAttachment[]>([]);
  const [picking, setPicking] = useState(false);
  const [contextInfo, setContextInfo] = useState<ContextSnapshotUi | null>(null);
  const [contextDetails, setContextDetails] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const model = config.models.find((item) => item.id === selectedModelId);
  const provider = providerFor(config, model);
  const hasModel = Boolean(model?.enabled);
  const restricted = workspace ? !workspace.trusted : false;
  const estimated = useMemo(() => {
    const attachmentTokens = attachments.reduce(
      (total, attachment) => total + (attachment.estimatedTokens ?? 0),
      0,
    );
    return Math.ceil(text.length / 3.5) + attachmentTokens;
  }, [text, attachments]);
  const overBudget = model ? estimated > model.contextWindowTokens * 0.8 : false;
  const slashText = slashQuery(text);
  const slashItems = useMemo(() => slashCommands(skills ?? []), [skills]);
  const slashVisible = slashText !== undefined && !running;
  const slashMatches = slashVisible ? filterSlashCommands(slashItems, slashText ?? '') : [];
  const activeSlashIndex = Math.min(slashIndex, Math.max(0, slashMatches.length - 1));

  useEffect(() => {
    if (focusSignal > 0) {
      textareaRef.current?.focus();
    }
  }, [focusSignal]);

  useEffect(() => {
    if (!injectSignal || !injectText) return;
    setText(injectText);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
    // Injected once per signal; the text itself is intentionally not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [injectSignal]);

  useEffect(() => {
    let active = true;
    const load = () => { void rpc<ContextSnapshotUi>('contextSnapshot').then((snapshot) => { if (active) setContextInfo(snapshot); }).catch(() => undefined); };
    load();
    const timer = window.setInterval(load, running ? 2_000 : 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [running, selectedModelId]);

  useEffect(() => { setSlashIndex(0); }, [slashText]);

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(190, Math.max(46, element.scrollHeight))}px`;
  }, [text]);

  const addAttachment = async (kind: ContextAttachment['kind']) => {
    setPicking(true);
    try {
      const picked = await rpc<ContextAttachment[]>('pickContext', { kind });
      if (Array.isArray(picked) && picked.length > 0) {
        setAttachments((current) => {
          const ids = new Set(current.map((attachment) => attachment.id));
          return [...current, ...picked.filter((attachment) => !ids.has(attachment.id))].slice(0, 12);
        });
      }
    } catch (error) {
      onToast('error', error instanceof Error ? error.message : 'Could not attach that context.');
    } finally {
      setPicking(false);
    }
  };

  const applySlashItem = (item: SlashCommand) => {
    setText(item.takesArgs ? `/${item.command} ` : `/${item.command}`);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const submit = async () => {
    if (running) return;
    if (!text.trim() && attachments.length === 0) return;
    const trimmed = text.trim();
    if (trimmed === '/') {
      onToast('info', 'Choose a skill or command from the list while typing /.');
      return;
    }
    if (!hasModel && !isSlashBuiltin(trimmed)) {
      onToast('warning', 'Choose a model before sending a message.');
      return;
    }
    const sent = await onSend(text, attachments);
    if (sent) {
      setText('');
      setAttachments([]);
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    }
  };

  const placeholder =
    mode === 'ask'
      ? 'Ask, or type / for skills and commands…'
      : mode === 'plan'
        ? 'Describe the task and Orbit will inspect and plan it…'
        : 'Describe a task, or type / to invoke a skill…';

  return (
    <div className="shrink-0 px-2 pb-2 pt-1">
      {restricted ? (
        <div className="mb-1.5 flex items-start gap-1.5 rounded-lg border border-[color-mix(in_srgb,var(--orbit-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--orbit-warning)_7%,transparent)] px-2.5 py-1.5 text-[10.5px] leading-snug text-[var(--orbit-warning)]">
          <Shield className="mt-0.5 h-3 w-3 shrink-0" />
          <span>
            Restricted Mode: file reads and edits are blocked. Ask mode can still explain what you paste.
            Trust the workspace to unlock the agent.
          </span>
        </div>
      ) : null}

      <div className="orbit-glow-border relative rounded-xl border border-border bg-card shadow-[0_10px_30px_-24px_rgba(0,0,0,0.8)]">
        {slashVisible && slashMatches.length > 0 ? (
          <div className="absolute bottom-full left-0 z-40 mb-1 w-[min(460px,calc(100vw-24px))] overflow-hidden rounded-lg border border-border bg-card shadow-lg">
            <div className="flex items-center gap-1.5 border-b border-border px-2.5 py-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              <Terminal className="h-3 w-3" /> Slash commands
              <span className="ml-auto normal-case tracking-normal">↑↓ navigate · Enter select · Esc close</span>
            </div>
            <ul className="max-h-[220px] overflow-y-auto py-1">
              {slashMatches.map((item, index) => (
                <li key={`${item.kind}:${item.command}`}>
                  <button
                    type="button"
                    onMouseDown={(event) => { event.preventDefault(); applySlashItem(item); }}
                    className={cn(
                      'flex w-full items-start gap-2 px-2.5 py-1.5 text-left hover:bg-accent/60',
                      index === activeSlashIndex && 'bg-accent/70',
                    )}
                  >
                    {item.kind === 'skill' ? <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-[var(--orbit-accent)]" /> : <Terminal className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-[11.5px] text-foreground">{item.label}</span>
                      <span className="block truncate text-[10px] text-muted-foreground">{item.description}</span>
                    </span>
                    <span className="shrink-0 text-[9px] uppercase text-muted-foreground/70">{item.kind}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {attachments.length > 0 ? (
          <div className="flex flex-wrap gap-1 border-b border-border px-2 py-1.5">
            {attachments.map((attachment) => (
              <AttachmentChip
                key={attachment.id}
                attachment={attachment}
                onRemove={() =>
                  setAttachments((current) => current.filter((item) => item.id !== attachment.id))
                }
              />
            ))}
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (slashVisible && slashMatches.length > 0) {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setSlashIndex((index) => (index + 1) % slashMatches.length);
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setSlashIndex((index) => (index - 1 + slashMatches.length) % slashMatches.length);
                return;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault();
                applySlashItem(slashMatches[activeSlashIndex]);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setText('');
                setSlashIndex(0);
                return;
              }
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
          placeholder={placeholder}
          rows={2}
          spellCheck={false}
          className="orbit-textarea block max-h-[190px] min-h-[46px] w-full resize-none bg-transparent px-3 pt-2.5 text-[12.5px] leading-relaxed text-foreground outline-hidden placeholder:text-muted-foreground/75"
          aria-label="Message Orbit Agent"
        />

        <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1.5 pt-0.5">
          <DropdownMenu>
            <Tooltip content="Attach context">
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="iconSm"
                  disabled={picking}
                  className="text-muted-foreground"
                  aria-label="Attach context"
                >
                  {picking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Paperclip className="h-3.5 w-3.5" />}
                </Button>
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="start" className="w-[260px]">
              <DropdownMenuLabel>Add context</DropdownMenuLabel>
              {ATTACHMENT_OPTIONS.map((option) => {
                const Icon = option.icon;
                return (
                  <DropdownMenuItem key={option.kind} onSelect={() => void addAttachment(option.kind)}>
                    <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[11.5px] text-foreground">{option.label}</span>
                      <span className="block truncate text-[9.5px] text-muted-foreground">
                        {option.description}
                      </span>
                    </span>
                  </DropdownMenuItem>
                );
              })}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onManageModels}>
                <span className="text-[11px] text-muted-foreground">Manage models…</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <ModeSwitcher mode={mode} onChange={onModeChange} disabled={running} />

          <span className="mx-0.5 h-4 w-px bg-border" />

          <ApprovalMenu value={approvalMode} onChange={onApprovalModeChange} disabled={running} />

          <div className="ml-auto flex min-w-0 items-center gap-1">
            <Tooltip content={model ? `Draft ~${formatTokens(estimated)} tokens; active request context from provider telemetry.` : 'No model selected'}>
              <button
                type="button"
                className={cn(
                  'orbit-hide-sm hidden items-center gap-1 rounded px-1 font-mono text-[9.5px] sm:inline-flex',
                  contextInfo?.budget?.level === 'critical' || overBudget ? 'text-[var(--orbit-danger)]' : contextInfo?.budget?.level === 'pressure' ? 'text-[var(--orbit-warning)]' : 'text-muted-foreground/80',
                )}
                onClick={() => setContextDetails((value) => !value)}
              >
                <span>CONTEXT</span>
                <span>{formatTokens(contextInfo?.current?.inputTokens ?? estimated)} / {formatTokens(model?.contextWindowTokens ?? 0)}</span>
                <span>{Math.round((contextInfo?.budget?.utilization ?? contextInfo?.utilization ?? 0) * 100)}%</span>
              </button>
            </Tooltip>
            {contextInfo?.cacheStatus === 'hit' ? (
              <Tooltip content={`Cached ${formatTokens(contextInfo.current?.cachedInputTokens ?? 0)} tokens; hit rate ${Math.round((contextInfo.cacheHitRate ?? 0) * 100)}%.`}>
                <span className="rounded bg-[color-mix(in_srgb,var(--orbit-success)_16%,transparent)] px-1 font-mono text-[9px] text-[var(--orbit-success)]">CACHE HIT</span>
              </Tooltip>
            ) : contextInfo?.cacheStatus === 'write' ? (
              <Tooltip content="Provider reported cache creation tokens.">
                <span className="rounded bg-[color-mix(in_srgb,var(--orbit-accent)_16%,transparent)] px-1 font-mono text-[9px] text-[var(--orbit-accent)]">CACHE WRITE</span>
              </Tooltip>
            ) : contextInfo?.cacheStatus === 'unsupported' ? (
              <Tooltip content="This provider/model has no confirmed prompt caching.">
                <span className="rounded bg-muted px-1 font-mono text-[9px] text-muted-foreground">CACHE —</span>
              </Tooltip>
            ) : null}

            <ModelPicker
              config={config}
              mode={mode}
              selectedModelId={selectedModelId}
              open={modelPickerOpen}
              onOpenChange={onModelPickerOpenChange}
              onSelect={onSelectModel}
              onManage={onManageModels}
            />

            {running ? (
              <Tooltip content="Stop the current run">
                <Button
                  variant="outline"
                  size="iconSm"
                  onClick={onStop}
                  className="border-[color-mix(in_srgb,var(--orbit-danger)_40%,transparent)] text-[var(--orbit-danger)] hover:bg-[color-mix(in_srgb,var(--orbit-danger)_12%,transparent)]"
                  aria-label="Stop"
                >
                  <Square className="h-3 w-3 fill-current" />
                </Button>
              </Tooltip>
            ) : (
              <Tooltip content={hasModel ? 'Send · Enter' : 'Choose a model first'}>
                <Button
                  variant="accent"
                  size="iconSm"
                  onClick={() => void submit()}
                  disabled={!ready || !hasModel || (!text.trim() && attachments.length === 0)}
                  className="h-7 w-7 rounded-lg"
                  aria-label="Send message"
                >
                  <ArrowUp className="h-4 w-4" strokeWidth={2.4} />
                </Button>
              </Tooltip>
            )}
          </div>
        </div>
      </div>

      {contextDetails && contextInfo ? (
        <div className="mt-1 rounded-lg border border-border bg-card p-2 text-[10px]">
          <div className="flex items-center justify-between text-[10.5px] font-medium text-foreground">
            <span>Context & cache diagnostics</span>
            <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setContextDetails(false)}>Close</button>
          </div>
          <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-muted-foreground">
            <span>Source</span><span>{contextInfo.usageSource ?? 'unavailable'}{contextInfo.budget?.known === false ? ' · unknown window' : ''}</span>
            <span>Input / output</span><span>{formatTokens(contextInfo.current?.inputTokens)} / {formatTokens(contextInfo.current?.outputTokens)}</span>
            <span>Cached / write</span><span>{formatTokens(contextInfo.current?.cachedInputTokens)} / {formatTokens(contextInfo.current?.cacheCreationTokens)}</span>
            <span>Cache hit rate</span><span>{contextInfo.cacheHitRate === undefined ? 'unknown' : `${Math.round(contextInfo.cacheHitRate * 100)}%`}</span>
            <span>Remaining budget</span><span>{formatTokens(contextInfo.budget?.remainingInputTokens)}</span>
            <span>Requests</span><span>{contextInfo.current?.requests ?? 0}</span>
          </div>
          {Object.entries(contextInfo.byAgent ?? {}).length > 0 ? (
            <div className="mt-1 border-t border-border pt-1">
              <div className="text-muted-foreground">By agent</div>
              {Object.entries(contextInfo.byAgent ?? {}).map(([agent, value]) => (
                <div key={agent} className="flex justify-between gap-2">
                  <span className="truncate">{agent}</span>
                  <span className="font-mono">{formatTokens(value.inputTokens)} / {formatTokens(value.outputTokens)}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {memoryFacts && memoryFacts.length > 0 ? (
        <div
          className="mt-1 flex items-center gap-1.5 truncate px-1 text-[9.5px] text-muted-foreground/70"
          title={memoryFacts.map((fact) => `• ${fact.text}`).join('\n')}
        >
          <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,#a78bfa_18%,transparent)] text-[8px] text-[#c4b5fd]">
            {memoryFacts.length}
          </span>
          <span className="truncate">
            Remembering: {memoryFacts[memoryFacts.length - 1].text}
          </span>
        </div>
      ) : null}

      <div className="mt-1 flex items-center justify-between gap-2 px-1 text-[9.5px] text-muted-foreground/80">
        <span className="truncate">
          {MODE_HINTS[mode]}
          {restricted ? ' · Restricted Mode' : ''}
        </span>
        <span className="orbit-hide-sm hidden shrink-0 items-center gap-1">
          {provider ? (
            <>
              <ChevronUp className="h-2.5 w-2.5 rotate-45" />
              {provider.displayName}
            </>
          ) : (
            'No provider'
          )}
          <span className="mx-0.5">·</span>
          Enter to send
        </span>
      </div>
    </div>
  );
}
