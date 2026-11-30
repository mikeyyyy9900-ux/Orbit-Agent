import { useMemo, useState } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import {
  Check,
  ChevronDown,
  Eye,
  Search,
  Settings2,
  Sparkles,
  Wrench,
} from 'lucide-react';
import type { ModelDefinition, Mode, PublicConfig } from '@shared/protocol';
import { cn, formatContextWindow, providerFor } from '@/lib/utils';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Input } from './ui/input';

function CapabilityDots({ model }: { model: ModelDefinition }) {
  return (
    <span className="flex items-center gap-1.5 text-muted-foreground">
      {model.capabilities.toolCalling === 'supported' ? (
        <span title="Tool calling supported">
          <Wrench className="h-3 w-3" />
        </span>
      ) : null}
      {model.capabilities.visionInput === 'supported' ? (
        <span title="Image input supported">
          <Eye className="h-3 w-3" />
        </span>
      ) : null}
      {model.lastTest ? (
        <span
          className={cn(
            'h-1.5 w-1.5 rounded-full',
            model.lastTest.ok ? 'bg-[var(--orbit-success)]' : 'bg-[var(--orbit-danger)]',
          )}
          title={model.lastTest.ok ? 'Last test passed' : 'Last test failed'}
        />
      ) : null}
    </span>
  );
}

function ModelRow({
  model,
  config,
  selected,
  onSelect,
}: {
  model: ModelDefinition;
  config: PublicConfig;
  selected: boolean;
  onSelect: () => void;
}) {
  const provider = providerFor(config, model);
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent',
        selected && 'bg-[color-mix(in_srgb,var(--orbit-accent)_9%,transparent)]',
      )}
    >
      <span
        className={cn(
          'grid h-6 w-6 shrink-0 place-items-center rounded-md border text-[10px] font-semibold uppercase',
          selected
            ? 'border-[color-mix(in_srgb,var(--orbit-accent)_45%,transparent)] text-[var(--orbit-accent)]'
            : 'border-border text-muted-foreground',
        )}
      >
        {provider?.displayName.slice(0, 1) ?? '?'}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-[12px] font-medium text-foreground">{model.displayName}</span>
          {model.favourite ? <Sparkles className="h-3 w-3 shrink-0 text-[#a78bfa]" /> : null}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 truncate font-mono text-[10px] text-muted-foreground">
          <span className="truncate">{model.remoteModelId}</span>
          <span className="text-muted-foreground/50">·</span>
          <span className="shrink-0">{formatContextWindow(model.contextWindowTokens)}</span>
        </span>
      </span>
      <CapabilityDots model={model} />
      {selected ? <Check className="h-3.5 w-3.5 shrink-0 text-[var(--orbit-accent)]" /> : null}
    </button>
  );
}

export function ModelPicker({
  config,
  mode,
  selectedModelId,
  open,
  onOpenChange,
  onSelect,
  onManage,
}: {
  config: PublicConfig;
  mode: Mode;
  selectedModelId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (modelId: string) => void;
  onManage: () => void;
}) {
  const [query, setQuery] = useState('');
  const selected = config.models.find((model) => model.id === selectedModelId);
  const provider = providerFor(config, selected);
  const enabledModels = useMemo(() => config.models.filter((model) => model.enabled), [config.models]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return enabledModels;
    return enabledModels.filter((model) => {
      const owner = providerFor(config, model)?.displayName ?? '';
      return `${model.displayName} ${model.remoteModelId} ${owner}`.toLowerCase().includes(needle);
    });
  }, [enabledModels, query, config]);

  const favourites = filtered.filter((model) => model.favourite);
  const recents = filtered.filter(
    (model) => !model.favourite && config.recentModelIds.includes(model.id),
  );
  const rest = filtered.filter(
    (model) => !model.favourite && !config.recentModelIds.includes(model.id),
  );
  const groups = useMemo(() => {
    const byProvider = new Map<string, ModelDefinition[]>();
    for (const model of rest) {
      const list = byProvider.get(model.providerId) ?? [];
      list.push(model);
      byProvider.set(model.providerId, list);
    }
    return [...byProvider.entries()].map(([providerId, models]) => ({
      providerId,
      name: config.providers.find((item) => item.id === providerId)?.displayName ?? 'Provider',
      models,
    }));
  }, [rest, config.providers]);

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          className={cn(
            'group flex min-w-0 max-w-[240px] items-center gap-1.5 rounded-lg border border-transparent px-1.5 py-1 text-left transition-colors hover:border-border hover:bg-accent',
            open && 'border-border bg-accent',
          )}
          aria-label="Select model"
        >
          <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[linear-gradient(135deg,color-mix(in_srgb,var(--orbit-accent)_35%,transparent),color-mix(in_srgb,#a78bfa_35%,transparent))]">
            <span className="h-1.5 w-1.5 rounded-full bg-foreground/80" />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[11.5px] font-medium text-foreground">
              {selected?.displayName ?? 'Choose a model'}
            </span>
            <span className="orbit-hide-sm block truncate text-[9.5px] text-muted-foreground">
              {provider?.displayName ?? 'No model configured'}
            </span>
          </span>
          <ChevronDown
            className={cn('h-3 w-3 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')}
          />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={10}
          className="z-[70] w-[min(370px,calc(100vw-20px))] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-panel data-[state=open]:animate-fade-up"
        >
          <div className="flex items-center gap-2 border-b border-border px-2.5 py-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <Input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search models"
              className="h-6 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
            />
            <Badge variant="secondary">{enabledModels.length}</Badge>
          </div>
          <div className="max-h-[320px] overflow-y-auto scrollbar-orbit p-1">
            {filtered.length === 0 ? (
              <div className="px-3 py-6 text-center text-[11.5px] text-muted-foreground">
                {enabledModels.length === 0
                  ? 'No enabled models yet. Add a provider and a model to get started.'
                  : 'No models match that search.'}
              </div>
            ) : null}
            {favourites.length > 0 ? (
              <>
                <div className="px-2 pb-1 pt-1.5 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
                  Favourites
                </div>
                {favourites.map((model) => (
                  <ModelRow
                    key={model.id}
                    model={model}
                    config={config}
                    selected={model.id === selectedModelId}
                    onSelect={() => {
                      onSelect(model.id);
                      onOpenChange(false);
                    }}
                  />
                ))}
              </>
            ) : null}
            {recents.length > 0 ? (
              <>
                <div className="px-2 pb-1 pt-2 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
                  Recent
                </div>
                {recents.map((model) => (
                  <ModelRow
                    key={model.id}
                    model={model}
                    config={config}
                    selected={model.id === selectedModelId}
                    onSelect={() => {
                      onSelect(model.id);
                      onOpenChange(false);
                    }}
                  />
                ))}
              </>
            ) : null}
            {groups.map((group) => (
              <div key={group.providerId}>
                <div className="px-2 pb-1 pt-2 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
                  {group.name}
                </div>
                {group.models.map((model) => (
                  <ModelRow
                    key={model.id}
                    model={model}
                    config={config}
                    selected={model.id === selectedModelId}
                    onSelect={() => {
                      onSelect(model.id);
                      onOpenChange(false);
                    }}
                  />
                ))}
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between border-t border-border px-2 py-1.5">
            <span className="text-[9.5px] text-muted-foreground">
              Mode default: {mode === 'ask' ? 'Ask' : mode === 'plan' ? 'Plan' : 'Agent'}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onOpenChange(false);
                onManage();
              }}
            >
              <Settings2 className="h-3.5 w-3.5" />
              Manage models
            </Button>
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
