import { useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  KeyRound,
  Pencil,
  Plus,
  Server,
  Star,
  Trash2,
  Wrench,
} from 'lucide-react';
import type {
  Capabilities,
  CapabilityKey,
  ModelDraft,
  ModelDefinition,
  PublicConfig,
} from '@shared/protocol';
import { CAPABILITY_KEYS, CAPABILITY_LABELS } from '@shared/protocol';
import { rpc } from '@/lib/vscode';
import { cn, formatContextWindow } from '@/lib/utils';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Field, Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Switch } from '../ui/switch';
import { Tooltip } from '../ui/tooltip';
import {
  CapabilityBadges,
  EmptyPanel,
  modelFormFrom,
  newModelForm,
  ProviderAvatar,
  PROVIDER_TYPE_LABEL,
  SectionHeader,
  TestDot,
  type ModelFormState,
} from './shared';
import type { SettingsActions } from './ProviderSettings';

export function ModelSettings({
  config,
  actions,
  onOpenProviders,
}: {
  config: PublicConfig;
  actions: SettingsActions;
  onOpenProviders: () => void;
}) {
  const [form, setForm] = useState<ModelFormState | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  if (form) {
    return <ModelForm form={form} setForm={setForm} config={config} actions={actions} onDone={() => setForm(null)} />;
  }

  const grouped = config.providers
    .map((provider) => ({
      provider,
      models: config.models.filter((model) => model.providerId === provider.id),
    }))
    .filter((group) => group.models.length > 0);

  return (
    <div>
      <SectionHeader
        title="Models"
        description="Model metadata is user-owned and editable. Limits drive context budgeting; capabilities gate features before a request is sent."
        action={
          <Button
            variant="accent"
            size="sm"
            disabled={config.providers.length === 0 || actions.busy}
            onClick={() => setForm(newModelForm(config))}
          >
            <Plus className="h-3.5 w-3.5" />
            Add model
          </Button>
        }
      />

      {config.providers.length === 0 ? (
        <EmptyPanel
          icon={<Server className="h-4 w-4" />}
          title="Add a provider first"
          description="A model belongs to a provider profile. Connect a provider, then add or discover its models."
          action={
            <Button variant="outline" size="sm" onClick={onOpenProviders}>
              Go to providers
            </Button>
          }
        />
      ) : config.models.length === 0 ? (
        <EmptyPanel
          icon={<Wrench className="h-4 w-4" />}
          title="No models yet"
          description="Discover models from a provider, or add one manually with its exact remote model id and limits."
          action={
            <Button variant="outline" size="sm" onClick={() => setForm(newModelForm(config))}>
              <Plus className="h-3 w-3" />
              Add manually
            </Button>
          }
        />
      ) : (
        <div className="space-y-4">
          {grouped.map(({ provider, models }) => (
            <section key={provider.id}>
              <div className="mb-1.5 flex items-center gap-2">
                <ProviderAvatar name={provider.displayName} type={provider.providerType} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11.5px] font-medium text-foreground">{provider.displayName}</div>
                  <div className="text-[9px] text-muted-foreground">{PROVIDER_TYPE_LABEL[provider.providerType]}</div>
                </div>
                <Badge variant="secondary">
                  {models.length} model{models.length === 1 ? '' : 's'}
                </Badge>
              </div>
              <div className="space-y-1">
                {models.map((model) => {
                  const deleting = confirmDelete === model.id;
                  return (
                    <div
                      key={model.id}
                      className="rounded-lg border border-border bg-card px-2 py-1.5 transition-colors hover:border-[color-mix(in_srgb,var(--orbit-accent)_25%,var(--orbit-border))]"
                    >
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void actions.run(() => rpc('toggleFavourite', { id: model.id }))
                          }
                          className={cn(
                            'grid h-5 w-5 shrink-0 place-items-center rounded transition-colors hover:bg-accent',
                            model.favourite ? 'text-[#a78bfa]' : 'text-muted-foreground/50',
                          )}
                          aria-label={model.favourite ? 'Remove favourite' : 'Mark favourite'}
                        >
                          <Star className={cn('h-3.5 w-3.5', model.favourite && 'fill-current')} />
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[11.5px] font-medium text-foreground">
                              {model.displayName}
                            </span>
                            {!model.enabled ? <Badge variant="outline">Disabled</Badge> : null}
                            {model.metadataSource === 'provider-discovery' ? (
                              <Badge variant="secondary">Discovered</Badge>
                            ) : null}
                            <TestDot lastTest={model.lastTest} />
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span className="max-w-[220px] truncate font-mono text-[9px] text-muted-foreground">
                              {model.remoteModelId}
                            </span>
                            <span className="text-[9px] text-muted-foreground/50">·</span>
                            <span className="font-mono text-[9px] text-muted-foreground">
                              {formatContextWindow(model.contextWindowTokens)} · out{' '}
                              {Math.round(model.maxOutputTokens / 1000)}k
                            </span>
                            <CapabilityBadges capabilities={model.capabilities} />
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <Tooltip content="Test text response">
                            <Button
                              variant="ghost"
                              size="iconSm"
                              disabled={actions.busy}
                              onClick={() =>
                                void actions.run(
                                  () => rpc('testModel', { id: model.id, capability: 'text' }),
                                  'Model test finished.',
                                )
                              }
                              aria-label="Test model"
                            >
                              <KeyRound className="h-3 w-3" />
                            </Button>
                          </Tooltip>
                          <Tooltip content="Test tool calling">
                            <Button
                              variant="ghost"
                              size="iconSm"
                              disabled={actions.busy}
                              onClick={() =>
                                void actions.run(
                                  () => rpc('testModel', { id: model.id, capability: 'tools' }),
                                  'Tool-call test finished.',
                                )
                              }
                              aria-label="Test tool calling"
                            >
                              <Wrench className="h-3 w-3" />
                            </Button>
                          </Tooltip>
                          <Tooltip content="Clone model">
                            <Button
                              variant="ghost"
                              size="iconSm"
                              disabled={actions.busy}
                              onClick={() =>
                                void actions.run(() => rpc('cloneModel', { id: model.id }), 'Model cloned.')
                              }
                              aria-label="Clone model"
                            >
                              <Copy className="h-3 w-3" />
                            </Button>
                          </Tooltip>
                          <Tooltip content="Edit model">
                            <Button
                              variant="ghost"
                              size="iconSm"
                              onClick={() => {
                                const next = modelFormFrom(config, model.id);
                                if (next) setForm(next);
                              }}
                              aria-label="Edit model"
                            >
                              <Pencil className="h-3 w-3" />
                            </Button>
                          </Tooltip>
                          <Tooltip content="Delete model">
                            <Button
                              variant="ghost"
                              size="iconSm"
                              onClick={() => setConfirmDelete(model.id)}
                              aria-label="Delete model"
                            >
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </Tooltip>
                        </div>
                      </div>
                      {deleting ? (
                        <div className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-[color-mix(in_srgb,var(--orbit-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--orbit-danger)_6%,transparent)] px-2 py-1">
                          <span className="text-[10px] text-muted-foreground">
                            Delete {model.displayName}?
                          </span>
                          <div className="flex gap-1">
                            <Button
                              variant="destructive"
                              size="sm"
                              disabled={actions.busy}
                              onClick={() =>
                                void actions.run(async () => {
                                  await rpc('deleteModel', { id: model.id });
                                  setConfirmDelete(null);
                                }, 'Model deleted.')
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
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function ModelForm({
  form,
  setForm,
  config,
  actions,
  onDone,
}: {
  form: ModelFormState;
  setForm: (form: ModelFormState) => void;
  config: PublicConfig;
  actions: SettingsActions;
  onDone: () => void;
}) {
  const update = (patch: Partial<ModelFormState>) => setForm({ ...form, ...patch });
  const isNew = !form.id;
  const canSave =
    Boolean(form.providerId) &&
    form.displayName.trim().length > 0 &&
    form.remoteModelId.trim().length > 0 &&
    Number(form.contextWindowTokens) >= 256 &&
    Number(form.maxOutputTokens) >= 16;

  const save = async () => {
    const draft: ModelDraft = {
      id: form.id,
      providerId: form.providerId,
      displayName: form.displayName.trim(),
      remoteModelId: form.remoteModelId.trim(),
      contextWindowTokens: Math.round(Number(form.contextWindowTokens)),
      maxOutputTokens: Math.round(Number(form.maxOutputTokens)),
      capabilities: form.capabilities,
      enabled: form.enabled,
      favourite: form.favourite,
      pricing:
        form.inputPrice.trim() || form.outputPrice.trim()
          ? {
              inputPerMillion: form.inputPrice.trim() ? Number(form.inputPrice) : undefined,
              outputPerMillion: form.outputPrice.trim() ? Number(form.outputPrice) : undefined,
              currency: 'USD',
            }
          : undefined,
    };
    const result = await actions.run(
      () => rpc('saveModel', { draft }),
      isNew ? 'Model added.' : 'Model updated.',
    );
    if (result) onDone();
  };

  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <Button variant="ghost" size="iconSm" onClick={onDone} aria-label="Back to models">
          <ArrowLeft className="h-3.5 w-3.5" />
        </Button>
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold tracking-tight text-foreground">
            {isNew ? 'Add model' : `Edit ${form.displayName}`}
          </h3>
          <p className="text-[10.5px] text-muted-foreground">
            Use the provider’s exact model id. Limits and capabilities are never guessed silently.
          </p>
        </div>
      </div>

      <div className="space-y-3">
        <div className="grid gap-2.5 sm:grid-cols-2">
          <Field label="Provider" htmlFor="model-provider">
            <Select value={form.providerId} onValueChange={(value) => update({ providerId: value })}>
              <SelectTrigger id="model-provider">
                <SelectValue placeholder="Select provider" />
              </SelectTrigger>
              <SelectContent>
                {config.providers.map((provider) => (
                  <SelectItem key={provider.id} value={provider.id}>
                    {provider.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Display name" htmlFor="model-name">
            <Input
              id="model-name"
              value={form.displayName}
              onChange={(event) => update({ displayName: event.target.value })}
              placeholder="Claude Sonnet 4.5"
              autoFocus
            />
          </Field>
        </div>

        <Field label="Remote model id" hint="Exactly as the provider expects it" htmlFor="model-remote">
          <Input
            id="model-remote"
            value={form.remoteModelId}
            onChange={(event) => update({ remoteModelId: event.target.value })}
            placeholder="anthropic/claude-sonnet-4.5"
            spellCheck={false}
            className="font-mono text-[11.5px]"
          />
        </Field>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <Field label="Context window (tokens)" htmlFor="model-context">
            <Input
              id="model-context"
              type="number"
              min={256}
              step={1000}
              value={form.contextWindowTokens}
              onChange={(event) => update({ contextWindowTokens: event.target.value })}
            />
          </Field>
          <Field label="Max output tokens" htmlFor="model-output">
            <Input
              id="model-output"
              type="number"
              min={16}
              step={512}
              value={form.maxOutputTokens}
              onChange={(event) => update({ maxOutputTokens: event.target.value })}
            />
          </Field>
        </div>

        <div className="rounded-lg border border-border p-2.5">
          <div className="mb-2">
            <div className="text-[11.5px] font-medium text-foreground">Capabilities</div>
            <div className="text-[9.5px] text-muted-foreground">
              Orbit gates vision and tool calling on these values. Unknown means it will try but warn.
            </div>
          </div>
          <div className="grid gap-x-3 gap-y-1.5 sm:grid-cols-2">
            {CAPABILITY_KEYS.map((key) => (
              <div key={key} className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] text-foreground/85" title={CAPABILITY_LABELS[key].hint}>
                  {CAPABILITY_LABELS[key].label}
                </span>
                <Select
                  value={form.capabilities[key]}
                  onValueChange={(value) =>
                    update({
                      capabilities: {
                        ...form.capabilities,
                        [key]: value as Capabilities[CapabilityKey],
                      },
                    })
                  }
                >
                  <SelectTrigger className="h-6 w-[110px] text-[10.5px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="supported">Supported</SelectItem>
                    <SelectItem value="unsupported">Unsupported</SelectItem>
                    <SelectItem value="unknown">Unknown</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <Field label="Input price / 1M" hint="Optional, USD" htmlFor="model-price-in">
            <Input
              id="model-price-in"
              type="number"
              min={0}
              step="0.01"
              value={form.inputPrice}
              onChange={(event) => update({ inputPrice: event.target.value })}
              placeholder="0.00"
            />
          </Field>
          <Field label="Output price / 1M" hint="Optional, USD" htmlFor="model-price-out">
            <Input
              id="model-price-out"
              type="number"
              min={0}
              step="0.01"
              value={form.outputPrice}
              onChange={(event) => update({ outputPrice: event.target.value })}
              placeholder="0.00"
            />
          </Field>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <div className="flex items-center justify-between rounded-lg border border-border px-2.5 py-2">
            <div>
              <div className="text-[11px] font-medium text-foreground">Enabled</div>
              <div className="text-[9px] text-muted-foreground">Show in the model picker</div>
            </div>
            <Switch checked={form.enabled} onCheckedChange={(checked) => update({ enabled: checked })} />
          </div>
          <div className="flex items-center justify-between rounded-lg border border-border px-2.5 py-2">
            <div>
              <div className="text-[11px] font-medium text-foreground">Favourite</div>
              <div className="text-[9px] text-muted-foreground">Pin near the top</div>
            </div>
            <Switch
              checked={form.favourite}
              onCheckedChange={(checked) => update({ favourite: checked })}
            />
          </div>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button variant="accent" size="sm" onClick={() => void save()} disabled={!canSave} loading={actions.busy}>
          <Check className="h-3.5 w-3.5" />
          {isNew ? 'Add model' : 'Save changes'}
        </Button>
      </div>
    </div>
  );
}
