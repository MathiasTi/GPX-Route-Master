import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import {
  addCalendarDays,
  classifyActivityCategory,
  computeCompositeRecovery,
  computeDatasetQualityReport,
  computeUnifiedActivityLoad,
  computeUnifiedBanisterSeries,
  extractActivitySamples,
  toLocalIsoDay
} from '../utils/trainingLoadEngine';
import { computeLongitudinalFitnessMetrics } from '../utils/sportsMetricsEngine';
import { analyzeDualSportTrainingAdvice } from '../utils/dualSportTrainingAdvice';
import {
  computePolarizedDistribution,
  computeSeasonComparison
} from '../utils/seasonAndPolarizationEngine';
import { performLocalIntensiveAnalysis } from '../utils/intensiveAnalysis';
import type { GPXTrack } from '../types';

function makeFlatOrGradedTrack(
  id: string,
  pointsCount: number,
  stepMeters: number,
  gradePct: number,
  options?: { withTimestamps?: boolean; secPerStep?: number; pauseAtIndex?: number; pauseSec?: number }
): GPXTrack {
  const lat0 = 48.1351;
  const lng0 = 11.582;
  const metersPerDegLat = 111320;
  const startMs = Date.parse('2026-05-10T08:00:00Z');
  let elapsedSec = 0;

  const points = [];
  for (let i = 0; i < pointsCount; i++) {
    if (i > 0) {
      elapsedSec += options?.secPerStep ?? 10;
      if (options?.pauseAtIndex === i && options.pauseSec) {
        elapsedSec += options.pauseSec;
      }
    }
    const distM = i * stepMeters;
    const lat = lat0 + distM / metersPerDegLat;
    const ele = 500 + (distM * gradePct) / 100;
    points.push({
      lat,
      lng: lng0,
      ele,
      dist: distM / 1000,
      time: options?.withTimestamps ? new Date(startMs + elapsedSec * 1000) : undefined
    });
  }

  const totalDistKm = ((pointsCount - 1) * stepMeters) / 1000;
  const totalAscent = gradePct > 0 ? (totalDistKm * 1000 * gradePct) / 100 : 0;

  return {
    id,
    name: `Test Track ${id}`,
    color: '#2563eb',
    visible: true,
    distance: totalDistKm,
    ascent: totalAscent,
    descent: gradePct < 0 ? Math.abs((totalDistKm * 1000 * gradePct) / 100) : 0,
    maxSlope: Math.abs(gradePct),
    duration: options?.withTimestamps ? elapsedSec : undefined,
    hasTimestamps: Boolean(options?.withTimestamps),
    points
  };
}

export function runAnalyticsAccuracyAndUnificationTests(): boolean {
  console.log('\n🧪 Running Analytics Accuracy & Unification Tests...');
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

  test('Unified load prioritizes native cycling power, gates E-Bike/Run power, and flags estimates', () => {
    const cyclingPower = computeUnifiedActivityLoad({
      durationSec: 3600,
      category: 'cycling',
      normalizedPower: 250,
      avgHr: 162,
      ftp: 250,
      maxHr: 190,
      rhr: 50
    });
    assert.strictEqual(cyclingPower.source, 'power');
    assert.strictEqual(cyclingPower.isEstimated, false);
    assert.strictEqual(cyclingPower.tss, 100);
    assert.strictEqual(cyclingPower.intensityFactor, 1.0);

    // E-Bike must NOT use motor power for Coggan TSS; falls back to Karvonen HRR
    const ebike = computeUnifiedActivityLoad({
      durationSec: 3600,
      category: 'cycling',
      isEBike: true,
      normalizedPower: 320,
      avgHr: 135,
      ftp: 250,
      maxHr: 190,
      rhr: 50
    });
    assert.strictEqual(ebike.source, 'hr');
    assert.strictEqual(ebike.isEstimated, false);
    assert(ebike.tss > 20 && ebike.tss < 90, `Expected moderate HR-based E-bike TSS, got ${ebike.tss}`);

    // Activity without power or HR is explicitly marked estimated
    const estimated = computeUnifiedActivityLoad({
      durationSec: 3600,
      category: 'running',
      ftp: 250,
      maxHr: 190,
      rhr: 50
    });
    assert.strictEqual(estimated.source, 'estimated');
    assert.strictEqual(estimated.isEstimated, true);
    assert.strictEqual(estimated.tss, 62);
  });

  test('Bias-corrected EWMA ACWR stays ~1.0 on steady load and matches across CTL & Load Safety', () => {
    const startDay = '2026-03-01';
    const steadyMap = new Map<string, number>();
    for (let i = 0; i < 30; i++) {
      steadyMap.set(addCalendarDays(startDay, i), 55);
    }
    const steadySeries = computeUnifiedBanisterSeries(steadyMap, {
      startDay,
      endDay: addCalendarDays(startDay, 29)
    });
    const lastSteady = steadySeries[steadySeries.length - 1];
    assert(lastSteady.endAcwr !== null, 'Expected valid ACWR after 30 days');
    assert(
      Math.abs((lastSteady.endAcwr as number) - 1.0) <= 0.03,
      `Steady 30d load must yield ACWR ~1.00 without cold-start inflation, got ${lastSteady.endAcwr}`
    );

    const longitudinalSteady = computeLongitudinalFitnessMetrics([], steadySeries, {
      ftp: 250,
      weightKg: 72
    });
    assert.strictEqual(
      longitudinalSteady.acwr.current,
      lastSteady.endAcwr,
      'Fitness CTL and Load Safety ACWR must be strictly identical'
    );

    // Overload spike test: 28d @ 40 TSS + 7d @ 95 TSS
    const spikeMap = new Map<string, number>();
    for (let i = 0; i < 35; i++) {
      spikeMap.set(addCalendarDays(startDay, i), i < 28 ? 40 : 95);
    }
    const spikeSeries = computeUnifiedBanisterSeries(spikeMap, {
      startDay,
      endDay: addCalendarDays(startDay, 34)
    });
    const longitudinalSpike = computeLongitudinalFitnessMetrics([], spikeSeries, {
      ftp: 250,
      weightKg: 72
    });
    assert.strictEqual(longitudinalSpike.acwr.status, 'high_risk');
    assert((longitudinalSpike.acwr.current ?? 0) > 1.5, 'Expected overload spike ACWR > 1.5');
    assert.strictEqual(
      longitudinalSpike.acwr.current,
      spikeSeries[spikeSeries.length - 1].endAcwr,
      'Overload spike ACWR must agree across both models'
    );
  });

  test('Sport classification separates other sports & tuple extractor filters spikes', () => {
    const hike = classifyActivityCategory('hiking', 'Alpenwanderung');
    assert.strictEqual(hike.category, 'other');
    assert.strictEqual(hike.isCycling, false);
    assert.strictEqual(hike.isCogganPowerEligible, false);

    const strength = classifyActivityCategory('strength_training', 'Krafttraining');
    assert.strictEqual(strength.category, 'other');
    assert.strictEqual(strength.isCycling, false);

    const swim = classifyActivityCategory('lap_swimming', 'Schwimmen 2km');
    assert.strictEqual(swim.category, 'other');

    const ebike = classifyActivityCategory('e_bike_fitness', 'E-MTB Tour');
    assert.strictEqual(ebike.category, 'cycling');
    assert.strictEqual(ebike.isEBike, true);
    assert.strictEqual(ebike.isCogganPowerEligible, false);

    const road = classifyActivityCategory('road_biking', 'Rennrad Runde');
    assert.strictEqual(road.category, 'cycling');
    assert.strictEqual(road.isCogganPowerEligible, true);

    // Compact tuple format: [lng, lat, ele, hr, power, time]
    const tuplePoints = [
      [11.58, 48.13, 520, 142, 220, 0],
      [11.581, 48.131, 522, 255, 3400, 1], // HR + Power spikes
      [11.582, 48.132, 524, 148, 240, 2],
      [11.583, 48.133, 526, 20, 230, 3] // Low HR glitch
    ];
    const extracted = extractActivitySamples(tuplePoints, { allowPower: true });
    assert.strictEqual(extracted.usedTupleFormat, true);
    assert.deepStrictEqual(extracted.hrSamples, [142, 148]);
    assert.deepStrictEqual(extracted.powerSamples, [220, 240, 230]);
    assert.strictEqual(extracted.hrSpikeCount, 2);
    assert.strictEqual(extracted.powerSpikeCount, 1);
  });

  test('Dual-sport coaching evaluates full history cleanly without synthetic grey-zone warnings on sparse data', () => {
    const now = new Date('2026-05-15T10:00:00Z');
    const activities = [];
    for (let i = 0; i < 70; i++) {
      const iso = addCalendarDays('2026-05-15', -i);
      activities.push({
        id: `run-${i}`,
        name: 'Steady Run',
        type: 'running',
        date: iso,
        distance: 10,
        duration: 3000,
        avg_hr: 152
      });
    }

    const fullAdvice = analyzeDualSportTrainingAdvice({
      now,
      activities,
      athlete: { ftp: 250, maxHr: 190, rhrBaseline: 50, weightKg: 72, age: 34 },
      vitals: null
    });
    assert(fullAdvice.running.hasRecentActivities, 'Expected running recent activity detection');
    assert(fullAdvice.running.last7dSessions >= 6, `Expected >=6 sessions in last 7d, got ${fullAdvice.running.last7dSessions}`);
    assert(fullAdvice.running.last7dTss > 200, `Expected realistic Karvonen HRR 7d TSS, got ${fullAdvice.running.last7dTss}`);

    // Sparse history (<3 activities) must NOT trigger a grey-zone warning from a synthetic 18% default
    const sparseAdvice = analyzeDualSportTrainingAdvice({
      now,
      activities: activities.slice(0, 2),
      athlete: { ftp: 250, maxHr: 190, rhrBaseline: 50, weightKg: 72, age: 34 },
      vitals: null
    });
    assert(
      !sparseAdvice.warnings.some((w) => w.id.includes('grey')),
      'Sparse history (<3 sessions) must not fabricate grey-zone warnings'
    );
  });

  test('Season & Polarization tracks sensor vs estimated coverage and excludes other sports from cycling', () => {
    const acts = [
      {
        id: '1',
        name: 'Rad mit Power',
        date: '2026-04-02T09:00:00Z',
        sport: 'cycling' as const,
        distanceKm: 50,
        durationSec: 5400,
        ascentM: 500,
        tss: 80,
        avgHr: 145,
        intensityFactor: 0.78,
        powerSamples: [190, 200, 185, 195, 205, 192]
      },
      {
        id: '2',
        name: 'Lauf ohne Sensor',
        date: '2026-04-04',
        sport: 'running' as const,
        distanceKm: 8,
        durationSec: 2700,
        ascentM: 80,
        tss: 46,
        avgHr: null,
        intensityFactor: 0.78
      },
      {
        id: '3',
        name: 'Wanderung',
        date: '2026-04-06',
        sport: 'other' as const,
        distanceKm: 12,
        durationSec: 9000,
        ascentM: 650,
        tss: 95,
        avgHr: 118,
        intensityFactor: 0.55
      }
    ];

    const polar = computePolarizedDistribution(acts, {
      sportFilter: 'all',
      ftp: 250,
      maxHr: 190,
      rhr: 50
    });
    assert.strictEqual(polar.sensorSessions, 2);
    assert.strictEqual(polar.estimatedSessions, 1);
    assert.strictEqual(polar.estimatedSharePct, 33);

    const cyclingSeason = computeSeasonComparison(acts, {
      sportFilter: 'cycling',
      metric: 'distanceKm'
    });
    assert.strictEqual(cyclingSeason.ytdPrimaryValue, 50, 'Other sports must not inflate cycling season distance');
  });

  test('Intensive track physics preserves 0°C, avoids 10% cycling cliff, applies Minetti GAP, and computes exact splits', () => {
    // 1. 0°C temperature preservation vs 20°C default vs hot 28°C on a 10 km run
    const flatRun = makeFlatOrGradedTrack('flat-run', 201, 50, 0); // 10 km
    const coldAnalysis = performLocalIntensiveAnalysis(flatRun, {
      activityType: 'running',
      temperatureC: 0,
      targetPaceMinPerKm: 5.0
    });
    const hotAnalysis = performLocalIntensiveAnalysis(flatRun, {
      activityType: 'running',
      temperatureC: 28,
      targetPaceMinPerKm: 5.0
    });
    const defaultTempAnalysis = performLocalIntensiveAnalysis(flatRun, {
      activityType: 'running',
      targetPaceMinPerKm: 5.0
    });
    assert(
      coldAnalysis.totalFluidRecommendedLiters < hotAnalysis.totalFluidRecommendedLiters,
      `0°C fluid need (${coldAnalysis.totalFluidRecommendedLiters}L) must be lower than 28°C (${hotAnalysis.totalFluidRecommendedLiters}L)`
    );
    assert(
      coldAnalysis.totalFluidRecommendedLiters < defaultTempAnalysis.totalFluidRecommendedLiters &&
        coldAnalysis.sodiumRecommendedMg < defaultTempAnalysis.sodiumRecommendedMg,
      `0°C must not fall back to 20°C default (fluid ${coldAnalysis.totalFluidRecommendedLiters}L vs ${defaultTempAnalysis.totalFluidRecommendedLiters}L, sodium ${coldAnalysis.sodiumRecommendedMg} vs ${defaultTempAnalysis.sodiumRecommendedMg})`
    );

    // 2. Minetti GAP running physics: steep uphill takes significantly longer than flat of identical distance
    const uphillRun = makeFlatOrGradedTrack('uphill-run', 201, 50, 8); // 10 km @ +8%
    const uphillAnalysis = performLocalIntensiveAnalysis(uphillRun, {
      activityType: 'running',
      targetPaceMinPerKm: 5.0
    });
    assert(
      uphillAnalysis.estimatedMovingTimeSeconds > coldAnalysis.estimatedMovingTimeSeconds * 1.35,
      `Uphill +8% run (${uphillAnalysis.estimatedMovingTimeSeconds}s) should be markedly slower than flat (${coldAnalysis.estimatedMovingTimeSeconds}s)`
    );

    // 3. Continuous cycling physics across 9.8% -> 10.2% (no cliff jump!)
    const climb98 = makeFlatOrGradedTrack('climb-98', 61, 50, 9.8); // 3 km @ 9.8%
    const climb102 = makeFlatOrGradedTrack('climb-102', 61, 50, 10.2); // 3 km @ 10.2%
    const res98 = performLocalIntensiveAnalysis(climb98, { activityType: 'cycling', targetFtp: 260, userWeightKg: 74 });
    const res102 = performLocalIntensiveAnalysis(climb102, { activityType: 'cycling', targetFtp: 260, userWeightKg: 74 });
    const timeRatio = res102.estimatedMovingTimeSeconds / Math.max(1, res98.estimatedMovingTimeSeconds);
    assert(
      timeRatio >= 1.0 && timeRatio <= 1.12,
      `Expected smooth continuous cycling physics across 9.8% -> 10.2%, got ratio ${timeRatio.toFixed(3)}`
    );

    // 4. Recorded 6 km track splits (2 km intervals) exclude long pause gap and cumulative time equals exact sum
    const recordedRun = makeFlatOrGradedTrack('recorded-pause', 121, 50, 1, {
      withTimestamps: true,
      secPerStep: 15, // 5:00/km -> 1800s active time
      pauseAtIndex: 60,
      pauseSec: 600 // 10 min coffee/traffic pause
    });
    const recordedAnalysis = performLocalIntensiveAnalysis(recordedRun, { activityType: 'running' });
    assert(recordedAnalysis.splits.length >= 3, `Expected at least 3 splits on 6 km run, got ${recordedAnalysis.splits.length}`);
    const sumSplits = recordedAnalysis.splits.reduce((s, sp) => s + sp.estimatedSplitTimeSeconds, 0);
    const lastCum = recordedAnalysis.splits[recordedAnalysis.splits.length - 1].cumulativeTimeSeconds;
    assert.strictEqual(sumSplits, lastCum, 'Last split cumulativeTimeSeconds must equal exact sum of split durations');
    assert(
      sumSplits < 1950,
      `Recorded pause (600s) should be excluded from active split duration (~1800s), got ${sumSplits}s`
    );
  });

  test('Composite recovery responds to 72h stacked fatigue, negative TSB, and recovery vitals', () => {
    const startDay = '2026-04-01';
    const hardBlockMap = new Map<string, number>();
    for (let i = 0; i < 20; i++) {
      hardBlockMap.set(addCalendarDays(startDay, i), i >= 17 ? 115 : 40);
    }
    const hardSeries = computeUnifiedBanisterSeries(hardBlockMap, {
      startDay,
      endDay: addCalendarDays(startDay, 19)
    });

    const baseRecovery = computeCompositeRecovery({ dailySeries: hardSeries, vitals: null });
    const fatiguedWithVitals = computeCompositeRecovery({
      dailySeries: hardSeries,
      vitals: {
        readinessScore: 42,
        sleepHoursAvg7d: 5.8,
        sleepScoreAvg7d: 54,
        sleepHoursLatest: 5.1,
        sleepScoreLatest: 48,
        rhrLatest: 58,
        rhrBaseline: 51.5,
        rhr7dDelta: 4.5,
        rhrTodayDelta: 6.5,
        stressAvg7d: 64,
        stressLatest: 72,
        stepsAvg7d: 8500,
        bodyBattery: 25
      }
    });

    assert(baseRecovery.estimatedHours >= 30, `Expected high recovery hours after 3x115 TSS block, got ${baseRecovery.estimatedHours}`);
    assert(
      fatiguedWithVitals.estimatedHours > baseRecovery.estimatedHours + 20,
      `Poor sleep/RHR/stress/BB should raise recovery hours (${fatiguedWithVitals.estimatedHours} vs ${baseRecovery.estimatedHours})`
    );
    assert(
      fatiguedWithVitals.factors.some((f) => f.id === 'sleep-deficit') &&
        fatiguedWithVitals.factors.some((f) => f.id === 'rhr-elevated'),
      'Expected explicit sleep and RHR limiting factors'
    );
  });

  test('Dataset quality report flags high estimated share and short history transparently', () => {
    const report = computeDatasetQualityReport({
      activities: [
        { date: '2026-05-01', loadSource: 'estimated', category: 'running' },
        { date: '2026-05-03', loadSource: 'estimated', category: 'cycling', isEBike: true },
        { date: '2026-05-05', loadSource: 'hr', category: 'other', hrSpikeCount: 3 }
      ],
      historySpanDays: 5
    });
    assert.strictEqual(report.estimatedCount, 2);
    assert.strictEqual(report.estimatedSharePct, 67);
    assert.strictEqual(report.ebikeCount, 1);
    assert.strictEqual(report.otherSportCount, 1);
    assert(report.warnings.some((w) => w.id === 'short-history'));
    assert(report.warnings.some((w) => w.id === 'high-estimated-share'));
    assert(report.warnings.some((w) => w.id === 'sensor-spikes-filtered'));
    assert(report.warnings.some((w) => w.id === 'non-standard-separated'));
  });

  test('UI wiring regression guards: LoadSafety date normalization, Data Quality strip, and pace 0km/60s guards', () => {
    const loadSafetySrc = fs.readFileSync(
      path.resolve('components/analysis/LoadSafetyProfileTab.tsx'),
      'utf8'
    );
    assert(
      loadSafetySrc.includes('toLocalIsoDay(act.date)'),
      'LoadSafetyProfileTab must normalize activity dates with toLocalIsoDay so sport filters do not zero out TSS'
    );
    assert(
      loadSafetySrc.includes('vitals') && loadSafetySrc.includes('ACWR (EWMA 7T / 42T)'),
      'LoadSafetyProfileTab must accept vitals and display unified EWMA ACWR label'
    );

    const fitnessSrc = fs.readFileSync(
      path.resolve('components/FitnessPerformanceAnalysis.tsx'),
      'utf8'
    );
    assert(fitnessSrc.includes('id="fitness-data-quality-strip"'), 'FitnessPerformanceAnalysis must render data quality strip');
    assert(fitnessSrc.includes('computeUnifiedActivityLoad'), 'FitnessPerformanceAnalysis must use computeUnifiedActivityLoad');
    assert(fitnessSrc.includes('computeUnifiedBanisterSeries'), 'FitnessPerformanceAnalysis must use computeUnifiedBanisterSeries');
    assert(fitnessSrc.includes('extractActivitySamples'), 'FitnessPerformanceAnalysis must use extractActivitySamples');
    assert(fitnessSrc.includes('vitals={vitals}'), 'FitnessPerformanceAnalysis must forward vitals to LoadSafetyProfileTab');

    const garminSrc = fs.readFileSync(
      path.resolve('components/GarminActivitiesAnalysis.tsx'),
      'utf8'
    );
    assert(
      garminSrc.includes('distanceKm <= 0') && garminSrc.includes('if (secs === 60)'),
      'GarminActivitiesAnalysis formatSpeed must guard 0 km and 60-second rollover'
    );

    // Date normalizer sanity check
    assert.strictEqual(toLocalIsoDay('2026-04-12 07:45:00'), '2026-04-12');
    assert.strictEqual(toLocalIsoDay('2026-04-12'), '2026-04-12');
  });

  console.log(`\n📊 Analytics Accuracy & Unification Results: ${passed} passed, ${failed} failed`);
  return failed === 0;
}
