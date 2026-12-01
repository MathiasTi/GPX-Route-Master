import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

export type RuntimeMode = 'docker' | 'native';

export interface ServerBuildInfo {
  version: string;
  buildNumber: number | null;
  commit: string;
  branch: string;
  buildTime: string;
  startedAt: string;
  runtimeMode: RuntimeMode;
}

export type DeployOutcome = 'deployed' | 'up-to-date' | 'skipped' | 'failed' | 'unknown';

export interface DeployStatusRecord {
  lastRunAt: string | null;
  outcome: DeployOutcome;
  reason: string;
  detectedMode: string;
  branch: string;
  localCommit: string;
  remoteCommit: string;
  buildNumber: number | null;
  version: string;
  liveVerified: boolean;
  stashedLocalChanges: boolean;
  selfUpdated: boolean;
}

export interface ResolveBuildInfoOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  startedAt?: string;
  skipGit?: boolean;
  runtimeModeOverride?: RuntimeMode;
}

const VALID_OUTCOMES = new Set<DeployOutcome>([
  'deployed',
  'up-to-date',
  'skipped',
  'failed',
  'unknown'
]);

const pickValidString = (...candidates: Array<unknown>): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed && trimmed.toLowerCase() !== 'unknown' && trimmed.toLowerCase() !== 'null') {
        return trimmed;
      }
    }
  }
  return undefined;
};

export const parseBuildNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/^#/, '');
    if (/^\d+$/.test(cleaned)) {
      const parsed = Number.parseInt(cleaned, 10);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return null;
};

export const detectRuntimeMode = (env: NodeJS.ProcessEnv = process.env): RuntimeMode => {
  const explicit = (env.APP_RUNTIME_MODE || '').trim().toLowerCase();
  if (explicit === 'docker' || explicit === 'container') {
    return 'docker';
  }
  if (explicit === 'native' || explicit === 'systemd' || explicit === 'node') {
    return 'native';
  }

  try {
    if (fs.existsSync('/.dockerenv')) {
      return 'docker';
    }
  } catch {
    // ignore filesystem check errors
  }

  try {
    if (fs.existsSync('/proc/1/cgroup')) {
      const cgroup = fs.readFileSync('/proc/1/cgroup', 'utf8');
      if (/(docker|containerd|kubepods|podman|lxc)/i.test(cgroup)) {
        return 'docker';
      }
    }
  } catch {
    // ignore cgroup read errors
  }

  return 'native';
};

const runGitSafe = (cwd: string, args: string[]): string | undefined => {
  try {
    const output = execFileSync('git', ['-c', `safe.directory=${cwd}`, ...args], {
      cwd,
      timeout: 1500,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    return output || undefined;
  } catch {
    return undefined;
  }
};

export const readPackageVersion = (cwd: string = process.cwd(), fallback = '2.11.0'): string => {
  try {
    const pkgRaw = fs.readFileSync(path.join(cwd, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw);
    if (typeof pkg?.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // fallback default
  }
  return fallback;
};

export const resolveServerBuildInfo = (options: ResolveBuildInfoOptions = {}): ServerBuildInfo => {
  const cwd = options.cwd || process.cwd();
  const env = options.env || process.env;
  const startedAt = options.startedAt || new Date().toISOString();
  const version = readPackageVersion(cwd);

  let fileBuildInfo: {
    version?: string;
    buildNumber?: number | string | null;
    commit?: string;
    branch?: string;
    buildTime?: string;
  } = {};

  try {
    const buildInfoPath = path.join(cwd, 'dist', 'build-info.json');
    if (fs.existsSync(buildInfoPath)) {
      fileBuildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8')) || {};
    }
  } catch {
    fileBuildInfo = {};
  }

  let commit = pickValidString(env.APP_GIT_COMMIT, fileBuildInfo.commit);
  if (!commit && !options.skipGit) {
    commit = runGitSafe(cwd, ['rev-parse', '--short', 'HEAD']);
  }
  commit = commit || 'unknown';

  let branch = pickValidString(env.APP_GIT_BRANCH, fileBuildInfo.branch);
  if (!branch && !options.skipGit) {
    branch = runGitSafe(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  }
  branch = branch || 'unknown';

  let buildNumber =
    parseBuildNumber(env.APP_BUILD_NUMBER) ??
    parseBuildNumber(fileBuildInfo.buildNumber);

  if (buildNumber === null && !options.skipGit) {
    const gitCount = runGitSafe(cwd, ['rev-list', '--count', 'HEAD']);
    buildNumber = parseBuildNumber(gitCount);
  }

  const buildTime = pickValidString(env.APP_BUILD_TIME, fileBuildInfo.buildTime) || startedAt;
  const runtimeMode = options.runtimeModeOverride || detectRuntimeMode(env);

  return {
    version,
    buildNumber,
    commit,
    branch,
    buildTime,
    startedAt,
    runtimeMode
  };
};

/**
 * Strips host filesystem paths, tokens, and control characters from deploy diagnostic text
 * before returning it to authenticated browser clients.
 */
export const sanitizeDiagnosticText = (value: unknown, maxLength = 260): string => {
  if (typeof value !== 'string') return '';
  let text = value
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';

  // Mask potential bearer tokens, GitHub tokens, API keys, or password assignments
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}\b/g, '[redacted-token]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted-key]')
    .replace(/((?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*)([^\s,;]+)/gi, '$1[redacted]');

  // Redact absolute host filesystem paths while keeping human-readable message context
  text = text
    .replace(/(?:^|\s)(?:\/(?:home|root|var|etc|opt|usr|srv|tmp|app|Users|private)\/[^\s,;:'")]+)/g, ' <server-path>')
    .replace(/[A-Za-z]:\\[^\s,;:'")]+/g, '<server-path>')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length > maxLength) {
    return `${text.slice(0, maxLength - 1)}…`;
  }
  return text;
};

const sanitizeShortIdentifier = (value: unknown, maxLength = 40, fallback = 'unknown'): string => {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.trim().replace(/[^A-Za-z0-9._/@#+-]/g, '');
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLength);
};

export const sanitizeDeployStatus = (raw: unknown): DeployStatusRecord | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const rawOutcome = typeof obj.outcome === 'string' ? obj.outcome.trim().toLowerCase() : 'unknown';
  const outcome: DeployOutcome = VALID_OUTCOMES.has(rawOutcome as DeployOutcome)
    ? (rawOutcome as DeployOutcome)
    : 'unknown';

  let lastRunAt: string | null = null;
  if (typeof obj.lastRunAt === 'string' && obj.lastRunAt.trim()) {
    const parsedDate = new Date(obj.lastRunAt.trim());
    if (!Number.isNaN(parsedDate.getTime())) {
      lastRunAt = parsedDate.toISOString();
    }
  }

  return {
    lastRunAt,
    outcome,
    reason: sanitizeDiagnosticText(obj.reason, 280),
    detectedMode: sanitizeShortIdentifier(obj.detectedMode, 24, 'unknown'),
    branch: sanitizeShortIdentifier(obj.branch, 48, 'main'),
    localCommit: sanitizeShortIdentifier(obj.localCommit, 16, 'unknown'),
    remoteCommit: sanitizeShortIdentifier(obj.remoteCommit, 16, 'unknown'),
    buildNumber: parseBuildNumber(obj.buildNumber),
    version: sanitizeShortIdentifier(obj.version, 24, ''),
    liveVerified: Boolean(obj.liveVerified),
    stashedLocalChanges: Boolean(obj.stashedLocalChanges),
    selfUpdated: Boolean(obj.selfUpdated)
  };
};

export const readDeployStatus = (dataDir: string): DeployStatusRecord | null => {
  try {
    const statusPath = path.join(dataDir, 'deploy-status.json');
    if (!fs.existsSync(statusPath)) {
      return null;
    }
    const stat = fs.statSync(statusPath);
    if (!stat.isFile() || stat.size > 64 * 1024) {
      return null;
    }
    const raw = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    return sanitizeDeployStatus(raw);
  } catch {
    return null;
  }
};

export const formatBuildSummary = (info: {
  version?: string | null;
  buildNumber?: number | string | null;
  commit?: string | null;
}): string => {
  const parts: string[] = [];
  if (info.version && info.version.trim()) {
    const cleanVer = info.version.trim().replace(/^v/i, '');
    parts.push(`v${cleanVer}`);
  }
  const parsedBuild = parseBuildNumber(info.buildNumber);
  if (parsedBuild !== null) {
    parts.push(`#${parsedBuild}`);
  }
  if (info.commit && info.commit.trim() && info.commit.trim().toLowerCase() !== 'unknown') {
    parts.push(info.commit.trim().slice(0, 7));
  }
  return parts.join(' · ');
};
