import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Download,
  KeyRound,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import type { DiscoveryResult, ProviderDraft, ProviderType } from '@shared/protocol';
import { DEFAULT_CAPABILITIES } from '@shared/protocol';
import { rpc } from '@/lib/vscode';
import { cn, formatContextWindow } from '@/lib/utils';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input, Field, Textarea } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Switch } from '../ui/switch';
import { Tooltip } from '../ui/tooltip';
import {
  EmptyPanel,
  newProviderForm,
  PROVIDER_PRESETS,
  PROVIDER_TYPE_LABEL,
  PROVIDER_TYPES,
  ProviderAvatar,
  providerFormFrom,
  SectionHeader,
  TestDot,
  type ProviderFormState,
} from './shared';

export interface SettingsActions {
  busy: boolean;
  run: <T>(task: () => Promise<T>, success?: string) => Promise<T | undefined>;
  refresh: () => Promise<void>;
  toast: (level: 'info' | 'success' | 'warning' | 'error', message: string) => void;
}

export function ProviderSettings({
  config,
  actions,
  onOpenModels,
}: {
  config: import('@shared/protocol').PublicConfig;
  actions: SettingsActions;
  onOpenModels: () => void;
}) {
  const [form, setForm] = useState<ProviderFormState | null>(null);
  const [discoveryProviderId, setDiscoveryProviderId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  if (form) {
    return (
      <ProviderForm
        form={form}
        setForm={setForm}
        actions={actions}
        onDone={() => setForm(null)}
      />
    );
  }

  if (discoveryProviderId) {
    return (
      <DiscoveryPanel
        config={config}
        providerId={discoveryProviderId}
        actions={actions}
        onBack={() => setDiscoveryProviderId(null)}
        onOpenModels={onOpenModels}
      />
    );
  }

  return (
    <div>
      <SectionHeader
        title="Providers"
        description="Bring your own key. Orbit speaks the OpenAI Chat Completions protocol, so any compatible endpoint works."
        action={
          <Button variant="accent" size="sm" onClick={() => setForm(newProviderForm())} disabled={actions.busy}>
            <Plus className="h-3.5 w-3.5" />
            Add provider
          </Button>
        }
      />

      {config.providers.length === 0 ? (
        <EmptyPanel
          icon={<Server className="h-4 w-4" />}
          title="No providers connected"
          description="Start with OpenRouter for breadth, NVIDIA NIM for hosted models, OpenAI, or a local OpenAI-compatible server."
          action={
            <div className="flex flex-wrap justify-center gap-1.5">
              {(['openrouter', 'nvidia', 'openai', 'self-hosted'] as ProviderType[]).map((type) => (
                <Button
                  key={type}
                  variant="outline"
                  size="sm"
                  onClick={() => setForm(newProviderForm(type))}
                >
                  {PROVIDER_TYPE_LABEL[type]}
                </Button>
              ))}
            </div>
          }
        />
      ) : (
        <div className="space-y-1.5">
          {config.providers.map((provider) => {
            const deleting = confirmDelete === provider.id;
            return (
              <div
                key={provider.id}
                className="rounded-xl border border-border bg-card p-2.5 transition-colors hover:border-[color-mix(in_srgb,var(--orbit-accent)_25%,var(--orbit-border))]"
              >
                <div className="flex items-start gap-2.5">
                  <ProviderAvatar name={provider.displayName} type={provider.providerType} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[12.5px] font-medium text-foreground">
                        {provider.displayName}
                      </span>
                      <Badge variant="secondary">{PROVIDER_TYPE_LABEL[provider.providerType]}</Badge>
                      {provider.enabled ? (
                        <Badge variant="success">Enabled</Badge>
                      ) : (
                        <Badge variant="outline">Disabled</Badge>
                      )}
                      {provider.hasApiKey ? (
                        <Badge variant="violet">
                          <KeyRound className="h-2.5 w-2.5" />
                          Key saved
                        </Badge>
                      ) : provider.authType === 'none' ? (
                        <Badge variant="secondary">No auth</Badge>
                      ) : (
                        <Badge variant="warning">No key</Badge>
                      )}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[9.5px] text-muted-foreground">
                      {provider.baseUrl}
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <TestDot lastTest={provider.lastTest} />
                      {provider.lastTest?.message ? (
                        <span className="truncate text-[9.5px] text-muted-foreground">
                          {provider.lastTest.message}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Tooltip content="Test connection">
                      <Button
                        variant="ghost"
                        size="iconSm"
                        disabled={actions.busy}
                        onClick={() =>
                          void actions.run(
                            () => rpc('testProvider', { id: provider.id }),
                            'Connection test finished.',
                          )
                        }
                        aria-label="Test connection"
                      >
                        <Play className="h-3 w-3" />
                      </Button>
                    </Tooltip>
                    <Tooltip content="Discover models">
                      <Button
                        variant="ghost"
                        size="iconSm"
                        disabled={actions.busy}
                        onClick={() => setDiscoveryProviderId(provider.id)}
                        aria-label="Discover models"
                      >
                        <Download className="h-3 w-3" />
                      </Button>
                    </Tooltip>
                    <Tooltip content="Edit provider">
                      <Button
                        variant="ghost"
                        size="iconSm"
                        onClick={() => {
                          const next = providerFormFrom(config, provider.id);
                          if (next) setForm(next);
                        }}
                        aria-label="Edit provider"
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                    </Tooltip>
                    <Tooltip content="Delete provider">
                      <Button
                        variant="ghost"
                        size="iconSm"
                        onClick={() => setConfirmDelete(provider.id)}
                        aria-label="Delete provider"
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </Tooltip>
                  </div>
                </div>
                {deleting ? (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-[color-mix(in_srgb,var(--orbit-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--orbit-danger)_6%,transparent)] px-2 py-1.5">
                    <span className="text-[10.5px] text-muted-foreground">
                      Delete {provider.displayName} and its models? The stored key is removed too.
                    </span>
                    <div className="flex shrink-0 gap-1">
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={actions.busy}
                        onClick={() =>
                          void actions.run(async () => {
                            await rpc('deleteProvider', { id: provider.id });
                            setConfirmDelete(null);
                          }, 'Provider deleted.')
                        }
                      >
                        Delete
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(null)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-4 rounded-xl border border-border bg-[color-mix(in_srgb,var(--vscode-foreground)_3%,transparent)] p-2.5">
        <div className="flex items-start gap-2">
          <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--orbit-accent)]" />
          <p className="text-[10px] leading-relaxed text-muted-foreground">
            Keys and custom header values live in VS Code SecretStorage. They are never returned to this
            webview, written to conversation history, included in exports, or printed in logs.
          </p>
        </div>
      </div>
    </div>
  );
}

function ProviderForm({
  form,
  setForm,
  actions,
  onDone,
}: {
  form: ProviderFormState;
  setForm: (form: ProviderFormState) => void;
  actions: SettingsActions;
  onDone: () => void;
}) {
  const update = (patch: Partial<ProviderFormState>) => setForm({ ...form, ...patch });
  const preset = PROVIDER_PRESETS[form.providerType];
  const isNew = !form.id;
  const canSave = form.displayName.trim().length > 0 && form.baseUrl.trim().length > 0;

  const changeType = (type: ProviderType) => {
    const next = PROVIDER_PRESETS[type];
    const previous = PROVIDER_PRESETS[form.providerType];
    const shouldReplaceUrl =
      !form.baseUrl.trim() || form.baseUrl === previous.baseUrl || isNew;
    update({
      providerType: type,
      baseUrl: shouldReplaceUrl ? next.baseUrl : form.baseUrl,
      authType: shouldReplaceUrl ? next.authType : form.authType,
      displayName:
        form.displayName === PROVIDER_TYPE_LABEL[form.providerType] || !form.displayName.trim()
          ? PROVIDER_TYPE_LABEL[type]
          : form.displayName,
    });
  };

  const save = async () => {
    const draft: ProviderDraft = {
      id: form.id,
      displayName: form.displayName.trim(),
      providerType: form.providerType,
      baseUrl: form.baseUrl.trim(),
      authType: form.authType,
      enabled: form.enabled,
      apiKey: form.apiKey.trim() ? form.apiKey.trim() : undefined,
      customHeaders: form.customHeaders
        .map((header) => ({ name: header.name.trim(), value: header.value }))
        .filter((header) => header.name),
    };
    const result = await actions.run(
      () => rpc('saveProvider', { draft }),
      isNew ? 'Provider added.' : 'Provider updated.',
    );
    if (result) onDone();
  };

  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <Button variant="ghost" size="iconSm" onClick={onDone} aria-label="Back to providers">
          <ArrowLeft className="h-3.5 w-3.5" />
        </Button>
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold tracking-tight text-foreground">
            {isNew ? 'Add provider' : `Edit ${form.displayName}`}
          </h3>
          <p className="text-[10.5px] text-muted-foreground">{preset.hint}</p>
        </div>
      </div>

      <div className="space-y-3">
        <div className="grid gap-2.5 sm:grid-cols-2">
          <Field label="Display name" htmlFor="provider-name">
            <Input
              id="provider-name"
              value={form.displayName}
              onChange={(event) => update({ displayName: event.target.value })}
              placeholder="My provider"
              autoFocus
            />
          </Field>
          <Field label="Provider type" htmlFor="provider-type">
            <Select
              value={form.providerType}
              onValueChange={(value) => changeType(value as ProviderType)}
            >
              <SelectTrigger id="provider-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROVIDER_TYPES.map((type) => (
                  <SelectItem key={type} value={type}>
                    {PROVIDER_TYPE_LABEL[type]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>

        <Field
          label="Base URL"
          hint="OpenAI-compatible root, usually ending in /v1"
          htmlFor="provider-url"
        >
          <Input
            id="provider-url"
            value={form.baseUrl}
            onChange={(event) => update({ baseUrl: event.target.value })}
            placeholder="https://api.example.com/v1"
            spellCheck={false}
          />
        </Field>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <Field label="Authentication" htmlFor="provider-auth">
            <Select
              value={form.authType}
              onValueChange={(value) => update({ authType: value as ProviderFormState['authType'] })}
            >
              <SelectTrigger id="provider-auth">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="bearer">Authorization: Bearer</SelectItem>
                <SelectItem value="api-key-header">x-api-key header</SelectItem>
                <SelectItem value="none">No authentication</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field
            label="API key"
            hint={form.hasApiKey ? 'Saved — leave blank to keep' : 'Stored in SecretStorage'}
            htmlFor="provider-key"
          >
            <Input
              id="provider-key"
              type="password"
              autoComplete="off"
              value={form.apiKey}
              disabled={form.authType === 'none'}
              onChange={(event) => update({ apiKey: event.target.value })}
              placeholder={
                form.authType === 'none'
                  ? 'Not required'
                  : form.hasApiKey
                    ? '••••••••••••••••'
                    : 'Paste API key'
              }
            />
          </Field>
        </div>

        <div className="rounded-lg border border-border p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[11.5px] font-medium text-foreground">Custom headers</div>
              <div className="text-[9.5px] text-muted-foreground">
                Optional. Existing values stay hidden; leave a value blank to keep it.
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                update({ customHeaders: [...form.customHeaders, { name: '', value: '' }] })
              }
            >
              <Plus className="h-3 w-3" />
              Add
            </Button>
          </div>
          {form.customHeaders.length > 0 ? (
            <div className="mt-2 space-y-1.5">
              {form.customHeaders.map((header, index) => (
                <div key={index} className="flex items-center gap-1.5">
                  <Input
                    value={header.name}
                    placeholder="Header name"
                    onChange={(event) => {
                      const next = [...form.customHeaders];
                      next[index] = { ...header, name: event.target.value };
                      update({ customHeaders: next });
                    }}
                    className="font-mono text-[11px]"
                  />
                  <Input
                    type="password"
                    value={header.value}
                    placeholder={form.hasCustomHeaders ? '•••• (keep)' : 'Value'}
                    onChange={(event) => {
                      const next = [...form.customHeaders];
                      next[index] = { ...header, value: event.target.value };
                      update({ customHeaders: next });
                    }}
                    className="font-mono text-[11px]"
                  />
                  <Button
                    variant="ghost"
                    size="iconSm"
                    onClick={() =>
                      update({
                        customHeaders: form.customHeaders.filter((_, item) => item !== index),
                      })
                    }
                    aria-label="Remove header"
                  >
                    <X className="h-3 w-3" />
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border px-2.5 py-2">
          <div>
            <div className="text-[11.5px] font-medium text-foreground">Enabled</div>
            <div className="text-[9.5px] text-muted-foreground">
              Disabled providers stay configured but cannot run requests.
            </div>
          </div>
          <Switch checked={form.enabled} onCheckedChange={(checked) => update({ enabled: checked })} />
        </div>
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button variant="accent" size="sm" onClick={() => void save()} disabled={!canSave} loading={actions.busy}>
          <Check className="h-3.5 w-3.5" />
          {isNew ? 'Add provider' : 'Save changes'}
        </Button>
      </div>
    </div>
  );
}

function DiscoveryPanel({
  config,
  providerId,
  actions,
  onBack,
  onOpenModels,
}: {
  config: import('@shared/protocol').PublicConfig;
  providerId: string;
  actions: SettingsActions;
  onBack: () => void;
  onOpenModels: () => void;
}) {
  const provider = config.providers.find((item) => item.id === providerId);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<DiscoveryResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const next = await rpc<DiscoveryResult>('discoverModels', { id: providerId });
      setResult(next);
      setSelected(new Set());
    } catch (error) {
      setResult({
        ok: false,
        at: Date.now(),
        models: [],
        message: error instanceof Error ? error.message : 'Could not discover models.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId]);

  const filtered = useMemo(() => {
    const models = result?.models ?? [];
    const needle = query.trim().toLowerCase();
    if (!needle) return models;
    return models.filter((model) => `${model.id} ${model.displayName}`.toLowerCase().includes(needle));
  }, [result, query]);

  const existingIds = new Set(
    config.models.filter((model) => model.providerId === providerId).map((model) => model.remoteModelId),
  );

  const addSelected = async () => {
    if (!result || selected.size === 0) return;
    const models = result.models.filter((model) => selected.has(model.id));
    const added = await actions.run(async () => {
      let count = 0;
      for (const model of models) {
        const context = model.contextWindowTokens && model.contextWindowTokens > 0 ? model.contextWindowTokens : 128_000;
        const maxOutput = Math.min(
          model.maxOutputTokens && model.maxOutputTokens > 0 ? model.maxOutputTokens : 8_192,
          context,
        );
        await rpc('saveModel', {
          draft: {
            providerId,
            displayName: model.displayName || model.id,
            remoteModelId: model.id,
            contextWindowTokens: context,
            maxOutputTokens: maxOutput,
            capabilities: { ...DEFAULT_CAPABILITIES, ...model.capabilities },
            enabled: true,
            favourite: false,
            pricing: model.pricing,
          },
        });
        count += 1;
      }
      return count;
    }, `Added ${models.length} model${models.length === 1 ? '' : 's'}.`);
    if (added) {
      onBack();
      onOpenModels();
    }
  };

  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <Button variant="ghost" size="iconSm" onClick={onBack} aria-label="Back to providers">
          <ArrowLeft className="h-3.5 w-3.5" />
        </Button>
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold tracking-tight text-foreground">Discover models</h3>
          <p className="text-[10.5px] text-muted-foreground">{provider?.displayName ?? 'Provider'}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading || actions.busy}>
          <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
          Refresh
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-border py-10 text-[11.5px] text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--orbit-accent)]" />
          Asking the provider for its model list…
        </div>
      ) : !result?.ok ? (
        <div className="rounded-xl border border-[color-mix(in_srgb,var(--orbit-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--orbit-danger)_5%,transparent)] p-4">
          <p className="text-[11.5px] font-medium text-[var(--orbit-danger)]">Discovery failed</p>
          <p className="mt-1 text-[10.5px] leading-relaxed text-muted-foreground">{result?.message}</p>
          <div className="mt-3 flex gap-1.5">
            <Button variant="outline" size="sm" onClick={() => void load()}>
              <RefreshCw className="h-3 w-3" />
              Try again
            </Button>
            <Button variant="ghost" size="sm" onClick={onOpenModels}>
              Add a model manually
            </Button>
          </div>
        </div>
      ) : result.models.length === 0 ? (
        <EmptyPanel
          icon={<Server className="h-4 w-4" />}
          title="No models returned"
          description="The endpoint is reachable but did not return a recognizable model list. Add the model id manually."
          action={
            <Button variant="outline" size="sm" onClick={onOpenModels}>
              Add a model manually
            </Button>
          }
        />
      ) : (
        <>
          <div className="mb-2 flex items-center gap-2">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter models"
              className="h-7"
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setSelected(
                  selected.size === filtered.length
                    ? new Set()
                    : new Set(filtered.filter((model) => !existingIds.has(model.id)).map((model) => model.id)),
                )
              }
            >
              {selected.size === filtered.length ? 'Clear' : 'Select all'}
            </Button>
          </div>
          <div className="max-h-[330px] space-y-1 overflow-y-auto scrollbar-orbit pr-0.5">
            {filtered.map((model) => {
              const exists = existingIds.has(model.id);
              const checked = selected.has(model.id);
              return (
                <label
                  key={model.id}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-lg border border-border px-2 py-1.5 transition-colors hover:bg-accent',
                    checked && 'border-[color-mix(in_srgb,var(--orbit-accent)_35%,transparent)] bg-[color-mix(in_srgb,var(--orbit-accent)_5%,transparent)]',
                    exists && 'opacity-55',
                  )}
                >
                  <Checkbox
                    checked={checked || exists}
                    disabled={exists}
                    onCheckedChange={(value) => {
                      const next = new Set(selected);
                      if (value) next.add(model.id);
                      else next.delete(model.id);
                      setSelected(next);
                    }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11.5px] text-foreground">{model.displayName || model.id}</span>
                    <span className="block truncate font-mono text-[9px] text-muted-foreground">{model.id}</span>
                  </span>
                  {model.contextWindowTokens ? (
                    <span className="shrink-0 font-mono text-[9px] text-muted-foreground">
                      {formatContextWindow(model.contextWindowTokens)}
                    </span>
                  ) : null}
                  {exists ? <Badge variant="secondary">Added</Badge> : null}
                </label>
              );
            })}
          </div>
          <div className="mt-3 flex items-center justify-between">
            <span className="text-[10px] text-muted-foreground">
              {selected.size} selected · limits and capabilities can be edited later
            </span>
            <Button
              variant="accent"
              size="sm"
              disabled={selected.size === 0 || actions.busy}
              loading={actions.busy}
              onClick={() => void addSelected()}
            >
              <Download className="h-3.5 w-3.5" />
              Add {selected.size || ''} model{selected.size === 1 ? '' : 's'}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
