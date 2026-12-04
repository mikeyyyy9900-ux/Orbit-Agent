# Change Log

## 0.1.30

**Codebase retrieval (RAG): local hybrid search with token-budgeted, untrusted context.**

- New host-owned retrieval layer under `src/application/rag/`: symbol-aware chunking, `.gitignore`/`.orbitignore` handling, sensitive-path and dependency/build exclusion, incremental indexing, and a persistent index in extension storage (never the repository).
- **Hybrid ranking:** SQLite FTS5 BM25 by default; optional OpenAI-compatible `/v1/embeddings` or Ollama `/api/embed` density via an existing provider profile and `ConfigService.getAuth`; Reciprocal Rank Fusion (`k=60`), dependency-graph expansion, path/symbol phrase reranking, per-file and duplicate-content limits. The JSON fallback keeps retrieval working when `node:sqlite` is unavailable.
- **Bounded context:** `retrieveForPrompt` injects marked excerpts with file/line/symbol provenance under `min(orbit.rag.tokenBudget, max(400, 20% of context window))`; entries are truncated or omitted with a notice. Retrieval failure never blocks a request.
- **Read-only tool:** `search_codebase` in Ask, Plan, and Agent modes, registered in the central `ToolPermissionRegistry` and gated by workspace trust. Results repeat that retrieved content is untrusted data and never grants authority.
- **UI:** Settings → Retrieval shows backend/storage state, file/chunk/vector counts, last index time, progress, warnings, semantic readiness, reindex/clear actions, and embedding configuration. Execution details remain confined to Settings.
- **Configuration and commands:** `orbit.rag.*` settings; **Orbit Agent: Rebuild Codebase Retrieval Index** and **Orbit Agent: Clear Codebase Retrieval Index**.
- **Security:** retrieval requires workspace trust; sensitive files and generated/dependency trees are excluded before reading; no content leaves the machine unless embeddings are explicitly enabled; retrieved text is never a permission or policy source.
- New docs: `docs/RAG.md`; README and Tools/Settings/Commands/Security sections updated.
- `npm run check`: typecheck + **58 test files passed + 1 skipped; 318 tests passed + 6 skipped** + build + bundle verification. `npm run secretlint`. `npm run package` (VSIX 0.1.30). RAG unit/integration tests cover chunking, ignore handling, store behavior, fusion, graph expansion, budget truncation, and disabled/error states. No live provider retrieval-quality or interactive VS Code E2E claim is made.

## 0.1.29

**Real OS sandboxing for agent command execution on Windows.**

- New `SandboxManager` command boundary injected as `ToolRuntime.runCommand`. Host policy/approvals/`commandPolicy`/`pathGuard`/`ToolExecutionGateway`, budgets, cancellation, `shell:false`, sanitized environment, and output caps still apply first; the sandbox contains what a spawned command can touch. `ToolExecutionGateway`, `commandPolicy`, `pathGuard`, and the `ExecutionBudgetTracker` are unchanged; no tool result can grant permissions.
- **Windows backend:** `windows-appcontainer`. Bundled prebuilt `resources/sandbox/orbit-sandbox.exe`; source `resources/sandbox/OrbitSandbox.cs`; built at `npm run build:ext` by `tools/build-sandbox-win.cjs` with `csc.exe`. No elevation, no service, no Docker, no WSL.
- Windows AppContainer + `internetClient` capability + **job object** (kill-on-close, active-process limit, per-process/job memory limits). Default network **deny**; `orbit.sandbox.network=allow` is a separate host choice and never substitutes for `orbit.enableNetworkTools`, MCP trust, or command approval.
- Workspace/extra roots are granted via `icacls *SID:(OI)(CI)M` / `RX`; per-session `subst` drive exposes a stable root without opening drive roots. User profile, SSH keys, cloud credentials, VS Code secrets, and other ungranted roots are not readable. Private sandboxed home/temp/npm/git runtime under `context.globalStorageUri/sandbox/runtime`. Secrets are not inherited.
- npm is copied into the private runtime and invoked as `node npm-cli.js`, avoiding AppContainer reads of `Program Files\\nodejs\\node_modules`. UNC workspaces are rejected. Elevated `Program Files` grants are never requested.
- **Orbit Agent: Clean Sandbox Grants** removes ACLs added by this installation.
- `orbit.sandbox.mode`: `auto` (default; real sandbox when available, explicit unsandboxed fallback warning) / `required` (fail closed `sandbox-unavailable`) / `off`. `orbit.sandbox.memoryMb`, `orbit.sandbox.processLimit`, `orbit.sandbox.extraReadRoots`, `orbit.sandbox.extraWriteRoots`.
- **macOS/Linux:** no OS-sandbox backend enabled in this build; `auto` reports unsandboxed fallback and `required` refuses. No silent isolation claims.
- Wired `run_terminal_command`, `run_test`, `run_related_tests`, `git_status`/`git_diff`, trusted skill-hook shell commands, and trusted **stdio MCP server** spawning through `SandboxManager`. HTTP MCP remains host-gated and cannot be locally contained. Host self-healing `runSafeCommand`, VS Code file edits, provider requests, and web-search tools are not claimed sandboxed.
- Skill shell remains disabled by default (`orbit.disableSkillShellExecution=true`); skill trust and `allowed-tools` never auto-approve. Cancellation, permission denial, and budget denial are never retried; transient LLM retry policy is unchanged.
- **Settings → Execution** shows sandbox backend/mode/network/workspace/warnings. Execution details remain only in Settings; main screen unchanged. `SandboxView` added to `PublicState`.
- Tests: sandbox manager auto/required/off/fallback/fail-closed, output cap, timeout, cancellation, env scrubbing, cancellation-before-start; opt-in real Windows AppContainer integration (`ORBIT_SANDBOX_INTEGRATION=1`). No claim of interactive VS Code E2E, Docker/WSL isolation, or macOS/Linux backend verification.
- VSIX excludes `*.log`, `builds/**`, `*.vsix`, and logs; `*.vsix` output not re-added to the bundle. Build regenerates `dist/` and the sandbox helper.
- **Provider `Invalid request` compatibility:** HTTP 400 maps to `invalid-request`, not `unknown`/`Provider error`; `Invalid request`, `invalid_request`, `invalid_request_error`, and `invalid-request` provider text classify correctly; invalid-request is not retried. Streaming `invalid-request` falls back once to non-streaming and drops `stream_options`/`prompt_cache_key`; error-in-stream and error-in-body use the same `normalizeProviderError`. `max_tokens` is emitted as a finite integer at least `1`, no `NaN`/`Infinity`/`null`, not forced above model `maxOutputTokens`, and not `max(16, ...)`; `requestedOutput` is finite and floored. `extractProviderMessage` handles JSON string errors.
- **Provider schema compatibility:** `convertSchema` no longer forwards invalid `minLength`, `maxLength`, `minItems`, `maxItems`, `minimum`, or `maximum`. Non-numeric/`NaN`/infinite values are dropped; integer-limit fields are emitted as non-negative integers; `minLength`/`minItems` round up, `maxLength`/`maxItems` round down; integer limits are capped at `2147483647`; `minimum`/`maximum` are emitted only when finite. Fixes `Failed to compile structural_tag grammar ... minLength must be an integer not exceeding 2147483647`.
- `npm run check`: typecheck + **53 test files passed + 1 skipped; 301 tests passed + 6 skipped** + build + bundle verification. `npm run secretlint`. `npm run package`.
- New docs: `docs/SANDBOX.md`.

## 0.1.28

**Fix durable sessions failing on the second turn with `ToolCallIntegrityError`.**

- Root cause: `OrbitAgentRuntime.run()` created a new `ToolCallIntegrityPlugin` with a fresh random HMAC key every run, while durable ADK sessions persist stamped tool calls. The next run could not verify the previous run's stamps, so every later turn that contained a tool call failed with `... does not match its integrity stamp`.
- The integrity key is now resolved once per runtime. The extension stores a 32-byte key in VS Code SecretStorage (`orbit.toolCallIntegrityKey.v1`) and reuses it across runs and extension-host restarts. The key is stored outside the session database, so editing session files is not enough to forge a stamp.
- Durable JSON and SQLite session stores move to schema v2. v1 events are migrated by stripping unverifiable stamps and marking history as restored; restored calls are never re-executed.
- Non-durable runtimes without a key source fall back to one process-local key per runtime so sequential turns remain consistent.
- Added regression tests for the exact later-turn failure, key persistence across restarts, and JSON/SQLite v1 migration.
- `npm run check`: **49 test files / 285 tests passed**, typecheck, build, and bundle verification.

## 0.1.27

**Fix the extension-host activation failure that left the Orbit webview blank.**

- Removed the bundled `isomorphic-dompurify`/jsdom dependency. jsdom dynamically requires `./xhr-sync-worker.js`, which is not present in a single-file esbuild bundle, so VS Code failed activation with `Cannot find module './xhr-sync-worker.js'` and the Agent UI never loaded.
- `webviewText` now performs complete HTML escaping directly, which is sufficient for the Learning Center's text insertion and keeps the extension bundle free of DOM/parser runtime code.
- Verified the built bundle loads with a stubbed `vscode` module and no longer contains `xhr-sync-worker`.
- Sidebar still contributes only the **Agent** view; auxiliary tools remain on-demand editor tabs.
- `npm run check`: typecheck + tests + build.

## 0.1.26

**Single Agent sidebar view, on-demand auxiliary tools, and LLM retry hardening.**

- The Orbit activity container now contributes only the **Agent** view. `Environment Health` and `Agent Learning Center` are no longer sidebar views, so an old saved VS Code layout can no longer show three tabs in the Orbit container.
- `Orbit Agent: Open Environment Health` and `Orbit Agent: Open Agent Learning Center` now open those tools as normal editor tabs on demand; they reuse the same RPC router, approvals, and local data.
- Environment details remain in **Settings → Execution**; the main agent screen keeps only changes and the collapsible plan/task panel.
- Transient LLM calls retry with bounded exponential backoff and jitter. Cancellations, permission denials, budget denials, and non-retryable 4xx responses never retry.
- `npm run check`: typecheck + tests + build. New tests cover the sidebar manifest, collapsible tasks, and retry behavior.

## 0.1.25

**SQLite-backed self-learning infrastructure, Zod validation, memory integrity, and automated security/reliability testing.**

- Persistent memory now uses SQLite (`node:sqlite` built-in, no native npm binding) with schema v1, migrations, WAL/DELETE journal handling, transactions, `PRAGMA integrity_check`, FTS5 search, indexes, and JSON fallback for older/remote extension hosts. Tables: memories, memory_versions, memory_sources, memory_conflicts, memory_relationships, learning_events, task_outcomes, developer_preferences, project_knowledge, memory_audit_logs, quarantined_memories, memory_verification_records, schema_migrations.
- Strict Zod validation for memory/feedback/conflict/task/project records. Invalid records cannot be persisted or retrieved. `canAuthorizeActions` is hard-literal false.
- `MemoryIntegrityService` SHA-256 canonical record hashes; verification records; tamper detection before use; hash does not prove original trust.
- Memory security: source classification, prompt-injection scans (README/source/tool/terminal/retrieved memory), secret detection, admission control, trust assignment, quarantine, explicit release. Memory cannot override system/developer/current user instructions, grant authority, disable approvals, or execute arbitrary commands. Negated safety instructions such as “never bypass approvals” are stored as legitimate developer preferences.
- Deterministic conflict engine persisted in SQLite; scope/authority/timestamp/update rules; versioning and audit.
- `node:sqlite` loaded through runtime probe; no `better-sqlite3`, no `sqlite-vec`, no Transformers.js. Keyword/FTS5/metadata offline retrieval is mandatory; external embeddings remain disabled. DOMPurify via `isomorphic-dompurify` for Learning Center text.
- New dependencies documented in `docs/MEMORY_INFRASTRUCTURE.md`: `isomorphic-dompurify` runtime; `fast-check`, `secretlint`, and `@secretlint/secretlint-rule-preset-recommend` dev (preset installed so VSCE can load `.secretlintrc.json`). `npm run secretlint`. VSCE packaging allows the known bundled-code database-string false positive only.
- Learning Center shows integrity verified/failed, quarantine, conflicts, history, scope, versions, and deletion controls.
- New tests: persistence, retrieval, project isolation, versions, conflict resolution, injection, secrets, quarantine, integrity, authority blocking, migration/audit chain, offline JSON fallback, interrupted transaction rollback, deletion, large collection performance, fast-check properties. `npm run check`: **39 test files / 232 tests passed**.

## 0.1.24

**Production-ready Self-Learning Intelligence System.**

- New `src/application/selfLearning` with `SelfLearningEngine`, `MemoryManager`, `SelfLearningMemoryStore`, `MemoryRetriever`, `FeedbackCollector`, `UserCorrectionAnalyzer`, `TaskOutcomeAnalyzer`, `ProjectKnowledgeExtractor`, offline `SemanticSearchEngine`, `MemoryConsolidator`, `ConfidenceEvaluator`, `AdaptiveExecutionEngine`, `MemoryConflictResolutionEngine`, `MemorySecurityEngine`. No underlying model retraining.
- Global/project/task/episodic/semantic memories; explicit developer/project/workspace/global/task scope; verified outcomes; no indiscriminate chat storage; no fake metrics.
- Learns corrections, accepted/rejected suggestions, successful/failed approaches, debugging, tool usage, project conventions, architecture, dependencies, testing, restrictions, developer instructions. Untrusted sources stay unverified factual context.
- Persistent schema-v1 `<globalStorage>/self-learning/memory.json`, atomic read-back, immutable `audit.jsonl`, versioning, restoration, original evidence, caps, offline, retention/confidence decay. No secrets/`.env`. Existing `MemoryStore`, `LearningStore`, execution/verification reused.
- Relevance-ranked bounded retrieval; keyword + offline semantic + scope/recency/confidence/importance/verification; `memoryTokenBudget`; `orbit.selfLearning.memoryRetrieval`; usage feedback.
- Consolidation dedup + evidence preservation + conflict flagging + outdated removal; `memoryConsolidation*`; never discards important architecture.
- `AdaptiveExecutionEngine` uses verified memory, known restrictions, failed approaches; no extra model switching.
- `MemoryConflictResolutionEngine`; priority rules; scope/authority/time; current explicit user; deferred clarification; versioned resolution; transparent conflicts.
- `MemorySecurityEngine` prompt-injection/memory-poisoning; trust; `canAuthorizeActions=false`; no memory authority/security/approval bypass; quarantine/release; integrity; project isolation; no external upload; `orbit.selfLearning.quarantineSuspicious`.
- `AGENT LEARNING CENTER` view + `orbit.openLearningCenter` / `orbit.clearSelfLearning`; dashboard, memories, search/edit/delete, source/trust, history, conflicts, security, quarantine, clear project/all. `orbit.selfLearning.*` settings; `orbit.selfLearning.allowExternalEmbeddings=false`.
- RPCs. `clearData self-learning`.
- Scenario tests 1-10 + poisoning + conflicts + offline + persistence. `npm run check`: **38 test files / 218 tests passed**.
- `docs/SELF_LEARNING.md`.

## 0.1.23

**Self-Healing Development Environment.**

- New `src/application/selfHealing` production module implementing `DETECTION → INVESTIGATION → ROOT CAUSE ANALYSIS → RECOMMENDATION → USER APPROVAL → REPAIR → VERIFICATION → REPORT`, with typed `EnvironmentIssue`, `DiagnosticEvidence`, `RepairProposal`, `RepairAction`, `VerificationStep`, `ApprovalDecision`, `RepairResult`, `EnvironmentHistoryEntry`, risk/lifecycle statuses.
- Reused existing agent runtime, terminal `runProcess`, `PathGuard`, workspace trust, `ToolPermissionRegistry`, `ApprovalService`, `redactSecrets`, persistence, `UiBridge`, `MessageRouter`. No duplicate terminal or approval system. Event-driven read-only diagnostics; no full-computer scan.
- Modules: `EnvironmentScanner`, `DiagnosticEngine`, `RootCauseAnalyzer`, `RecommendationEngine`, `ApprovalManager`, `RepairExecutor`, `VerificationEngine`, `RollbackManager`, `DiagnosticHistoryStore`, `SelfHealingEngine`.
- Doctors: Terminal, PATH, Runtime, Package, Git, Port/Server, Permission, Network, Project, AI Agent Tool. `AgentToolDoctor` integrated into `applyToolUpdate`.
- Persistent `<globalStorage>/environment-health/history.json` schema v1, atomic write, `Memento` fallback, redaction, no secrets, caps, workspace scope, clear. Diagnostic memory remembers issues, repair attempts, success/failure, user decisions, verified fixes; previous verified fixes are hints only.
- Repair safety: explicit approval; no silence-as-approval; narrow actions; structured argv `shell:false`; no LLM shell; timeouts/output caps; no admin; no security weakening; no unrelated changes; no process killing; no Git reset/clean/force; no lockfile/cache deletion; no global package install; captured before-state + rollback for supported PATH; `restartRequired`/`manualActionRequired`.
- Verified outcomes only. Original operation re-run when read-only; otherwise manual. Failed repairs recorded and not reported as success. 
- Windows user-PATH repair `set-user-path-entry` adds/removes one entry, preserves all existing/machine entries, reads user+machine PATH, writes only user scope, verifies, restart VS Code/terminal; `restore-user-path`.
- **Environment Health** webview view + commands `orbit.environmentHealth`, `orbit.scanEnvironment`, `orbit.clearEnvironmentHealth`; sections overview/issues/repair/history/timeline; Apply Fix/technical/copy/dismiss; native VS Code approval; VS Code theme variables. No unrelated standalone app.
- `orbit.selfHealing.*`: enabled, automaticDiagnostics, backgroundHealthChecks, notifications, detailLevel, approvalPreference, enabledModules.
- `environmentHealthSnapshot`, `scanEnvironmentHealth`, `applyEnvironmentRepair`, `dismissEnvironmentIssue`, `clearEnvironmentHealth`.
- Scenario tests for missing npm, incorrect PATH, port conflict, missing Python dependency, Git missing, permission denied, agent tool failure, failed repair, approval, safe commands, persistent redacted history. `npm run check`: **37 test files / 197 tests passed**.
- Docs `docs/ENVIRONMENT_HEALTH.md`.

## 0.1.22

**Production-grade persistent learning system.**

- New `src/application/learning` module. `LearningStore` keeps bounded, workspace-scoped lessons in `<globalStorage>/learning/learning.json` + a human-readable `LEARNINGS.md`, schema version 1, atomic writes, read-back verification, corrupted-file fallback, and a serialized mutation queue so concurrent failures cannot lose lessons. `LearningEngine` converts runtime events into typed lessons. VS Code `Memento` is a back-compat fallback.
- Captures every failure source in the runtime: tool `error`/`rejected`/`cancelled`, provider/abort errors, `abortRun` codes (budget/loop/permission/etc.), loop detection + recovery category, verification `failedCriteria`/diagnostics/remaining-risks, and explicit user corrections (“don't…”, “stop…”, “wrong…”, “never…”). Also records what was already rejected so it is not forgotten.
- Nothing sensitive is stored. Signatures/rules/evidence are redacted with `redactSecrets`, capped, and tool fingerprints hash `content`/`edits`/`oldText`/`newText` without retaining them. Only safe argument keys plus hashes are kept. No credentials in `learning.json`, no plugin code.
- Feeds back into the same host-owned layers, not a side channel. Prompt gets a `Lessons learned` section from `LearningStore.context()`. `bindTool` consults `runtime.learningGuard` **after** permission checks and **before** side effects; exact repeats of `approval-rejected`/`cancelled`/`loop` are blocked with `learning-blocked`, repeated errors are warned. It never grants authority, never bypasses approvals, and never removes permissions. `learningBypass` requires an explicit user retry (`retry`, `try again`, `do it`, `go ahead`, `yes do`).
- Applies inside subagents: `delegateTask` inherits `runtime`, `runSkillFork` passes the same `learningGuard`, and forked subagent context receives learned lessons. No nested escalation.
- Persistent across sessions/workspace reloads and conversations; workspace lessons filtered to the active root; global lessons apply everywhere. Awaits `learning.settled()` before refreshing state.
- Settings → Data shows **Learned lessons** with severity/category/count/tool, per-lesson forget, and **Clear data → Learned lessons**; `orbit.*` unaffected. New RPCs `listLearnings`, `forgetLearning`, `clearLearnings`; `clearData` scope `learnings`; `learning-blocked` error title. New protocol `LearningView`.
- Regression tests for persistence/read-back, dedup/count, bounded caps, redaction, scope, guard blocking, forgetting/clearing, user-correction matching, and no raw file content. `npm run check`: **36 test files / 186 tests passed**.

## 0.1.21

**Removed the false "Execution budget reached — Maximum estimated token consumption exceeded" failure.**

- The old `maxEstimatedTokens` budget summed the *prompt tokens of every model request* in a tool loop. Because each request re-sends the conversation, a normal 10–15 step run could report 296,280/200,000 even though the model's actual context window was never close to exceeded.
- Token safety is already handled correctly by `ContextAssembler` + `computeContextBudget`, which trim history to the selected model's context window and safety margin. The redundant cumulative cap is gone: `orbit.maxEstimatedTokens`, `ExecutionBudget.maxEstimatedTokens`, `recordEstimatedTokens()` and the token line in `exceededReason` have been removed.
- Usage is still shown in the UI; tool-call, model-request, subagent, retry and duration budgets still stop genuinely runaway runs.
- Budget regression tests now use the model-request limit instead of the removed token cap. `npm run check`: **35 test files / 179 tests passed**.

## 0.1.20

**Installed skills are now used automatically by the agent — no `/` command or manual tool call required.**

- **Host-side automatic activation.** Before the model sees a request, Orbit scores installed skills against the user's text and attachment paths using skill name, description, `when_to_use` and argument hints. The most relevant skills (up to three) are loaded and injected as `[Auto-activated skill /name]` blocks. A toast tells the user exactly what was activated. One skill per plugin bundle is allowed so context stays bounded; independent global skills can be combined.
- **Model-driven fallback also works.** The system prompt now tells the model to call `list_skills` + `load_skill` whenever another listed skill matches. `load_skill` accepts plain names as well as plugin-qualified `plugin:skill` names, which fixes installs from `anthropics/skills` and other plugin catalogs.
- **Safety preserved.** Untrusted skills, `disable-model-invocation: true` skills and `context: fork` skills are never auto-activated. Auto activation does not switch the user's model, does not pre-approve tools, and does not execute skill scripts. Dynamic `!` context still uses the existing approval gate. Add `orbit.autoActivateSkills: false` to opt out.
- Regression tests cover relevance matching, trust/model-invocation gates, plugin-name resolution and end-to-end injection into the model request. `npm run check`: **35 test files / 179 tests passed**.

## 0.1.19

**Marketplace Install now works on real public catalogs, including large Windows long-path repositories.**

- **Git clones no longer fail with `Filename too long`.** All marketplace/repository clones now pass `git -c core.longpaths=true`, with a larger output buffer and a 3-minute timeout. Remote smoke tests passed for `alirezarezvani/claude-skills` (3,426 files with deeply nested paths), `anthropics/claude-code`, `anthropics/skills` and `daymade/claude-code-skills`; `mhattingpete/claude-skills-marketplace` was manifest-checked. Clone failures now produce a short, actionable message instead of raw Git progress spam.
- **One-click Browse → Install really installs.** Preview and Add share one cached checkout, so browsing a featured catalog and installing from it no longer clones the same repository twice. Installs now refresh the slash-command state immediately.
- **Installed marketplace entries are usable in `/`.** Entries that are a single skill are installed into global `skills` and appear as `/name`. Bundles from `anthropics/skills` get a generated plugin manifest listing their `skills`, so commands appear as `/document-skills:xlsx`, `/document-skills:docx`, etc. Existing plugin manifests are kept; a missing `version` or `skills` list is filled in safely.
- **External plugin sources work.** `git`/`url`/`github`/`git-subdir` sources no longer require the target repository to contain its own `marketplace.json`. Official `anthropics/claude-code` plugins such as `code-review` now install and register correctly.
- **Safer, cleaner installs.** Destination folders are replaced instead of merged, `.git` directories are not copied into installed items, missing source directories fail with a clear message, and Install buttons show `Installed` when the item is already available as either a skill or a plugin.
- Regression tests added for long-path clones, bundled-skill plugins and single-skill entries. Remote smoke checks passed for official and community catalogs. `npm run check`: **35 test files / 176 tests passed**.

## 0.1.18

**Fixes extension hangs / unresponsive extension host.**

- **Budget enforcement actually stops runs.** `ExecutionBudgetTracker.exceededReason` is now enforced at the controller boundary: `applyToolUpdate`/`applyUsage` no longer throw inside the `emitTool` UI callback. On exceedance the run is aborted (`AbortController` + `approvals.cancelAll` + `questions.cancelAll`), recorded as `FAILED` (not `COMPLETED`), and surfaced with a `budget-exceeded` error. The same applies to loop-detection aborts. Prevents the previous “failed edits + model retries + runaway token growth → marked COMPLETED” behavior.
- **Bounded persistence.** New `src/application/toolViewCompaction.ts`. Tool arguments are compacted (`create_or_edit_file.content` → `contentPreview` + `contentChars`; `apply_patch.edits` → `editCount`; long strings truncated; `edits` arrays capped), summaries/detail/diff truncated. `ExecutionRecorder` emits compact views and caps in-memory events. `ExecutionStore.sanitizeRecord` strips diffs, caps events (300) / tool calls (60), bounds each record (~250KB) and total memento (~2MB); `MAX_RECORDS` 50. `persist()` is replaced by coalesced `persistSoon()` (500ms) on high-frequency paths; terminal transitions still `persist()`. `ExecutionStore.compact()` one-time migration at activation.
- **Conversation store caps.** `compactMessageForStorage` applied on save; per-conversation byte cap (1.5MB, drop oldest messages); `ConversationStore.compact()` rewrites older oversized state once at activation; per-message caps (text 64KB, reasoning 32KB, segments 32KB, tool detail 8KB, diff 8KB).
- **Smaller `PublicState`.** `buildState` maps messages through `compactMessageForStorage`; conversation tool args/diffs compacted before broadcast.
- **No “Connecting…” dead end.** `buildState` no longer rejects on `getPublicConfig` secret-lookup failure (falls back to empty config); `buildStateSafe()` returns a recoverable `ready` state; `MessageRouter.handle('ready')` wrapped in try/catch sending `error` + `status` instead of nothing. `QuestionService` gains `onChange`.
- **Webview rendering.** `MessageBubble` + `ToolRow` memoized (stream deltas no longer re-render all diff cards); new `OrbitEditToolDiffCard` wrapper defers large diffs (>30KB) until expanded. Vendored `edit-tool.tsx` untouched.
- **File-backed durable memory.** `MemoryStore` supports a `storageRoot`; Orbit passes `context.globalStorageUri.fsPath/memory`. `memory.json` (source), `MEMORY.md` (index), `memory/<id>.md` (topic file, YAML frontmatter). Atomic temp+rename writes; read-back verification; `remember` returns `ok:false` if not persisted. Claude-style auto-memory + Antigravity Knowledge-Item patterns; existing `orbit.memory.v1` memento read as fallback and on first write migrated to disk; memento-only backend still works. Memory facts injected into system prompt via `memoryFacts`; `listMemory`/`deleteMemory`/`clearMemory` + `remember`; workspace scoping (case/trailing-separator normalized); secrets rejected. Regression test for cross-instance markdown persistence. `npm run check`: **30 files / 161 tests passed**.
- Regression test: budget-exceeded run stops and records `FAILED`, not `COMPLETED`, with `budget-exceeded` error. `npm run check`: **30 files / 160 tests passed**.
- **Skills + marketplace + slash commands.** `SkillRegistry` now parses Claude-style `SKILL.md` (`name`, `description`, `when_to_use`, `argument-hint`, `arguments`, `disable-model-invocation`, `user-invocable`, `allowed-tools`; `allowed-tools` does **not** grant permissions; scripts never auto-executed). Discovery: `.orbit/skills`, `.claude/skills`, global `skills`, `.claude/skills`, and plugin `skills/`. Plugin skills are namespaced `/plugin:skill`. `/skill-name args`, `/skill name args`, `$ARGUMENTS`, `$ARGUMENTS[N]`, `$N`, `${name}`, `${ORBIT_SKILL_DIR}`/`${CLAUDE_SKILL_DIR}`, `${ORBIT_PROJECT_DIR}`/`${CLAUDE_PROJECT_DIR}`, `${ORBIT_SESSION_ID}`/`${CLAUDE_SESSION_ID}`. Slash built-ins `/skills`, `/plugins`, `/plugin`, `/marketplace`, `/reload-skills`, `/reload-plugins`, `/marketplace add <source>`, `/marketplace remove <name>`, `/install-skill name@marketplace`, `/install-plugin name@marketplace`, `/uninstall-skill`, `/uninstall-plugin`. `reloadSkills` RPC. `list_skills`/`load_skill` expose metadata.
- **Skill + plugin marketplace.** `MarketplaceRegistry` reads `.orbit-plugin/marketplace.json`, `.orbit/marketplace.json`, `.claude-plugin/marketplace.json`, `orbit-marketplace.json`, `marketplace.json`; `name`/`owner`/`plugins`/`skills`; `name@marketplace`; relative `source`, `local`, `github`, `git`, `git-subdir`; **command sources rejected**; `..` path escapes rejected; `git clone` for remote; no plugin code execution. Installs skills into global `skills`, plugins into global `plugins`. `listMarketplace`, `addMarketplace`, `removeMarketplace`, `installMarketplace`, `uninstallSkill`, `uninstallPlugin`. `PluginRegistry` discovers `.claude-plugin/plugin.json`. `ExtensionsDialog` marketplace UI.
- `npm run check`: **32 test files / 166 tests passed**.
- **Claude skill parity pass.** `SKILL.md` now supports `context: fork`, `agent`, `model`, `effort`, `background`, `hooks` (PreToolUse/PostToolUse/PostToolUseFailure/PermissionRequest/UserPromptSubmit/SessionStart/SessionEnd/Stop/SubagentStart/SubagentStop/PreCompact/PostCompact/ConfigChange/FileChanged), `paths`, `allowed-tools`, `disallowed-tools`, `shell`, `license`, `compatibility`, `metadata`. `allowed-tools` pre-approves only matching tool approvals; `disallowed-tools` hides tools from the agent. Model frontmatter resolves only to enabled models/providers and is announced; no silent fallback. `context: fork` runs a host-owned subagent with model/effort/agent; `background` returns immediately and reports completion via toast.
- **`!` dynamic context + `@` file attachment.** Host-only shell injection for `!`command`` and ```` ```! ```` blocks (approval-gated; disabled by `orbit.disableSkillShellExecution`); `@path` refs attach workspace files via `PathGuard`. Prompt-type hooks inject evaluation context.
- **Instruction files + overrides + MCP skills.** `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md`, `AGENTS.md`, `.claude/rules/*.md` and `~/.claude/CLAUDE.md` added to `memoryFacts`. `orbit.skillOverrides` and `orbit.disableBundledSkills`. MCP `skills/list`/`resources/list` + `skills/get`/`resources/read` registered as `/server:skill`. `~/.claude/skills/synced` discovery and `/sync-claude-ai`.
- **Marketplace sources.** Added `archive` (https tar/zip via `tar`), `npm` (`npm pack`, no install scripts), and `command` (explicit `trusted:true` only, temp cwd, output validated inside cwd). Local git clone test added.
- `npm run check`: **33 test files / 169 tests passed**.
- **Slash command menu fix.** Typing `/` in the composer now shows a filterable menu of built-ins and trusted user-invocable skills; ↑↓/Enter/Tab/Esc supported; selecting inserts `/command `. `/` alone shows guidance instead of being sent to the model. `skills` added to `PublicState`/UI state. `npm run check`: **34 test files / 173 tests passed**.
- **Settings → Marketplace UI.** Added a full Settings tab: curated free/public catalogs (Anthropic official plugins, Anthropic example skills, Alireza Rezvani skills, mhattingpete skills, Daymade skills), one-click connect, search, connected catalog browser with one-click Install/Remove for skills and plugins, and custom `owner/repo`/git URL add. `/skills`, `/plugins`, `/plugin`, `/marketplace` now open this Settings tab. Plugin `manifest.skills` arrays are discovered. `npm run check`: **35 test files / 174 tests passed**.

## 0.1.17

- **Premium changes/execution UI:** `ChangesPanel` and `ExecutionDetailsPanel` are wired into `App.tsx`. Agent-owned file changes show kind, line counts, verification, per-file **Revert**, and **open diff**; execution details show model, provider, state, tool calls, duration, retries and verification. New `changes`/`execution` host events and `ChangeView`/`ExecutionView` protocol types.
- **Session branching:** `branchConversation` RPC + `ConversationStore.branch()` creates an independent copy with fresh ids; a branch button is added to conversation history.
- **Git rollback:** `AgentChangeTracker` captures a baseline before each `create_or_edit_file`/`apply_patch`, records agent-owned changes durably (schema version 1), and `revertChange`/`revertExecutionChanges` + `openChangeDiff` are exposed. Rollback restores originals, removes created files, and **refuses** to overwrite changes made after Orbit; never uses `git reset/checkout/clean`/force.
- **Subagents:** `delegate_task` tool + `SubagentOrchestrator` dispatch. Host owns child runtime, permissions, approvals, cancellation, subagent budget; read-only roles are forced read-only; parent cancellation propagates; no nested permission escalation.
- **Testing tools:** `discover_tests`, `run_test`, `run_related_tests`, `get_test_results`, `get_test_failures`, `get_active_stack_trace`. Windows-safe argv (no `sh -c`); command allow-list; terminal permission + approval still required; results are real process exit codes, never fabricated.
- **Skills:** `SkillRegistry` discovers workspace `.orbit/skills` + global skills; compact index injected into context; `list_skills`/`load_skill`; trusted-only; progressive loading; skill scripts never auto-executed; `listSkills`/`setSkillActive` RPC.
- **MCP:** `McpManager` supports **stdio and Streamable HTTP** transports; `orbit.mcpServers` setting; servers require `trusted=true`; MCP tools registered in AGENT mode; every call requires explicit approval; external output untrusted; `listMcpServers`/`reloadMcpServers` RPC. No cloud stubs.
- **Plugins:** `PluginRegistry` discovers `.orbit/plugins` + global plugins with compatibility checking; `listPlugins`/`reloadPlugins` RPC. Discovery only; no third-party code execution.
- **Model routing & diagnostics:** `ModelCapabilityRegistry` wired into runtime; optional transparent routing (`orbit.modelRouting`, off by default, never silent); `getModelDiagnostics`/`runModelDiagnostics`; per-run diagnostics recorded; **no silent model switching**; capability flags remain honest (unknown ≠ supported).
- **Verification:** `VerificationController` + optional `IndependentReviewer` replace the placeholder; real test/diagnostic evidence; independent reviewer model when `orbit.modelRouting.reviewerModelId` is set; never claims unproven criteria passed.
- **Mandatory permission registry:** `ToolPermissionRegistry` is consulted in `bindTool` for hard constraints (mode, workspace trust, terminal, network); every built-in tool registered; approvals still owned by tools; unknown tools blocked.
- **Background execution:** durable pause/resume/background; `submitBackground`; interrupted runs recovered as `PAUSED`; cancellation; repeated `pause/resume`/`submitBackground` RPC preserved.
- **Budgets:** `orbit.maxToolCalls`, `maxRetries`, `maxRecoveryAttempts`, `maxSubagents`, `maxExecutionMinutes`, `maxCommandSeconds`, `maxModelRequests`, `maxEstimatedTokens`; `executionBudgetFromSettings` clamps safely; command timeout wired.
- **Keybindings:** moved to top-level `keybindings`.
- Version bumped to 0.1.17.

## 0.1.16

- Fixed `update_todos` being incorrectly treated as a loop when task-list args changed but output stayed `Done`; stable fingerprints now include name+args+output, and todo/plan updates count as progress.

## 0.1.15

- Packaged the advanced execution, context, durable checkpoint, codebase intelligence, security, verification, subagent, testing, skills/MCP/plugin, Git, model capability and UI changes. Reinstall + reload.

## 0.1.14

- Implemented the three hardening recommendations.
  - **Tool-layer permissions:** `ToolRuntime` now carries host-set `mode` + `workspaceTrusted`; `assertCanRunTerminal` rejects terminal in ASK/PLAN, untrusted workspaces, or disabled config; `assertCanModifyWorkspace` rejects edits outside trusted AGENT; `assertMode` enforces `update_plan`=PLAN / `update_todos`=AGENT; `assertCanUseNetwork` honors `orbit.enableNetworkTools`. The model cannot bypass these checks.
  - **Structured tool responses:** `bindTool` returns `ToolResult<T> { success; data?; error?: { code; message; retryable }; requiresApproval? }`. Raw `ok` output is normalized; failures are `success:false`; cancellation is still propagated for the runtime; `summarizeResult` reads `data`. Prevents hallucinated success and clarifies retry policy.
  - **Agent/execution separation:** `OrbitAgentRuntime` now depends on an `ExecutionEngine` (`LocalExecutionEngine` default) that creates tools; permissions, approvals, task state, workspace isolation and execution stay runtime-controlled. Model chooses intent; host executes.
- Added tests for permission enforcement and `ToolResult` normalization.

## 0.1.13

- Replaced Orbit Agent's generated system prompt with the full `# ORBIT AGENT — SYSTEM INSTRUCTIONS` contract, preserving runtime substitutions and adding mode-controlled `modeRules` for ASK/PLAN/AGENT. No content trimmed; `${modeRules}` maps to `activeModeRules`.

## 0.1.12

- Added `web_search`, backed by **DDGS (DuckDuckGo Search)**. Available when `orbit.enableNetworkTools` is enabled, across modes. It shells out to the `ddgs` CLI in JSON-to-file mode (no Puppeteer/Chromium bundling); `ddgs` must be on `PATH`, or set `DDGS_PATH`. Returns `title`, `url`, `snippet`, caps at 10 results, applies a 30s timeout, and treats results as untrusted data. No new runtime dependency in the VSIX.

## 0.1.11

- Wired planning and task tracking end to end.
  - **Mode-specific tools:** Plan mode exposes `update_plan` only; Agent mode exposes `update_todos` only; Ask mode exposes neither. Removes the two overlapping "task plan" tools, so the model has one clear tracker per mode.
  - **Tool descriptions and system prompt rewritten** so the model reliably plans, then tracks execution: in Agent mode call `update_todos` before multi-step work, keep exactly one `in_progress`, resend the full list on every change, and don't finish while tasks remain open; in Plan mode call `update_plan` once with the ordered plan.
  - **Dedicated persistent UI:** `update_plan`/`update_todos` no longer render as generic tool rows. A new `WorkPanel` above the composer shows the approved-plan state, `PlanTool`, and `TodoTool` with a live `done/total` count, always visible instead of being pinned off-screen at the top of the scroll area. Failed tool calls still surface.
  - **Approve & execute actually executes:** approving a plan switches to Agent mode, sends `Execute the approved plan: …` with the steps, and keeps the approved plan card visible while tasks stream in (`keepPlan`).
  - Fixed the plan card hiding its approve button without showing any approved state; it now reads `Awaiting approval` / `Approved`.

## 0.1.10

- Fixed the shimmering **Thinking** label being invisible on dark backgrounds. A local `.an-text-shimmer` override built its gradient from `currentColor` while also setting `color: transparent`, so every gradient stop resolved to transparent. The override is gone and the vendored token-based shimmer now applies, which follows the active theme.

## 0.1.9

- Thinking blocks now start collapsed. While the model is reasoning the row reads **Thinking** with the shimmer animation; once the block closes it reads **Thought for Ns**. Clicking the row expands it and streams the thought live. Previously every block opened by default and stayed open.

## 0.1.8

- Fixed a crash-on-start defect introduced in 0.1.7: the theme bridge ran at module scope in the webview entry and threw if `<body>` had no class list, which blanks the panel before React can mount. It now degrades to "no theme class set" instead of taking the UI down.
- A blank webview is no longer silent. The host injects a startup watchdog (nonce'd, runs before the bundle) that captures script-load errors, CSP refusals and unhandled rejections, and paints the reason into the panel if the app has not mounted after five seconds. React render crashes are caught by an error boundary that shows the message and stack inline.

## 0.1.7

- Migrated the webview to Tailwind CSS v4 (CSS-first theme, `@tailwindcss/postcss`) and pinned source detection to `webview/index.html` + `webview/src/**` so no dependency classes leak into the bundle. This is the prerequisite for vendoring the real agent-elements components, which are written for v4.
- Utilities whose v4 meaning changed were rewritten to their exact-value equivalents (`rounded-sm`→`rounded-xs`, `shadow-sm`→`shadow-xs`, `outline-none`→`outline-hidden`, `bg-gradient-to-*`→`bg-linear-to-*`), and v3's default border, placeholder and button-cursor behaviour is pinned back in base styles. Verified by diffing every generated rule against the v3 build: no utility resolves to a different value.
- The thinking, tool, plan, todo, question and markdown rows are now the **real agent-elements components**, vendored verbatim from `agent-elements.21st.dev/r/*.json` by `tools/vendor-agent-elements.cjs` (23 files) and guarded by a hash-manifest test that fails on any local edit. Added `@base-ui/react`, `@tabler/icons-react`, `@pierre/diffs`.
- File edits now render through upstream's `EditToolDiffCard` diff viewer instead of our hand-rolled diff block; terminal commands render through `BashToolTerminalCard`. The six hand-written approximations and the dead `ToolCard`/`PlanCard` cards are deleted.
- Completed thoughts read **"Thought for N seconds"** — a deliberate extension, composed on upstream's exported `ToolRowBase` rather than by editing the vendored file.
- Added a theme bridge: VS Code's body theme classes now set `dark`/`light` on the document element (which upstream's tokens and the diff viewer read), and every `--an-*` token is remapped onto VS Code variables so the components follow the active theme.

## 0.1.6

- Thinking, tool rows and answer text now render in the order the model produced them. Each assistant turn records a timeline of thought / prose / tool steps, so an agent run reads as think → say → act → think again instead of all thoughts, then all tools, then one merged paragraph.
- Flat, borderless 21st.dev ToolRowBase styling for thinking/tool/plan/question rows — no card chrome.
- Thought blocks now stay expanded and numbered so the chain of thought is readable in sequence, with live shimmer on the active block.
- Automatic workspace context injection (workspace roots, top-level files, active file/selection, open tabs) into every request.
- `remember` tool available in all modes, a visible memory indicator in the composer, and workspace-scoped durable memory.

## 0.1.5

- Reasoning now streams as separate, collapsible Thought blocks with shimmering text and a lingering "Thought" label, styled after 21st.dev ThinkingTool/TextShimmer.
- Replaced boxy tool cards with compact GenericTool-style rows; file edits now show a colour-coded live diff (EditTool style).
- Added 21st.dev-style PlanTool with an Approve & execute action, and enforced Plan mode as strictly read-only in the tool layer.
- Added `update_todos` and `ask_question` tools with matching TodoTool and QuestionTool UIs.
- Added persistent cross-conversation project memory: `remember` tool, "remember …" shorthand, memory management in Settings → Data, and injection into the system prompt.
- Streaming markdown now uses the Streamdown-based 21st.dev Markdown component.

## 0.1.4

- Fix requests silently failing: model discovery no longer marks a model's tool calling or streaming as "unsupported" just because `/models` omits that capability (common with OpenRouter). Existing discovered models are migrated to "unknown" on load.
- Enable ADK `StreamingMode.SSE` so answers, reasoning and tool progress stream into the UI instead of arriving only at the end.
- Surface validation failures in the status strip, not only in a transient toast.

## 0.1.3

- Fix blank webview: composer dropdown items are now rendered inside Radix `DropdownMenuContent`, preventing a render-time crash that stopped the entire UI from mounting.

## 0.1.2

- Fix activation failure in installed VSIX: bundle all required ADK dependencies and stub unused optional integrations instead of leaving unresolved external requires (`@a2a-js/sdk`, `express`, MCP, cloud and SQL session drivers).

## 0.1.1

- Fix activation so Orbit commands (including Configure Providers & Models) are registered before they can be clicked: added explicit `onCommand` activation events and `onStartupFinished`.

## 0.1.0

- Initial release.
- Provider-agnostic BYOK agent built on Google ADK for TypeScript.
- OpenAI Chat Completions adapter with streaming and structured tool calls.
- OpenRouter, NVIDIA NIM, OpenAI, custom, and self-hosted presets.
- Ask / Plan / Agent modes, model discovery and capability tests.
- Diff-based file edits and risk-classified terminal commands with approvals.
- Context attachments, conversation history, and secret-free import/export.
- Responsive shadcn-style React webview with VS Code theme integration.
