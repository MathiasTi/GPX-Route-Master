import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const VALID_TAILWIND_STOPS = new Set([
  '50',
  '100',
  '200',
  '300',
  '400',
  '500',
  '600',
  '700',
  '800',
  '900',
  '950',
]);

function collectSourceFiles(dir: string, exts: RegExp, results: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git', 'tests'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, exts, results);
    } else if (exts.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

test('No invalid Tailwind v4 half-step color stops remain in source code or index.css', () => {
  const colorRe =
    /\b(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(\d{2,3})\b/g;
  const files = collectSourceFiles(ROOT, /\.(tsx|ts|css)$/);
  const offenders: string[] = [];

  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    let match: RegExpExecArray | null;
    while ((match = colorRe.exec(content)) !== null) {
      if (!VALID_TAILWIND_STOPS.has(match[1])) {
        offenders.push(`${rel}: ${match[0]}`);
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Found invalid Tailwind color stops that fail to compile or break dark/light contrast:\n${offenders.join('\n')}`
  );
});

test('Every Recharts ResponsiveContainer specifies minWidth to prevent tab-switch collapse warnings', () => {
  const files = collectSourceFiles(ROOT, /\.tsx$/);
  const missing: string[] = [];

  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    const matches = content.matchAll(/<ResponsiveContainer\b([^>]*?)>/g);
    for (const m of matches) {
      if (!/\bminWidth\s*=/.test(m[1])) {
        missing.push(`${rel}: ${m[0]}`);
      }
    }
  }

  assert.deepEqual(
    missing,
    [],
    `ResponsiveContainer missing minWidth guard:\n${missing.join('\n')}`
  );
});

test('All major modal components expose dialog ARIA semantics', () => {
  const modalFiles = [
    'components/AboutModal.tsx',
    'components/AppSettingsModal.tsx',
    'components/IntensiveTrackAnalysisModal.tsx',
    'components/KeyboardShortcutsModal.tsx',
    'components/KomootCollectionImportModal.tsx',
    'components/SportMetricsGlossaryModal.tsx',
    'components/TimeGapAnalysisModal.tsx',
    'components/TrackValidationModal.tsx',
    'components/VideoExportModal.tsx',
    'components/TrackLibrary.tsx',
  ];

  for (const rel of modalFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(src.includes('role="dialog"'), `${rel} must include role="dialog"`);
    assert.ok(src.includes('aria-modal="true"'), `${rel} must include aria-modal="true"`);
  }
});

test('Global error banner, calendar export card, and planned tours error state follow Calm Precision & accessibility rules', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'App.tsx'), 'utf8');
  assert.ok(appSrc.includes('role="alert"'), 'App.tsx global error banner should include role="alert"');
  assert.ok(
    appSrc.includes('aria-label="Fehlermeldung schließen"'),
    'App.tsx global error banner should have an accessible dismiss button'
  );

  const calendarSrc = fs.readFileSync(path.join(ROOT, 'components/GarminActivitiesCalendar.tsx'), 'utf8');
  assert.ok(
    !calendarSrc.includes('id="export-settings-card" className="bg-slate-900 text-white'),
    'GarminActivitiesCalendar export card must support Light Mode instead of hardcoding dark bg-slate-900'
  );
  assert.ok(
    !calendarSrc.includes('border-l-2 border-emerald-500'),
    'GarminActivitiesCalendar badges should use clean hairline borders instead of thick left stripes'
  );

  const plannedSrc = fs.readFileSync(path.join(ROOT, 'components/PlannedToursView.tsx'), 'utf8');
  assert.ok(
    plannedSrc.includes('const [loadError, setLoadError]'),
    'PlannedToursView should track loadError state separately from empty state'
  );
  assert.ok(
    plannedSrc.includes('role="alert"'),
    'PlannedToursView should render an accessible retryable error state'
  );
});

test('No disallowed browser popup APIs (window.alert/confirm/open) in UI components', () => {
  const files = collectSourceFiles(path.join(ROOT, 'components'), /\.tsx$/);
  files.push(path.join(ROOT, 'App.tsx'));
  const offenders: string[] = [];

  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    if (/\bwindow\.(alert|confirm|open)\s*\(/.test(content)) {
      offenders.push(rel);
    }
  }

  assert.deepEqual(offenders, [], `Disallowed window.alert/confirm/open found in: ${offenders.join(', ')}`);
});
