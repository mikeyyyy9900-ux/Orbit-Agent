import { useCallback, useEffect, useReducer, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type {
  ApprovalMode,
  ChatMessage,
  ContextAttachment,
  HostEvent,
  Mode,
} from '@shared/protocol';
import { defaultModelFor } from '@/lib/utils';
import { onHostMessage, ready, rpc } from '@/lib/vscode';
import { initialState, reducer, type SettingsTab, type ToastLevel } from '@/state/orbitState';
import { ApprovalCard } from '@/components/ApprovalCard';
import { Composer } from '@/components/Composer';
import { Header } from '@/components/Header';
import { HistoryDialog } from '@/components/HistoryDialog';
import { OrbitMark } from '@/components/orbit/OrbitMark';
import { SettingsDialog } from '@/components/SettingsDialog';
import { StatusStrip } from '@/components/StatusStrip';
import { Thread } from '@/components/Thread';
import { ToastViewport } from '@/components/Toasts';
import { QuestionFlow } from '@/components/QuestionFlow';
import { WorkPanel } from '@/components/WorkPanel';
import { ChangesPanel, ExecutionDetailsPanel } from '@/components/ChangesAndExecutionPanel';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ExtensionsDialog } from '@/components/ExtensionsDialog';

export function App() {
  const [state, dispatch] = useReducer(reducer, undefined, initialState);
  const [mode, setMode] = useState<Mode>('agent');
  const [injection, setInjection] = useState<{ text: string; signal: number }>({ text: '', signal: 0 });
  const [approving, setApproving] = useState<string | null>(null);
  const [extensionsOpen, setExtensionsOpen] = useState(false);

  const toast = useCallback((level: ToastLevel, message: string) => {
    dispatch({ type: 'toast', level, message });
  }, []);

  const openSettings = useCallback(() => dispatch({ type: 'settings', open: true }), []);
  const openMarketplaceSettings = useCallback(() => dispatch({ type: 'settings', open: true, tab: 'marketplace' }), []);

  useEffect(() => {
    ready();
    const dispose = onHostMessage((message) => {
      if (message.type === 'rpcResponse') return;
      dispatch({ type: 'host', event: message as HostEvent });
    });
    return dispose;
  }, []);

  const refresh = useCallback(async () => {
    try {
      await rpc('getState');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not refresh Orbit state.');
    }
  }, [toast]);

  // The host owns the conversation's mode; mirror it when switching threads.
  useEffect(() => {
    if (state.conversation?.mode) setMode(state.conversation.mode);
    // Only resync when the active conversation changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.conversation?.id]);

  const send = useCallback(
    async (
      text: string,
      attachments: ContextAttachment[],
      overrideMode?: Mode,
      keepPlan = false,
    ): Promise<boolean> => {
      try {
        const trimmed = text.trim();
        if (trimmed === '/') {
          toast('info', 'Type a skill name after /, or choose one from the menu.');
          return true;
        }
        if (trimmed.startsWith('/')) {
          const command = trimmed.slice(1).split(/\s+/, 1)[0]?.toLowerCase() ?? '';
          const args = trimmed.slice(command.length + 1).trim();
          if (command === 'skills' || command === 'plugins' || command === 'plugin' || command === 'extensions' || (command === 'marketplace' && !args)) {
            openMarketplaceSettings();
            return true;
          }
          if (command === 'reload-skills') {
            await rpc('reloadSkills');
            toast('success', 'Skills reloaded.');
            return true;
          }
          if (command === 'sync-claude-ai') {
            const result = await rpc<{ count: number }>('syncClaudeAiSkills');
            toast('success', `Imported ${result?.count ?? 0} synced skill(s).`);
            return true;
          }
          if (command === 'reload-plugins') {
            await rpc('reloadPlugins');
            toast('success', 'Plugins reloaded.');
            return true;
          }
          if (command === 'marketplace' && args) {
            const [sub, ...rest] = args.split(/\s+/);
            if (sub === 'add') { await rpc('addMarketplace', { source: rest.join(' ') }); toast('success', 'Marketplace added.'); return true; }
            if (sub === 'remove') { await rpc('removeMarketplace', { name: rest.join(' ') }); toast('success', 'Marketplace removed.'); return true; }
          }
          if (command === 'install-skill' || command === 'install-plugin' || command === 'install') {
            const kind = command === 'install-skill' ? 'skill' : command === 'install-plugin' ? 'plugin' : undefined;
            const [name, marketplace] = args.includes('@') ? [args.slice(0, args.lastIndexOf('@')), args.slice(args.lastIndexOf('@') + 1)] : [args, undefined];
            await rpc('installMarketplace', { kind, name, marketplace });
            toast('success', `Installed ${name}.`);
            return true;
          }
          if (command === 'uninstall-skill') { await rpc('uninstallSkill', { name: args }); toast('success', `Uninstalled ${args}.`); return true; }
          if (command === 'uninstall-plugin') { await rpc('uninstallPlugin', { name: args }); toast('success', `Uninstalled ${args}.`); return true; }
          // `/skill-name args` falls through to controller skill expansion.
        }
        await rpc('submit', {
          text,
          mode: overrideMode ?? mode,
          modelId: state.selectedModelId,
          attachments,
          keepPlan,
        });
        return true;
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not start the request.');
        return false;
      }
    },
    [mode, state.selectedModelId, toast, openMarketplaceSettings],
  );

  const resolveApproval = useCallback(
    async (approved: boolean) => {
      const request = state.pendingApproval;
      if (!request || approving) return;
      setApproving(request.id);
      try {
        await rpc('approve', { id: request.id, approved });
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not submit that decision.');
      } finally {
        setApproving(null);
      }
    },
    [state.pendingApproval, approving, toast],
  );

  const changeApprovalMode = useCallback(
    async (approvalMode: ApprovalMode) => {
      try {
        await rpc('setApprovalMode', { mode: approvalMode });
        await refresh();
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not change the approval policy.');
      }
    },
    [refresh, toast],
  );

  const changeMode = useCallback(
    (next: Mode) => {
      setMode(next);
      // An empty conversation follows the mode default; once messages exist,
      // keep the model the user chose for the thread.
      if (!state.conversation || state.conversation.messages.length === 0) {
        const preferred = defaultModelFor(state.config, next);
        if (preferred) dispatch({ type: 'selectModel', modelId: preferred.id });
      }
    },
    [state.conversation, state.config],
  );

  const manageModels = useCallback(
    () => dispatch({ type: 'settings', open: true, tab: 'models' }),
    [],
  );

  const newConversation = useCallback(async () => {
    try {
      await rpc('newConversation');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not start a new conversation.');
    }
  }, [toast]);

  const loadConversation = useCallback(
    async (id: string) => {
      try {
        await rpc('loadConversation', { id });
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not open that conversation.');
      }
    },
    [toast],
  );

  const deleteConversation = useCallback(
    async (id: string) => {
      try {
        await rpc('deleteConversation', { id });
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not delete that conversation.');
      }
    },
    [toast],
  );

  const answerQuestion = useCallback(
    async (answers: import('@shared/protocol').QuestionAnswer[]) => {
      const request = state.pendingQuestion;
      if (!request) return;
      try {
        await rpc('answerQuestion', { id: request.id, answers });
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not submit your answer.');
      }
    },
    [state.pendingQuestion, toast],
  );

  const approvePlan = useCallback(async () => {
    if (state.running) {
      toast('error', 'Wait for the current response to finish before approving the plan.');
      return;
    }
    const steps = (state.conversation?.plan ?? [])
      .map((step, index) => `${index + 1}. ${step.title}`)
      .join('\n');
    try {
      await rpc('approvePlan');
      setMode('agent');
      // The button promises execution, so approve and submit in one step. Send
      // the steps themselves and keep the plan card visible while it runs.
      await send(
        steps ? `Execute the approved plan:\n${steps}` : 'Execute the approved plan.',
        [],
        'agent',
        true,
      );
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not approve the plan.');
    }
  }, [send, state.conversation?.plan, state.running, toast]);

  const deleteMemory = useCallback(
    async (id: string) => {
      try {
        await rpc('deleteMemory', { id });
        await refresh();
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not delete that memory.');
      }
    },
    [refresh, toast],
  );

  const renameConversation = useCallback(
    async (id: string, title: string) => {
      try {
        await rpc('renameConversation', { id, title });
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not rename that conversation.');
      }
    },
    [toast],
  );

  const branchConversation = useCallback(
    async (id: string) => {
      try {
        await rpc('branchConversation', { id });
        toast('success', 'Created an independent branch of this conversation.');
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not branch that conversation.');
      }
    },
    [toast],
  );

  const revertChange = useCallback(
    async (file: string) => {
      try {
        await rpc('revertChange', { path: file });
        toast('success', `Reverted ${file}.`);
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not revert that change.');
      }
    },
    [toast],
  );

  const inspectChange = useCallback(
    async (file: string) => {
      try {
        await rpc('openChangeDiff', { path: file });
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not open that diff.');
      }
    },
    [toast],
  );

  const onRetry = useCallback(
    (userMessage: ChatMessage) => {
      void send(userMessage.text, userMessage.attachments ?? [], userMessage.mode ?? mode);
    },
    [send, mode],
  );

  const onSuggestion = useCallback((text: string) => {
    setInjection((current) => ({ text, signal: current.signal + 1 }));
  }, []);

  return (
    <TooltipProvider delayDuration={350} skipDelayDuration={100}>
      <div className="orbit-shell">
        <Header
          workspace={state.workspace}
          status={state.status}
          running={state.running}
          version={state.version}
          onNewChat={() => void newConversation()}
          onHistory={() => dispatch({ type: 'history', open: true })}
          onSettings={openSettings}
          onOpenEditor={() => void rpc('openInEditor').catch(() => undefined)}
          onExtensions={openMarketplaceSettings}
        />

        {state.ready ? (
          <>
            <StatusStrip
              status={state.status}
              running={state.running}
              paused={!state.running && state.status.label === 'Paused'}
              onStop={() => void rpc('cancel')}
              onPause={() => void rpc('pause')}
              onResume={() => void rpc('listResumable', { conversationId: state.conversation?.id }).then((items) => {
                const id = Array.isArray(items) && items.length > 0 && typeof (items[0] as { executionId?: string }).executionId === 'string'
                  ? (items[0] as { executionId: string }).executionId
                  : undefined;
                if (id) return rpc('resume', { id });
                toast('error', 'No safe paused execution found.');
                return undefined;
              })}
            />

            <Thread
              conversation={state.conversation}
              config={state.config}
              workspace={state.workspace}
              running={state.running}
              onOpenSettings={openSettings}
              onSuggestion={onSuggestion}
              onRetry={onRetry}
            />

            <WorkPanel
              conversation={state.conversation}
              mode={mode}
              running={state.running}
              onApprovePlan={() => void approvePlan()}
            />

            {state.conversation?.changes?.length || (state.execution && (state.running || state.execution.resumable)) ? (
              <div className="space-y-2 px-3">
                {state.conversation?.changes?.length ? (
                  <ChangesPanel
                    changes={state.conversation.changes}
                    onRevert={(path) => void revertChange(path)}
                    onInspectDiff={(path) => void inspectChange(path)}
                  />
                ) : null}
                {state.execution ? (
                  <ExecutionDetailsPanel
                    record={{
                      executionId: state.execution.executionId,
                      conversationId: state.execution.conversationId,
                      state: state.execution.state,
                      modelId: state.execution.modelId,
                      providerId: state.execution.providerId,
                      toolCallCount: state.execution.toolCallCount,
                      recoveryAttempts: state.execution.recoveryAttempts,
                    }}
                    model={state.config.models.find((model) => model.id === state.execution?.modelId)?.displayName}
                    provider={state.config.providers.find((provider) => provider.id === state.execution?.providerId)?.displayName}
                    durationMs={state.execution.durationMs}
                    verification={
                      state.execution.verification
                        ? [
                            `${state.execution.verification.passed} passed`,
                            `${state.execution.verification.failed} failed`,
                            `${state.execution.verification.unverified} unverified`,
                          ]
                        : undefined
                    }
                  />
                ) : null}
              </div>
            ) : null}

            {state.pendingQuestion ? (
              <QuestionFlow
                key={state.pendingQuestion.id}
                request={state.pendingQuestion}
                onSubmit={(answers) => void answerQuestion(answers)}
              />
            ) : null}

            {state.pendingApproval ? (
              <ApprovalCard
                request={state.pendingApproval}
                busy={approving === state.pendingApproval.id}
                onResolve={(approved) => void resolveApproval(approved)}
              />
            ) : null}

            <Composer
              config={state.config}
              workspace={state.workspace}
              mode={mode}
              onModeChange={changeMode}
              selectedModelId={state.selectedModelId}
              modelPickerOpen={state.modelPickerOpen}
              onModelPickerOpenChange={(open) => dispatch({ type: 'modelPicker', open })}
              onSelectModel={(modelId) => dispatch({ type: 'selectModel', modelId })}
              onManageModels={manageModels}
              approvalMode={state.approvalMode}
              onApprovalModeChange={(next) => void changeApprovalMode(next)}
              running={state.running}
              ready={state.ready}
              focusSignal={state.focusSignal}
              injectText={injection.text}
              injectSignal={injection.signal}
              memoryFacts={state.memoryFacts}
              skills={state.skills}
              onSend={send}
              onToast={toast}
              onStop={() => void rpc('cancel')}
            />
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <div className="orbit-spin-slow">
              <OrbitMark size={48} />
            </div>
            <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin text-[var(--orbit-accent)]" />
              Connecting to Orbit Agent…
            </div>
          </div>
        )}

        <HistoryDialog
          open={state.historyOpen}
          onOpenChange={(open) => dispatch({ type: 'history', open })}
          conversations={state.conversations}
          currentId={state.conversation?.id}
          onNew={() => void newConversation()}
          onLoad={(id) => void loadConversation(id)}
          onDelete={(id) => void deleteConversation(id)}
          onRename={(id, title) => void renameConversation(id, title)}
          onBranch={(id) => void branchConversation(id)}
        />

        <SettingsDialog
          open={state.settingsOpen}
          onOpenChange={(open) => dispatch({ type: 'settings', open })}
          tab={state.settingsTab}
          onTabChange={(tab: SettingsTab) => dispatch({ type: 'settingsTab', tab })}
          config={state.config}
          approvalMode={state.approvalMode}
          workspace={state.workspace}
          conversationCount={state.conversations.length}
          version={state.version}
          memoryFacts={state.memoryFacts}
          onDeleteMemory={(id) => void deleteMemory(id)}
          toast={toast}
          refresh={refresh}
        />

        <ToastViewport
          toasts={state.toasts}
          onDismiss={(id) => dispatch({ type: 'dismissToast', id })}
        />
      </div>
      <ExtensionsDialog open={extensionsOpen} onOpenChange={setExtensionsOpen} />
    </TooltipProvider>
  );
}
