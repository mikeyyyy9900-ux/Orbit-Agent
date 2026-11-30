import type { ApprovalMode, RiskLevel } from '../shared/protocol';

export interface CommandClassification {
  risk: RiskLevel;
  reasons: string[];
  summary: string;
  autoApprove: boolean;
}

const RISK_ORDER: Record<RiskLevel, number> = {
  safe: 0,
  network: 1,
  install: 2,
  'git-history': 3,
  credentials: 4,
  destructive: 5,
};

const SAFE_GIT_SUBCOMMANDS = new Set(['status', 'diff', 'log', 'show', 'branch', 'remote', 'rev-parse', 'describe']);
const SAFE_EXECUTABLES = new Set(['node', 'npm', 'pnpm', 'yarn', 'python', 'python3', 'git', 'go', 'cargo', 'rustc', 'java']);

const DESTRUCTIVE_EXECUTABLES = new Set([
  'rm',
  'rmdir',
  'del',
  'erase',
  'rd',
  'format',
  'mkfs',
  'diskpart',
  'shred',
  'sdelete',
  'shutdown',
  'reboot',
  'taskkill',
  'killall',
  'pkill',
  'chmod',
  'chown',
  'icacls',
  'takeown',
  'sudo',
  'runas',
  'reg',
  'dd',
]);

const NETWORK_EXECUTABLES = new Set([
  'curl',
  'wget',
  'ssh',
  'scp',
  'sftp',
  'ftp',
  'nc',
  'netcat',
  'telnet',
  'invoke-webrequest',
  'iwr',
  'invoke-restmethod',
]);

const INSTALL_EXECUTABLES = new Set([
  'pip',
  'pip3',
  'conda',
  'mamba',
  'apt',
  'apt-get',
  'brew',
  'choco',
  'winget',
  'scoop',
  'gem',
  'composer',
  'poetry',
  'uv',
]);

const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'cmd', 'cmd.exe', 'powershell', 'pwsh', 'powershell.exe']);

export function classifyCommand(executable: string, args: string[]): CommandClassification {
  const reasons: string[] = [];
  let risk: RiskLevel = 'safe';
  const exe = executable.trim().toLowerCase().replace(/\.exe$/, '');
  const base = exe.split(/[\\/]/).pop() ?? exe;
  const joined = [executable, ...args].join(' ').toLowerCase();

  const escalate = (next: RiskLevel, reason: string) => {
    if (RISK_ORDER[next] > RISK_ORDER[risk]) risk = next;
    reasons.push(reason);
  };

  if (DESTRUCTIVE_EXECUTABLES.has(base)) {
    escalate('destructive', `\`${base}\` can delete or modify files, permissions, or the system.`);
  }
  if (base === 'git') {
    const sub = (args[0] ?? '').toLowerCase();
    const gitArgs = args.slice(1).join(' ').toLowerCase();
    if (sub === 'reset' && gitArgs.includes('--hard')) escalate('git-history', '`git reset --hard` discards uncommitted work.');
    if (sub === 'clean') escalate('git-history', '`git clean` deletes untracked files.');
    if (sub === 'push' && /(-f|--force)/.test(gitArgs)) escalate('git-history', 'Force-pushing rewrites remote history.');
    if (sub === 'push') escalate('git-history', 'Pushing changes publishes commits to a remote.');
    if (sub === 'rebase') escalate('git-history', 'Rebasing rewrites commit history.');
    if (sub === 'commit') escalate('git-history', 'Committing changes writes to Git history.');
    if (sub === 'checkout' && args.includes('--')) escalate('git-history', '`git checkout --` discards local edits.');
    if (sub === 'restore') escalate('git-history', '`git restore` can discard local edits.');
    if (sub === 'filter-branch' || sub === 'filter-repo') escalate('git-history', 'History filtering rewrites the repository.');
  }
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(base)) {
    const sub = (args[0] ?? '').toLowerCase();
    if (['install', 'i', 'add', 'ci', 'update', 'upgrade'].includes(sub)) {
      escalate('install', `\`${base} ${sub}\` downloads and installs packages.`);
    }
    if (sub === 'publish') escalate('git-history', 'Publishing a package is externally visible and hard to undo.');
  }
  if (INSTALL_EXECUTABLES.has(base)) {
    const sub = (args[0] ?? '').toLowerCase();
    if (['install', 'add', 'update', 'upgrade', 'get', 'require'].includes(sub) || base === 'gem') {
      escalate('install', `\`${base} ${sub}\` installs dependencies or software.`);
    }
    if (sub === 'upload') escalate('git-history', 'Uploading a package publishes it.');
  }
  if (NETWORK_EXECUTABLES.has(base)) {
    escalate('network', `\`${base}\` performs network access.`);
  }
  if (/\|\s*(sh|bash|zsh|iex|invoke-expression)\b/.test(joined)) {
    escalate('destructive', 'Piping a download into a shell executes untrusted code.');
  }
  if (/(\.env|\.npmrc|\.netrc|\.ssh|credentials|secrets?\.(json|ya?ml|toml)|id_rsa)/.test(joined)) {
    escalate('credentials', 'The command references credential-like files or paths.');
  }
  if (/\b(printenv|get-childitem env:|ls env:|env\b)\b/.test(joined)) {
    escalate('credentials', 'The command may print environment variables, which can contain secrets.');
  }
  if (SHELLS.has(base)) {
    escalate('network', 'A shell wrapper hides the real command; review it carefully.');
    if (/\b(rm|del|format|mkfs|dd|git reset --hard|git clean|remove-item)\b/.test(joined)) {
      escalate('destructive', 'The shell command contains a destructive operation.');
    }
    if (/(curl|wget|invoke-webrequest|iwr)\b/.test(joined)) {
      escalate('network', 'The shell command performs network access.');
    }
  }
  if (/[;&|`$()]/.test(joined) && !SHELLS.has(base)) {
    // Without a shell these are literal arguments, but they often indicate an
    // attempted compound command. Surface it for review rather than trusting it.
    reasons.push('The command contains shell metacharacters; it will run without a shell.');
  }

  const autoApprove = isAutoApproved(base, args, risk);
  if (reasons.length === 0) reasons.push('Read-only or low-impact command.');

  return {
    risk,
    reasons,
    summary: summarizeCommand(executable, args),
    autoApprove,
  };
}

function isAutoApproved(base: string, args: string[], risk: RiskLevel): boolean {
  if (risk !== 'safe') return false;
  if (!SAFE_EXECUTABLES.has(base)) return false;
  if (base === 'git') {
    const sub = (args[0] ?? '').toLowerCase();
    return SAFE_GIT_SUBCOMMANDS.has(sub) && !args.some((arg) => /^(-d|-D|--delete|-f|--force)$/.test(arg));
  }
  if (['node', 'npm', 'pnpm', 'yarn', 'python', 'python3', 'go', 'cargo', 'rustc', 'java'].includes(base)) {
    return args.some((arg) => /^(--version|-v|version)$/.test(arg));
  }
  return false;
}

export function shouldAutoRun(
  executable: string,
  args: string[],
  approvalMode: ApprovalMode,
  risk: RiskLevel,
): boolean {
  if (risk === 'destructive' || risk === 'credentials' || risk === 'git-history' || risk === 'install' || risk === 'network') {
    return false;
  }
  if (approvalMode !== 'trusted') return false;
  return isAutoApproved(executable.trim().toLowerCase().replace(/\.exe$/, '').split(/[\\/]/).pop() ?? '', args, risk);
}

export function summarizeCommand(executable: string, args: string[]): string {
  const format = (value: string) => (/\s/.test(value) ? JSON.stringify(value) : value);
  return [executable, ...args].map(format).join(' ');
}

export function riskLabel(risk: RiskLevel): string {
  switch (risk) {
    case 'destructive':
      return 'Destructive';
    case 'credentials':
      return 'Credentials';
    case 'git-history':
      return 'History-changing';
    case 'install':
      return 'Installs software';
    case 'network':
      return 'Network access';
    default:
      return 'Low risk';
  }
}
