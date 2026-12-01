#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

const cwd = process.cwd();

const pickValid = (...candidates) => {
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

const runGit = (args) => {
  try {
    const out = execFileSync('git', ['-c', `safe.directory=${cwd}`, ...args], {
      cwd,
      timeout: 2000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    return out || undefined;
  } catch {
    return undefined;
  }
};

let version = '2.11.0';
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  if (typeof pkg?.version === 'string' && pkg.version.trim()) {
    version = pkg.version.trim();
  }
} catch {
  // use default fallback
}

const rawBuildNumber = pickValid(process.env.APP_BUILD_NUMBER) || runGit(['rev-list', '--count', 'HEAD']);
const buildNumber = rawBuildNumber && /^\d+$/.test(rawBuildNumber) ? Number.parseInt(rawBuildNumber, 10) : null;
const commit = pickValid(process.env.APP_GIT_COMMIT) || runGit(['rev-parse', '--short', 'HEAD']) || 'unknown';
const branch = pickValid(process.env.APP_GIT_BRANCH) || runGit(['rev-parse', '--abbrev-ref', 'HEAD']) || 'unknown';
const buildTime = pickValid(process.env.APP_BUILD_TIME) || new Date().toISOString();

const distDir = path.join(cwd, 'dist');
fs.mkdirSync(distDir, { recursive: true });

const payload = {
  version,
  buildNumber,
  commit,
  branch,
  buildTime
};

const outPath = path.join(distDir, 'build-info.json');
fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
console.log(`[build-info] Wrote ${outPath} (v${version}${buildNumber ? ` #${buildNumber}` : ''} ${commit})`);
