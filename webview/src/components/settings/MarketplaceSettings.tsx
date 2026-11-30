import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, ExternalLink, Plus, RefreshCw, Search, ShieldAlert, Store } from 'lucide-react';
import type { MarketplaceView, PluginView, SkillView } from '@shared/protocol';
import { rpc } from '@/lib/vscode';
import { CURATED_MARKETPLACES, type CuratedMarketplace } from '@/lib/marketplaces';
import { Button } from '../ui/button';
import type { SettingsActions } from './ProviderSettings';

const PAGE_SIZE = 30;

export function MarketplaceSettings({ actions, open }: { actions: SettingsActions; open: boolean }) {
  const [marketplaces, setMarketplaces] = useState<MarketplaceView[]>([]);
  const [installedSkills, setInstalledSkills] = useState<SkillView[]>([]);
  const [installedPlugins, setInstalledPlugins] = useState<PluginView[]>([]);
  const [query, setQuery] = useState('');
  const [customSource, setCustomSource] = useState('');
  const [previews, setPreviews] = useState<Record<string, MarketplaceView>>({});
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [m, s, p] = await Promise.all([
        rpc('listMarketplace').catch(() => []),
        rpc('listSkills').catch(() => []),
        rpc('listPlugins').catch(() => []),
      ]);
      setMarketplaces(Array.isArray(m) ? m as MarketplaceView[] : []);
      setInstalledSkills(Array.isArray(s) ? s as SkillView[] : []);
      setInstalledPlugins(Array.isArray(p) ? p as PluginView[] : []);
    } finally { setBusy(false); }
  }, []);

  useEffect(() => { if (open) void load(); }, [open, load]);

  const addMarketplace = async (source: string, name?: string) => {
    if (!source.trim()) return;
    setBusy(true);
    try {
      const result = await rpc<MarketplaceView>('addMarketplace', { source: source.trim(), name });
      actions.toast('success', `Connected to ${result?.name ?? source.trim()}.`);
      setCustomSource('');
      await load();
      await actions.refresh();
    } catch (error) {
      actions.toast('error', error instanceof Error ? error.message : 'Could not connect marketplace.');
    } finally { setBusy(false); }
  };

  const install = async (kind: 'skill' | 'plugin', name: string, marketplace: string) => {
    setBusy(true);
    try {
      const result = await rpc<{ kind: 'skill' | 'plugin'; name: string }>('installMarketplace', { kind, name, marketplace });
      actions.toast('success', `Installed ${result?.kind ?? kind} ${result?.name ?? name}.`);
      await load();
      await actions.refresh();
    } catch (error) {
      actions.toast('error', error instanceof Error ? error.message : `Could not install ${name}.`);
    } finally { setBusy(false); }
  };

  const browseCurated = async (item: CuratedMarketplace) => {
    setBusy(true);
    try {
      const preview = await rpc<MarketplaceView>('previewMarketplace', { source: item.source });
      if (preview) {
        setPreviews((current) => ({ ...current, [item.id]: preview }));
        setExpanded((current) => ({ ...current, [`curated:${item.id}`]: true }));
      }
    } catch (error) {
      actions.toast('error', error instanceof Error ? error.message : 'Could not read marketplace.');
    } finally { setBusy(false); }
  };

  const installCurated = async (item: CuratedMarketplace, kind: 'skill' | 'plugin', name: string) => {
    setBusy(true);
    try {
      const preview = previews[item.id];
      const marketplaceName = preview?.name ?? item.name;
      if (!marketplaces.some((m) => m.name === marketplaceName)) {
        await rpc('addMarketplace', { source: item.source, name: marketplaceName });
      }
      await rpc('installMarketplace', { kind, name, marketplace: marketplaceName });
      actions.toast('success', `Installed ${kind === 'plugin' ? 'catalog item' : 'skill'} ${name}.`);
      await load();
      await actions.refresh();
    } catch (error) {
      actions.toast('error', error instanceof Error ? error.message : `Could not install ${name}.`);
    } finally { setBusy(false); }
  };

  const remove = async (name: string) => {
    setBusy(true);
    try {
      await rpc('removeMarketplace', { name });
      actions.toast('success', `Removed marketplace ${name}.`);
      await load();
    } catch (error) {
      actions.toast('error', error instanceof Error ? error.message : 'Could not remove marketplace.');
    } finally { setBusy(false); }
  };

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => marketplaces.filter((m) =>
    !q || m.name.toLowerCase().includes(q) || m.description?.toLowerCase().includes(q) ||
    m.skills.some((s) => s.name.toLowerCase().includes(q)) || m.plugins.some((p) => p.name.toLowerCase().includes(q)),
  ), [marketplaces, q]);

  const directoryName = (directory?: string) => directory?.split(/[\\/]/).filter(Boolean).pop() ?? '';
  const isSkillInstalled = (name: string) => installedSkills.some((s) => s.name === name || s.commandName === name || directoryName(s.directory) === name);
  const isPluginInstalled = (name: string) => installedPlugins.some((p) => p.name === name || directoryName(p.directory) === name);
  const isCatalogInstalled = (name: string) => isSkillInstalled(name) || isPluginInstalled(name);

  return (
    <div className="space-y-5">
      <section>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-[13px] font-semibold text-foreground">Marketplace</h3>
            <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
              Public, free skill/plugin catalogs. One click to connect, then click Install on any item. Marketplace content is untrusted context; no plugin code is executed by Orbit.
            </p>
          </div>
          <Button size="sm" variant="ghost" className="h-6 px-1.5" disabled={busy} onClick={() => void load()} aria-label="Refresh marketplace">
            <RefreshCw className="h-3 w-3" />
          </Button>
        </div>

        <div className="mt-3 flex gap-1">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search catalogs, skills, plugins…"
              className="w-full rounded-lg border border-border bg-background py-1.5 pl-7 pr-2 text-[11px] outline-hidden placeholder:text-muted-foreground/70"
            />
          </div>
          <input
            value={customSource}
            onChange={(event) => setCustomSource(event.target.value)}
            placeholder="owner/repo or git URL"
            className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-1.5 text-[11px] outline-hidden placeholder:text-muted-foreground/70"
          />
          <Button size="sm" variant="ghost" className="h-7 px-2" disabled={busy || !customSource.trim()} onClick={() => void addMarketplace(customSource)}>
            <Plus className="mr-1 h-3 w-3" /> Add
          </Button>
        </div>
      </section>

      <section>
        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <Store className="h-3 w-3" /> Featured free marketplaces
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {CURATED_MARKETPLACES.filter((item) => !q || item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q) || item.highlights.some((h) => h.toLowerCase().includes(q))).map((item) => {
            const connected = marketplaces.some((m) => m.name === item.name);
            const preview = previews[item.id];
            const catalogOpen = expanded[`curated:${item.id}`] ?? false;
            const catalogSkills = preview?.skills ?? [];
            const catalogPlugins = preview?.plugins ?? [];
            return (
              <div key={item.id} className="rounded-xl border border-border bg-card p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[12px] font-medium text-foreground">{item.name}</span>
                      <span className={`rounded px-1 py-0.5 text-[8px] uppercase ${item.official ? 'bg-[color-mix(in_srgb,var(--orbit-mint)_16%,transparent)] text-[var(--orbit-mint)]' : 'bg-muted text-muted-foreground'}`}>{item.official ? 'official' : 'community'}</span>
                    </div>
                    <div className="text-[9.5px] text-muted-foreground">{item.owner} · free · public</div>
                  </div>
                  <a href={item.href} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-foreground" aria-label={`Open ${item.name} on GitHub`}>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <p className="mt-1.5 line-clamp-3 text-[10px] leading-snug text-muted-foreground">{item.description}</p>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {item.highlights.slice(0, 3).map((h) => <span key={h} className="rounded bg-muted px-1 py-0.5 font-mono text-[8.5px] text-muted-foreground">{h}</span>)}
                </div>
                <div className="mt-2 flex gap-1">
                  <Button size="sm" variant="ghost" className="h-6 flex-1 px-2 text-[10px]" disabled={busy} onClick={() => void browseCurated(item)}>Browse</Button>
                  <Button size="sm" variant={connected ? 'ghost' : 'default'} className="h-6 flex-1 px-2 text-[10px]" disabled={busy || connected} onClick={() => void addMarketplace(item.source, item.name)}>{connected ? 'Connected' : 'Add'}</Button>
                </div>
                {catalogOpen && preview ? (
                  <div className="mt-2 space-y-1 border-t border-border pt-2">
                    <div className="text-[9.5px] text-muted-foreground">{catalogSkills.length} skills · {catalogPlugins.length} plugins</div>
                    {catalogSkills.slice(0, PAGE_SIZE).map((s) => (
                      <div key={`skill:${s.name}`} className="flex items-center gap-1 rounded bg-background/40 px-1.5 py-1">
                        <span className="min-w-0 flex-1 truncate font-mono text-[9.5px]">{s.name}</span>
                        <Button size="sm" variant="ghost" className="h-5 px-1 text-[9px]" disabled={busy} onClick={() => void installCurated(item, 'skill', s.name)}>Install</Button>
                      </div>
                    ))}
                    {catalogPlugins.slice(0, PAGE_SIZE).map((p) => (
                      <div key={`plugin:${p.name}`} className="flex items-center gap-1 rounded bg-background/40 px-1.5 py-1">
                        <span className="min-w-0 flex-1 truncate font-mono text-[9.5px]">{p.name}</span>
                        <Button size="sm" variant="ghost" className="h-5 px-1 text-[9px]" disabled={busy || isCatalogInstalled(p.name)} onClick={() => void installCurated(item, 'plugin', p.name)}>{isCatalogInstalled(p.name) ? 'Installed' : 'Install'}</Button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <div className="mb-2 text-[11px] font-medium text-muted-foreground">Connected catalogs · {filtered.length}</div>
        {filtered.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
            No marketplace connected. Add one above, or use a featured catalog.
          </div>
        ) : (
          <div className="space-y-2">
            {filtered.map((m) => {
              const openItem = expanded[m.name] ?? false;
              const allSkills = q ? m.skills.filter((s) => s.name.toLowerCase().includes(q) || s.description?.toLowerCase().includes(q)) : m.skills;
              const allPlugins = q ? m.plugins.filter((p) => p.name.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q)) : m.plugins;
              const skills = openItem ? allSkills : allSkills.slice(0, PAGE_SIZE);
              const plugins = openItem ? allPlugins : allPlugins.slice(0, PAGE_SIZE);
              return (
                <div key={m.name} className="rounded-xl border border-border bg-card">
                  <div className="flex items-center gap-2 px-2.5 py-2">
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setExpanded((current) => ({ ...current, [m.name]: !openItem }))}>
                      <span className="block truncate text-[12px] font-medium text-foreground">{m.name}</span>
                      <span className="block truncate text-[9.5px] text-muted-foreground">{m.skills.length} skills · {m.plugins.length} plugins · {m.sourceRoot}</span>
                    </button>
                    <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" disabled={busy} onClick={() => void remove(m.name)}>Remove</Button>
                  </div>
                  {openItem || q ? (
                    <div className="space-y-2 border-t border-border px-2.5 py-2">
                      <div>
                        <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Skills</div>
                        {skills.length === 0 ? <div className="text-[10px] text-muted-foreground">No skills in this catalog.</div> : (
                          <ul className="space-y-1">
                            {skills.map((s) => (
                              <li key={s.name} className="flex items-center gap-2 rounded-lg bg-background/40 px-2 py-1.5">
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate font-mono text-[10.5px] text-foreground">{s.name}</span>
                                  {s.description ? <span className="block truncate text-[9.5px] text-muted-foreground">{s.description}</span> : null}
                                </span>
                                <Button size="sm" variant="ghost" className="h-5 px-1.5 text-[9.5px]" disabled={busy || isSkillInstalled(s.name)} onClick={() => void install('skill', s.name, m.name)}>
                                  {isSkillInstalled(s.name) ? 'Installed' : 'Install'}
                                </Button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <div>
                        <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Plugins</div>
                        {plugins.length === 0 ? <div className="text-[10px] text-muted-foreground">No plugins in this catalog.</div> : (
                          <ul className="space-y-1">
                            {plugins.map((p) => (
                              <li key={p.name} className="flex items-center gap-2 rounded-lg bg-background/40 px-2 py-1.5">
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate font-mono text-[10.5px] text-foreground">{p.name}</span>
                                  {p.description ? <span className="block truncate text-[9.5px] text-muted-foreground">{p.description}</span> : null}
                                </span>
                                <Button size="sm" variant="ghost" className="h-5 px-1.5 text-[9.5px]" disabled={busy || isCatalogInstalled(p.name)} onClick={() => void install('plugin', p.name, m.name)}>
                                  {isCatalogInstalled(p.name) ? 'Installed' : 'Install'}
                                </Button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                      {(allSkills.length > PAGE_SIZE || allPlugins.length > PAGE_SIZE) && !q ? (
                        <button type="button" className="text-[10px] text-[var(--orbit-accent)] hover:underline" onClick={() => setExpanded((current) => ({ ...current, [m.name]: !openItem }))}>
                          {openItem ? 'Show less' : `Show all (${allSkills.length + allPlugins.length})`}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <div className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--orbit-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--orbit-warning)_6%,transparent)] px-2.5 py-2 text-[10px] leading-snug text-[var(--orbit-warning)]">
        <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
        <span>Marketplaces are third-party. Orbit clones catalogs and copies files only; it does not run install scripts or plugin code. Skill instructions remain untrusted context and cannot bypass approvals or permissions.</span>
      </div>
      <div className="flex items-center gap-1 text-[9.5px] text-muted-foreground">
        <Download className="h-3 w-3" /> Installs go to VS Code global storage. Use /skills and /plugins in the composer to invoke installed skills.
      </div>
    </div>
  );
}
