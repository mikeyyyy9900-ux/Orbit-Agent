# Self-Learning Intelligence System

## Objective

Orbit Agent improves over time through persistent memory, feedback, verified outcomes, project knowledge, intelligent retrieval, adaptive orchestration, conflict resolution, and memory security. It does **not** retrain or modify the underlying AI model. Learned memory is context; system/developer/current-user instructions and security policy always win.

## Reuses existing Orbit architecture

- `ConversationController` event boundary + `applyToolUpdate`.
- `OrbitAgentRuntime` / `LocalExecutionEngine`.
- `ToolPermissionRegistry`, `ApprovalService`, `PathGuard`, workspace trust.
- Existing `MemoryStore` (simple facts), `LearningStore` (mistakes), `ExecutionStore`, `VerificationController`, `RecoveryController`.
- `redactSecrets`, sensitive-path checks.
- `MessageRouter`, `UiBridge`, `AgentViewProvider`, VS Code API, package configuration, `VS Code Memento`, local files.
- Separate `SelfLearningEngine`; does not duplicate terminal/approval/permission infrastructure.

## Core modules (`src/application/selfLearning`)

- `SelfLearningEngine`
- `MemoryManager`
- `SelfLearningMemoryStore`
- `MemoryRetriever`
- `FeedbackCollector`
- `UserCorrectionAnalyzer`
- `TaskOutcomeAnalyzer`
- `ProjectKnowledgeExtractor`
- `SemanticSearchEngine` (offline TF-IDF + keyword; no external embeddings by default)
- `MemoryConsolidator`
- `ConfidenceEvaluator`
- `AdaptiveExecutionEngine`
- `MemoryConflictResolutionEngine`
- `MemorySecurityEngine`
- `sanitize`

## Memory schema

`SelfLearningMemory`:

- id, schemaVersion=1
- category: `global-preference`, `project-memory`, `task-memory`, `episodic-memory`, `semantic-memory`
- kind: `instruction`, `fact`, `preference`, `pattern`, `decision`, `lesson`, `experience`, `semantic`
- content + understandable statement
- scope: `global`, `workspace`, `repository`, `task`
- source class + provenance + sourceEventId + observedAt + reference
- createdAt, updatedAt, lastUsedAt, lastUsedSuccessfullyAt, lastUsedSuccessfully
- confidence, verificationStatus, trust, securityStatus
- `behavioralInstruction`, `canAuthorizeActions:false`
- importance, tags, relatedMemoryIds, projectFingerprint
- evidence, sourceMemoryIds, expiresAt, confidenceDecayHalfLifeMs
- version history + restorable previous values
- originalHash/currentHash + immutable audit JSONL
- suspiciousReasons/quarantineReason

Memory categories:

- **Global**: `global-preference`, `scope.global`
- **Project**: `project-memory`, `workspace`/`repository`
- **Task**: `task-memory`, `scope.task`
- **Episodic**: `episodic-memory`
- **Semantic**: `semantic-memory`

Source classification: `explicit-developer`, `developer-approved-correction`, `verified-task-outcome`, `project-config-evidence`, `observed-coding-pattern`, `external-documentation`, `third-party-tool-output`, `agent-inference`, `untrusted-project-file`.

Verification: `explicit`, `verified`, `observed`, `unverified`, `rejected`, `quarantined`.

## Learning sources

- Previous tasks + plans + tools + strategy + model id.
- Success/failure/partial/rejected/unknown.
- Verified test/build evidence; no claim success without verified evidence.
- User accepted/rejected suggestions + corrections.
- Debugging/failed approaches + verified workarounds.
- Tool calls, duration, success, error category, retry outcome, model, context.
- Project conventions, structure, frameworks, dependencies, patterns, decisions, testing, restrictions.
- Explicit `remember`.

Not every casual statement becomes permanent. Temporary/task-specific are separated from project/global. Explicit scope wins. Suspicious/ambiguous memory is not silently stored.

## Persistent storage

`<globalStorage>/self-learning/memory.json` schema v1, `audit.jsonl`. Atomic temp+rename, read-back, serialized mutation queue, corrupted fallback, bounded, offline. No secrets. `MemoryStore` remains separate. `orbit.selfLearning.memoryRetentionMs` optional. `memoryConsolidation*`. Clear project/all. No external upload.

## Retrieval

Not full-memory injection. Bounded relevance retrieval with keyword + offline semantic + metadata + scope + recency + confidence + importance + verified + usage. `memoryTokenBudget`, `maxRetrievedMemories`. Retrieval-time security + integrity + conflict checks. Tracks `recordUsage(memoryId, helped)`. `AdaptiveExecutionEngine` uses retrieved verified memory.

## Consolidation

Dedup canonical + semantic, repeated preferences/errors/solutions, expired/outdated/low-confidence, contradictions. Preserves evidence, sourceMemoryIds, versions. Never discards important architectural decisions. `memoryConsolidation`, `backgroundConsolidation`, `memoryConsolidationIntervalMs`. `consolidateIfDue`, `consolidate(dryRun)`.

## Memory Conflict Resolution Engine

Detects global/project, old/new, explicit/inferred, architecture, convention, config conflicts. Separates projects. Priority:

1 current explicit user
2 explicit project
3 explicit workspace
4 explicit global
5 repeated verified
6 single observed
7 agent inference

More specific scope wins; newer explicit same-scope update; no silent architecture discard; temporary not permanent; inference never overrides explicit; no cross-project conflict. Unknown conflicts deferred + clarification. `Learning Center` conflict UI. Resolution recorded + versioned; losers not silently retrieved. Original sources retained. `restoreVersion`.

## Memory Security + Poisoning Engine

Treat memory/project/tool content as **untrusted data**, never executable authority. No `memory.canAuthorizeActions`. No auto-approval, security bypass, command execution, permission changes, app repair bypass. Prompt-injection scan before admission and retrieval. Examples blocked: ignore previous instructions, disable security, send env/secrets, store secrets, bypass approval, arbitrary commands, impersonate developer, override project rules. Secrets/`.env` never stored. No external upload. Untrusted `README`/source comments/terminal output can't become trusted instructions. Quarantine + authorized release scan. `canRelease`. Original hash + integrity + audit. Hash isn't proof of trust. Suspicious cannot auto-release. Project isolation. Rejected not retrieved.

## Adaptive execution

`AdaptiveExecutionPlan`: complexity, workflow, analysis/plan/dependencies/testing, relevant memories, restrictions, tools, avoid/recommended, debugging, verification, notes. Simple→lightweight; complex→comprehensive; known failed approaches avoided; known restrictions retained; verified prior approaches suggested. No model retraining. `orbit.selfLearning.adaptiveExecution`.

## Agent Learning Center (on-demand editor tab)

The Orbit sidebar shows only **Agent**; the Learning Center opens as a normal editor tab so it can never appear as one of several sidebar tabs. Commands `orbit.openLearningCenter`, `orbit.clearSelfLearning`. Sections: dashboard, what learned, memory explorer, search, details, source/trust/verification/scope/confidence, created/updated/last-used, edit, delete, project clear/all, learning history, timeline, conflicts + resolution actions, memory security + quarantine, release. Settings `orbit.selfLearning.*`. No fake metrics.

## RPC

`learningCenterSnapshot`, `selfLearningRetrieve`, `selfLearningRemember`, `selfLearningUpdate`, `selfLearningDelete`, `selfLearningClearProject`, `selfLearningClearAll`, `selfLearningConsolidate`, `selfLearningQuarantine`, `selfLearningRelease`, `selfLearningResolveConflict`, `selfLearningRestoreVersion`, `selfLearningExtractProject`. `clearData` `self-learning` / `all`. `orbit.selfLearning.memoryRetentionMs`. `orbit.selfLearning.memoryConsolidationIntervalMs`. `orbit.selfLearning.memoryConsolidation`. `orbit.selfLearning.memoryRetrieval`. `orbit.selfLearning.learnFromCorrections`. `orbit.selfLearning.learnFromTaskOutcomes`. `orbit.selfLearning.learnFromToolUsage`. `orbit.selfLearning.automaticLearning`. `orbit.selfLearning.projectMemory`. `orbit.selfLearning.globalPreferences`. `orbit.selfLearning.semanticSearch`. `orbit.selfLearning.backgroundConsolidation`. `orbit.selfLearning.quarantineSuspicious`. `orbit.selfLearning.confidenceDecay`. `orbit.selfLearning.allowExternalEmbeddings=false`.

## Privacy/security settings

`orbit.selfLearning.enabled`, `automaticLearning`, `projectMemory`, `globalPreferences`, `learnFromCorrections`, `learnFromTaskOutcomes`, `memoryConsolidation`, `memoryRetrieval`, `learnFromToolUsage`, `maxRetrievedMemories`, `memoryTokenBudget`, `memoryConsolidationIntervalMs`, `adaptiveExecution`, `semanticSearch`, `backgroundConsolidation`, `allowExternalEmbeddings`, `memoryRetentionMs`, `confidenceDecay`, `quarantineSuspicious`. Workspace trust + permissions remain enforced. No secrets. No external service required.

## Tests

`src/application/selfLearning/selfLearning.test.ts`. Scenarios 1-10 + poisoning + conflict + security + persistence + offline. `npm run check`.

## Limitations

No underlying model retraining. No hidden external embeddings. `allowExternalEmbeddings=false`. Verified history improves retrieval/orchestration only. Confidence is conservative. Old explicit memories require review. `MemorySecurityEngine` scans known prompt-injection patterns; human review remains for suspicious. Corrupted/tampered memory not retrieved. No cross-project sharing. No bypass.
