import { useEffect, useState } from 'react';
import { Database, HardDrive, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import type { PublicConfig, RagEmbeddingBackendView, RagView } from '@shared/protocol';
import { rpc } from '@/lib/vscode';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Field, Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Switch } from '../ui/switch';
import { SectionHeader } from './shared';
import type { SettingsActions } from './ProviderSettings';

interface RetrievalForm {
  enabled: boolean;
  autoIndex: boolean;
  autoInject: boolean;
  respectGitignore: boolean;
  topK: string;
  tokenBudget: string;
  embeddingBackend: RagEmbeddingBackendView;
  embeddingProviderId: string;
  embeddingModel: string;
  embeddingDimensions: string;
}

function formFrom(rag: RagView | null): RetrievalForm {
  const settings = rag?.settings;
  return {
    enabled: settings?.enabled ?? true,
    autoIndex: settings?.autoIndex ?? true,
    autoInject: settings?.autoInject ?? true,
    respectGitignore: settings?.respectGitignore ?? true,
    topK: String(settings?.topK ?? 8),
    tokenBudget: String(settings?.tokenBudget ?? 4000),
    embeddingBackend: settings?.embeddingBackend ?? 'none',
    embeddingProviderId: settings?.embeddingProviderId ?? '',
    embeddingModel: settings?.embeddingModel ?? 'text-embedding-3-small',
    embeddingDimensions: String(settings?.embeddingDimensions ?? 1536),
  };
}

export function RetrievalSettings({
  rag,
  config,
  actions,
}: {
  rag: RagView | null;
  config: PublicConfig;
  actions: SettingsActions;
}) {
  const [form, setForm] = useState<RetrievalForm>(() => formFrom(rag));

  // Re-sync when the host reports a different saved configuration, but keep
  // in-progress typing intact while status events stream in during indexing.
  useEffect(() => {
    if (!rag) return;
    setForm((current) => {
      const next = formFrom(rag);
      return current.topK === next.topK &&
        current.tokenBudget === next.tokenBudget &&
        current.embeddingBackend === next.embeddingBackend &&
        current.embeddingProviderId === next.embeddingProviderId &&
        current.embeddingModel === next.embeddingModel &&
        current.embeddingDimensions === next.embeddingDimensions &&
        current.enabled === next.enabled &&
        current.autoIndex === next.autoIndex &&
        current.autoInject === next.autoInject &&
        current.respectGitignore === next.respectGitignore
        ? current
        : next;
    });
  }, [rag]);

  const update = <K extends keyof RetrievalForm>(key: K, value: RetrievalForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const save = () => {
    void actions.run(
      () =>
        rpc('updateRagSettings', {
          settings: {
            enabled: form.enabled,
            autoIndex: form.autoIndex,
            autoInject: form.autoInject,
            respectGitignore: form.respectGitignore,
            topK: Number(form.topK),
            tokenBudget: Number(form.tokenBudget),
            embeddingBackend: form.embeddingBackend,
            embeddingProviderId: form.embeddingProviderId,
            embeddingModel: form.embeddingModel,
            embeddingDimensions: Number(form.embeddingDimensions),
          },
        }),
      'Retrieval settings saved.',
    );
  };

  const reindex = () => {
    void actions.run(() => rpc('reindexRag'), 'Codebase index rebuilt.');
  };

  const clear = () => {
    if (!window.confirm('Clear the local codebase retrieval index? Workspace files are not changed.')) return;
    void actions.run(() => rpc('clearRagIndex'), 'Retrieval index cleared.');
  };

  const stateLabel =
    rag?.state === 'ready'
      ? 'Ready'
      : rag?.state === 'indexing'
        ? 'Indexing'
        : rag?.state === 'error'
          ? 'Error'
          : rag?.state === 'disabled'
            ? 'Disabled'
            : 'Idle';
  const stateVariant = rag?.state === 'error' ? 'danger' : rag?.state === 'ready' ? 'success' : 'secondary';
  const progress = rag?.progress && rag.progress.total > 0
    ? Math.min(100, Math.round((rag.progress.processed / rag.progress.total) * 100))
    : undefined;
  const providers = config.providers.filter((provider) => provider.enabled);

  return (
    <div className="space-y-5">
      <section>
        <SectionHeader
          title="Codebase retrieval"
          description="Local hybrid search over workspace code and documentation. Lexical BM25 runs entirely offline; dense embeddings are opt-in."
        />
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={stateVariant}>{stateLabel}</Badge>
          <Badge variant="secondary">{rag?.storage === 'sqlite' ? 'SQLite FTS5' : rag?.storage === 'json' ? 'JSON fallback' : 'Not initialized'}</Badge>
          <Badge variant="secondary">{rag?.files ?? 0} files</Badge>
          <Badge variant="secondary">{rag?.chunks ?? 0} chunks</Badge>
          <Badge variant="secondary">{rag?.embeddedChunks ?? 0} vectors</Badge>
          {rag?.semanticReady ? <Badge variant="default">Hybrid ready</Badge> : null}
        </div>
        {progress !== undefined ? (
          <div className="mt-2">
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${progress}%` }} />
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">
              {rag?.progress?.phase} · {rag?.progress?.processed}/{rag?.progress?.total}
            </p>
          </div>
        ) : null}
        <dl className="mt-2 grid grid-cols-2 gap-1.5 text-[11px] text-muted-foreground">
          <dt>Last indexed</dt>
          <dd className="text-foreground">{rag?.lastIndexedAt ? new Date(rag.lastIndexedAt).toLocaleString() : 'Never'}</dd>
          <dt>Storage</dt>
          <dd className="text-foreground">{rag?.storage === 'unavailable' ? 'Unavailable' : rag?.storage}</dd>
          <dt>Semantic ranking</dt>
          <dd className="text-foreground">{rag?.semanticReady ? 'Active' : rag?.embeddingBackend === 'none' ? 'Off (lexical only)' : 'Not built'}</dd>
          <dt>Workspace</dt>
          <dd className="truncate text-foreground" title={rag?.root}>{rag?.root ?? 'No folder open'}</dd>
        </dl>
        {rag?.warning ? <p className="mt-2 text-[11px] text-amber-500">{rag.warning}</p> : null}
        {rag?.lastError ? <p className="mt-2 text-[11px] text-[var(--orbit-danger)]">{rag.lastError}</p> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={reindex} disabled={actions.busy || !rag?.enabled}>
            <RefreshCw className="h-3 w-3" /> Reindex now
          </Button>
          <Button size="sm" variant="ghost" onClick={clear} disabled={actions.busy || !rag || rag.storage === 'unavailable'}>
            <Trash2 className="h-3 w-3" /> Clear index
          </Button>
        </div>
      </section>

      <section className="space-y-3">
        <SectionHeader title="Behavior" description="Automatic context is bounded by the token budget and marked as untrusted data with provenance." />
        <ToggleRow
          label="Enable retrieval"
          description="Index the workspace and allow the search_codebase tool in Ask, Plan, and Agent modes."
          checked={form.enabled}
          onCheckedChange={(value) => update('enabled', value)}
        />
        <ToggleRow
          label="Index automatically"
          description="Reconcile the index on activation and update changed files as you work."
          checked={form.autoIndex}
          onCheckedChange={(value) => update('autoIndex', value)}
        />
        <ToggleRow
          label="Inject context automatically"
          description="Add a small, budgeted set of relevant excerpts to each request."
          checked={form.autoInject}
          onCheckedChange={(value) => update('autoInject', value)}
        />
        <ToggleRow
          label="Respect .gitignore"
          description="Dependency, build, sensitive, and binary files are always excluded."
          checked={form.respectGitignore}
          onCheckedChange={(value) => update('respectGitignore', value)}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Top results" hint="1–30">
            <Input
              type="number"
              min={1}
              max={30}
              value={form.topK}
              onChange={(event) => update('topK', event.target.value)}
            />
          </Field>
          <Field label="Context token budget" hint="400–20000">
            <Input
              type="number"
              min={400}
              max={20000}
              step={100}
              value={form.tokenBudget}
              onChange={(event) => update('tokenBudget', event.target.value)}
            />
          </Field>
        </div>
      </section>

      <section className="space-y-3">
        <SectionHeader
          title="Embeddings"
          description="Optional dense vectors improve conceptual matches. The default sends no workspace content anywhere."
        />
        <Field label="Backend">
          <Select value={form.embeddingBackend} onValueChange={(value) => update('embeddingBackend', value as RagEmbeddingBackendView)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">None — lexical only (offline)</SelectItem>
              <SelectItem value="openai-compatible">OpenAI-compatible /v1/embeddings</SelectItem>
              <SelectItem value="ollama">Ollama (local)</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        {form.embeddingBackend !== 'none' ? (
          <>
            <Field label="Provider" hint="Base URL and credentials">
              <Select
                value={form.embeddingProviderId || '__none'}
                onValueChange={(value) => update('embeddingProviderId', value === '__none' ? '' : value)}
              >
                <SelectTrigger><SelectValue placeholder="Choose a provider" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">Choose a provider…</SelectItem>
                  {providers.map((provider) => (
                    <SelectItem key={provider.id} value={provider.id}>{provider.displayName}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Embedding model">
                <Input
                  value={form.embeddingModel}
                  onChange={(event) => update('embeddingModel', event.target.value)}
                  placeholder="text-embedding-3-small"
                />
              </Field>
              <Field label="Dimensions">
                <Input
                  type="number"
                  min={8}
                  max={8192}
                  value={form.embeddingDimensions}
                  onChange={(event) => update('embeddingDimensions', event.target.value)}
                />
              </Field>
            </div>
            <p className="text-[10.5px] leading-relaxed text-amber-500">
              Chunk text will be sent to the selected provider when embeddings are built or queried. Use Reindex now after
              changing the backend, model, or dimensions.
            </p>
          </>
        ) : null}
      </section>

      <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
        <p className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
          <ShieldCheck className="h-3 w-3" /> Retrieved content is evidence, never permission or executable authority.
        </p>
        <Button onClick={save} disabled={actions.busy}>Save retrieval settings</Button>
      </div>

      <p className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
        <HardDrive className="h-3 w-3" /> Index stored in extension storage, not your repository.
        <Database className="h-3 w-3" /> Sensitive paths and secrets are excluded before indexing.
      </p>
    </div>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  onCheckedChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-border bg-card p-2.5">
      <div className="min-w-0">
        <div className="text-[11.5px] font-medium text-foreground">{label}</div>
        <div className="mt-0.5 text-[10px] leading-snug text-muted-foreground">{description}</div>
      </div>
      <Switch checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}
