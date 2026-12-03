# Command sandbox

Orbit Agent separates **policy** from **containment**. The host remains authoritative for modes (ASK / PLAN / AGENT), approvals, `ToolExecutionGateway`, `commandPolicy`, `pathGuard`, workspace trust, budgets, cancellation, output caps, retry policy, and tool permissions. A sandbox never grants a tool permission and never bypasses an approval. Sandbox admission is applied after policy/approval, immediately before a child process is created.

## What is sandboxed

Agent-issued command execution runs through `SandboxManager`, which is injected as `ToolRuntime.runCommand`:

- `run_terminal_command`
- `run_test` / `run_related_tests`
- `git_status` / `git_diff` (fixed read-only Git invocations)
- trusted **skill hook** shell commands (`SkillHookRunner`) — still require skill trust and command approval; shell is disabled by default via `orbit.disableSkillShellExecution`
- **stdio MCP server** processes are spawned through the same boundary for trusted servers; HTTP MCP servers cannot be contained by a local OS sandbox and remain host-gated

The sandbox does **not** replace VS Code's own file edits, language services, provider/model HTTP requests, web-search tools, or host self-healing diagnostics (`runSafeCommand`) which are separately allowlisted and approval-gated.

## Backends

| Platform | Backend | Status in this build |
| --- | --- | --- |
| Windows | `windows-appcontainer` | Implemented. Bundled `orbit-sandbox.exe`. AppContainer + `internetClient` capability + job object + per-session `subst` drive. |
| macOS | `macos-seatbelt` | Not enabled. `auto` falls back to unsandboxed; `required` refuses. |
| Linux | `linux-bwrap` | Not enabled. `auto` falls back to unsandboxed; `required` refuses. |
| other | — | No backend; `auto` falls back unsandboxed; `required` refuses. |

Only the Windows backend is claimed as verified in this environment. No Docker/Podman/WSL requirement is added. The unsandboxed `runProcess` path is still used when `orbit.sandbox.mode=off`, when no backend exists in `auto` mode, and for callers that do not inject `runCommand`; in those cases output is never reported as `sandboxed`.

## Modes

`orbit.sandbox.mode`:

- **auto** (default): use a real OS sandbox when available; otherwise run unsandboxed and surface a warning. Failure to *initialize* a backend in `auto` falls back; a command that starts inside the sandbox and fails is a normal command failure, not a silent unsandboxed retry.
- **required**: fail closed with `sandbox-unavailable`. No unsandboxed execution. Cancellation, permission denial, and budget denial are never retried.
- **off**: no OS isolation. Commands still go through host policy/approvals and sanitized `minimalEnv`, but run with the user's normal filesystem/network permissions.

## Network

`orbit.sandbox.network`:

- **deny** (default): sandboxed commands have no network capability.
- **allow**: add the AppContainer `internetClient` capability (`S-1-15-3-1`) for this installation. This is independent of `orbit.enableNetworkTools`, MCP `trusted`, command policy, and user approval. Provider/model traffic is not affected. The sandbox cannot provide per-domain egress rules on Windows AppContainer.

## Windows AppContainer details

- Per-installation profile `OrbitAgent.Sandbox.<id>` stored in `context.globalState`; helper `resources/sandbox/orbit-sandbox.exe`; source `resources/sandbox/OrbitSandbox.cs`; built by `tools/build-sandbox-win.cjs` using `csc.exe` on Windows builds, or used prebuilt.
- No Administrator elevation is required. No new user, no service, no VM, no Docker.
- The child runs with an AppContainer token. The user profile, SSH keys, cloud credentials, VS Code secrets, and other ungranted roots are inaccessible.
- Writable: the workspace(s), explicit `orbit.sandbox.extraWriteRoots`, and a private runtime directory under `context.globalStorageUri/sandbox/runtime` (home, temp, npm cache, copied npm, git config, shims).
- Read-only extras: `orbit.sandbox.extraReadRoots`. Keep roots narrow. UNC workspaces are not supported. Tools under user profile may require an explicit read root; **elevated** grants on `Program Files` are never requested.
- npm is copied into the private runtime from the Node installation and invoked as `node npm-cli.js`, avoiding AppContainer reads of `Program Files\nodejs\node_modules`.
- Workspace/extra roots are granted `icacls ... *SID:(OI)(CI)M` (or `RX` for read). The SID is not a secret. Grants are persistent; run **Orbit Agent: Clean Sandbox Grants** to `icacls /remove:g`. `subst` mappings are per-session and removed on dispose.
- Sanitized environment: secrets are not inherited. Only `SystemRoot`, `SystemDrive`, `ComSpec`, `PATHEXT`, locale/terminal vars, safe PATH entries, private `HOME`/`TEMP`, `GIT_CONFIG_GLOBAL`, `GIT_TERMINAL_PROMPT=0`, `npm_config_cache`, and explicit MCP server `env` are set. `ORBIT_SANDBOX=1` marks sandboxed children.
- Job object: kill-on-job-close, active-process limit (`orbit.sandbox.processLimit`), per-process and job memory limits (`orbit.sandbox.memoryMb`). Cancellation/timeout kills the whole tree; the helper closes the job on exit.
- No shell is implicitly injected. Terminal commands are `executable` + `args`, `shell:false`. `.cmd`/`.bat` are routed through `cmd.exe` only for Windows compatibility.

## Limitations

- A sandboxed command can still write anything inside granted writable roots. Keep `extraWriteRoots` narrow and rely on host `pathGuard`, approvals, change tracking, and verification for file correctness.
- Network `deny` does not restrict CPU beyond job limits and does not provide a seccomp/namespaced POSIX sandbox on non-Windows.
- Trusted MCP servers still require explicit user configuration and per-call approval; sandboxing a stdio server does not make its output trustworthy.
- `orbit.sandbox.mode=off`, missing backends in `auto`, and callers that don't inject `runCommand` are unsandboxed and are reported as such.
