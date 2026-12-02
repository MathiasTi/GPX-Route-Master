import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { fit2json, parseRecords } = require('fit-decoder');

import {
  buildTrainingStudioContext,
  compileDraftToPlannedWorkout,
  computeWorkoutFuelingGuidance,
  plannedWorkoutToDraft,
  SCIENTIFIC_WORKOUT_TEMPLATES,
} from '../utils/workoutBuilderEngine';
import { suggestDailyWorkout } from '../utils/dailyWorkoutEngine';
import {
  encodeWorkoutToFit,
  encodeWorkoutToTcx,
  encodeWorkoutToZwo,
} from '../utils/garminWorkoutExporter';

function decodeFitBuffer(bytes: Uint8Array) {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const raw = fit2json(ab);
  return parseRecords(raw);
}

export function runTrainingStudioAndScienceTests(): boolean {
  let passed = 0;
  let failed = 0;

  const check = (name: string, fn: () => void) => {
    try {
      fn();
      console.log(`  ✅ ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ ${name}:`, err);
      failed++;
    }
  };

  console.log('\n🧪 Running Training Studio & Modern Sports Science Tests...');

  check('SWC 30d RHR Z-Score & derived vs manual Body Battery accurately gate daily workout intensity', () => {
    const now = new Date('2026-06-20T08:00:00Z');
    // 14 days of tightly clustered RHR around 50 bpm (SD ~ 0.8), then sudden spike to 54 bpm today
    const rhrRows = Array.from({ length: 14 }, (_, idx) => ({
      date: new Date(now.getTime() - (idx + 1) * 86400 * 1000).toISOString().slice(0, 10),
      rhr: idx % 2 === 0 ? 50 : 51,
    }));
    rhrRows.unshift({ date: '2026-06-20', rhr: 54 });

    const ctxSpike = buildTrainingStudioContext({
      now,
      activities: [],
      rhrRows,
      sleepRows: [{ date: '2026-06-20', duration: 480, sleep_score: 84 }], // 480 min = 8.0h
      stressRows: [{ date: '2026-06-20', avg_stress: 24 }],
      athlete: { ftp: 265, weightKg: 74, age: 34, maxHr: 188, rhrBaseline: 50 },
    });

    assert.equal(ctxSpike.vitals.sleepHoursLatest, 8);
    assert.ok(ctxSpike.vitals.rhrZScore !== null && ctxSpike.vitals.rhrZScore >= 1.5);
    assert.equal(ctxSpike.vitals.bodyBatterySource, 'derived');
    assert.ok(ctxSpike.vitals.bodyBattery !== null && ctxSpike.vitals.bodyBattery >= 50);

    const recSpike = suggestDailyWorkout({
      now,
      requestedSport: 'cycling',
      timeBudgetMin: 60,
      userFeel: 'auto',
      useVitalsAdaptation: true,
      goal: { sport: 'cycling', distanceKm: 120, elevationM: 1500 },
      athlete: { ftp: 265, weightKg: 74, age: 34, maxHr: 188, rhrBaseline: 50 },
      load: { ctl: 55, atl: 50, tsb: 5, acwr: 1.0 },
      recentActivities: [],
      vitals: ctxSpike.vitals,
    });
    assert.equal(recSpike.intensityLevel, 'rest');

    // Manual Body Battery override < 30 enforces rest even with healthy sleep & RHR
    const ctxManualLowBb = buildTrainingStudioContext({
      now,
      activities: [],
      rhrRows: [{ date: '2026-06-20', rhr: 49 }],
      sleepRows: [{ date: '2026-06-20', duration: 490, sleep_score: 88 }],
      stressRows: [{ date: '2026-06-20', avg_stress: 20 }],
      athlete: { ftp: 265, weightKg: 74, age: 34, maxHr: 188, rhrBaseline: 50 },
      manualBodyBatteryOverride: 22,
    });
    assert.equal(ctxManualLowBb.vitals.bodyBattery, 22);
    assert.equal(ctxManualLowBb.vitals.bodyBatterySource, 'manual');

    const recLowBb = suggestDailyWorkout({
      now,
      requestedSport: 'cycling',
      timeBudgetMin: 60,
      userFeel: 'auto',
      useVitalsAdaptation: true,
      goal: { sport: 'cycling', distanceKm: 120, elevationM: 1500 },
      athlete: { ftp: 265, weightKg: 74, age: 34, maxHr: 188, rhrBaseline: 50 },
      load: { ctl: 55, atl: 50, tsb: 5, acwr: 1.0 },
      recentActivities: [],
      vitals: ctxManualLowBb.vitals,
    });
    assert.equal(recLowBb.intensityLevel, 'rest');
  });

  check('Rønnestad 30/15s template compiles & round-trips accurately through binary FIT, TCX, and ZWO', () => {
    const ronnestad = SCIENTIFIC_WORKOUT_TEMPLATES.find((t) => t.id === 'ronnestad-30-15-bike');
    assert.ok(ronnestad);

    const compiled = compileDraftToPlannedWorkout(ronnestad, {
      ftp: 280,
      maxHr: 190,
      rhrBaseline: 50,
    });
    assert.ok(compiled.totalMinutes >= 40 && compiled.totalMinutes <= 55);
    assert.ok(compiled.estimatedTss >= 45);
    assert.ok(compiled.zone8020.lowPct + compiled.zone8020.moderatePct + compiled.zone8020.highPct === 100);
    assert.ok(compiled.visualSegments.length >= 20);

    // Binary FIT round-trip verifies exact 30s (30000ms) work & 15s (15000ms) rest & 13x repeat
    const fitBytes = encodeWorkoutToFit(compiled.workout, {
      sport: 'cycling',
      targetMode: 'power',
      ftp: 280,
      maxHr: 190,
      rhr: 50,
    });
    const decoded = decodeFitBuffer(fitBytes);
    const steps = decoded.records.filter((r: any) => r.type === 'workout_step');
    const workStep = steps.find((s: any) => String(s.data.wkt_step_name || '').includes('Serie 1'));
    assert.ok(workStep);
    assert.equal(workStep.data.duration_value, 30000); // 30s in milliseconds
    const workIdx = steps.indexOf(workStep);
    const restStep = steps[workIdx + 1];
    assert.ok(restStep);
    assert.equal(restStep.data.duration_value, 15000); // 15s in milliseconds

    const repeatSteps = steps.filter(
      (s: any) => s.data.duration_type === 6 || s.data.duration_type === 'repeat_until_steps_cmplt'
    );
    assert.ok(repeatSteps.length >= 2);
    assert.equal(repeatSteps[0].data.target_value, 13);

    // ZWO preserves exact 30s on / 15s off
    const zwo = encodeWorkoutToZwo(compiled.workout, { sport: 'cycling', ftp: 280 });
    assert.ok(zwo.includes('<IntervalsT Repeat="13" OnDuration="30" OffDuration="15"'));

    // TCX preserves 30s & 15s
    const tcx = encodeWorkoutToTcx(compiled.workout, { sport: 'cycling', targetMode: 'power', ftp: 280 });
    assert.ok(tcx.includes('<Seconds>30</Seconds>'));
    assert.ok(tcx.includes('<Seconds>15</Seconds>'));
  });

  check('Jeukendrup fueling guidance scales realistically across easy short, tempo, and long endurance workouts', () => {
    const shortEasy = computeWorkoutFuelingGuidance(40, 0.62, 'cycling');
    assert.equal(shortEasy.carbsPerHourG, 0);

    const hardHour = computeWorkoutFuelingGuidance(65, 0.88, 'cycling');
    assert.ok(hardHour.carbsPerHourG >= 30 && hardHour.carbsPerHourG <= 50);

    const longBike = computeWorkoutFuelingGuidance(165, 0.82, 'cycling');
    assert.ok(longBike.carbsPerHourG >= 80 && longBike.carbsPerHourG <= 95);

    const longRun = computeWorkoutFuelingGuidance(150, 0.82, 'running');
    assert.ok(longRun.carbsPerHourG >= 60 && longRun.carbsPerHourG <= 75);
    assert.ok(longRun.carbsPerHourG < longBike.carbsPerHourG);
  });

  check('Daily VO2max recommendation uses Rønnestad 30/15s primary with Seiler 4x4m alternative & lossless builder handoff', () => {
    const rec = suggestDailyWorkout({
      now: new Date('2026-06-20T09:00:00Z'),
      requestedSport: 'cycling',
      timeBudgetMin: 60,
      userFeel: 'fresh',
      useVitalsAdaptation: true,
      goal: { sport: 'cycling', distanceKm: 110, elevationM: 900, isHillyGoal: false },
      athlete: { ftp: 270, weightKg: 73, age: 32, maxHr: 188, rhrBaseline: 48 },
      load: { ctl: 60, atl: 52, tsb: 8, acwr: 0.95, monotony: 1.1, z3GreyZonePct: 26 },
      recentActivities: [],
      vitals: {
        readinessScore: 90,
        sleepHoursAvg7d: 8.1,
        sleepScoreAvg7d: 88,
        sleepHoursLatest: 8.2,
        sleepScoreLatest: 90,
        rhrLatest: 47,
        rhrBaseline: 48,
        rhr7dDelta: -0.6,
        rhrTodayDelta: -1.0,
        rhrZScore: -0.7,
        bodyBattery: 92,
        bodyBatterySource: 'derived',
        stressAvg7d: 20,
        stressLatest: 18,
        stepsAvg7d: 9000,
      },
    });

    assert.equal(rec.intensityLevel, 'vo2max');
    assert.ok(rec.primaryWorkout.title.includes('Rønnestad'));
    assert.ok(rec.primaryWorkout.scientificBasis && rec.primaryWorkout.scientificBasis.includes('Rønnestad'));
    assert.ok(rec.primaryWorkout.fuelingSummary && rec.primaryWorkout.fuelingSummary.includes('KH/h'));
    assert.ok(rec.alternatives.some((a) => a.workout.title.includes('Seiler')));
    assert.ok(rec.factors.some((f) => f.label.includes('80/20')));

    // Lossless conversion to Builder Draft and recompilation
    const draft = plannedWorkoutToDraft(rec.primaryWorkout, 'cycling', 270, 188, 48);
    assert.equal(draft.steps.length, rec.primaryWorkout.steps.length);
    const recompiled = compileDraftToPlannedWorkout(draft, { ftp: 270, maxHr: 188, rhrBaseline: 48 });
    assert.equal(recompiled.workout.steps.length, rec.primaryWorkout.steps.length);
    assert.ok(recompiled.estimatedTss > 40);
  });

  check('UI cleanup & structural architecture: top-level Training tab wired, Fitness deduplicated, zero border-l-4', () => {
    const appSrc = fs.readFileSync('App.tsx', 'utf8');
    const mobileNavSrc = fs.readFileSync('components/mobile/MobileBottomNav.tsx', 'utf8');
    const fitnessSrc = fs.readFileSync('components/FitnessPerformanceAnalysis.tsx', 'utf8');
    const studioSrc = fs.readFileSync('components/TrainingStudioWorkspace.tsx', 'utf8');
    const builderSrc = fs.readFileSync('components/training/WorkoutBuilderPanel.tsx', 'utf8');

    // Top-level navigation has Training Studio tab and clean 1-word labels
    assert.ok(appSrc.includes('id="nav-tab-training-studio"'));
    assert.ok(appSrc.includes("cleaned === 'training'"));
    assert.ok(appSrc.includes('<TrainingStudioWorkspace'));
    assert.ok(!appSrc.includes("openFitnessPage('performance', 'goals')"));
    assert.ok(mobileNavSrc.includes("id: 'training'"));
    assert.ok(mobileNavSrc.includes('grid-cols-6'));

    // FitnessPerformanceAnalysis no longer duplicates the goals / Ziele & Trainingsplan tab
    assert.ok(!fitnessSrc.includes('Ziele & Trainingsplan'));
    assert.ok(!fitnessSrc.includes("activeTab === 'goals'"));

    // Clean UI discipline in new Training Studio components (no border-l-4, all 3 modes present)
    assert.ok(!studioSrc.includes('border-l-4'));
    assert.ok(!builderSrc.includes('border-l-4'));
    assert.ok(studioSrc.includes('Datenbasis & Parameter'));
    assert.ok(studioSrc.includes("label: 'Heute'"));
    assert.ok(studioSrc.includes("label: 'Wochenplan'"));
    assert.ok(studioSrc.includes("label: 'Baukasten'"));
  });

  console.log(`📊 Training Studio & Science tests: ${passed} passed, ${failed} failed.`);
  return failed === 0;
}
