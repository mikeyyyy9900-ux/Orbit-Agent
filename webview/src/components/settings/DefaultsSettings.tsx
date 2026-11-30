import { Bot, Check, ListTree, MessageCircleQuestion, Shield, ShieldCheck, Zap } from 'lucide-react';
import type { ApprovalMode, Mode, PublicConfig, WorkspaceInfo } from '@shared/protocol';
import { MODE_HINTS, MODE_LABELS } from '@shared/protocol';
import { rpc } from '@/lib/vscode';
import { cn } from '@/lib/utils';
import { Badge } from '../ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { SectionHeader } from './shared';
import type { SettingsActions } from './ProviderSettings';

const MODES: Array<{ mode: Mode; icon: typeof Bot }> = [
  { mode: 'ask', icon: MessageCircleQuestion },
  { mode: 'plan', icon: ListTree },
  { mode: 'agent', icon: Bot },
];

const APPROVALS: Array<{
  value: ApprovalMode;
  label: string;
  description: string;
  icon: typeof Shield;
}> = [
  { value: 'ask', label: 'Ask first', description: 'Every file write and terminal command needs approval.', icon: Shield },
  {
    value: 'review',
    label: 'Auto-edit',
    description: 'File edits apply automatically; commands still ask.',
    icon: ShieldCheck,
  },
  {
    value: 'trusted',
    label: 'Trusted',
    description: 'Allowlisted commands run without asking. Destructive and credential commands always ask.',
    icon: Zap,
  },
];

export function DefaultsSettings({
  config,
  approvalMode,
  workspace,
  actions,
}: {
  config: PublicConfig;
  approvalMode: ApprovalMode;
  workspace: WorkspaceInfo | null;
  actions: SettingsActions;
}) {
  const enabledModels = config.models.filter((model) => model.enabled);
  const updateDefault = async (mode: Mode, modelId: string) => {
    const key = mode === 'ask' ? 'askModelId' : mode === 'plan' ? 'planModelId' : 'agentModelId';
    await actions.run(
      () =>
        rpc('setDefaults', {
          defaults: { ...config.defaults, [key]: modelId || undefined },
        }),
      'Default updated.',
    );
  };

  return (
    <div className="space-y-5">
      <section>
        <SectionHeader
          title="Mode defaults"
          description="Orbit preselects a model for each mode. You can always override it in the composer."
        />
        <div className="space-y-2">
          {MODES.map(({ mode, icon: Icon }) => {
            const key = mode === 'ask' ? 'askModelId' : mode === 'plan' ? 'planModelId' : 'agentModelId';
            const value = config.defaults[key];
            return (
              <div key={mode} className="rounded-xl border border-border bg-card p-2.5">
                <div className="flex items-start gap-2.5">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11.5px] font-medium text-foreground">{MODE_LABELS[mode]} mode</div>
                    <div className="mt-0.5 text-[9.5px] leading-snug text-muted-foreground">{MODE_HINTS[mode]}</div>
                  </div>
                  <div className="w-[180px] shrink-0">
                    <Select
                      value={value ?? '__none__'}
                      onValueChange={(next) => void updateDefault(mode, next === '__none__' ? '' : next)}
                      disabled={actions.busy || enabledModels.length === 0}
                    >
                      <SelectTrigger className="h-7 text-[10.5px]">
                        <SelectValue placeholder="No default" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">No default</SelectItem>
                        {enabledModels.map((model) => (
                          <SelectItem key={model.id} value={model.id}>
                            {model.displayName}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <SectionHeader
          title="Approval policy"
          description="Commands and edits are gated in the tool layer, not just in the UI. The policy is stored in workspace state."
        />
        <div className="grid gap-1.5 sm:grid-cols-3">
          {APPROVALS.map((option) => {
            const Icon = option.icon;
            const active = option.value === approvalMode;
            return (
              <button
                key={option.value}
                type="button"
                disabled={actions.busy}
                onClick={() =>
                  void actions.run(
                    () => rpc('setApprovalMode', { mode: option.value }),
                    `Approval policy set to ${option.label}.`,
                  )
                }
                className={cn(
                  'relative rounded-xl border p-2.5 text-left transition-all disabled:opacity-50',
                  active
                    ? 'border-[color-mix(in_srgb,var(--orbit-accent)_45%,transparent)] bg-[color-mix(in_srgb,var(--orbit-accent)_6%,transparent)]'
                    : 'border-border bg-card hover:bg-accent',
                )}
              >
                <div className="flex items-center gap-1.5">
                  <Icon
                    className={cn(
                      'h-3.5 w-3.5',
                      active ? 'text-[var(--orbit-accent)]' : 'text-muted-foreground',
                      option.value === 'trusted' && 'text-[var(--orbit-warning)]',
                    )}
                  />
                  <span className="text-[11.5px] font-medium text-foreground">{option.label}</span>
                  {active ? <Check className="ml-auto h-3 w-3 text-[var(--orbit-accent)]" /> : null}
                </div>
                <p className="mt-1 text-[9.5px] leading-snug text-muted-foreground">{option.description}</p>
              </button>
            );
          })}
        </div>
      </section>

      <section>
        <SectionHeader title="Workspace" description="Trust and execution controls come from VS Code." />
        <div className="rounded-xl border border-border bg-card p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-[11.5px] font-medium text-foreground">
                {workspace?.name ?? 'No workspace'}
              </div>
              <div className="truncate font-mono text-[9.5px] text-muted-foreground">
                {workspace?.root ?? 'Open a folder to enable workspace tools'}
              </div>
            </div>
            <Badge variant={workspace?.trusted ? 'success' : 'warning'}>
              {workspace?.trusted ? 'Trusted' : 'Restricted Mode'}
            </Badge>
          </div>
          <p className="mt-2 text-[9.5px] leading-relaxed text-muted-foreground">
            Agent and Plan modes require a trusted workspace. In Restricted Mode, file tools are blocked and
            only Ask mode is available. Terminal execution, step limits, and the context safety margin are in
            VS Code Settings under <span className="font-mono">Orbit Agent</span>.
          </p>
        </div>
      </section>
    </div>
  );
}
