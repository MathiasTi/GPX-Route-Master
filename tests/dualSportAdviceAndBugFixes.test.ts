import assert from 'assert';
import fs from 'fs';
import path from 'path';
import {
  analyzeDualSportTrainingAdvice,
  buildPostActivityNextStepAdvice,
  type ActivityAdviceRecord
} from '../utils/dualSportTrainingAdvice';
import type { IntensiveAnalysisResult } from '../utils/intensiveAnalysis';
import type { TrackSportsMetrics } from '../utils/sportsMetricsEngine';
import type { RunningMetricsResult } from '../utils/runningMetricsEngine';

function daysAgoIso(base: Date, daysAgo: number): string {
  const d = new Date(base.getTime() - daysAgo * 86400000);
  return d.toISOString().slice(0, 10);
}

function createMockAnalysis(overrides: Partial<IntensiveAnalysisResult> = {}): IntensiveAnalysisResult {
  return {
    trackName: 'Test Tour',
    totalDistanceKm: 18.4,
    totalAscentMeters: 340,
    totalDescentMeters: 340,
    minElevation: 420,
    maxElevation: 760,
    maxSlopePercent: 11.2,
    avgSlopePercent: 3.1,
    estimatedMovingTimeSeconds: 5600,
    estimatedAverageSpeedKmh: 11.8,
    flatDistanceKm: 9.0,
    climbingDistanceKm: 5.2,
    steepClimbDistanceKm: 1.4,
    descentDistanceKm: 2.8,
    totalClimbAscentMeters: 280,
    climbs: [],
    splits: [],
    ...overrides
  } as IntensiveAnalysisResult;
}

function createMockSportsMetrics(overrides: {
  sessionTss?: number;
  recoveryHours?: number;
  decouplingPct?: number | null;
  durabilityPct?: number | null;
  vdot?: number | null;
  totalCarbsG?: number;
  totalFluidMl?: number;
  fluidPerHourMl?: number;
} = {}): TrackSportsMetrics {
  return {
    recovery: {
      sessionTss: overrides.sessionTss ?? 112,
      estimatedHours: overrides.recoveryHours ?? 32,
      readinessLabel: 'Moderat',
      intensityFactor: 0.84
    },
    efficiency: {
      decouplingPct: overrides.decouplingPct !== undefined ? overrides.decouplingPct : 4.2,
      efFirstHalf: 1.42,
      efSecondHalf: 1.36,
      available: overrides.decouplingPct !== null
    },
    durability: {
      retentionPct: overrides.durabilityPct !== undefined ? overrides.durabilityPct : 94,
      available: overrides.durabilityPct !== null
    },
    performance: {
      vdot: overrides.vdot ?? 49,
      wPerKg: 3.3
    },
    fueling: {
      totalCarbsG: overrides.totalCarbsG ?? 110,
      totalFluidMl: overrides.totalFluidMl ?? 1250,
      fluidPerHourMl: overrides.fluidPerHourMl ?? 720
    }
  } as unknown as TrackSportsMetrics;
}

export function runDualSportAdviceAndBugFixesTests(): boolean {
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

  console.log('\n🧪 Running Dual-Sport Training Advice & Bug-Fix Regression Tests...');

  const now = new Date('2026-12-01T10:00:00Z');
  const baseAthlete = {
    ftp: 265,
    estimatedFtp: 270,
    weightKg: 74,
    age: 34,
    maxHr: 188,
    rhrBaseline: 52,
    estimatedVdot: 50,
    recentAvgRunningPaceSecKm: 305
  };

  test('High 72h running impact fatigue recommends low-impact cycling cross-training and cites named runs', () => {
    const activities: ActivityAdviceRecord[] = [
      {
        id: 'r1',
        name: 'Isar Trail Halbmarathon',
        type: 'running',
        date: daysAgoIso(now, 1),
        distance: 21.1,
        duration: 6300,
        ascent: 360,
        tss: 138,
        avg_hr: 162,
        ifScore: 0.88,
        decouplingPct: 9.1
      },
      {
        id: 'r2',
        name: 'Tempolauf Olympiapark',
        type: 'running',
        date: daysAgoIso(now, 2),
        distance: 11.5,
        duration: 3200,
        ascent: 140,
        tss: 76,
        avg_hr: 158,
        ifScore: 0.86
      },
      {
        id: 'c1',
        name: 'Starnberger See Runde',
        type: 'cycling',
        date: daysAgoIso(now, 5),
        distance: 62,
        duration: 7200,
        ascent: 480,
        tss: 92,
        avg_hr: 138,
        normalizedPower: 205
      }
    ];

    const result = analyzeDualSportTrainingAdvice({
      now,
      activities,
      athlete: baseAthlete,
      load: { ctl: 54, atl: 64, tsb: -10, acwr: 1.18, monotony: 1.4, z3GreyZonePct: 22 }
    });

    assert.strictEqual(result.crossTrainingSynergy.recommendedSport, 'cycling', 'Should favor cycling after heavy running impact');
    assert.ok((result.running.impactLoadScore ?? 0) >= 65, `Expected high running impact score >= 65, got ${result.running.impactLoadScore}`);
    assert.ok(result.running.latestNamedActivity?.summaryText.includes('Isar Trail Halbmarathon'), 'Should cite latest named run');
    assert.ok(result.cycling.latestNamedActivity?.summaryText.includes('Starnberger See Runde'), 'Should cite latest named ride');
    assert.ok(result.warnings.some((w) => w.id === 'running-impact-high'), 'Should raise running-impact-high warning flag');
    assert.ok(result.running.primaryTargetsSummary.easyTarget.includes('/km'), 'Running targets should include /km pace');
    assert.ok(result.cycling.primaryTargetsSummary.thresholdTarget.includes('W'), 'Cycling targets should include Watt values');
    assert.ok(result.cycling.primaryTargetsSummary.hrTarget.includes('bpm'), 'HR targets should include bpm values');
  });

  test('Overload ACWR + Z3 grey-zone trap + poor sleep/RHR vitals emit actionable warning flags', () => {
    const activities: ActivityAdviceRecord[] = [
      { id: '1', name: 'Morgenrunde', type: 'cycling', date: daysAgoIso(now, 1), distance: 48, duration: 5400, ascent: 300, tss: 85, avg_hr: 150 },
      { id: '2', name: 'Feierabendlauf', type: 'running', date: daysAgoIso(now, 3), distance: 10, duration: 3000, ascent: 80, tss: 68, avg_hr: 156 },
      { id: '3', name: 'Hügelrunde', type: 'cycling', date: daysAgoIso(now, 5), distance: 55, duration: 6400, ascent: 620, tss: 102, avg_hr: 152 }
    ];

    const result = analyzeDualSportTrainingAdvice({
      now,
      activities,
      athlete: baseAthlete,
      load: { ctl: 45, atl: 70, tsb: -25, acwr: 1.55, monotony: 2.1, z3GreyZonePct: 41 },
      vitals: {
        sleepHoursLatest: 5.2,
        sleepScoreLatest: 52,
        rhrTodayDelta: 7
      } as any,
      useVitalsAdaptation: true
    });

    assert.ok(result.warnings.some((w) => w.id === 'overload-acwr' && w.severity === 'critical'), 'Should emit critical overload-acwr warning');
    assert.ok(result.warnings.some((w) => w.id === 'grey-zone-trap'), 'Should emit grey-zone-trap warning');
    assert.ok(result.warnings.some((w) => w.id === 'vitals-alert'), 'Should emit vitals-alert warning');
    assert.ok(result.weeklyDashboardSummary.topWarning !== null, 'Weekly dashboard summary should expose top warning');
  });

  test('Missing 14-day stimuli and sensor-gated efficiency trends work cleanly without fake HR telemetry', () => {
    const activitiesNoHr: ActivityAdviceRecord[] = [
      { id: 'r-short', name: 'Kurzer Lockerlauf', type: 'running', date: daysAgoIso(now, 4), distance: 6.0, duration: 2100, ascent: 20, tss: 32 },
      { id: 'c-short', name: 'Pendelfahrt', type: 'cycling', date: daysAgoIso(now, 6), distance: 18.0, duration: 2400, ascent: 60, tss: 28 }
    ];

    const result = analyzeDualSportTrainingAdvice({
      now,
      activities: activitiesNoHr,
      athlete: baseAthlete,
      load: { ctl: 40, atl: 36, tsb: 4, acwr: 0.9, monotony: 1.1, z3GreyZonePct: 12 }
    });

    assert.strictEqual(result.running.efficiencyTrend.available, false, 'Running efficiency trend must stay unavailable when no HR data exists');
    assert.strictEqual(result.cycling.efficiencyTrend.available, false, 'Cycling efficiency trend must stay unavailable when no HR data exists');
    assert.ok(result.running.missingStimuli.some((m) => m.id === 'long_session'), 'Should detect missing long run in 14d');
    assert.ok(result.cycling.missingStimuli.some((m) => m.id === 'long_session'), 'Should detect missing long ride in 14d');
    assert.ok(result.running.recommendedWeeklyKmRange[0] < result.running.recommendedWeeklyKmRange[1], 'Weekly km range should be valid [min, max]');
  });

  test('Post-activity next-step advice recommends cycling cross-training after high-impact run and threshold after easy ride', () => {
    const heavyRunNext = buildPostActivityNextStepAdvice({
      activityType: 'running',
      analysis: createMockAnalysis({ totalDistanceKm: 19.5, totalAscentMeters: 320 }),
      sportsMetrics: createMockSportsMetrics({ sessionTss: 108, recoveryHours: 30, decouplingPct: 5.5 }),
      runningMetrics: { rTss: 112 } as RunningMetricsResult,
      ftp: 265,
      maxHr: 188,
      rhrBaseline: 52
    });

    assert.strictEqual(heavyRunNext.recommendedTomorrowSport, 'cycling', 'Heavy run should suggest low-impact cycling tomorrow');
    assert.strictEqual(heavyRunNext.crossTrainingSwapSuggested, true, 'Cross-training swap flag should be true');
    assert.ok(heavyRunNext.tomorrowTargets.includes('W'), 'Cycling swap tomorrow should show Watt target');

    const easyRideNext = buildPostActivityNextStepAdvice({
      activityType: 'cycling',
      analysis: createMockAnalysis({ totalDistanceKm: 32, totalAscentMeters: 180 }),
      sportsMetrics: createMockSportsMetrics({ sessionTss: 42, recoveryHours: 14, decouplingPct: 2.1, durabilityPct: 97 }),
      runningMetrics: null,
      ftp: 265,
      maxHr: 188,
      rhrBaseline: 52
    });

    assert.strictEqual(easyRideNext.recommendedTomorrowSport, 'cycling');
    assert.strictEqual(easyRideNext.recoveryTone, 'emerald');
    assert.ok(easyRideNext.tomorrowSessionTitle.includes('Sweetspot') || easyRideNext.tomorrowSessionTitle.includes('Schwellen'));
    assert.ok(easyRideNext.deepLinks.length >= 2, 'Should expose working tab deep-links');
  });

  test('Structural bug-fix & UI safeguards are intact across CSS, HTML, Report Studio, Analysis Modal, Fitness & Dashboard', () => {
    const root = process.cwd();
    const indexCss = fs.readFileSync(path.join(root, 'index.css'), 'utf-8');
    const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf-8');
    const printReport = fs.readFileSync(path.join(root, 'components/analysis/PrintReportTab.tsx'), 'utf-8');
    const analysisModal = fs.readFileSync(path.join(root, 'components/IntensiveTrackAnalysisModal.tsx'), 'utf-8');
    const fitnessView = fs.readFileSync(path.join(root, 'components/FitnessPerformanceAnalysis.tsx'), 'utf-8');
    const activitiesDash = fs.readFileSync(path.join(root, 'components/ActivitiesDashboardView.tsx'), 'utf-8');
    const serverTs = fs.readFileSync(path.join(root, 'server.ts'), 'utf-8');

    // Bug #1: Multi-page PDF print clipping reset
    assert.ok(indexCss.includes('.print-modal-backdrop'), 'index.css must reset .print-modal-backdrop in @media print');
    assert.ok(indexCss.includes('#app-workspace-root'), 'index.css must unclip #app-workspace-root in @media print');
    assert.ok(analysisModal.includes('print-modal-backdrop'), 'IntensiveTrackAnalysisModal backdrop must include print-modal-backdrop class');

    // Security: Bootstrap fatal fallback HTML escaping
    assert.ok(indexHtml.includes('escapeFallbackHtml'), 'index.html fatal fallback must escape dynamic error strings');

    // Bug #2: Report Studio draft hydration race guard
    assert.ok(printReport.includes('hydratedTrackIdRef'), 'PrintReportTab must guard localStorage auto-save with hydratedTrackIdRef');

    // Bug #3: Climb history AbortController + server tuple/ID normalization
    assert.ok(analysisModal.includes('scanAbortControllersRef'), 'IntensiveTrackAnalysisModal must abort stale climb scans via AbortController');
    assert.ok(analysisModal.includes('post-activity-next-step-card'), 'IntensiveTrackAnalysisModal must render Post-Activity Next-Step Coach card');
    assert.ok(serverTs.includes('normalizeTupleOrderForBounds'), 'server.ts climb matcher must guard swapped compact coordinate tuples');

    // Bug #4 & #5: Fitness light-mode contrast + lazy activity points fetch + dedicated TrainingStudioWorkspace
    const trainingStudio = fs.readFileSync(path.join(root, 'components/TrainingStudioWorkspace.tsx'), 'utf-8');
    assert.ok(!fitnessView.includes('bg-slate-550'), 'FitnessPerformanceAnalysis must no longer use low-contrast bg-slate-550 header');
    assert.ok(fitnessView.includes('/api/activity-track-full?id='), 'FitnessPerformanceAnalysis inspector must lazily fetch /api/activity-track-full');
    assert.ok(trainingStudio.includes('dualSportLoad72h'), 'TrainingStudioWorkspace must surface dual-sport running/cycling load telemetry');

    // Activities Dashboard weekly coach banner
    assert.ok(activitiesDash.includes('activities-weekly-coach-banner'), 'ActivitiesDashboardView must render weekly running & cycling coaching banner');
  });

  test('Zero-history advice returns zero loads (not synthetic 20/20) and valid Karvonen HR bounds', () => {
    const emptyAdvice = analyzeDualSportTrainingAdvice({
      activities: [],
      athlete: {
        ftp: 260,
        weightKg: 74,
        age: 35,
        maxHr: 190,
        rhrBaseline: 50
      }
    });
    assert.strictEqual(emptyAdvice.running.last7dTss, 0);
    assert.strictEqual(emptyAdvice.cycling.last7dTss, 0);

    // Check Karvonen HR bounds parsed cleanly from zone summary targets (e.g. "132–148 bpm")
    for (const summary of [emptyAdvice.running.primaryTargetsSummary, emptyAdvice.cycling.primaryTargetsSummary]) {
      for (const field of [summary.easyTarget, summary.thresholdTarget]) {
        const match = field.match(/(\d+)\s*[–-]\s*(\d+)\s*bpm/i);
        if (match) {
          const lo = Number(match[1]);
          const hi = Number(match[2]);
          assert.ok(lo >= 50 && hi <= 190 && lo < hi, `Expected valid HR bounds in [50, 190], got ${field}`);
        }
      }
    }
  });

  console.log(`📊 Dual-Sport Advice & Bug-Fix Tests: ${passed} passed, ${failed} failed.`);
  return failed === 0;
}
