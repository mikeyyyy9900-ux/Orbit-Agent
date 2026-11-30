import { useCallback, useEffect, useState } from 'react';
import type { LearningView, MemoryFact } from '@shared/protocol';
import {
  AlertTriangle,
  Check,
  Database,
  Download,
  GraduationCap,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  Trash,
  Trash2,
  Upload,
} from 'lucide-react';
import { rpc } from '@/lib/vscode';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { SectionHeader } from './shared';
import type { SettingsActions } from './ProviderSettings';

type Scope = 'conversations' | 'secrets' | 'memory' | 'learnings' | 'all';

const CLEAR_OPTIONS: Array<{
  scope: Scope;
  title: string;
  description: string;
  detail: string;
  icon: typeof MessageSquare;
  danger: boolean;
}> = [
  {
    scope: 'conversations',
    title: 'Conversation history',
    description: 'Delete every saved conversation. Provider profiles and models stay untouched.',
    detail: 'All local chats and plans will be permanently removed.',
    icon: MessageSquare,
    danger: false,
  },
  {
    scope: 'secrets',
    title: 'Stored credentials',
    description: 'Remove all API keys and custom header values from VS Code SecretStorage.',
    detail: 'Providers remain configured, but you must re-enter their keys before they can run.',
    icon: ShieldCheck,
    danger: true,
  },
  {
    scope: 'memory',
    title: 'Project memory',
    description: 'Delete all durable facts the agent remembers across conversations in this workspace.',
    detail: 'The agent will no longer recall saved preferences or project decisions.',
    icon: Sparkles,
    danger: false,
  },
  {
    scope: 'learnings',
    title: 'Learned lessons',
    description: 'Delete the durable lessons Orbit recorded from past failures, rejections and corrections.',
    detail: 'The agent will no longer avoid previously rejected or looped actions.',
    icon: GraduationCap,
    danger: false,
  },
  {
    scope: 'all',
    title: 'Everything',
    description: 'Clear conversation history, credentials, and reset all provider and model data.',
    detail: 'This returns Orbit to a fresh installation. This cannot be undone.',
    icon: Trash2,
    danger: true,
  },
];

export function DataSettings({
  actions,
  conversationCount,
  version,
  workspaceCount,
  memoryFacts,
  onDeleteMemory,
}: {
  actions: SettingsActions;
  conversationCount: number;
  version: string;
  workspaceCount: number;
  memoryFacts: MemoryFact[];
  onDeleteMemory: (id: string) => void;
}) {
  const [confirm, setConfirm] = useState<Scope | null>(null);
  const [learnings, setLearnings] = useState<LearningView[]>([]);

  const loadLearnings = useCallback(async () => {
    try {
      const items = await rpc<LearningView[]>('listLearnings');
      setLearnings(Array.isArray(items) ? items : []);
    } catch { /* learnings are optional */ }
  }, []);
  useEffect(() => { void loadLearnings(); }, [loadLearnings]);

  const clear = async (scope: Scope) => {
    const result = await actions.run(
      () => rpc('clearData', { scope }),
      scope === 'conversations'
        ? 'Conversation history cleared.'
        : scope === 'secrets'
          ? 'Stored credentials removed.'
          : scope === 'memory'
            ? 'Project memory cleared.'
            : scope === 'learnings'
              ? 'Learned lessons cleared.'
              : 'Orbit data reset.',
    );
    if (result) {
      setConfirm(null);
      if (scope === 'learnings' || scope === 'all') void loadLearnings();
    }
  };

  return (
    <div className="space-y-5">
      <section>
        <SectionHeader
          title="Backup & restore"
          description="Configuration exports contain only metadata. API keys and custom header values are never written to disk by an export, and imports never overwrite stored secrets."
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <button
            type="button"
            disabled={actions.busy}
            onClick={() => void actions.run(() => rpc('exportConfig'), 'Configuration exported.')}
            className="group flex items-start gap-2.5 rounded-xl border border-border bg-card p-3 text-left transition-all hover:-translate-y-px hover:border-[color-mix(in_srgb,var(--orbit-accent)_40%,transparent)] hover:bg-accent disabled:opacity-50"
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[color-mix(in_srgb,var(--orbit-accent)_12%,transparent)] text-[var(--orbit-accent)]">
              <Download className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[12px] font-medium text-foreground">Export configuration</span>
              <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">
                Save providers, models, defaults, and limits to a JSON file. No secrets included.
              </span>
            </span>
          </button>
          <button
            type="button"
            disabled={actions.busy}
            onClick={() => void actions.run(() => rpc('importConfig'), 'Configuration imported.')}
            className="group flex items-start gap-2.5 rounded-xl border border-border bg-card p-3 text-left transition-all hover:-translate-y-px hover:border-[color-mix(in_srgb,var(--orbit-accent)_40%,transparent)] hover:bg-accent disabled:opacity-50"
          >
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[color-mix(in_srgb,#a78bfa_14%,transparent)] text-[#c4b5fd]">
              <Upload className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[12px] font-medium text-foreground">Import configuration</span>
              <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">
                Merge provider and model metadata from a previously exported file.
              </span>
            </span>
          </button>
        </div>
      </section>

      <section>
        <SectionHeader
          title="Local data"
          description="Everything Orbit stores lives in VS Code global storage on this machine. Nothing is synced."
        />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="rounded-xl border border-border bg-card p-2.5">
            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <MessageSquare className="h-3 w-3" />
              Conversations
            </div>
            <div className="mt-1 text-[16px] font-semibold tabular-nums text-foreground">
              {conversationCount}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-2.5">
            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <Database className="h-3 w-3" />
              Providers
            </div>
            <div className="mt-1 text-[16px] font-semibold tabular-nums text-foreground">
              {workspaceCount}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-2.5">
            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <ShieldCheck className="h-3 w-3" />
              Version
            </div>
            <div className="mt-1 truncate font-mono text-[12px] font-medium text-foreground">
              {version || '0.1.0'}
            </div>
          </div>
        </div>
      </section>

      <section>
        <SectionHeader
          title="Project memory"
          description="Durable facts that persist across conversations in this workspace. The agent can add them with the remember tool, or when you say “remember …”."
        />
        {memoryFacts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-[10.5px] text-muted-foreground">
            No saved memories yet. Tell Orbit to remember something, or use the remember tool in Agent mode.
          </div>
        ) : (
          <div className="max-h-[220px] space-y-1 overflow-y-auto scrollbar-orbit pr-0.5">
            {memoryFacts.map((fact) => (
              <div
                key={fact.id}
                className="group flex items-start gap-2 rounded-lg border border-border bg-card px-2 py-1.5"
              >
                <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-[#a78bfa]" />
                <span className="min-w-0 flex-1 text-[11px] leading-snug text-foreground/90">{fact.text}</span>
                <Button
                  variant="ghost"
                  size="iconXs"
                  onClick={() => onDeleteMemory(fact.id)}
                  className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                  aria-label="Delete memory"
                >
                  <Trash className="h-3 w-3" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <SectionHeader
          title="Learned lessons"
          description="Durable lessons recorded from rejected actions, tool failures, loops, verification failures and your corrections. They are injected into future prompts; exact repeat mistakes are blocked before the tool runs."
        />
        {learnings.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-[10.5px] text-muted-foreground">
            No lessons yet. Orbit records a lesson whenever an action fails or you correct it.
          </div>
        ) : (
          <div className="max-h-[240px] space-y-1 overflow-y-auto scrollbar-orbit pr-0.5">
            {learnings.map((item) => (
              <div key={item.id} className="group flex items-start gap-2 rounded-lg border border-border bg-card px-2 py-1.5">
                <GraduationCap className="mt-0.5 h-3 w-3 shrink-0 text-[var(--orbit-mint)]" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[11px] leading-snug text-foreground/90">{item.rule}</span>
                  <span className="mt-0.5 block font-mono text-[8.5px] text-muted-foreground">
                    {item.category} · {item.severity} · ×{item.count}{item.tool ? ` · ${item.tool}` : ''}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="iconXs"
                  className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                  disabled={actions.busy}
                  aria-label="Forget lesson"
                  onClick={() => void actions.run(
                    () => rpc('forgetLearning', { id: item.id }),
                    'Lesson forgotten.',
                  ).then(() => void loadLearnings())}
                >
                  <Trash className="h-3 w-3" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <SectionHeader
          title="Clear data"
          description="Destructive actions ask for confirmation here and are performed in the extension host."
        />
        <div className="space-y-1.5">
          {CLEAR_OPTIONS.map((option) => {
            const Icon = option.icon;
            const active = confirm === option.scope;
            return (
              <div
                key={option.scope}
                className={`rounded-xl border p-2.5 transition-colors ${
                  active
                    ? 'border-[color-mix(in_srgb,var(--orbit-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--orbit-danger)_5%,transparent)]'
                    : 'border-border bg-card'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <span
                    className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg ${
                      option.danger
                        ? 'bg-[color-mix(in_srgb,var(--orbit-danger)_12%,transparent)] text-[var(--orbit-danger)]'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11.5px] font-medium text-foreground">{option.title}</div>
                    <div className="mt-0.5 text-[9.5px] leading-snug text-muted-foreground">
                      {option.description}
                    </div>
                    {active ? (
                      <div className="mt-1.5 flex items-start gap-1.5 text-[10px] text-[var(--orbit-danger)]">
                        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                        {option.detail}
                      </div>
                    ) : null}
                  </div>
                  {active ? (
                    <div className="flex shrink-0 gap-1">
                      <Button
                        variant="destructive"
                        size="sm"
                        loading={actions.busy}
                        onClick={() => void clear(option.scope)}
                      >
                        <Check className="h-3 w-3" />
                        Confirm
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setConfirm(null)}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button
                      variant={option.danger ? 'outline' : 'ghost'}
                      size="sm"
                      onClick={() => setConfirm(option.scope)}
                      disabled={actions.busy}
                    >
                      Clear
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="rounded-xl border border-border bg-[color-mix(in_srgb,var(--vscode-foreground)_3%,transparent)] p-2.5">
        <div className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--orbit-success)]" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-foreground">Privacy by construction</span>
              <Badge variant="success">Local only</Badge>
            </div>
            <p className="mt-1 text-[9.5px] leading-relaxed text-muted-foreground">
              Keys never enter the webview, conversation history, logs, or exports. Tool calls are gated in the
              extension host, and destructive commands always require approval even in Trusted mode.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
