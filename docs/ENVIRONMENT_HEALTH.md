# Environment Health — Self-Healing Development Environment

## Overview

Orbit Agent ships a **Self-Healing Development Environment** as a core capability. It is not a continuous full-computer scanner. It uses event-driven read-only diagnostics and lightweight checks, integrated with the existing agent runtime, terminal execution, permission registry, approvals, persistence, and VS Code UI.

Workflow:

**DETECTION → INVESTIGATION → ROOT CAUSE ANALYSIS → RECOMMENDATION → USER APPROVAL → REPAIR → VERIFICATION → REPORT**

## Architecture

Core module: `src/application/selfHealing`.

- `SelfHealingEngine` — lifecycle coordinator. Owns issue/proposal maps, emits events, merges evidence, applies repairs, records history. No plugin code.
- `EnvironmentScanner` — read-only snapshot: OS/arch, shell/profile, PATH, known development executables, project markers. No `.env` secret values; `.env` is not copied.
- `DiagnosticEngine` — runs applicable `DiagnosticModule`s with `Promise.allSettled`; failed module does not hide other results.
- `RootCauseAnalyzer` — conservative; says insufficient evidence when appropriate.
- `RecommendationEngine` — structured `RepairProposal`, risk, exact actions, verification, rollback, suggested commands.
- `ApprovalManager` — explicit authorization. Silence/dismissal is not approval. No LLM-generated shell is executed directly.
- `RepairExecutor` — only safe structured actions. `shell:false`, validated argv, timeouts, output caps, no admin, no security weakening.
- `VerificationEngine` — re-runs verification; `verified=true` only with evidence. Original command re-run only if read-only; otherwise manual verification. Never claims success without verification.
- `RollbackManager` — captured before-state; safe rollback for supported actions; no destructive undo.
- `DiagnosticHistoryStore` — schema v1, atomic file write + `Memento` fallback, redaction, caps, workspace scope, clear.

Diagnostic modules: `TerminalDoctor`, `PathDoctor`, `RuntimeDoctor`, `PackageDoctor`, `GitDoctor`, `PortDoctor`, `PermissionDoctor`, `NetworkDoctor`, `ProjectDoctor`, `AgentToolDoctor`.

## Existing infrastructure reused

- `ConversationController` agent events call `SelfHealingEngine.handleEvent`.
- `applyToolUpdate` records failed/rejected/cancelled tool events without throwing.
- Existing `ApprovalService` for tool approvals still applies; `learningGuard`/`LearningStore` unchanged.
- `ToolPermissionRegistry` remains authoritative; self-healing never grants authority.
- `runProcess` from `terminalTool` reused; no shell.
- `PathGuard`, workspace trust, cancellation remain enforced.
- `redactSecrets`.
- `PublicState`/RPC `MessageRouter`, `UiBridge`, `AgentViewProvider`; `EnvironmentHealthPanel`.
- `DiagnosticHistoryStore` persists in VS Code global storage, no extra service.
- `orbit.selfHealing.*` VS Code configuration.

## Lifecycle statuses

`detected`, `diagnosing`, `awaiting-approval`, `repairing`, `verified`, `failed`, `dismissed`.

Health: `healthy`, `warning`, `critical`, `diagnosing`, `awaiting-approval`, `repairing`, `verified`, `failed`.

## Issue shape

`EnvironmentIssue`: id, category, title, description, rootCause?, severity, confidence, evidence, detectedAt, status, affectedTool?, recommendedSolution?, fingerprint.

`DiagnosticEvidence`: source, description, timestamp, confidence, sanitized details.

`RepairProposal`: id, issueId, description, exact `actions`, risk, `requiresApproval`, expectedOutcome, verificationSteps, rollbackPlan?, suggestedCommands?.

Risk classes: `read-only`, `low`, `requires-approval`, `high-risk`. High-risk requires explicit confirmation; Orbit does not auto-execute.

## Repair safety

Read-only diagnostics may run automatically. System-changing repairs require explicit user approval. `Apply Fix` in VS Code or `approvedByUser:true` + matching ids.

Implemented automatic repairs are intentionally narrow:

- `set-user-path-entry`: Windows **user** PATH only; add/remove one entry; preserve all others; never touch machine PATH; captured before-value; verify; restart VS Code/terminal. Non-Windows returns unsupported.
- `restore-user-path`: restore captured user PATH after approval.
- `reopen-terminal`: create a new terminal; never kill processes.
- `refresh-diagnostics`.
- `retry-read-only`: only `readOnly` structured commands.
- `approved-command`: structured argv, no shell, validated, timeout, output cap, cwd inside workspace, no destructive commands. Not a substitute for approval.

Not implemented (manual/recommend only): install/upgrade runtimes, install dependencies, modify `.env`, modify machine PATH, kill processes, Git reset/clean/force, admin, disable security, upload diagnostics.

## UI

`Environment Health` opens on demand as a normal editor tab. The Orbit activity container shows only the **Agent** view; auxiliary tools never add sidebar tabs. Commands:

- `Orbit Agent: Open Environment Health`
- `Orbit Agent: Scan Environment Health`
- `Orbit Agent: Clear Environment Health History`

Sections: Environment Overview, Detected Issues, Repair Center, Diagnostic History, Environment Health Timeline.

Approval options: **Apply Fix**, **Show Technical Details**, **Copy Suggested Commands**, **Ignore This Issue**, **Dismiss**. Native VS Code approval exists in `ApprovalManager.requestApproval`.

## Settings

- `orbit.selfHealing.enabled` (default true)
- `orbit.selfHealing.automaticDiagnostics` (default true)
- `orbit.selfHealing.backgroundHealthChecks` (default false; 5-minute read-only scan)
- `orbit.selfHealing.notifications` `summary|detailed|off`
- `orbit.selfHealing.detailLevel` `minimal|normal|detailed`
- `orbit.selfHealing.approvalPreference` `always-for-system-changes|always|read-only-auto` (system changes always require approval)
- `orbit.selfHealing.enabledModules`

## RPC

`environmentHealthSnapshot`, `scanEnvironmentHealth`, `applyEnvironmentRepair`, `dismissEnvironmentIssue`, `clearEnvironmentHealth`.

## Windows 11

PowerShell, CMD, Git Bash, Windows Terminal profiles; structured process spawn; user vs machine PATH; `reg.exe` read; `.NET`/PowerShell user-PATH update after approval; no `shell:true`; no security protections disabled. Non-Windows returns unsupported for Windows-only repairs; core is platform-abstracted.

## Limitations

- VS Code extension host cannot bypass OS/admin/AppLocker/WDAC. Reports restriction; no bypass.
- Remote/web extension hosts may lack Node APIs; modules degrade.
- Not every error has a known fix; confidence is conservative.
- Previous verified fixes are hints, not proof; re-verify.

## Tests

`src/application/selfHealing/selfHealing.test.ts`. Scenarios 1-8 from requirements. `npm run check`.
