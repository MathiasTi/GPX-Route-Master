import assert from 'node:assert/strict';
import {
  addDaysToIsoDate,
  buildGarminConnectSingleBundle,
  buildGarminConnectWeekBundle,
  buildGarminConnectWorkoutPayload,
  formatGermanShortDate,
  generateGarminConnectBookmarkletHref,
  generateGarminConnectConsoleSnippet,
  resolveWeekdayDateFromMonday,
  sanitizeGarminJsonFilename,
} from '../utils/garminConnectPasteKit';
import type { PlannedWeek, PlannedWorkout } from '../utils/trainingPlanEngine';

export function runGarminConnectPasteKitTests(): boolean {
  let passed = 0;
  let failed = 0;

  const test = (name: string, fn: () => void) => {
    try {
      fn();
      passed++;
    } catch (err: any) {
      failed++;
      console.error(`  ❌ [GarminConnectPasteKit] ${name}:`, err?.message || err);
    }
  };

  console.log('🧪 Running Garmin Connect Paste Kit & Native JSON Tests...');

  test('encodes cycling Rønnestad 13x30/15s with RepeatGroupDTO, exact seconds, and depth-first stepOrder', () => {
    const workout: PlannedWorkout = {
      dayLabel: 'Di',
      title: 'Rønnestad 30/15s VO2max',
      category: 'intensity',
      estimatedDurationMin: 45,
      tss: 68,
      description: 'Kurze VO2max-Intervalle',
      rationale: 'Maximiert Zeit bei >90% VO2max',
      steps: [
        { name: 'Warm-up', phase: 'warmup', durationMinutes: 10, targetWattsRange: [130, 165] },
        {
          name: '30/15s Serie 1',
          phase: 'work',
          durationMinutes: 0.5,
          reps: 13,
          restDurationMinutes: 0.25,
          targetWattsRange: [290, 325],
        },
        { name: 'Cool-down', phase: 'cooldown', durationMinutes: 10, targetWattsRange: [110, 140] },
      ],
    };

    const payload = buildGarminConnectWorkoutPayload(workout, {
      sport: 'cycling',
      targetMode: 'power',
      ftp: 260,
      maxHr: 186,
      rhr: 50,
    });

    assert.equal(payload.sportType.sportTypeKey, 'cycling');
    assert.equal(payload.sportType.sportTypeId, 2);
    const steps = payload.workoutSegments[0].workoutSteps;
    assert.equal(steps.length, 3);

    // Step 1: Warm-up
    assert.equal(steps[0].type, 'ExecutableStepDTO');
    assert.equal(steps[0].stepOrder, 1);
    assert.equal(steps[0].endConditionValue, 600);
    assert.equal(steps[0].targetType.workoutTargetTypeKey, 'power.zone');
    assert.equal(steps[0].targetValueOne, 130);
    assert.equal(steps[0].targetValueTwo, 165);

    // Step 2: RepeatGroupDTO with depth-first children stepOrder 3 & 4
    assert.equal(steps[1].type, 'RepeatGroupDTO');
    if (steps[1].type === 'RepeatGroupDTO') {
      assert.equal(steps[1].stepOrder, 2);
      assert.equal(steps[1].numberOfIterations, 13);
      assert.equal(steps[1].endConditionValue, 13);
      assert.equal(steps[1].childStepId, 1);
      assert.equal(steps[1].workoutSteps.length, 2);
      assert.equal(steps[1].workoutSteps[0].stepOrder, 3);
      assert.equal(steps[1].workoutSteps[0].childStepId, 1);
      assert.equal(steps[1].workoutSteps[0].endConditionValue, 30);
      assert.equal(steps[1].workoutSteps[0].targetValueOne, 290);
      assert.equal(steps[1].workoutSteps[0].targetValueTwo, 325);
      assert.equal(steps[1].workoutSteps[1].stepOrder, 4);
      assert.equal(steps[1].workoutSteps[1].childStepId, 1);
      assert.equal(steps[1].workoutSteps[1].endConditionValue, 15);
    }

    // Step 3: Cool-down continues depth-first numbering at 5
    assert.equal(steps[2].type, 'ExecutableStepDTO');
    assert.equal(steps[2].stepOrder, 5);
    assert.equal(steps[2].stepType.stepTypeKey, 'cooldown');
  });

  test('encodes running pace targets in m/s with slower speed as targetValueOne', () => {
    const runWorkout: PlannedWorkout = {
      dayLabel: 'Do',
      title: 'Norwegian 4×8 Min LT2',
      category: 'threshold',
      estimatedDurationMin: 56,
      tss: 74,
      description: 'Schwellenintervalle',
      rationale: 'Kontrollierte LT2-Laktatschwelle',
      steps: [
        {
          name: 'LT2 Schwelle',
          phase: 'work',
          durationMinutes: 8,
          reps: 4,
          restDurationMinutes: 2,
          // 4:00/km (240s) to 4:15/km (255s)
          targetPaceRangeSecKm: [240, 255],
          targetHrBpmRange: [158, 168],
        },
      ],
    };

    const pacePayload = buildGarminConnectWorkoutPayload(runWorkout, {
      sport: 'running',
      targetMode: 'pace',
      maxHr: 188,
      rhr: 52,
    });

    assert.equal(pacePayload.sportType.sportTypeKey, 'running');
    assert.equal(pacePayload.sportType.sportTypeId, 1);
    const repeat = pacePayload.workoutSegments[0].workoutSteps[0];
    assert.equal(repeat.type, 'RepeatGroupDTO');
    if (repeat.type === 'RepeatGroupDTO') {
      const work = repeat.workoutSteps[0];
      assert.equal(work.targetType.workoutTargetTypeKey, 'pace.zone');
      assert.equal(work.targetType.workoutTargetTypeId, 6);
      assert.ok(work.targetValueOne !== null && work.targetValueTwo !== null);
      assert.ok(work.targetValueOne! < work.targetValueTwo!, 'slower m/s must be targetValueOne');
      assert.ok(Math.abs(work.targetValueOne! - 1000 / 255) < 0.005);
      assert.ok(Math.abs(work.targetValueTwo! - 1000 / 240) < 0.005);

      const rest = repeat.workoutSteps[1];
      assert.equal(rest.targetType.workoutTargetTypeKey, 'no.target');
    }

    // Also verify HR target mode overrides pace
    const hrPayload = buildGarminConnectWorkoutPayload(runWorkout, {
      sport: 'running',
      targetMode: 'hr',
      maxHr: 188,
      rhr: 52,
    });
    const hrRepeat = hrPayload.workoutSegments[0].workoutSteps[0];
    if (hrRepeat.type === 'RepeatGroupDTO') {
      assert.equal(hrRepeat.workoutSteps[0].targetType.workoutTargetTypeKey, 'heart.rate.zone');
      assert.equal(hrRepeat.workoutSteps[0].targetValueOne, 158);
      assert.equal(hrRepeat.workoutSteps[0].targetValueTwo, 168);
    }
  });

  test('resolves German weekdays accurately across month and year boundaries', () => {
    const mondayYearEnd = '2026-12-28';
    assert.equal(resolveWeekdayDateFromMonday(mondayYearEnd, 'Mo'), '2026-12-28');
    assert.equal(resolveWeekdayDateFromMonday(mondayYearEnd, 'Do'), '2026-12-31');
    assert.equal(resolveWeekdayDateFromMonday(mondayYearEnd, 'Fr'), '2027-01-01');
    assert.equal(resolveWeekdayDateFromMonday(mondayYearEnd, 'So'), '2027-01-03');
    assert.equal(addDaysToIsoDate('2026-12-28', 7), '2027-01-04');
    assert.equal(formatGermanShortDate('2027-01-01'), '01.01.2027');

    const mockWeek: PlannedWeek = {
      weekNumber: 1,
      phase: 'Build',
      phaseDesc: 'Aufbau',
      targetTss: 320,
      estimatedHours: 5.5,
      isDeload: false,
      vitalsAdapted: false,
      workouts: [
        {
          dayLabel: 'Di',
          title: 'Schwelle',
          category: 'threshold',
          estimatedDurationMin: 60,
          tss: 75,
          description: 'Test',
          rationale: 'Test',
          steps: [{ name: 'Hauptteil', durationMinutes: 40, targetWattsRange: [220, 240] }],
        },
        {
          dayLabel: 'Sa',
          title: 'Langfahrt',
          category: 'endurance',
          estimatedDurationMin: 150,
          tss: 135,
          description: 'Test',
          rationale: 'Test',
          steps: [{ name: 'GA1', durationMinutes: 150, targetWattsRange: [155, 185] }],
        },
      ],
    };

    const weekBundle = buildGarminConnectWeekBundle(mockWeek, mondayYearEnd, {
      sport: 'cycling',
      targetMode: 'power',
      ftp: 250,
    });
    assert.equal(weekBundle.items.length, 2);
    assert.equal(weekBundle.items[0].date, '2026-12-29');
    assert.equal(weekBundle.items[1].date, '2027-01-02');
  });

  test('console snippet and bookmarklet enforce connect.garmin.com origin guard and avoid innerHTML', () => {
    const sample: PlannedWorkout = {
      dayLabel: 'Mi',
      title: 'GA1 Grundlage',
      category: 'endurance',
      estimatedDurationMin: 60,
      tss: 55,
      description: 'Lockeres Grundlagentraining',
      rationale: 'Aerobe Basis',
      steps: [{ name: 'GA1', durationMinutes: 60, targetWattsRange: [150, 180] }],
    };
    const bundle = buildGarminConnectSingleBundle(sample, '2026-12-09', {
      sport: 'cycling',
      targetMode: 'power',
      ftp: 240,
    });
    const snippet = generateGarminConnectConsoleSnippet(bundle);
    assert.ok(snippet.includes("location.protocol !== 'https:' || location.hostname !== 'connect.garmin.com'"));
    assert.ok(snippet.includes('items.length > 21'));
    assert.ok(snippet.includes('Array.isArray(item.workout.workoutSegments)'));
    assert.ok(snippet.includes('/gc-api/workout-service/workout'));
    assert.ok(snippet.includes('/gc-api/workout-service/schedule/'));
    assert.ok(snippet.includes('2026-12-09'));

    const bookmarklet = generateGarminConnectBookmarkletHref();
    assert.ok(bookmarklet.startsWith('javascript:'));
    assert.ok(bookmarklet.includes("location.protocol!=='https:'||location.hostname!=='connect.garmin.com'"));
    assert.ok(bookmarklet.includes('items.length>21'));
    assert.ok(bookmarklet.includes('Array.isArray(it.workout.workoutSegments)'));
    assert.ok(!bookmarklet.includes('innerHTML'), 'bookmarklet must use safe textContent instead of innerHTML');
  });

  test('sanitizes downloaded Garmin JSON filenames safely', () => {
    assert.equal(
      sanitizeGarminJsonFilename('Rønnestad 30/15s · Übung ../test'),
      'Garmin_Roennestad_30_15s_Uebung_test.json'
    );
    assert.equal(sanitizeGarminJsonFilename(''), 'Garmin_Workout.json');
  });

  console.log(`  ✅ Garmin Connect Paste Kit Tests: ${passed} passed, ${failed} failed.`);
  return failed === 0;
}
