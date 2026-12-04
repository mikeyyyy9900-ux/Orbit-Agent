import { useCallback, useState } from 'react';
import { Activity, Database, Search, Server, SlidersHorizontal, Store, Wrench } from 'lucide-react';
import type { ApprovalMode, ExecutionView, MemoryFact, PublicConfig, PublicState, RagView, WorkspaceInfo } from '@shared/protocol';
import { rpc } from '@/lib/vscode';
import { cn } from '@/lib/utils';
import type { SettingsTab } from '@/state/orbitState';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import type { SettingsActions } from './settings/ProviderSettings';
import { ProviderSettings } from './settings/ProviderSettings';
import { ModelSettings } from './settings/ModelSettings';
import { DefaultsSettings } from './settings/DefaultsSettings';
import { DataSettings } from './settings/DataSettings';
import { MarketplaceSettings } from './settings/MarketplaceSettings';
import { ExecutionSettings } from './settings/ExecutionSettings';
import { RetrievalSettings } from './settings/RetrievalSettings';

const TABS: Array<{
  value: SettingsTab;
  label: string;
  icon: typeof Server;
}> = [
  { value: 'providers', label: 'Providers', icon: Server },
  { value: 'models', label: 'Models', icon: Wrench },
  { value: 'defaults', label: 'Defaults', icon: SlidersHorizontal },
  { value: 'retrieval', label: 'Retrieval', icon: Search },
  { value: 'marketplace', label: 'Marketplace', icon: Store },
  { value: 'data', label: 'Data', icon: Database },
  { value: 'execution', label: 'Execution', icon: Activity },
];

export function SettingsDialog({
  open,
  onOpenChange,
  tab,
  onTabChange,
  config,
  approvalMode,
  workspace,
  conversationCount,
  version,
  memoryFacts,
  onDeleteMemory,
  toast,
  refresh,
  execution,
  sandbox,
  rag,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  config: PublicConfig;
  approvalMode: ApprovalMode;
  workspace: WorkspaceInfo | null;
  conversationCount: number;
  version: string;
  memoryFacts: MemoryFact[];
  onDeleteMemory: (id: string) => void;
  toast: (level: 'info' | 'success' | 'warning' | 'error', message: string) => void;
  refresh: () => Promise<void>;
  execution?: ExecutionView | null;
  sandbox?: PublicState['sandbox'] | null;
  rag?: RagView | null;
}) {
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async <T,>(task: () => Promise<T>, success?: string): Promise<T | undefined> => {
      setBusy(true);
      try {
        const result = await task();
        await refresh();
        if (success) toast('success', success);
        return result;
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'That action failed.');
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [refresh, toast],
  );

  const actions: SettingsActions = { busy, run, refresh, toast };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="h-[min(92vh,760px)] w-[min(96vw,820px)] p-0">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>
            Orbit is provider-agnostic. Keys stay in VS Code SecretStorage and are never exposed to the UI.
          </DialogDescription>
          <Tabs value={tab} onValueChange={(value) => onTabChange(value as SettingsTab)}>
            <TabsList className="mt-3 flex w-full justify-start overflow-x-auto scrollbar-orbit sm:w-auto">
              {TABS.map(({ value, label, icon: Icon }) => (
                <TabsTrigger
                  key={value}
                  value={value}
                  className={cn('min-w-0 flex-1 sm:flex-none', busy && 'pointer-events-none opacity-60')}
                >
                  <Icon className="h-3 w-3 shrink-0" />
                  <span className="truncate">{label}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </DialogHeader>
        <DialogBody className="p-0">
          <Tabs value={tab} onValueChange={(value) => onTabChange(value as SettingsTab)} className="mt-0 h-full">
            <div className="h-full px-4 py-4 sm:px-5">
              <TabsContent value="providers" className="mt-0">
                <ProviderSettings
                  config={config}
                  actions={actions}
                  onOpenModels={() => onTabChange('models')}
                />
              </TabsContent>
              <TabsContent value="models" className="mt-0">
                <ModelSettings
                  config={config}
                  actions={actions}
                  onOpenProviders={() => onTabChange('providers')}
                />
              </TabsContent>
              <TabsContent value="defaults" className="mt-0">
                <DefaultsSettings
                  config={config}
                  approvalMode={approvalMode}
                  workspace={workspace}
                  actions={actions}
                />
              </TabsContent>
              <TabsContent value="marketplace" className="mt-0">
                <MarketplaceSettings actions={actions} open={open && tab === 'marketplace'} />
              </TabsContent>
              <TabsContent value="retrieval" className="mt-0">
                <RetrievalSettings rag={rag ?? null} config={config} actions={actions} />
              </TabsContent>
              <TabsContent value="execution" className="mt-0">
                <ExecutionSettings
                  execution={execution ?? null}
                  model={config.models.find((m) => m.id === execution?.modelId)?.displayName}
                  provider={config.providers.find((p) => p.id === execution?.providerId)?.displayName}
                  sandbox={sandbox ?? null}
                />
              </TabsContent>
              <TabsContent value="data" className="mt-0">
                <DataSettings
                  actions={actions}
                  conversationCount={conversationCount}
                  version={version}
                  workspaceCount={config.providers.length}
                  memoryFacts={memoryFacts}
                  onDeleteMemory={onDeleteMemory}
                />
              </TabsContent>
            </div>
          </Tabs>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
