import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import {
  parseBuildNumber,
  detectRuntimeMode,
  resolveServerBuildInfo,
  sanitizeDiagnosticText,
  sanitizeDeployStatus,
  readDeployStatus,
  formatBuildSummary
} from '../utils/buildMetadata';

export function runAutoDeployAndBuildMetadataTests(): boolean {
  console.log('\n--- Running Auto-Deploy & Build Metadata Test Suite ---');
  let passed = 0;
  let failed = 0;

  const test = (name: string, fn: () => void) => {
    try {
      fn();
      console.log(`  ✅ ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`  ❌ ${name}: ${err?.message || err}`);
      failed++;
    }
  };

  const repoRoot = process.cwd();

  test('auto-deploy.sh passes bash -n syntax validation', () => {
    execFileSync('bash', ['-n', path.join(repoRoot, 'scripts', 'auto-deploy.sh')], {
      stdio: 'pipe'
    });
  });

  test('install-autodeploy-systemd.sh passes bash -n syntax validation', () => {
    execFileSync('bash', ['-n', path.join(repoRoot, 'scripts', 'install-autodeploy-systemd.sh')], {
      stdio: 'pipe'
    });
  });

  test('install-autodeploy-systemd.sh --user --dry-run generates hardened systemd units', () => {
    const out = execFileSync(
      'bash',
      [
        path.join(repoRoot, 'scripts', 'install-autodeploy-systemd.sh'),
        '--user',
        '--dry-run',
        '--health-url',
        'http://127.0.0.1:3000/api/health',
        '--no-cache',
        '--auto-stash'
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    assert(out.includes('After=network-online.target docker.service'), 'Expected docker.service ordering');
    assert(out.includes('Environment="AUTO_STASH=true"'), 'Expected AUTO_STASH=true env');
    assert(out.includes('Environment="DOCKER_NO_CACHE=true"'), 'Expected DOCKER_NO_CACHE=true env');
    assert(out.includes('Environment="HEALTH_URL=http://127.0.0.1:3000/api/health"'), 'Expected HEALTH_URL env');
    assert(out.includes('Environment="GIT_SYNC_STRATEGY=ff-only"'), 'Expected safe default GIT_SYNC_STRATEGY');
  });

  test('auto-deploy.sh includes self-update re-exec, auto-stash, scoped safe.directory, repo-owner privilege drop, and APP_BUILD_NUMBER', () => {
    const script = fs.readFileSync(path.join(repoRoot, 'scripts', 'auto-deploy.sh'), 'utf8');
    assert(script.includes('AUTO_DEPLOY_REEXEC=1'), 'Missing self-update re-exec guard');
    assert(script.includes('safe.directory=${REPO_DIR}'), 'Missing repo-scoped git safe.directory');
    assert(!script.includes('safe.directory=*'), 'Must not use wildcard safe.directory=*');
    assert(script.includes('APP_BUILD_NUMBER'), 'Missing APP_BUILD_NUMBER propagation');
    assert(script.includes('deploy-status.json'), 'Missing persisted deploy-status.json output');
    assert(script.includes('--diagnose'), 'Missing --diagnose CLI flag');
    assert(script.includes('--fix-permissions'), 'Missing --fix-permissions CLI flag');
    assert(script.includes('run_as_repo_owner'), 'Missing repo-owner privilege drop helper');
    assert(script.includes('repair_repo_ownership'), 'Missing automatic root-owned file repair');
    assert(script.includes('chown -h '), 'Must use chown -h so symlinks are never dereferenced');
    assert(script.includes('git_repo stash push'), 'Missing safe auto-stash handling');
  });

  test('parseBuildNumber validates positive integers and rejects invalid inputs', () => {
    assert.strictEqual(parseBuildNumber(142), 142);
    assert.strictEqual(parseBuildNumber('142'), 142);
    assert.strictEqual(parseBuildNumber('#99'), 99);
    assert.strictEqual(parseBuildNumber('0'), null);
    assert.strictEqual(parseBuildNumber(-3), null);
    assert.strictEqual(parseBuildNumber('unknown'), null);
    assert.strictEqual(parseBuildNumber('12.5'), null);
    assert.strictEqual(parseBuildNumber(undefined), null);
  });

  test('detectRuntimeMode honors explicit APP_RUNTIME_MODE overrides', () => {
    assert.strictEqual(detectRuntimeMode({ APP_RUNTIME_MODE: 'docker' }), 'docker');
    assert.strictEqual(detectRuntimeMode({ APP_RUNTIME_MODE: 'native' }), 'native');
  });

  test('resolveServerBuildInfo resolves env overrides and dist/build-info.json fallback cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpx-build-meta-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '2.11.0' }), 'utf8');
      fs.mkdirSync(path.join(tmpDir, 'dist'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, 'dist', 'build-info.json'),
        JSON.stringify({
          version: '2.11.0',
          buildNumber: 205,
          commit: 'abc1234',
          branch: 'main',
          buildTime: '2026-12-01T05:00:00Z'
        }),
        'utf8'
      );

      const fromFile = resolveServerBuildInfo({
        cwd: tmpDir,
        env: {},
        skipGit: true,
        runtimeModeOverride: 'docker'
      });
      assert.strictEqual(fromFile.version, '2.11.0');
      assert.strictEqual(fromFile.buildNumber, 205);
      assert.strictEqual(fromFile.commit, 'abc1234');
      assert.strictEqual(fromFile.branch, 'main');
      assert.strictEqual(fromFile.buildTime, '2026-12-01T05:00:00Z');
      assert.strictEqual(fromFile.runtimeMode, 'docker');

      const fromEnv = resolveServerBuildInfo({
        cwd: tmpDir,
        env: {
          APP_BUILD_NUMBER: '206',
          APP_GIT_COMMIT: 'def5678',
          APP_GIT_BRANCH: 'release',
          APP_BUILD_TIME: '2026-12-02T05:00:00Z',
          APP_RUNTIME_MODE: 'native'
        },
        skipGit: true
      });
      assert.strictEqual(fromEnv.buildNumber, 206);
      assert.strictEqual(fromEnv.commit, 'def5678');
      assert.strictEqual(fromEnv.branch, 'release');
      assert.strictEqual(fromEnv.runtimeMode, 'native');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('sanitizeDiagnosticText and sanitizeDeployStatus redact host paths and secrets', () => {
    const dirty =
      'Failed in /home/admin/gpx-app/docker-compose.yml with Bearer supersecrettoken12345 and password=mysecretpass on /var/run/docker.sock';
    const cleaned = sanitizeDiagnosticText(dirty);
    assert(!cleaned.includes('/home/admin'), 'Must redact /home path');
    assert(!cleaned.includes('/var/run/docker.sock'), 'Must redact /var path');
    assert(!cleaned.includes('supersecrettoken12345'), 'Must redact Bearer token');
    assert(!cleaned.includes('mysecretpass'), 'Must redact password value');

    const record = sanitizeDeployStatus({
      lastRunAt: '2026-12-01T05:00:00Z',
      outcome: 'failed',
      reason: dirty,
      detectedMode: 'docker',
      branch: 'main',
      localCommit: 'a1b2c3d',
      remoteCommit: 'e4f5a6b',
      buildNumber: '142',
      version: '2.11.0',
      liveVerified: false,
      stashedLocalChanges: true,
      selfUpdated: false
    });
    assert(record !== null);
    assert.strictEqual(record.outcome, 'failed');
    assert.strictEqual(record.buildNumber, 142);
    assert.strictEqual(record.stashedLocalChanges, true);
    assert(!record.reason.includes('/home/admin'));
  });

  test('readDeployStatus reads valid data/deploy-status.json and ignores malformed files', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpx-deploy-status-'));
    try {
      assert.strictEqual(readDeployStatus(tmpDir), null);
      fs.writeFileSync(path.join(tmpDir, 'deploy-status.json'), '{not-json', 'utf8');
      assert.strictEqual(readDeployStatus(tmpDir), null);

      fs.writeFileSync(
        path.join(tmpDir, 'deploy-status.json'),
        JSON.stringify({
          lastRunAt: '2026-12-01T05:01:00Z',
          outcome: 'deployed',
          reason: 'Deployed v2.11.0 build #143',
          detectedMode: 'docker',
          branch: 'main',
          localCommit: '1234567',
          remoteCommit: '1234567',
          buildNumber: 143,
          version: '2.11.0',
          liveVerified: true,
          stashedLocalChanges: false,
          selfUpdated: true
        }),
        'utf8'
      );

      const loaded = readDeployStatus(tmpDir);
      assert(loaded !== null);
      assert.strictEqual(loaded.outcome, 'deployed');
      assert.strictEqual(loaded.buildNumber, 143);
      assert.strictEqual(loaded.selfUpdated, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('formatBuildSummary formats version, build number, and commit consistently', () => {
    assert.strictEqual(
      formatBuildSummary({ version: '2.11.0', buildNumber: 142, commit: 'a1b2c3d4e5' }),
      'v2.11.0 · #142 · a1b2c3d'
    );
    assert.strictEqual(
      formatBuildSummary({ version: '2.11.0', buildNumber: null, commit: 'unknown' }),
      'v2.11.0'
    );
  });

  test('Dockerfile keeps npm install cached before build metadata ARGs and sets APP_RUNTIME_MODE=docker', () => {
    const dockerfile = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
    const npmInstallIdx = dockerfile.indexOf('RUN npm install');
    const buildArgIdx = dockerfile.indexOf('ARG APP_BUILD_NUMBER=unknown');
    const npmBuildIdx = dockerfile.indexOf('RUN npm run build');
    assert(npmInstallIdx > 0 && buildArgIdx > npmInstallIdx, 'ARG APP_BUILD_NUMBER must appear after RUN npm install');
    assert(npmBuildIdx > buildArgIdx, 'RUN npm run build must appear after ARG APP_BUILD_NUMBER');
    assert(dockerfile.includes('ENV APP_RUNTIME_MODE=docker'), 'Runner stage must set APP_RUNTIME_MODE=docker');

    const compose = fs.readFileSync(path.join(repoRoot, 'docker-compose.yml'), 'utf8');
    assert(compose.includes('APP_BUILD_NUMBER:'), 'docker-compose.yml must forward APP_BUILD_NUMBER');
  });

  test('/api/deploy-status is protected by session auth middleware in server.ts', () => {
    const serverSrc = fs.readFileSync(path.join(repoRoot, 'server.ts'), 'utf8');
    const authGateIdx = serverSrc.indexOf('verifyAuthSessionToken(authInfo.token)');
    const deployStatusIdx = serverSrc.indexOf('app.get("/api/deploy-status"');
    assert(authGateIdx > 0 && deployStatusIdx > authGateIdx, '/api/deploy-status must be defined after session auth middleware');
    assert(!serverSrc.includes('req.path === "/deploy-status"'), '/api/deploy-status must NOT bypass session authentication');
  });

  test('Sidebar footer uses /api/health live build and AboutModal surfaces /api/deploy-status diagnostics', () => {
    const sidebarSrc = fs.readFileSync(path.join(repoRoot, 'components', 'Sidebar.tsx'), 'utf8');
    assert(sidebarSrc.includes("getApiUrl('/api/health')"), 'Sidebar should fetch /api/health for live build');
    assert(sidebarSrc.includes('tabular-nums'), 'Sidebar build readout should use tabular-nums');

    const aboutSrc = fs.readFileSync(path.join(repoRoot, 'components', 'AboutModal.tsx'), 'utf8');
    assert(aboutSrc.includes("getApiUrl('/api/deploy-status')"), 'AboutModal should fetch /api/deploy-status');
    assert(aboutSrc.includes('./scripts/auto-deploy.sh --diagnose'), 'AboutModal should provide copyable --diagnose command');
  });

  console.log(`--- Auto-Deploy & Build Metadata Tests: ${passed} passed, ${failed} failed ---`);
  return failed === 0;
}
