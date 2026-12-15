import assert from 'node:assert';
import { unzipSync, strFromU8 } from 'fflate';
import type { GPXPoint, GPXTrack } from '../types';
import {
  airDensityAtElevation,
  calculateElevationStats,
  calculatePowerStats,
  computeDistanceSmoothedElevations,
  findClimbs,
  hasGenuinePowerTelemetry,
  resolveSurfaceCrr,
} from '../utils/gpxUtils';
import {
  computeJeukendrupFueling,
  runPacingSimulation,
  runRunningPacingSimulation,
} from '../utils/pacingSimulator';
import { computeTrackWbal } from '../utils/wbalEngine';
import {
  DEFAULT_APP_PREFERENCES,
  parseImportedSettingsJson,
  resolveEffectiveCpWatts,
  sanitizeAppPreferences,
} from '../utils/appSettings';
import {
  applyBatchTagMutation,
  buildTracksGpxZipBytes,
  cleanTrackGpsAndElevation,
} from '../utils/workspaceQoL';

function buildSyntheticTrack(
  points: GPXPoint[],
  overrides: Partial<GPXTrack> = {}
): GPXTrack {
  const eleStats = calculateElevationStats(points);
  return {
    id: overrides.id || 'test-track-1',
    name: overrides.name || 'Test Route',
    points,
    distance: overrides.distance ?? (points.length * 0.05),
    ascent: overrides.ascent ?? eleStats.ascent,
    descent: overrides.descent ?? eleStats.descent,
    maxSlope: overrides.maxSlope ?? eleStats.maxSlope,
    color: '#4f46e5',
    visible: true,
    activityType: overrides.activityType || 'cycling',
    ...overrides,
  };
}

function makeStraightLinePoints(
  count: number,
  stepMeters: number,
  eleFn: (index: number, distM: number) => number,
  extraFn?: (index: number, distM: number) => Partial<GPXPoint>
): GPXPoint[] {
  const lat0 = 47.0;
  const lng0 = 11.0;
  const degPerMeterLat = 1 / 111320;
  const pts: GPXPoint[] = [];
  for (let i = 0; i < count; i++) {
    const distM = i * stepMeters;
    const extra = extraFn ? extraFn(i, distM) : {};
    pts.push({
      lat: lat0 + distM * degPerMeterLat,
      lng: lng0,
      ele: eleFn(i, distM),
      ...extra,
    });
  }
  return pts;
}

export function runQoLAndAccuracyUpgradeTests(): boolean {
  let passed = 0;
  let failed = 0;

  const test = (name: string, fn: () => void) => {
    try {
      fn();
      console.log(`  ✅ ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ ${name}:`, err);
      failed++;
    }
  };

  console.log('\n🧪 Running QoL & Accuracy Upgrade Tests...');

  test('hasGenuinePowerTelemetry rejects zero-padded streams and flags calculatePowerStats as estimated', () => {
    const zeroPowerPts = makeStraightLinePoints(
      60,
      25,
      (i) => 500 + i * 0.8,
      (i) => ({ power: 0, time: new Date(Date.UTC(2026, 5, 1, 8, 0, i * 4)) })
    );
    assert.strictEqual(hasGenuinePowerTelemetry(zeroPowerPts), false);
    const stats = calculatePowerStats(zeroPowerPts, 250, 75, 24, 'cycling');
    assert.ok(stats);
    assert.strictEqual(stats.isEstimated, true);
    assert.ok(stats.avgPower > 50, 'Estimated physics power should still be computed');

    const wbal = computeTrackWbal(buildSyntheticTrack(zeroPowerPts, { hasPower: true }));
    assert.strictEqual(wbal.hasNativePower, false, 'Wbal must not trust stale hasPower=true on zero-padded streams');
  });

  test('hasGenuinePowerTelemetry accepts real power meters and clamps >2500W outlier spikes', () => {
    const realPowerPts = makeStraightLinePoints(
      50,
      20,
      (i) => 400 + i * 0.5,
      (i) => ({
        power: i === 20 ? 9999 : 230,
        time: new Date(Date.UTC(2026, 5, 1, 9, 0, i * 3)),
      })
    );
    assert.strictEqual(hasGenuinePowerTelemetry(realPowerPts), true);
    const stats = calculatePowerStats(realPowerPts, 250, 75, 25, 'cycling');
    assert.ok(stats);
    assert.strictEqual(stats.isEstimated, false);
    assert.ok(stats.maxPower <= 2500, `Expected maxPower <= 2500, got ${stats.maxPower}`);
    assert.ok(Math.abs(stats.avgPower - 230) < 25, `Spike should not blow up avgPower (${stats.avgPower})`);
  });

  test('computeDistanceSmoothedElevations clamps isolated +50m GPS elevation spikes', () => {
    const pts = makeStraightLinePoints(40, 20, (i) => (i === 20 ? 550 : 500));
    const cumDistM = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) cumDistM[i] = i * 20;
    const smoothed = computeDistanceSmoothedElevations(pts, cumDistM, 60);
    assert.ok(Math.abs(smoothed[20] - 500) < 5, `Isolated +50m spike should be clamped near 500m, got ${smoothed[20]}`);

    const eleStats = calculateElevationStats(pts);
    assert.ok(eleStats.ascent < 10, `Flat track with 1 spike should not add +50m ascent, got ${eleStats.ascent}`);
  });

  test('findClimbs merges stepped climb across a brief 120m shallow dip and bounds maxGradient', () => {
    // 2.2 km total climb (~6% avg) with a 120m shallow 4m dip around 1.0 km
    const pts = makeStraightLinePoints(111, 20, (_i, distM) => {
      if (distM <= 1000) return 500 + distM * 0.065; // climbs to 565m
      if (distM <= 1120) return 565 - ((distM - 1000) / 120) * 4; // dips 4m to 561m
      return 561 + (distM - 1120) * 0.065; // continues to ~631m
    });
    const climbs = findClimbs(pts);
    assert.strictEqual(climbs.length, 1, `Expected 1 merged climb instead of fragments, got ${climbs.length}`);
    assert.ok(climbs[0].distance >= 1.8, `Merged climb distance should span both ramps (${climbs[0].distance} km)`);
    assert.ok(climbs[0].maxGradient <= 12, `Max gradient over 50m window should stay realistic (${climbs[0].maxGradient}%)`);
  });

  test('altitude air density & surface Crr affect cycling pacing simulation realistically', () => {
    assert.ok(airDensityAtElevation(2000) < airDensityAtElevation(0) * 0.85);
    assert.ok(resolveSurfaceCrr('gravel') > resolveSurfaceCrr('asphalt'));

    const seaLevelFlat = buildSyntheticTrack(
      makeStraightLinePoints(201, 50, () => 0, () => ({ surface: 'asphalt' })),
      { distance: 10 }
    );
    const alpineFlat = buildSyntheticTrack(
      makeStraightLinePoints(201, 50, () => 2200, () => ({ surface: 'asphalt' })),
      { distance: 10 }
    );
    const gravelFlat = buildSyntheticTrack(
      makeStraightLinePoints(201, 50, () => 0, () => ({ surface: 'gravel' })),
      { distance: 10 }
    );

    const baseOpts = {
      ftpWatts: 260,
      cpWatts: 255,
      wPrimeKj: 22,
      riderWeightKg: 74,
      bikeWeightKg: 8.5,
      strategy: 'even' as const,
      targetIfPct: 85,
      windSpeedKmh: 0,
      cda: 0.31,
      crr: 0.004,
      segmentLengthKm: 2.5,
    };

    const resSea = runPacingSimulation(seaLevelFlat, baseOpts);
    const resAlpine = runPacingSimulation(alpineFlat, baseOpts);
    const resGravel = runPacingSimulation(gravelFlat, baseOpts);

    assert.ok(
      resAlpine.simulatedTotalTimeSec < resSea.simulatedTotalTimeSec,
      `Lower air density at 2200m should be faster (${resAlpine.simulatedTotalTimeSec}s vs ${resSea.simulatedTotalTimeSec}s)`
    );
    assert.ok(
      resGravel.simulatedTotalTimeSec > resSea.simulatedTotalTimeSec,
      `Gravel surface should be slower than asphalt (${resGravel.simulatedTotalTimeSec}s vs ${resSea.simulatedTotalTimeSec}s)`
    );
  });

  test('pacing simulation split ascent reconciles with smoothed deadband elevation and respects custom CP/W\'', () => {
    const noisyClimbPts = makeStraightLinePoints(161, 25, (i, distM) => {
      const base = 400 + distM * 0.05;
      const jitter = (i % 2 === 0 ? 0.6 : -0.6); // sub-deadband noise
      return base + jitter;
    });
    const climbTrack = buildSyntheticTrack(noisyClimbPts, { distance: 4.0 });
    const eleStats = calculateElevationStats(noisyClimbPts);

    const resLowW = runPacingSimulation(climbTrack, {
      ftpWatts: 260,
      cpWatts: 240,
      wPrimeKj: 10,
      riderWeightKg: 75,
      bikeWeightKg: 8.5,
      strategy: 'variable_climb',
      targetIfPct: 98,
      windSpeedKmh: 0,
      cda: 0.32,
      crr: 0.004,
      segmentLengthKm: 1.0,
    });
    const resHighW = runPacingSimulation(climbTrack, {
      ftpWatts: 260,
      cpWatts: 265,
      wPrimeKj: 30,
      riderWeightKg: 75,
      bikeWeightKg: 8.5,
      strategy: 'variable_climb',
      targetIfPct: 98,
      windSpeedKmh: 0,
      cda: 0.32,
      crr: 0.004,
      segmentLengthKm: 1.0,
    });

    const splitAscentSum = resLowW.splits.reduce((sum, s) => sum + s.ascentM, 0);
    assert.ok(
      Math.abs(splitAscentSum - eleStats.ascent) <= 8,
      `Split ascent sum (${splitAscentSum}m) should reconcile closely with track ascent (${eleStats.ascent}m)`
    );
    assert.ok(
      resHighW.minWbalPct > resLowW.minWbalPct,
      `Higher CP/W' should preserve higher W'bal (${resHighW.minWbalPct}% vs ${resLowW.minWbalPct}%)`
    );
  });

  test('computeJeukendrupFueling scales carbs by duration, intensity, and sport', () => {
    const shortEasy = computeJeukendrupFueling(1800, 0.72, 'cycling'); // 30 min
    assert.strictEqual(shortEasy.carbsPerHour, 0);
    assert.strictEqual(shortEasy.totalCarbsGrams, 0);

    const oneHrEasy = computeJeukendrupFueling(3600, 0.72, 'cycling');
    assert.strictEqual(oneHrEasy.carbsPerHour, 0);

    const oneHrHard = computeJeukendrupFueling(3600, 0.90, 'cycling');
    assert.strictEqual(oneHrHard.carbsPerHour, 30);

    const longHardRide = computeJeukendrupFueling(3.5 * 3600, 0.90, 'cycling');
    assert.ok(longHardRide.carbsPerHour >= 75 && longHardRide.carbsPerHour <= 90, `Expected 75-90 g/h, got ${longHardRide.carbsPerHour}`);

    const longHardRun = computeJeukendrupFueling(3.5 * 3600, 0.92, 'running');
    assert.ok(longHardRun.carbsPerHour <= 75 && longHardRun.carbsPerHour >= 60, `Running GI cap should stay <= 75 g/h, got ${longHardRun.carbsPerHour}`);

    // Verify short 5km running sim gets 0g carbs & no nutrition cues
    const shortRunTrack = buildSyntheticTrack(
      makeStraightLinePoints(101, 50, () => 120),
      { distance: 5.0, activityType: 'running' }
    );
    const shortRunSim = runRunningPacingSimulation(shortRunTrack, {
      criticalPaceSecKm: 255,
      dPrimeMeters: 220,
      strategy: 'even',
      targetEffortPct: 90,
      segmentLengthKm: 1.0,
    });
    assert.strictEqual(shortRunSim.estimatedCarbsGrams, 0);
    assert.ok(shortRunSim.splits.every((s) => s.nutritionCue === null));
  });

  test('Unified Athlete Profile preferences sanitize, resolve CP, and round-trip JSON import/export', () => {
    assert.strictEqual(resolveEffectiveCpWatts(280, null), 269);
    assert.strictEqual(resolveEffectiveCpWatts(280, 262), 262);

    const sanitized = sanitizeAppPreferences({
      ...DEFAULT_APP_PREFERENCES,
      cpWatts: 274.4,
      wPrimeKj: 23.67,
      criticalPaceSecKm: 248.2,
      dPrimeMeters: 235.4,
    });
    assert.strictEqual(sanitized.cpWatts, 274);
    assert.strictEqual(sanitized.wPrimeKj, 23.7);
    assert.strictEqual(sanitized.criticalPaceSecKm, 248);
    assert.strictEqual(sanitized.dPrimeMeters, 235);

    const outOfRange = sanitizeAppPreferences({
      cpWatts: 10,
      wPrimeKj: 99,
      criticalPaceSecKm: 50,
      dPrimeMeters: 9999,
    });
    assert.strictEqual(outOfRange.cpWatts, null);
    assert.strictEqual(outOfRange.wPrimeKj, DEFAULT_APP_PREFERENCES.wPrimeKj);
    assert.strictEqual(outOfRange.criticalPaceSecKm, DEFAULT_APP_PREFERENCES.criticalPaceSecKm);
    assert.strictEqual(outOfRange.dPrimeMeters, DEFAULT_APP_PREFERENCES.dPrimeMeters);

    const imported = parseImportedSettingsJson(JSON.stringify({ preferences: sanitized }));
    assert.strictEqual(imported.preferences.cpWatts, 274);
    assert.strictEqual(imported.preferences.wPrimeKj, 23.7);
    assert.strictEqual(imported.preferences.criticalPaceSecKm, 248);
    assert.strictEqual(imported.preferences.dPrimeMeters, 235);
  });

  test('Batch library helpers handle tag mutations, GPS elevation cleanup, and multi-track GPX ZIP export', () => {
    const mutated = applyBatchTagMutation(
      ['Alpen', 'Gravel', 'alt'],
      ['gravel', '2026', '  Sommer '],
      ['ALT']
    );
    assert.deepStrictEqual(mutated, ['Alpen', 'Gravel', '2026', 'Sommer']);

    // Track with an impossible 80m cliff spike on a 25m step
    const spikyPts = makeStraightLinePoints(50, 25, (i) => (i === 25 ? 680 : 600));
    const spikyTrack = buildSyntheticTrack(spikyPts, { name: 'Alpen Pass', ascent: 85 });
    const cleaned = cleanTrackGpsAndElevation(spikyTrack, { ftp: 250, userWeight: 75, estimatedSpeed: 22 });
    assert.ok(cleaned.anomaliesFixed >= 1, 'Expected at least 1 gradient anomaly detected');
    assert.ok(cleaned.ascentAfter < 15, `Cleaned ascent should drop near 0m, got ${cleaned.ascentAfter}m`);

    // ZIP export with duplicate track names should deduplicate filenames cleanly
    const zipBytes = buildTracksGpxZipBytes([
      buildSyntheticTrack(spikyPts.slice(0, 10), { id: 'a', name: 'Ötztaler Runde' }),
      buildSyntheticTrack(spikyPts.slice(0, 10), { id: 'b', name: 'Ötztaler Runde' }),
    ]);
    assert.ok(zipBytes.length > 100);
    const unzipped = unzipSync(zipBytes);
    const fileNames = Object.keys(unzipped).sort();
    assert.deepStrictEqual(fileNames, ['Otztaler-Runde-2.gpx', 'Otztaler-Runde.gpx']);
    const firstXml = strFromU8(unzipped['Otztaler-Runde.gpx']);
    assert.ok(firstXml.includes('<gpx') && firstXml.includes('<trkpt'), 'ZIP entries must contain valid GPX XML');
  });

  console.log(`\nQoL & Accuracy Upgrade Tests: ${passed} passed, ${failed} failed.`);
  return failed === 0;
}
