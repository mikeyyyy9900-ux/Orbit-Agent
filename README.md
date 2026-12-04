# Orbit Agent

A provider-agnostic AI coding agent for VS Code. Bring your own provider, model, and API key — Orbit never proxies, substitutes, or silently falls back to a model you didn't choose.

Built on the **Google Agent Development Kit (ADK) for TypeScript**, with a custom `BaseLlm` adapter that speaks the OpenAI Chat Completions protocol. That means OpenRouter, NVIDIA NIM, OpenAI, custom gateways, and self-hosted servers all work through one agent runtime.

## Highlights

- **Bring your own everything.** Multiple provider profiles, user-owned keys, and a fully editable model catalogue (limits, capabilities, pricing). No hidden defaults, no fallback providers.
- **Three modes.** *Ask* explains without editing, *Plan* inspects and proposes steps, *Agent* works end to end with tools and approvals.
- **First-class provider support.** Presets for OpenRouter, NVIDIA NIM, OpenAI, custom OpenAI-compatible endpoints, and local self-hosted servers (Ollama / vLLM / LM Studio).
- **Model discovery & tests.** Pull model metadata from `/models`, test text and tool-calling behaviour, and pin mode defaults.
- **Streaming with control.** Token streaming, reasoning views, structured tool calls, plan progress, cancellation, and per-message usage estimates.
- **Marketplace in Settings.** Settings → Marketplace shows curated free/public skill+plugin catalogs. Browse a catalog, then install with one click — no manual source setup and no `/` commands required. Installs refresh the slash-command list immediately: single-skill entries become `/name`, bundled skills become `/plugin:skill`. Large GitHub catalogs with Windows long paths work too. External content stays untrusted; no install scripts or plugin code execute.
- **Skills used automatically.** Orbit detects when a user request matches an installed skill's name, description or `when_to_use`, loads its instructions into the prompt, and tells you which skills it activated. The model can still load additional skills through `list_skills` / `load_skill`. Untrusted, `disable-model-invocation` and fork skills are never auto-run; the user's selected model is never silently changed. Disable with `orbit.autoActivateSkills: false`.
- **Persistent learning.** Orbit records bounded, redacted lessons from tool failures, rejections, cancellations, aborts, loops, verification failures and explicit user corrections. Lessons persist across sessions in `<globalStorage>/learning/learning.json` (schema v1, atomic read-back, workspace-scoped), are injected into future prompts, block exact repeats of rejected/cancelled/looped actions before side effects, and never bypass permissions or approvals. Inspect/forget in Settings → Data → Learned lessons.
- **Self-healing environment.** `Environment Health` view + `Orbit Agent: Scan Environment Health`. Event-driven read-only diagnostics for terminal/PATH/runtime/package/Git/port/permission/network/project/agent-tool issues; root cause + evidence + risk; explicit approval; narrow repairs; verification; rollback; persistent redacted history; Windows 11 user-PATH support. See `docs/ENVIRONMENT_HEALTH.md`.
- **Self-learning intelligence.** `Agent Learning Center` view. Persistent global/project/task/episodic/semantic memory; learns corrections/verified outcomes/tool usage; offline relevance retrieval; adaptive execution; consolidation; conflict resolution; memory poisoning protection; quarantine; no model retraining; no secrets; `orbit.selfLearning.*`. See `docs/SELF_LEARNING.md`.
- **SQLite memory infrastructure.** `node:sqlite` persistence, Zod validation, FTS5 retrieval, migrations/transactions, integrity hashes, audit chain, quarantined storage, HTML-escaped webview text, Secretlint, and Fast-check tests. No native SQLite dependency or mandatory embeddings. See `docs/MEMORY_INFRASTRUCTURE.md`.
- **Codebase retrieval (RAG).** Local hybrid search over workspace code and docs: SQLite FTS5 BM25 by default, optional OpenAI-compatible or Ollama embeddings, Reciprocal Rank Fusion, dependency-graph expansion, symbol-aware chunking, `.gitignore`/sensitive-path exclusions, token-budgeted context with file/line provenance, and a read-only `search_codebase` tool. Fully offline unless an embedding backend is explicitly enabled. Retrieved content is untrusted data and never grants permissions. See `docs/RAG.md`.

- **Skills + marketplace + `/` commands.** Claude-style `SKILL.md`, `.orbit/skills`, `.claude/skills`, plugin `skills/`; `/skill-name args`, `/plugin:skill`, `$ARGUMENTS`/`$N`, `context:fork`, `agent`/`model`/`effort`/`background`, hooks, `paths`, `allowed-tools`/`disallowed-tools`, `!` dynamic context, `@` file refs, `disable-model-invocation`, `user-invocable`; scripts never auto-executed. Marketplace `.orbit-plugin/marketplace.json` / `.claude-plugin/marketplace.json`, `name@marketplace`, local/GitHub/git/git-subdir/archive/npm/command (`command` requires explicit `trusted:true`), `/marketplace`, `/plugin`, `/skills`, `/plugins`, `/reload-skills`, `/reload-plugins`, `/sync-claude-ai`, `/install-skill`, `/install-plugin`. No install scripts; no command sources without trust. `ExtensionsDialog` + RPC.
- **Durable memory.** File-backed auto memory (`MEMORY.md` + topic files, `memory.json`, atomic writes, read-back verification, workspace-scoped) persists user preferences/project facts across sessions; facts are injected into the prompt; `remember`, `listMemory`, `deleteMemory`, `clearMemory`. Claude-style + Antigravity-Knowledge-Item patterns; secrets are not stored.
- **Stays responsive.** Bounded execution budgets stop runaway runs; tool payloads are compacted before persisting/broadcasting; durable execution/conversation records are size-capped and writes are coalesced; large diffs render collapsed. Fixes hangs on long/agent runs.
- **Diff-based edits.** File changes are shown as diffs and written only after approval (or automatically under Auto-edit / Trusted policies).
- **Context attachments.** Attach files, editor selection, active file, open tabs, folder indexes, diagnostics, and images for vision-capable models.
- **Conversation persistence.** Local history with rename, delete, and import/export of configuration metadata.
- **Responsive UI.** A polished React webview using shadcn/21st.dev-style Radix primitives, VS Code theme tokens, and layouts that work from narrow side panels to full editor tabs.
- **Security by construction.** Secrets live only in VS Code `SecretStorage`; workspace trust, path guards, sensitive-file blocking, and command risk classification are enforced in the extension host.

## Getting started

1. Install the extension and open the **Orbit Agent** icon in the Activity Bar.
2. Open Settings (gear icon) → **Providers** → **Add provider**.
   - Choose a preset, paste your API key, and save. Keys are stored in VS Code SecretStorage and never shown again.
   - Use **Test connection** to verify the endpoint.
3. Go to **Models** → **Discover models** to import models from the provider, or **Add model** manually with the exact remote model id and its context/output limits.
4. Optionally test **Tool calling** on a model, then set per-mode defaults under **Defaults**.
5. Pick a model in the composer, choose a mode, and describe your task.

### Provider details

| Preset | Base URL | Auth |
| --- | --- | --- |
| OpenRouter | `https://openrouter.ai/api/v1` | Bearer |
| NVIDIA NIM | `https://integrate.api.nvidia.com/v1` | Bearer |
| OpenAI | `https://api.openai.com/v1` | Bearer |
| Custom | Any OpenAI-compatible root | Bearer / `x-api-key` / none |
| Self-hosted | `http://localhost:11434/v1` | Usually none |

Custom headers are supported for gateways that need extra routing or project identifiers. Existing header values stay secret: leaving a value blank keeps the stored one.

## Tools

The agent can use these tools, subject to the active mode, workspace trust, and approval policy:

- `list_workspace_files`, `search_workspace`, `read_file`, `read_editor_context`
- `get_diagnostics`, `git_status`, `git_diff`, `update_plan` (Plan mode)
- `update_todos` (Agent mode live task tracking)
- `create_or_edit_file`, `apply_patch` (diff-based, approval-gated)
- `run_terminal_command` (risk-classified and approval-gated)
- `web_search` (DDGS/DuckDuckGo, network-gated via `orbit.enableNetworkTools`; requires `ddgs` on `PATH`, override with `DDGS_PATH`; `pip install ddgs`)
- `discover_tests`, `run_test`, `run_related_tests`, `get_test_results`, `get_test_failures`, `get_active_stack_trace` (testing; terminal permission + approval; real exit codes)
- `delegate_task` (specialist subagent; host-owned permissions, approvals, cancellation, budgets; read-only roles can't edit)
- `list_skills`, `load_skill` (skills; trusted workspace/global `SKILL.md`; progressive loading; scripts never auto-executed)
- `mcp_<server>_<tool>` (MCP; trusted stdio/HTTP servers from `orbit.mcpServers`; AGENT mode; explicit approval; output untrusted)
- codebase intelligence: `get_project_map`, `search_symbols`, `find_definition`, `find_references`, `get_dependencies`, `analyze_impact`, `get_related_tests`
- `search_codebase` (read-only hybrid retrieval over the local RAG index; Ask/Plan/Agent; untrusted excerpts with path/line provenance)
- `ask_question`, `remember`, `load_skill`, `update_plan` (Plan), `update_todos` (Agent)

All tools are registered in a mandatory `ToolPermissionRegistry`; host-enforced mode/trust/terminal/network gates apply in addition to approvals.

Read-only Git commands and version checks can be auto-approved in Trusted mode. Destructive commands, credential access, history-changing Git operations, installs, and network commands **always** require approval.

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `orbit.approvalMode` | `ask` | `ask`, `review` (auto-edit files), or `trusted` (auto-run allowlisted commands). |
| `orbit.maxAgentSteps` | `30` | Maximum model/tool steps per request. |
| `orbit.enableTerminal` | `true` | Allow the agent to propose terminal commands. |
| `orbit.enableNetworkTools` | `false` | Enable network-capable tools. Provider requests are unaffected. |
| `orbit.contextSafetyMargin` | `0.15` | Fraction of the context window reserved as a safety margin. |
| `orbit.maxToolCalls` | `60` | Maximum tool calls per run. |
| `orbit.maxRetries` | `2` | Maximum retries for transient failures. |
| `orbit.maxRecoveryAttempts` | `3` | Maximum bounded recovery attempts per run. |
| `orbit.maxSubagents` | `4` | Maximum specialist subagents per run. |
| `orbit.maxExecutionMinutes` | `15` | Maximum wall-clock duration per run. |
| `orbit.maxCommandSeconds` | `120` | Maximum duration of a terminal/test command. |
| `orbit.sandbox.mode` | `auto` | `auto` / `required` / `off`. Windows AppContainer for agent commands; `required` fails closed. See `docs/SANDBOX.md`. |
| `orbit.sandbox.network` | `deny` | `deny` or `allow` network inside the sandbox. Independent of `orbit.enableNetworkTools`. |
| `orbit.sandbox.memoryMb` | `4096` | Per-command memory limit. |
| `orbit.sandbox.processLimit` | `64` | Maximum active processes per sandboxed command tree. |
| `orbit.sandbox.extraReadRoots` / `orbit.sandbox.extraWriteRoots` | `[]` | Narrow extra local roots inside the sandbox. |
| `orbit.rag.enabled` | `true` | Local codebase indexing and `search_codebase` for trusted workspaces. |
| `orbit.rag.autoIndex` / `orbit.rag.autoInject` | `true` | Incremental indexing/watching, and token-budgeted automatic context injection. |
| `orbit.rag.embeddingBackend` | `none` | `none` (offline BM25), `openai-compatible`, or `ollama`. Dense embeddings are opt-in. |
| `orbit.rag.tokenBudget` / `orbit.rag.topK` | `4000` / `8` | Retrieved-context token budget and excerpt count. |
| `orbit.rag.respectGitignore` / `orbit.rag.extraExcludes` | `true` / `[]` | Ignore handling; dependency, build, and sensitive files are always excluded. See `docs/RAG.md`. |
| `orbit.maxModelRequests` | `34` | Maximum model requests per run. |
| Context window | model-defined | Token safety comes from `contextSafetyMargin` and runtime context trimming, not a cumulative token cap. |
| `orbit.modelRouting` | disabled | Optional transparent model routing; never silently switches model. Optional `reviewerModelId`. |
| `orbit.mcpServers` | `{}` | MCP servers (stdio `{command,args,env,trusted}` or HTTP `{url,headers,trusted}`); off unless `trusted=true`. |

## Commands

Open the Command Palette and search for **Orbit Agent**:

- `Orbit Agent: Open Agent`
- `Orbit Agent: Open Agent in Editor Tab`
- `Orbit Agent: New Conversation`
- `Orbit Agent: Configure Providers & Models`
- `Orbit Agent: Select Model`
- `Orbit Agent: Stop Agent` (while running)
- `Orbit Agent: Clear Conversation Data`
- `Orbit Agent: Clean Sandbox Grants`
- `Orbit Agent: Rebuild Codebase Retrieval Index`
- `Orbit Agent: Clear Codebase Retrieval Index`
- `Orbit Agent: Import / Export Provider Configuration`

## Security

- API keys and custom header values are written only to VS Code `SecretStorage`. They are never sent to the webview, stored in conversation history, written to logs, or included in exports.
- The webview has a strict CSP (`connect-src 'none'`) and receives only public provider metadata (`hasApiKey` flags, no values).
- Workspace trust gates all file and terminal tools. Restricted Mode allows Ask mode with pasted/attached content only.
- Paths are resolved against workspace roots with symlink-escape detection; credential-like files (`.env`, `.ssh/*`, `*.pem`, etc.) and Git internals are blocked.
- Terminal commands are executed without a shell, with a minimized environment and risk classification. High-risk commands can never be auto-approved.
- Agent commands on Windows run in an AppContainer sandbox (`orbit.sandbox.*`, default `auto`, network deny) with job-object limits; policy/approvals remain separate. Unsandboxed fallback is reported, `required` fails closed. See `docs/SANDBOX.md`.
- Codebase retrieval is host-owned and read-only: it requires workspace trust, excludes sensitive/generated paths before reading, stores the index in extension storage, and marks retrieved excerpts as untrusted data with file/line provenance. Retrieval never authorizes actions and sends no content off-machine unless an embedding backend is explicitly enabled. See `docs/RAG.md`.
- Configuration exports contain metadata only; imports never overwrite stored secrets.

## Architecture

```
src/host (TypeScript, Node)     webview (React 19 + Vite)
├── shared/protocol.ts   ◄───── shared types & RPC contract
├── security/            └──── state reducer, Radix/shadcn UI
├── providers/                 └──── theme-aware CSS (VS Code tokens)
│   └── openaiChatCompletions/       ── BaseLlm adapter
├── adk/  (LlmAgent + Runner)
├── tools/
├── application/
└── views/
```

The extension host bundles ADK via esbuild with a CJS alias; the webview is a separate Vite bundle loaded into a webview view and an editor panel. Host and webview share types through an alias to `src/shared/protocol.ts`.

Each request uses a fresh ADK session seeded with trimmed conversation history, which keeps context bounded and persistence predictable.

## Development

```bash
npm install
npm run typecheck   # host + webview TypeScript
npm test            # Vitest: policy, redaction, budgeting, SSE, reducer
npm run build       # Vite webview + esbuild extension
npm run package     # build + vsce package (VSIX)
```

The Activity Bar icon is a handcrafted monochrome SVG (`media/orbit-activity.svg`). The marketplace icon (`media/icon.png`) is generated with `python tools/make_icon.py` (requires Pillow and NumPy).

## Requirements

- VS Code 1.95 or newer
- A provider account and API key (or a local OpenAI-compatible server)
- Agent and Plan modes require a trusted workspace

## License

MIT. See the `LICENSE` file.
