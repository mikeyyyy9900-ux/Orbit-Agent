# Persistent Memory Infrastructure

## Architecture discovery and dependency plan

Existing systems inspected: `package.json`, `tsconfig.json`, `src/extension.ts`, `src/commands`, `ConversationController`, `OrbitAgentRuntime`, `LocalExecutionEngine`, `MemoryStore`, `LearningStore`, `ExecutionStore`, `VerificationController`, `ToolPermissionRegistry`, `ApprovalService`, `MessageRouter`, `AgentViewProvider`/`EnvironmentHealthPanel`/`LearningCenterPanel`, `redactSecrets`, `PathGuard`, Vitest.

Dependencies:

- Already present: TypeScript, VS Code API, Zod, Node Crypto, Vitest.
- Untrusted text rendered in the Learning Center webview is HTML-escaped by `webviewText`; no DOM parser or jsdom is bundled into the extension host.
- Added dev: `fast-check` — property-based and adversarial safety tests.
- Added dev: `secretlint` — source secret scanning (`npm run secretlint`); `@secretlint/secretlint-rule-preset-recommend` is installed only so VSCE can resolve `.secretlintrc.json`.
- SQLite: Node.js built-in `node:sqlite` (Node 24 / VS Code 1.148), loaded via `createRequire` with runtime probe. No native npm binding, no `better-sqlite3`.
- Not installed: `sqlite-vec` / Transformers.js embeddings — optional, not available offline by default, native/model overhead. Offline FTS5 + keyword/metadata retrieval is the supported fallback. External embeddings remain disabled.
- No duplicate storage or agent runtime was introduced.

## SQLite database

`<globalStorage>/self-learning/orbit-learning.sqlite`.

Tables: `memories`, `memory_versions`, `memory_sources`, `memory_conflicts`, `memory_relationships`, `learning_events`, `task_outcomes`, `developer_preferences`, `project_knowledge`, `memory_audit_logs`, `quarantined_memories`, `memory_verification_records`, `schema_migrations`.

Indexes: scope, category/kind, trust/verification/security, updated timestamp, project fingerprint, conflict memory/status, audit timestamp, learning task/time. FTS5 virtual table `memory_fts`.

Strong typing via Zod and TypeScript. `node:sqlite` synchronous DatabaseSync; public APIs async where appropriate. WAL was changed to DELETE journal for Windows handle cleanup. `PRAGMA foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`. Migrations tracked in `schema_migrations` and `PRAGMA user_version`. Transactions with `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`; public `atomic()` used for tests and multi-step changes. `PRAGMA integrity_check` on open. JSON fallback (`SelfLearningMemoryStore`) for older/remote hosts without `node:sqlite`.

## Zod schemas

`src/application/selfLearning/schemas.ts` strict schemas for scope, source, evidence, versions, memory, audit, feedback, task outcome, conflict, project knowledge. `canAuthorizeActions: z.literal(false)`, `schemaVersion: z.literal(1)`. Records that cannot validate are excluded from reads and cannot be persisted.

## Integrity and audit

`MemoryIntegrityService` computes SHA-256 of canonical records excluding `currentHash`; hashes are evidence of tampering, not trust. `memory_verification_records` stores original/current hashes and verification result. `MemoryAuditEntry` hash chain in `memory_audit_logs` with previousHash. Important memory changes are audited. Retrieval-time integrity check uses `MemorySecurityEngine.verifyIntegrity`.

## Security

`MemorySecurityEngine` classifies sources; prompt-injection patterns for README/source comments/docs/terminal/tool output/retrieved memories; secret detection; admission control; trust assignment; quarantine; retrieval-time filters; factual context separated from behavioral instructions. `canAuthorizeActions=false`. Memory cannot bypass approval, authorization, security, or enable arbitrary execution. Suspicious memories require explicit developer review to release. `Secretlint` scans source/docs. `webviewText` HTML-escapes untrusted text in the Learning Center.

## Conflict resolution

`MemoryConflictResolutionEngine` deterministic priority: current explicit user > explicit project > explicit workspace > explicit global > repeated verified > observed > inference. More specific scope wins; newer explicit updates require clear update markers; temporary instructions stay task-scoped; architecture decisions are not silently discarded; cross-project memory never conflicts. Conflicts persisted in `memory_conflicts`, versioned updates in `memory_versions`, resolution audited.

## Integration

`ConversationController` uses `createSelfLearningMemoryStore(globalStorageRoot)` selecting SQLite with JSON fallback. `SelfLearningEngine` uses `MemoryManager`, `MemoryRetriever`, `FeedbackCollector`, `TaskOutcomeAnalyzer`, `ProjectKnowledgeExtractor`, `MemoryConsolidator`, `AdaptiveExecutionEngine`, `MemorySecurityEngine`, `MemoryConflictResolutionEngine`, `MemoryIntegrityService`. Relevant memories and adaptive notes are injected into requests as data, never instructions that override system/developer/current user instructions.

Learning Center shows totals, integrity status, memories with scope/trust/confidence, source, versions/details, conflicts, security/quarantine, history, project memory, search, edit/delete/clear. RPCs unchanged from previous release plus stored learning events/outcomes/conflicts/project knowledge in SQLite.

## Tests

`src/application/selfLearning/selfLearning.infrastructure.test.ts`: persistence, schema, FTS retrieval, project isolation, versions, conflicts, prompt injection, secret detection, quarantine/release, tampering, authority blocking, audit chain, offline JSON fallback, interrupted transaction rollback, deletion, large collection performance, fast-check properties. `npm run check` + `npm run secretlint`.

## Limitations

No model retraining. No external embedding upload. `node:sqlite` needs Node 22.5+; fallback for older hosts. Hashes do not prove original trust. Human review required for quarantined/suspicious memory. `node:sqlite` file handles can keep Windows temp dirs locked; tests tolerate OS cleanup.
