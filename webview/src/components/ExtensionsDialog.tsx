import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { MarketplaceView, McpServerView, ModelDiagnosticsView, PluginView, SkillView } from '@shared/protocol';
import { rpc } from '@/lib/vscode';
import { Button } from './ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

export function ExtensionsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [skills, setSkills] = useState<SkillView[]>([]);
  const [plugins, setPlugins] = useState<PluginView[]>([]);
  const [mcp, setMcp] = useState<McpServerView[]>([]);
  const [diagnostics, setDiagnostics] = useState<ModelDiagnosticsView[]>([]);
  const [marketplaces, setMarketplaces] = useState<MarketplaceView[]>([]);
  const [marketplaceSource, setMarketplaceSource] = useState('');
  const [installName, setInstallName] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setBusy(true);
    try {
      const [s, p, m, d, mk] = await Promise.all([
        rpc('listSkills').catch(() => []),
        rpc('listPlugins').catch(() => []),
        rpc('listMcpServers').catch(() => []),
        rpc('getModelDiagnostics').catch(() => []),
        rpc('listMarketplace').catch(() => []),
      ]);
      setSkills(Array.isArray(s) ? (s as SkillView[]) : []);
      setPlugins(Array.isArray(p) ? (p as PluginView[]) : []);
      setMcp(Array.isArray(m) ? (m as McpServerView[]) : []);
      setDiagnostics(Array.isArray(d) ? (d as ModelDiagnosticsView[]) : []);
      setMarketplaces(Array.isArray(mk) ? (mk as MarketplaceView[]) : []);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { if (open) void reload(); }, [open, reload]);

  const toggleSkill = async (name: string, active: boolean) => { await rpc('setSkillActive', { name, active }).catch(() => undefined); await reload(); };
  const install = async (kind: 'skill' | 'plugin', name: string) => { if (!name.trim()) return; await rpc('installMarketplace', { kind, name: name.trim() }).catch(() => undefined); await reload(); };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(94vw,560px)]">
        <DialogHeader>
          <DialogTitle>Extensions</DialogTitle>
          <DialogDescription>Skills, plugins, marketplace, MCP servers. Type <code>/skills</code>, <code>/plugins</code>, <code>/marketplace</code>, or <code>/skill-name args</code>. External content is untrusted; nothing can override permissions/approvals.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium">Skills <span className="text-muted-foreground">· /skill-name args</span></span>
            <Button size="sm" variant="ghost" className="h-5 px-1.5" disabled={busy} onClick={() => void rpc('reloadSkills').then(() => reload()).catch(() => undefined)} aria-label="Reload skills"><RefreshCw className="h-3 w-3" /></Button>
          </div>
          {skills.length === 0 ? <div className="text-muted-foreground">No skills discovered (.orbit/skills, .claude/skills, plugin skills).</div> : (
            <ul className="space-y-1">
              {skills.map((skill) => (
                <li key={`${skill.commandName}:${skill.directory}`} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate"><code>/{skill.commandName}</code> <span className="text-muted-foreground">· {skill.source}{skill.trusted ? '' : ' · untrusted'}{skill.disableModelInvocation ? ' · manual-only' : ''}{!skill.userInvocable ? ' · not user-invocable' : ''}{skill.context === 'fork' ? skill.background ? ' · background fork' : ' · fork' : ''}{skill.model ? ` · model ${skill.model}` : ''}{skill.paths.length ? ` · ${skill.paths.length} path rule(s)` : ''}</span></span>
                  <Button size="sm" variant="ghost" className="h-5 px-1.5" onClick={() => void toggleSkill(skill.name, !skill.active)}>{skill.active ? 'Active' : 'Enable'}</Button>
                </li>
              ))}
            </ul>
          )}

          <div className="flex items-center justify-between pt-1"><span className="font-medium">Plugins</span>
            <Button size="sm" variant="ghost" className="h-5 px-1.5" onClick={() => void rpc('reloadPlugins').then(() => reload())}>Reload</Button>
          </div>
          {plugins.length === 0 ? <div className="text-muted-foreground">No plugins discovered (.orbit/plugins, .claude/plugins, marketplace installs).</div> : (
            <ul className="space-y-1">
              {plugins.map((plugin) => <li key={plugin.name} className="truncate">{plugin.name} {plugin.version} <span className={plugin.compatible ? 'text-[var(--orbit-success)]' : 'text-[var(--orbit-danger)]'}>{plugin.compatible ? 'compatible' : 'incompatible'}</span></li>)}
            </ul>
          )}

          <div className="pt-1 space-y-2">
            <div className="font-medium">Marketplace</div>
            <div className="flex gap-1">
              <input value={marketplaceSource} onChange={(e) => setMarketplaceSource(e.target.value)} placeholder="local path, owner/repo, or git URL" className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-[11px]" />
              <Button size="sm" variant="ghost" className="h-6 px-1.5" disabled={!marketplaceSource.trim()} onClick={() => void rpc('addMarketplace', { source: marketplaceSource.trim() }).then(() => { setMarketplaceSource(''); return reload(); }).catch(() => undefined)}>Add</Button>
            </div>
            {marketplaces.length === 0 ? <div className="text-muted-foreground">No marketplaces. `.orbit-plugin/marketplace.json` or `.claude-plugin/marketplace.json`.</div> : (
              <ul className="space-y-1">
                {marketplaces.map((m) => <li key={m.name} className="truncate"><strong>{m.name}</strong> <span className="text-muted-foreground">· {m.skills.length} skills · {m.plugins.length} plugins</span></li>)}
              </ul>
            )}
            <div className="flex gap-1">
              <input value={installName} onChange={(e) => setInstallName(e.target.value)} placeholder="name@marketplace" className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-[11px]" />
              <Button size="sm" variant="ghost" className="h-6 px-1.5" disabled={!installName.trim()} onClick={() => void install('skill', installName)}>Skill</Button>
              <Button size="sm" variant="ghost" className="h-6 px-1.5" disabled={!installName.trim()} onClick={() => void install('plugin', installName)}>Plugin</Button>
            </div>
            <div className="text-muted-foreground">Slash: `/marketplace add &lt;source&gt;`, `/install-skill name@marketplace`, `/install-plugin name@marketplace`, `/sync-claude-ai`, `/reload-skills`, `/reload-plugins`.</div>
          </div>

          <div className="flex items-center justify-between pt-1"><span className="font-medium">MCP servers</span>
            <Button size="sm" variant="ghost" className="h-5 px-1.5" onClick={() => void rpc('reloadMcpServers').then(() => reload())}>Reload</Button>
          </div>
          {mcp.length === 0 ? <div className="text-muted-foreground">No MCP servers configured (orbit.mcpServers).</div> : (
            <ul className="space-y-1">
              {mcp.map((server) => <li key={server.name} className="truncate">{server.name} <span className="text-muted-foreground">· {server.transport} · {server.status} · {server.toolCount} tool(s){server.skillCount ? ` · ${server.skillCount} skill(s)` : ''}</span>{server.error ? <span className="text-[var(--orbit-danger)]"> · {server.error}</span> : null}</li>)}
            </ul>
          )}

          <div className="pt-1 font-medium">Model diagnostics</div>
          {diagnostics.length === 0 ? <div className="text-muted-foreground">No diagnostics recorded yet.</div> : (
            <ul className="space-y-1">
              {diagnostics.map((d) => (
                <li key={d.modelId} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{d.modelId} <span className="text-muted-foreground">· {d.connectionStatus}</span></span>
                  <Button size="sm" variant="ghost" className="h-5 px-1.5" onClick={() => void rpc('runModelDiagnostics', { id: d.modelId }).then(() => reload()).catch(() => undefined)}>Test</Button>
                </li>
              ))}
            </ul>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
