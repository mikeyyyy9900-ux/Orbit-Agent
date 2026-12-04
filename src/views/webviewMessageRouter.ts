import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  type ApprovalMode,
  type AttachmentKind,
  type ModeDefaults,
  type ModelDraft,
  type ProviderDraft,
  type RagSettingsView,
  type RpcRequest,
  type RpcResponse,
  type SubmitParams,
  type WebviewMessage,
} from '../shared/protocol';
import { OrbitError, toAgentErrorView } from '../shared/errors';
import { redactSecrets } from '../security/redaction';
import type { ConfigService } from '../application/configService';
import type { ConversationController } from '../application/conversationController';
import type { UiBridge, WebviewSink } from '../application/uiBridge';
import { pickContext } from '../application/contextPicker';

export class MessageRouter {
  constructor(
    private readonly controller: ConversationController,
    private readonly config: ConfigService,
    private readonly bridge: UiBridge,
  ) {}

  async handle(raw: unknown, sink: WebviewSink): Promise<void> {
    if (!isWebviewMessage(raw)) return;
    if (raw.type === 'ready') {
      try {
        const state = await this.controller.buildStateSafe();
        this.bridge.send(sink, { type: 'state', state });
      } catch (error) {
        // Never leave the webview stuck on "Connecting to Orbit Agent…".
        const view = toAgentErrorView(error);
        this.bridge.send(sink, { type: 'error', error: view });
        this.bridge.send(sink, { type: 'status', status: { phase: 'error', label: view.title, detail: view.message } });
      }
      return;
    }
    if (raw.type !== 'rpc') return;

    try {
      const result = await this.dispatch(raw);
      this.bridge.send(sink, { type: 'rpcResponse', id: raw.id, result: result ?? true });
    } catch (error) {
      const view = toAgentErrorView(error);
      this.bridge.send(sink, {
        type: 'rpcResponse',
        id: raw.id,
        error: { message: redactSecrets(view.message), code: view.code },
      });
      if (view.code !== 'empty-prompt' && view.code !== 'busy') {
        this.bridge.broadcast({ type: 'toast', level: 'error', message: view.message });
        // Validation failures can happen before any assistant message exists.
        // Surface them in the status strip so the failure is not just a
        // transient toast over an apparently empty conversation.
        this.bridge.broadcast({
          type: 'status',
          status: { phase: 'error', label: view.title, detail: view.message },
        });
      }
    }
  }

  private async dispatch(request: RpcRequest): Promise<unknown> {
    const params = asRecord(request.params);
    switch (request.method) {
      case 'ready':
      case 'getState':
        await this.controller.refreshState();
        return this.controller.buildState();

      case 'newConversation':
        await this.controller.newConversation();
        return this.controller.buildState();

      case 'loadConversation': {
        const id = requireString(params, 'id');
        await this.controller.loadConversation(id);
        return this.controller.buildState();
      }

      case 'deleteConversation': {
        const id = requireString(params, 'id');
        await this.controller.deleteConversation(id);
        return this.controller.buildState();
      }

      case 'renameConversation': {
        const id = requireString(params, 'id');
        const title = requireString(params, 'title');
        await this.controller.renameConversation(id, title);
        return true;
      }

      case 'branchConversation': {
        const id = requireString(params, 'id');
        await this.controller.branchConversation(id);
        return this.controller.buildState();
      }

      case 'getExecution': {
        const id = requireString(params, 'id');
        return this.controller.getExecution(id) ?? null;
      }

      case 'submit': {
        const submit = params as unknown as SubmitParams;
        if (!submit || typeof submit.text !== 'string' || !Array.isArray(submit.attachments)) {
          throw new OrbitError('invalid-request', 'Invalid submit payload.');
        }
        void this.controller.submit(submit).catch(async (error) => {
          const view = toAgentErrorView(error);
          this.bridge.broadcast({ type: 'error', error: view });
          this.bridge.broadcast({ type: 'toast', level: 'error', message: view.message });
          await this.controller.refreshState().catch(() => undefined);
        });
        return { started: true };
      }

      case 'cancel':
        this.controller.stop();
        return true;

      case 'submitBackground': {
        const submit = params as unknown as SubmitParams;
        if (!submit || typeof submit.text !== 'string' || !Array.isArray(submit.attachments)) {
          throw new OrbitError('invalid-request', 'Invalid submit payload.');
        }
        return await this.controller.submitBackground(submit);
      }

      case 'pause':
        this.controller.pause();
        return true;

      case 'resume': {
        const id = requireString(params, 'id');
        void this.controller.resume(id).catch((error) => {
          const view = toAgentErrorView(error);
          this.bridge.broadcast({ type: 'toast', level: 'error', message: view.message });
        });
        return { started: true };
      }

      case 'listResumable':
        return this.controller.listResumable(typeof params.conversationId === 'string' ? params.conversationId : undefined);

      case 'approve': {
        const id = requireString(params, 'id');
        const approved = Boolean(params.approved);
        const resolved = this.controller.approve(id, approved);
        if (!resolved) throw new OrbitError('missing-approval', 'This approval request has expired.');
        return true;
      }

      case 'saveProvider': {
        const draft = params.draft as ProviderDraft | undefined;
        if (!draft) throw new OrbitError('invalid-request', 'Provider details are required.');
        const config = await this.config.saveProvider(draft);
        await this.controller.refreshState();
        return config;
      }

      case 'deleteProvider': {
        const id = requireString(params, 'id');
        const config = await this.config.deleteProvider(id);
        await this.controller.refreshState();
        return config;
      }

      case 'testProvider': {
        const id = requireString(params, 'id');
        const result = await this.config.testProvider(id);
        await this.controller.refreshState();
        return result;
      }

      case 'discoverModels': {
        const id = requireString(params, 'id');
        return this.config.discoverModels(id);
      }

      case 'saveModel': {
        const draft = params.draft as ModelDraft | undefined;
        if (!draft) throw new OrbitError('invalid-request', 'Model details are required.');
        const config = await this.config.saveModel(draft);
        await this.controller.refreshState();
        return config;
      }

      case 'deleteModel': {
        const id = requireString(params, 'id');
        const config = await this.config.deleteModel(id);
        await this.controller.refreshState();
        return config;
      }

      case 'cloneModel': {
        const id = requireString(params, 'id');
        const config = await this.config.cloneModel(id);
        await this.controller.refreshState();
        return config;
      }

      case 'testModel': {
        const id = requireString(params, 'id');
        const capability = params.capability === 'tools' ? 'tools' : 'text';
        const result = await this.config.testModel(id, capability);
        await this.controller.refreshState();
        return result;
      }

      case 'setDefaults': {
        const defaults = params.defaults as ModeDefaults | undefined;
        if (!defaults) throw new OrbitError('invalid-request', 'Defaults are required.');
        const config = await this.config.setDefaults(defaults);
        await this.controller.refreshState();
        return config;
      }

      case 'toggleFavourite': {
        const id = requireString(params, 'id');
        const config = await this.config.toggleFavourite(id);
        await this.controller.refreshState();
        return config;
      }

      case 'answerQuestion': {
        const questionId = requireString(params, 'id');
        const answers = Array.isArray(params.answers) ? (params.answers as import('../shared/protocol').QuestionAnswer[]) : [];
        if (!this.controller.answerQuestion(questionId, answers)) {
          throw new OrbitError('missing-question', 'This question has expired.');
        }
        return true;
      }

      case 'approvePlan':
        await this.controller.approvePlan();
        return true;

      case 'listMemory':
        return this.controller.listMemory();

      case 'deleteMemory': {
        const id = requireString(params, 'id');
        await this.controller.deleteMemory(id);
        return true;
      }

      case 'setApprovalMode': {
        const mode = params.mode as ApprovalMode | undefined;
        if (mode !== 'ask' && mode !== 'review' && mode !== 'trusted') {
          throw new OrbitError('invalid-request', 'Invalid approval mode.');
        }
        await this.config.setApprovalMode(mode);
        await this.controller.refreshState();
        return true;
      }

      case 'pickContext': {
        const kind = params.kind as AttachmentKind | undefined;
        if (!kind) throw new OrbitError('invalid-request', 'Context kind is required.');
        return pickContext(kind);
      }

      case 'openFile':
      case 'openDiff': {
        const filePath = requireString(params, 'path');
        await openWorkspaceFile(filePath);
        return true;
      }

      case 'openChangeDiff': {
        const filePath = requireString(params, 'path');
        const snapshot = this.controller.getChangeSnapshot(filePath);
        if (!snapshot) {
          throw new OrbitError('missing-change', 'No tracked snapshot is available for this file.');
        }
        const before = await vscode.workspace.openTextDocument({ content: snapshot.before ?? '', language: 'plaintext' });
        const after = await vscode.workspace.openTextDocument({ content: snapshot.after ?? '', language: 'plaintext' });
        await vscode.commands.executeCommand('vscode.diff', before.uri, after.uri, `Orbit change: ${filePath}`);
        return true;
      }

      case 'revertChange': {
        const filePath = requireString(params, 'path');
        await this.controller.revertChange(filePath);
        return this.controller.buildState();
      }

      case 'revertExecutionChanges': {
        const taskId = requireString(params, 'taskId');
        const result = await this.controller.revertExecutionChanges(taskId);
        this.bridge.broadcast({
          type: 'toast',
          level: result.conflicts.length > 0 ? 'warning' : 'success',
          message:
            result.conflicts.length > 0
              ? `Reverted ${result.rolledBack.length} file(s); ${result.conflicts.length} changed after Orbit wrote them and were left untouched.`
              : `Reverted ${result.rolledBack.length} Orbit change(s).`,
        });
        return result;
      }

      case 'listSkills':
        return this.controller.listSkills();

      case 'setSkillActive': {
        const name = requireString(params, 'name');
        const active = Boolean(params.active);
        if (!this.controller.setSkillActive(name, active)) {
          throw new OrbitError('missing-skill', 'Skill not found.');
        }
        return true;
      }

      case 'reloadSkills': {
        await this.controller.reloadSkills();
        await this.controller.refreshState();
        return this.controller.listSkills();
      }

      case 'syncClaudeAiSkills': {
        const count = await this.controller.syncClaudeAiSkills();
        await this.controller.reloadSkills();
        return { count };
      }

      case 'listPlugins':
        return this.controller.listPlugins();

      case 'reloadPlugins': {
        await this.controller.reloadPlugins();
        await this.controller.refreshState();
        return this.controller.listPlugins();
      }

      case 'environmentHealthSnapshot':
        return await this.controller.environmentHealthSnapshot();

      case 'scanEnvironmentHealth':
        return await this.controller.scanEnvironmentHealth();

      case 'applyEnvironmentRepair': {
        const issueId = requireString(params, 'issueId');
        const proposalId = requireString(params, 'proposalId');
        const approval = asRecord(params.approval);
        return await this.controller.applyEnvironmentRepair(issueId, proposalId, approval as never);
      }

      case 'dismissEnvironmentIssue': {
        const issueId = requireString(params, 'issueId');
        await this.controller.dismissEnvironmentIssue(issueId);
        return true;
      }

      case 'clearEnvironmentHealth':
        await this.controller.clearEnvironmentHealth();
        return true;

      case 'contextSnapshot':
        return await this.controller.contextSnapshot();

      case 'learningCenterSnapshot':
        return await this.controller.learningCenterSnapshot();

      case 'selfLearningRetrieve': {
        const query = requireString(params, 'query');
        const taskId = typeof params.taskId === 'string' ? params.taskId : undefined;
        return await this.controller.selfLearningRetrieve(query, taskId);
      }

      case 'selfLearningRemember': {
        const content = requireString(params, 'content');
        return await this.controller.selfLearningRemember(content, params.scope as never);
      }

      case 'selfLearningUpdate': {
        const id = requireString(params, 'id');
        return await this.controller.selfLearningUpdate(id, asRecord(params.patch) as never);
      }

      case 'selfLearningDelete': {
        const id = requireString(params, 'id');
        return await this.controller.selfLearningDelete(id);
      }

      case 'selfLearningClearProject':
        return await this.controller.selfLearningClearProject();

      case 'selfLearningClearAll':
        return await this.controller.selfLearningClearAll();

      case 'selfLearningConsolidate':
        return await this.controller.selfLearningConsolidate(params.dryRun === true);

      case 'selfLearningQuarantine': {
        const id = requireString(params, 'id');
        const reason = typeof params.reason === 'string' ? params.reason : 'suspicious';
        return await this.controller.selfLearningQuarantine(id, reason);
      }

      case 'selfLearningRelease': {
        const id = requireString(params, 'id');
        return await this.controller.selfLearningRelease(id, params.developerConfirmed === true);
      }

      case 'selfLearningResolveConflict':
        return await this.controller.selfLearningResolveConflict(asRecord(params.conflict) as never);

      case 'selfLearningRestoreVersion': {
        const id = requireString(params, 'id');
        const version = typeof params.version === 'number' ? params.version : 0;
        return await this.controller.selfLearningRestoreVersion(id, version);
      }

      case 'selfLearningExtractProject':
        return await this.controller.selfLearningExtractProject(typeof params.root === 'string' ? params.root : undefined);

      case 'listLearnings':
        return await this.controller.listLearnings();

      case 'forgetLearning': {
        const id = requireString(params, 'id');
        return await this.controller.forgetLearning(id);
      }

      case 'clearLearnings':
        await this.controller.clearLearnings();
        return true;

      case 'listMarketplace':
        return await this.controller.listMarketplace();

      case 'previewMarketplace':
        return await this.controller.previewMarketplace(params.source);

      case 'addMarketplace': {
        const source = params.source;
        const name = typeof params.name === 'string' ? params.name : undefined;
        return await this.controller.addMarketplace(source, name);
      }

      case 'removeMarketplace': {
        const name = requireString(params, 'name');
        return await this.controller.removeMarketplace(name);
      }

      case 'installMarketplace': {
        const kind = params.kind === 'skill' ? 'skill' : params.kind === 'plugin' ? 'plugin' : undefined;
        const name = requireString(params, 'name');
        const marketplace = typeof params.marketplace === 'string' ? params.marketplace : undefined;
        const result = await this.controller.installMarketplace({ kind, name, marketplace });
        await this.controller.refreshState();
        return result;
      }

      case 'uninstallSkill': {
        const name = requireString(params, 'name');
        await this.controller.uninstallSkill(name);
        await this.controller.refreshState();
        return true;
      }

      case 'uninstallPlugin': {
        const name = requireString(params, 'name');
        await this.controller.uninstallPlugin(name);
        await this.controller.refreshState();
        return true;
      }

      case 'listMcpServers':
        return this.controller.listMcpServers();

      case 'reloadMcpServers':
        return this.controller.reloadMcpServers();

      case 'getModelDiagnostics':
        return this.controller.getModelDiagnostics();

      case 'runModelDiagnostics': {
        const id = requireString(params, 'id');
        return this.controller.runModelDiagnostics(id);
      }

      case 'exportConfig': {
        const saved = await this.config.exportConfig();
        if (saved) {
          this.bridge.broadcast({ type: 'toast', level: 'success', message: 'Configuration exported without secrets.' });
        }
        return saved ?? null;
      }

      case 'importConfig': {
        const result = await this.config.importConfig();
        if (result) {
          await this.controller.refreshState();
          this.bridge.broadcast({
            type: 'toast',
            level: 'success',
            message: `Imported ${result.imported} metadata record${result.imported === 1 ? '' : 's'}.`,
          });
          for (const warning of result.warnings) {
            this.bridge.broadcast({ type: 'toast', level: 'warning', message: warning });
          }
        }
        return result ?? null;
      }

      case 'clearData': {
        const scope = params.scope;
        if (scope !== 'conversations' && scope !== 'secrets' && scope !== 'memory' && scope !== 'learnings' && scope !== 'self-learning' && scope !== 'all') {
          throw new OrbitError('invalid-request', 'Invalid clear scope.');
        }
        if (scope === 'conversations' || scope === 'all') {
          await this.controller.clearConversations();
        }
        if (scope === 'secrets' || scope === 'all') {
          await this.config.clearData(scope);
        }
        if (scope === 'memory' || scope === 'all') {
          await this.controller.clearMemory();
        }
        if (scope === 'learnings' || scope === 'all') {
          await this.controller.clearLearnings();
        }
        if (scope === 'self-learning' || scope === 'all') {
          await this.controller.selfLearningClearAll();
        }
        await this.controller.refreshState();
        this.bridge.broadcast({
          type: 'toast',
          level: 'success',
          message:
            scope === 'conversations'
              ? 'Conversation history cleared.'
              : scope === 'secrets'
                ? 'Provider credentials removed.'
                : scope === 'memory'
                  ? 'Project memory cleared.'
                  : scope === 'learnings'
                    ? 'Learned lessons cleared.'
                    : 'Orbit data reset.',
        });
        return true;
      }

      case 'showToast': {
        const level = params.level === 'success' || params.level === 'warning' || params.level === 'error' ? params.level : 'info';
        const message = requireString(params, 'message');
        this.bridge.broadcast({ type: 'toast', level, message });
        return true;
      }

      case 'openSettings':
        this.bridge.broadcast({ type: 'openSettings', tab: params.tab as 'providers' | 'models' | 'defaults' | 'marketplace' | 'data' | 'execution' | 'retrieval' | undefined });
        return true;

      case 'getRagState':
        return this.controller.ragView();

      case 'reindexRag':
        return this.controller.reindexRag();

      case 'clearRagIndex':
        return this.controller.clearRagIndex();

      case 'updateRagSettings':
        return this.controller.updateRagSettings((params.settings ?? params) as Partial<RagSettingsView>);

      case 'openInEditor':
        await vscode.commands.executeCommand('orbit.openInEditor');
        return true;

      case 'openExternal': {
        const url = requireString(params, 'url');
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          throw new OrbitError('invalid-request', 'Invalid link.');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new OrbitError('invalid-request', 'Only http and https links can be opened.');
        }
        await vscode.env.openExternal(vscode.Uri.parse(parsed.toString()));
        return true;
      }

      case 'copyText': {
        const text = requireString(params, 'text');
        await vscode.env.clipboard.writeText(text);
        return true;
      }

      default:
        throw new OrbitError('unknown-method', `Unknown Orbit request: ${String(request.method)}`);
    }
  }
}

function isWebviewMessage(value: unknown): value is WebviewMessage {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return record.type === 'ready' || record.type === 'rpc';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function requireString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== 'string' || !value.trim()) {
    throw new OrbitError('invalid-request', `Missing "${key}".`);
  }
  return value;
}

async function openWorkspaceFile(filePath: string): Promise<void> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const absolute = path.isAbsolute(filePath) ? filePath : root ? path.join(root, filePath) : filePath;
  if (root && !path.resolve(absolute).startsWith(path.resolve(root))) {
    throw new OrbitError('path-outside-workspace', 'That file is outside the workspace.');
  }
  try {
    await vscode.window.showTextDocument(vscode.Uri.file(absolute), { preview: true });
  } catch (error) {
    throw new OrbitError('open-failed', 'Could not open the file.', error instanceof Error ? error.message : String(error));
  }
}
