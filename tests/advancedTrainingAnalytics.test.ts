import fs from 'fs';
import path from 'path';
import type { GPXPoint, GPXTrack } from '../types';
import {
  computeAllTimePersonalRecords,
  computeTrackBestEfforts,
  detectTrackIntervals
} from '../utils/intervalAndPrEngine';
import {
  computePolarizedDistribution,
  computeSeasonComparison,
  type SeasonActivityInput
} from '../utils/seasonAndPolarizationEngine';
import {
  clusterRepeatedRoutes,
  compareTwoActivities,
  type RouteClusterActivityInput
} from '../utils/routeRepeatAndComparisonEngine';
import { computeRunningDeepMechanics } from '../utils/runningDeepMechanicsEngine';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

/**
 * Helper: generates synthetic 1Hz GPS points moving north from (48.10, 11.55)
 * with controllable speed, power, HR, cadence, and grade per second.
 */
function buildSyntheticTrack(
  id: string,
  sport: 'cycling' | 'running',
  segments: Array<{
    durationSec: number;
    speedKmh: number;
    powerW?: number;
    hrStart?: number;
    hrEnd?: number;
    cadence?: number;
    gradePct?: number;
  }>
): GPXTrack {
  const points: GPXPoint[] = [];
  const startMs = Date.UTC(2026, 4, 10, 8, 0, 0);
  let lat = 48.1;
  const lng = 11.55;
  let ele = 500;
  let elapsedSec = 0;
  let totalDistM = 0;
  let gain = 0;
  let loss = 0;

  // Initial point
  points.push({
    lat,
    lng,
    ele,
    time: new Date(startMs),
    hr: segments[0]?.hrStart,
    power: segments[0]?.powerW,
    cadence: segments[0]?.cadence,
    speed: (segments[0]?.speedKmh || 10) / 3.6
  });

  for (const seg of segments) {
    const stepSpeedMs = seg.speedKmh / 3.6;
    const gradeDec = (seg.gradePct || 0) / 100;
    for (let s = 1; s <= seg.durationSec; s++) {
      elapsedSec++;
      const frac = s / seg.durationSec;
      const dMeters = stepSpeedMs; // 1Hz
      totalDistM += dMeters;
      lat += dMeters / 111320;
      const dEle = dMeters * gradeDec;
      ele += dEle;
      if (dEle > 0) gain += dEle;
      else loss += Math.abs(dEle);

      const hr =
        seg.hrStart !== undefined
          ? Math.round(seg.hrStart + ((seg.hrEnd ?? seg.hrStart) - seg.hrStart) * frac)
          : undefined;

      points.push({
        lat,
        lng,
        ele: Number(ele.toFixed(2)),
        time: new Date(startMs + elapsedSec * 1000),
        hr,
        power: seg.powerW,
        cadence: seg.cadence,
        speed: stepSpeedMs
      });
    }
  }

  return {
    id,
    name: id,
    color: '#4f46e5',
    distance: Number((totalDistM / 1000).toFixed(3)),
    duration: elapsedSec,
    ascent: Math.round(gain),
    descent: Math.round(loss),
    maxSlope: 6,
    visible: true,
    activityType: sport,
    points
  };
}

function buildLoopPoints(
  baseLat: number,
  baseLng: number,
  radiusDeg: number,
  totalSec: number,
  hrValue: number
): Array<{ lat: number; lng: number; ele: number; time: string; hr: number }> {
  const pts: Array<{ lat: number; lng: number; ele: number; time: string; hr: number }> = [];
  const startMs = Date.UTC(2026, 3, 1, 7, 0, 0);
  const steps = 120;
  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    const lat = baseLat + Math.sin(theta) * radiusDeg;
    const lng = baseLng + (1 - Math.cos(theta)) * radiusDeg;
    pts.push({
      lat,
      lng,
      ele: 520 + Math.sin(theta) * 25,
      time: new Date(startMs + Math.round((i / steps) * totalSec) * 1000).toISOString(),
      hr: hrValue
    });
  }
  return pts;
}

export function runAdvancedTrainingAnalyticsTests(): boolean {
  let passed = 0;
  let failed = 0;

  const runTest = (name: string, fn: () => void) => {
    try {
      fn();
      console.log(`  ✅ ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`  ❌ ${name}: ${err.message}`);
      failed++;
    }
  };

  console.log('\n🧪 Running Advanced Training Analytics Tests...');

  runTest('detectTrackIntervals: detects 4x3min cycling power intervals with fade & 60s HRR', () => {
    const track = buildSyntheticTrack('bike-4x3', 'cycling', [
      { durationSec: 180, speedKmh: 26, powerW: 150, hrStart: 125, hrEnd: 132 },
      { durationSec: 180, speedKmh: 38, powerW: 320, hrStart: 155, hrEnd: 178 },
      { durationSec: 120, speedKmh: 24, powerW: 140, hrStart: 176, hrEnd: 140 },
      { durationSec: 180, speedKmh: 37.5, powerW: 315, hrStart: 155, hrEnd: 179 },
      { durationSec: 120, speedKmh: 24, powerW: 140, hrStart: 177, hrEnd: 142 },
      { durationSec: 180, speedKmh: 37, powerW: 305, hrStart: 156, hrEnd: 180 },
      { durationSec: 120, speedKmh: 24, powerW: 140, hrStart: 178, hrEnd: 144 },
      { durationSec: 180, speedKmh: 35.5, powerW: 290, hrStart: 158, hrEnd: 181 },
      { durationSec: 180, speedKmh: 24, powerW: 135, hrStart: 179, hrEnd: 145 }
    ]);

    const res = detectTrackIntervals(track, { sportOverride: 'cycling', ftp: 260 });
    assert(res.signalUsed === 'power', `Expected power signal, got ${res.signalUsed}`);
    assert(res.intervals.length === 4, `Expected 4 cycling intervals, got ${res.intervals.length}`);
    assert(res.fadePct !== null && res.fadePct > 5, `Expected positive fade %, got ${res.fadePct}`);
    assert(
      res.avgHrRecovery60s !== null && res.avgHrRecovery60s >= 10,
      `Expected measurable 60s HR recovery, got ${res.avgHrRecovery60s}`
    );
    assert(res.consistencyScore !== null && res.consistencyScore > 60, 'Expected valid consistency score');
  });

  runTest('detectTrackIntervals: detects 4x1km running intervals and ignores steady endurance runs', () => {
    const intervalRun = buildSyntheticTrack('run-4x1k', 'running', [
      { durationSec: 180, speedKmh: 10, hrStart: 135, hrEnd: 140 },
      { durationSec: 240, speedKmh: 15.2, hrStart: 162, hrEnd: 178 },
      { durationSec: 120, speedKmh: 9.2, hrStart: 175, hrEnd: 142 },
      { durationSec: 240, speedKmh: 15.1, hrStart: 162, hrEnd: 179 },
      { durationSec: 120, speedKmh: 9.2, hrStart: 176, hrEnd: 144 },
      { durationSec: 240, speedKmh: 15.0, hrStart: 164, hrEnd: 180 },
      { durationSec: 120, speedKmh: 9.2, hrStart: 177, hrEnd: 145 },
      { durationSec: 240, speedKmh: 14.8, hrStart: 165, hrEnd: 181 },
      { durationSec: 180, speedKmh: 9.5, hrStart: 176, hrEnd: 144 }
    ]);

    const resIntervals = detectTrackIntervals(intervalRun, { sportOverride: 'running' });
    assert(resIntervals.signalUsed === 'gap_speed', `Expected gap_speed, got ${resIntervals.signalUsed}`);
    assert(resIntervals.intervals.length === 4, `Expected 4 running reps, got ${resIntervals.intervals.length}`);

    const steadyRun = buildSyntheticTrack('run-steady', 'running', [
      { durationSec: 1800, speedKmh: 11.2, hrStart: 144, hrEnd: 148 }
    ]);
    const resSteady = detectTrackIntervals(steadyRun, { sportOverride: 'running' });
    assert(resSteady.intervals.length === 0, `Expected 0 intervals on steady run, got ${resSteady.intervals.length}`);
    assert(Boolean(resSteady.reasonIfNone), 'Expected honest reasonIfNone on steady run');
  });

  runTest('computeTrackBestEfforts & computeAllTimePersonalRecords: sliding-window & Top-3 progression', () => {
    // 5.6 km run with a 1 km fast surge at 15.0 km/h (4:00/km = 240s)
    const fastRun = buildSyntheticTrack('run-surge', 'running', [
      { durationSec: 600, speedKmh: 11.0, hrStart: 140, hrEnd: 145 },
      { durationSec: 250, speedKmh: 15.0, hrStart: 165, hrEnd: 172 },
      { durationSec: 900, speedKmh: 11.0, hrStart: 148, hrEnd: 152 }
    ]);

    const efforts = computeTrackBestEfforts(fastRun, { sportOverride: 'running', weightKg: 72 });
    const best1k = efforts.find((e) => e.id === 'run_1k');
    const best5k = efforts.find((e) => e.id === 'run_5k');
    assert(Boolean(best1k), 'Expected 1k best effort');
    assert(Boolean(best5k), 'Expected 5k best effort');
    assert(
      best1k!.timeSec >= 232 && best1k!.timeSec <= 250,
      `Expected ~240s 1k surge, got ${best1k!.timeSec}s`
    );

    const board = computeAllTimePersonalRecords(
      [
        {
          id: 'r1',
          name: 'Frühlingslauf 5k',
          date: '2025-04-01T08:00:00Z',
          sport: 'running',
          distanceKm: 5.05,
          durationSec: 1440,
          avgHr: 162
        },
        {
          id: 'r2',
          name: 'Herbstlauf 5k PR',
          date: '2025-10-01T08:00:00Z',
          sport: 'running',
          distanceKm: 5.02,
          durationSec: 1280,
          avgHr: 171
        },
        {
          id: 'c1',
          name: 'FTP Test alt',
          date: '2025-03-10T08:00:00Z',
          sport: 'cycling',
          distanceKm: 35,
          durationSec: 3600,
          avgHr: 165,
          peaks: { 60: 360, 300: 295, 1200: 255, 3600: 230 }
        },
        {
          id: 'c2',
          name: 'FTP Test neu',
          date: '2026-05-10T08:00:00Z',
          sport: 'cycling',
          distanceKm: 38,
          durationSec: 3600,
          avgHr: 166,
          peaks: { 60: 390, 300: 320, 1200: 280, 3600: 252 }
        }
      ],
      70
    );

    const run5kBm = board.runningBenchmarks.find((b) => b.id === 'run_5k');
    assert(run5kBm?.best?.activityId === 'r2', 'Expected faster 5k as All-Time PR');
    assert(run5kBm?.progression.length === 2, 'Expected 2 chronological 5k PR steps');

    const pwr20m = board.cyclingPowerBenchmarks.find((b) => b.id === 'pwr_1200s');
    assert(pwr20m?.best?.numericScore === 280, `Expected 280W 20m PR, got ${pwr20m?.best?.numericScore}`);
    assert(pwr20m?.progression.length === 2, 'Expected 2 chronological 20m power PR steps');
  });

  runTest('computeSeasonComparison & computePolarizedDistribution: YoY YTD delta & Seiler 80/20', () => {
    const acts: SeasonActivityInput[] = [
      {
        id: 'a25-1',
        name: '2025 Jan',
        date: '2025-01-15T08:00:00Z',
        sport: 'running',
        distanceKm: 20,
        durationSec: 6000,
        ascentM: 200,
        tss: 110,
        avgHr: 138,
        intensityFactor: 0.72
      },
      {
        id: 'a25-2',
        name: '2025 Aug',
        date: '2025-08-20T08:00:00Z',
        sport: 'running',
        distanceKm: 50,
        durationSec: 15000,
        ascentM: 500,
        tss: 250,
        avgHr: 142,
        intensityFactor: 0.74
      },
      {
        id: 'a26-1',
        name: '2026 Jan Easy',
        date: '2026-01-10T08:00:00Z',
        sport: 'running',
        distanceKm: 35,
        durationSec: 10800,
        ascentM: 320,
        tss: 150,
        avgHr: 135,
        intensityFactor: 0.68
      },
      {
        id: 'a26-2',
        name: '2026 Feb Hard',
        date: '2026-02-05T08:00:00Z',
        sport: 'running',
        distanceKm: 12,
        durationSec: 2700,
        ascentM: 120,
        tss: 95,
        avgHr: 174,
        intensityFactor: 0.96
      }
    ];

    const season = computeSeasonComparison(acts, {
      sportFilter: 'running',
      metric: 'distanceKm',
      primaryYear: 2026,
      compareYear: 2025,
      referenceDate: new Date('2026-03-01T12:00:00Z')
    });

    assert(season.ytdPrimaryValue === 47, `Expected 47 km YTD 2026, got ${season.ytdPrimaryValue}`);
    assert(season.ytdCompareValue === 20, `Expected 20 km YTD 2025 (Aug excluded), got ${season.ytdCompareValue}`);
    assert(season.ytdDeltaValue === 27, `Expected +27 km delta, got ${season.ytdDeltaValue}`);

    // Polarized vs Grey Zone Trap
    const polarActs: SeasonActivityInput[] = [
      {
        id: 'p1',
        name: 'Easy 1',
        date: '2026-04-01T08:00:00Z',
        sport: 'cycling',
        distanceKm: 60,
        durationSec: 7200,
        ascentM: 500,
        tss: 90,
        avgHr: 130,
        intensityFactor: 0.65,
        powerSamples: Array(60).fill(155)
      },
      {
        id: 'p2',
        name: 'Easy 2',
        date: '2026-04-03T08:00:00Z',
        sport: 'cycling',
        distanceKm: 60,
        durationSec: 7200,
        ascentM: 500,
        tss: 90,
        avgHr: 132,
        intensityFactor: 0.66,
        powerSamples: Array(60).fill(160)
      },
      {
        id: 'p3',
        name: 'VO2max',
        date: '2026-04-05T08:00:00Z',
        sport: 'cycling',
        distanceKm: 30,
        durationSec: 3600,
        ascentM: 400,
        tss: 95,
        avgHr: 172,
        intensityFactor: 0.95,
        powerSamples: Array(60).fill(260)
      }
    ];
    const polarRes = computePolarizedDistribution(polarActs, { ftp: 250, maxHr: 185, rhr: 55 });
    assert(polarRes.status === 'polarized', `Expected polarized status, got ${polarRes.status}`);
    assert(polarRes.lowPct === 80 && polarRes.highPct === 20, `Expected 80/0/20, got ${polarRes.lowPct}/${polarRes.moderatePct}/${polarRes.highPct}`);

    const greyActs: SeasonActivityInput[] = [
      {
        id: 'g1',
        name: 'Tempo 1',
        date: '2026-04-01T08:00:00Z',
        sport: 'cycling',
        distanceKm: 40,
        durationSec: 4500,
        ascentM: 300,
        tss: 80,
        avgHr: 158,
        intensityFactor: 0.82,
        powerSamples: Array(60).fill(205)
      },
      {
        id: 'g2',
        name: 'Tempo 2',
        date: '2026-04-04T08:00:00Z',
        sport: 'cycling',
        distanceKm: 40,
        durationSec: 4500,
        ascentM: 300,
        tss: 80,
        avgHr: 159,
        intensityFactor: 0.83,
        powerSamples: Array(60).fill(210)
      }
    ];
    const greyRes = computePolarizedDistribution(greyActs, { ftp: 250, maxHr: 185, rhr: 55 });
    assert(greyRes.status === 'grey_zone_trap', `Expected grey_zone_trap, got ${greyRes.status}`);
  });

  runTest('clusterRepeatedRoutes & compareTwoActivities: groups Hausrunde & computes A vs B progress series', () => {
    const loop1 = buildLoopPoints(48.12, 11.56, 0.014, 3000, 158);
    const loop2 = buildLoopPoints(48.1202, 11.5601, 0.014, 2850, 154);
    const loop3 = buildLoopPoints(48.1199, 11.5598, 0.014, 2700, 150);
    const otherRoute = buildLoopPoints(48.35, 11.82, 0.016, 3100, 155);

    const acts: RouteClusterActivityInput[] = [
      {
        id: 'h1',
        name: 'Isar-Runde',
        date: '2026-01-10T08:00:00Z',
        sport: 'running',
        distanceKm: 10.0,
        durationSec: 3000,
        ascentM: 80,
        avgHr: 158,
        avgPowerW: null,
        points: loop1
      },
      {
        id: 'h2',
        name: 'Isar-Runde locker',
        date: '2026-02-10T08:00:00Z',
        sport: 'running',
        distanceKm: 10.1,
        durationSec: 2850,
        ascentM: 82,
        avgHr: 154,
        avgPowerW: null,
        points: loop2
      },
      {
        id: 'h3',
        name: 'Isar-Runde Bestzeit',
        date: '2026-03-10T08:00:00Z',
        sport: 'running',
        distanceKm: 10.05,
        durationSec: 2700,
        ascentM: 79,
        avgHr: 150,
        avgPowerW: null,
        points: loop3
      },
      {
        id: 'other',
        name: 'Ganz andere Strecke',
        date: '2026-03-12T08:00:00Z',
        sport: 'running',
        distanceKm: 10.5,
        durationSec: 3100,
        ascentM: 120,
        avgHr: 155,
        avgPowerW: null,
        points: otherRoute
      }
    ];

    const clusters = clusterRepeatedRoutes(acts, { sportFilter: 'running' });
    assert(clusters.length === 1, `Expected 1 Hausrunde cluster, got ${clusters.length}`);
    assert(clusters[0].attemptCount === 3, `Expected 3 attempts in cluster, got ${clusters[0].attemptCount}`);
    assert(clusters[0].prAttempt.activityId === 'h3', 'Expected h3 as PR attempt');
    assert(clusters[0].trendLabel === 'improving', `Expected improving trend, got ${clusters[0].trendLabel}`);

    const cmp = compareTwoActivities(acts[2], acts[0]); // h3 (faster) vs h1 (slower)
    assert(cmp.deltas.durationSec === -300, `Expected -300s duration delta, got ${cmp.deltas.durationSec}`);
    assert(cmp.hasPointSeries && cmp.series.length === 21, 'Expected 21-point normalized progress series');
    assert(
      cmp.series[20].timeDeltaSec < -200,
      `Expected negative final timeDeltaSec (A ahead of B), got ${cmp.series[20].timeDeltaSec}`
    );
  });

  runTest('computeRunningDeepMechanics: detects Q4 stride-length drop, normalizes single-foot cadence & handles missing sensors', () => {
    // 4 quarters (~2km each): constant single-foot cadence 88 rpm (=176 spm), speed drops in Q4 -> stride shrinks!
    const runWithFade = buildSyntheticTrack('run-stride-fade', 'running', [
      { durationSec: 540, speedKmh: 13.5, hrStart: 150, hrEnd: 155, cadence: 88, gradePct: 4 },
      { durationSec: 550, speedKmh: 13.2, hrStart: 156, hrEnd: 160, cadence: 88, gradePct: 0 },
      { durationSec: 570, speedKmh: 12.6, hrStart: 161, hrEnd: 166, cadence: 88, gradePct: -4 },
      { durationSec: 630, speedKmh: 11.4, hrStart: 168, hrEnd: 174, cadence: 88, gradePct: 0 }
    ]);

    const res = computeRunningDeepMechanics(runWithFade);
    assert(res.hasData, 'Expected hasData=true');
    assert(res.hasCadence && res.avgCadenceSpm === 176, `Expected normalized 176 spm, got ${res.avgCadenceSpm}`);
    assert(res.quarters.length === 4, 'Expected 4 quarters');
    assert(res.terrainBands.length >= 2, `Expected multiple terrain bands, got ${res.terrainBands.length}`);
    assert(
      res.drift.strideLengthDriftPct !== null && res.drift.strideLengthDriftPct <= -10,
      `Expected strong negative stride length drift, got ${res.drift.strideLengthDriftPct}`
    );
    assert(
      res.diagnosisTitle.includes('Schrittlängen-Abbau'),
      `Expected stride-length fatigue diagnosis, got "${res.diagnosisTitle}"`
    );
    assert(res.avgCardiacCostBeatsPerKm !== null && res.avgCardiacCostBeatsPerKm > 400, 'Expected valid cardiac cost');

    // Missing HR & cadence sensors should degrade gracefully
    const minimalRun = buildSyntheticTrack('run-no-sensors', 'running', [
      { durationSec: 900, speedKmh: 11.0, gradePct: 0 }
    ]);
    const minRes = computeRunningDeepMechanics(minimalRun);
    assert(minRes.hasData, 'Expected hasData=true even without HR/cadence');
    assert(!minRes.hasCadence && minRes.avgCadenceSpm === null, 'Expected null cadence when sensor absent');
    assert(!minRes.hasHr && minRes.avgCardiacCostBeatsPerKm === null, 'Expected null cardiac cost without HR');
  });

  runTest('Structural UI wiring: all 4 new features mounted cleanly in Dashboard & Cockpit', () => {
    const fitnessSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'components/FitnessPerformanceAnalysis.tsx'),
      'utf8'
    );
    assert(fitnessSrc.includes("'season_8020'"), 'FitnessPerformanceAnalysis missing season_8020 tab');
    assert(fitnessSrc.includes("'prs_routes'"), 'FitnessPerformanceAnalysis missing prs_routes tab');
    assert(fitnessSrc.includes('<SeasonPolarizationTab'), 'FitnessPerformanceAnalysis missing SeasonPolarizationTab');
    assert(fitnessSrc.includes('<PrAndHausrundenTab'), 'FitnessPerformanceAnalysis missing PrAndHausrundenTab');

    const modalSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'components/IntensiveTrackAnalysisModal.tsx'),
      'utf8'
    );
    assert(modalSrc.includes("'intervals'"), 'IntensiveTrackAnalysisModal missing intervals tab');
    assert(modalSrc.includes('<IntervalsAndBestEffortsTab'), 'IntensiveTrackAnalysisModal missing IntervalsAndBestEffortsTab');

    const metricsSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'components/analysis/SportsMetricsTab.tsx'),
      'utf8'
    );
    assert(metricsSrc.includes('computeRunningDeepMechanics'), 'SportsMetricsTab missing computeRunningDeepMechanics');
    assert(metricsSrc.includes('cockpit-running-deep-mechanics'), 'SportsMetricsTab missing Section 4 running deep mechanics');
  });

  console.log(`\n📊 Advanced Training Analytics Tests Summary: ${passed} passed, ${failed} failed\n`);
  return failed === 0;
}
