import {
  PlannedWorkout,
  WorkoutStep,
  TrainingVitalsSnapshot,
  TrainingTidPreference,
  computeKarvonenBpmRange,
  computeRunningPaceTargets,
  formatPaceMinPerKm,
} from './trainingPlanEngine';
import { isCyclingType, isEBikeType, isRunningType, isStopWatchType, isStrictRunningType } from './gpxUtils';

export type DailySportChoice = 'auto' | 'running' | 'cycling';
export type DailyTimeBudgetMin = 'auto' | 30 | 45 | 60 | 90 | 120;
export type DailyFeelChoice = 'auto' | 'fresh' | 'normal' | 'tired';
export type DailyIntensityLevel = 'rest' | 'easy' | 'endurance' | 'threshold' | 'vo2max';

export interface DailyActivitySummary {
  date: string;
  type?: string;
  name?: string;
  distance?: number;
  duration?: number;
  ascent?: number;
  tss?: number;
  avg_hr?: number;
  ifScore?: number;
}

export interface DailyFactorAssessment {
  label: string;
  value: string;
  impact: 'positive' | 'neutral' | 'caution' | 'limit';
  detail: string;
}

export interface DailyWorkoutOption {
  label: string;
  sport: 'running' | 'cycling';
  intensityLevel: DailyIntensityLevel;
  zoneBadge: string;
  tone: 'slate' | 'sky' | 'emerald' | 'amber' | 'rose';
  estimatedRecoveryHours: number;
  workout: PlannedWorkout;
  targetIf: number;
  rpeRange: [number, number];
}

export interface DailyWorkoutInput {
  now?: Date;
  requestedSport: DailySportChoice;
  timeBudgetMin: DailyTimeBudgetMin;
  userFeel: DailyFeelChoice;
  useVitalsAdaptation: boolean;
  goal: {
    sport: 'running' | 'cycling';
    distanceKm: number;
    elevationM: number;
    phase?: string;
    isHillyGoal?: boolean;
  };
  athlete: {
    ftp: number;
    estimatedFtp?: number | null;
    weightKg: number;
    age: number;
    maxHr: number;
    rhrBaseline: number;
    estimatedVdot?: number | null;
    recentAvgRunningPaceSecKm?: number | null;
  };
  load: {
    ctl: number;
    atl: number;
    tsb: number;
    acwr: number;
    monotony?: number | null;
    z3GreyZonePct?: number;
  };
  recentActivities: DailyActivitySummary[];
  vitals?: TrainingVitalsSnapshot | null;
  tidPreference?: TrainingTidPreference;
  polarization8020?: {
    lowPct: number;
    moderatePct: number;
    highPct: number;
    status: string;
  };
}

export interface DailyWorkoutRecommendation {
  resolvedSport: 'running' | 'cycling';
  sportReason: string;
  dailyReadinessScore: number;
  intensityLevel: DailyIntensityLevel;
  intensityLabel: string;
  zoneBadge: string;
  tone: 'slate' | 'sky' | 'emerald' | 'amber' | 'rose';
  rpeRange: [number, number];
  targetIf: number;
  estimatedRecoveryHours: number;
  headline: string;
  factors: DailyFactorAssessment[];
  recentSummary: {
    hoursSinceLastHardSession: number | null;
    yesterdayTss: number;
    last48hTss: number;
    consecutiveTrainingDays: number;
    last7dHardSessionCount: number;
    daysSinceLastSession: number | null;
  };
  primaryWorkout: PlannedWorkout;
  alternatives: DailyWorkoutOption[];
}

export interface StepVisualSegment {
  label: string;
  minutes: number;
  heightPct: number;
  colorClass: string;
  isRest: boolean;
}

const INTENSITY_ORDER: DailyIntensityLevel[] = ['rest', 'easy', 'endurance', 'threshold', 'vo2max'];

function clampIntensityCap(level: DailyIntensityLevel, cap: DailyIntensityLevel): DailyIntensityLevel {
  const idx = INTENSITY_ORDER.indexOf(level);
  const capIdx = INTENSITY_ORDER.indexOf(cap);
  return INTENSITY_ORDER[Math.min(idx, capIdx)];
}

function stepIntensityUp(level: DailyIntensityLevel): DailyIntensityLevel {
  const idx = INTENSITY_ORDER.indexOf(level);
  return INTENSITY_ORDER[Math.min(INTENSITY_ORDER.length - 1, idx + 1)];
}

function stepIntensityDown(level: DailyIntensityLevel, by = 1): DailyIntensityLevel {
  const idx = INTENSITY_ORDER.indexOf(level);
  return INTENSITY_ORDER[Math.max(0, idx - by)];
}

const LEVEL_META: Record<
  DailyIntensityLevel,
  {
    label: string;
    zoneBadge: string;
    tone: 'slate' | 'sky' | 'emerald' | 'amber' | 'rose';
    rpeRange: [number, number];
    targetIf: number;
    recoveryHours: number;
    defaultDurationMin: { running: number; cycling: number };
  }
> = {
  rest: {
    label: 'Ruhetag / Aktive Erholung',
    zoneBadge: 'Z1 · Regenerativ',
    tone: 'rose',
    rpeRange: [1, 2],
    targetIf: 0.52,
    recoveryHours: 8,
    defaultDurationMin: { running: 25, cycling: 30 },
  },
  easy: {
    label: 'Locker / Erholungslauf/-fahrt',
    zoneBadge: 'Z1–Z2 · Locker',
    tone: 'sky',
    rpeRange: [3, 4],
    targetIf: 0.64,
    recoveryHours: 14,
    defaultDurationMin: { running: 35, cycling: 45 },
  },
  endurance: {
    label: 'Aerobe Grundlage (GA1)',
    zoneBadge: 'Z2 · Ausdauer',
    tone: 'emerald',
    rpeRange: [4, 5],
    targetIf: 0.72,
    recoveryHours: 20,
    defaultDurationMin: { running: 50, cycling: 70 },
  },
  threshold: {
    label: 'Tempo / Schwelle (GA2–EB)',
    zoneBadge: 'Z3–Z4 · Schwelle',
    tone: 'amber',
    rpeRange: [6, 7],
    targetIf: 0.86,
    recoveryHours: 32,
    defaultDurationMin: { running: 50, cycling: 65 },
  },
  vo2max: {
    label: 'Hochintensiv / VO2max-Reiz',
    zoneBadge: 'Z5 · VO2max',
    tone: 'amber',
    rpeRange: [8, 9],
    targetIf: 0.94,
    recoveryHours: 42,
    defaultDurationMin: { running: 48, cycling: 60 },
  },
};

function toLocalDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseLocalDateMs(raw: string): number {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return NaN;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T12:00:00` : trimmed;
  return new Date(iso).getTime();
}

function shiftCalendarDays(ref: Date, deltaDays: number): Date {
  return new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + deltaDays, 12, 0, 0);
}

function computeStepWeightedTss(steps: WorkoutStep[], sport: 'running' | 'cycling', fallbackFtp: number): number {
  let totalMin = 0;
  let weightedPower4 = 0;
  let weightedHr2 = 0;
  const safeFtp = Math.max(80, fallbackFtp || 250);

  for (const st of steps) {
    const reps = st.reps && st.reps > 1 ? st.reps : 1;
    const workMin = st.durationMinutes * reps;
    const restMin = st.restDurationMinutes && reps > 1 ? st.restDurationMinutes * (reps - 1) : 0;
    const stepIf =
      sport === 'cycling' && (st.targetFtpPercent || st.targetWattsRange)
        ? st.targetFtpPercent
          ? st.targetFtpPercent / 100
          : ((st.targetWattsRange![0] + st.targetWattsRange![1]) / 2) / safeFtp
        : st.targetHrrPercent
          ? Math.max(0.45, Math.min(1.14, st.targetHrrPercent / 88))
          : 0.68;

    totalMin += workMin + restMin;
    weightedPower4 += workMin * Math.pow(stepIf, 4) + restMin * Math.pow(0.5, 4);
    weightedHr2 += workMin * stepIf * stepIf + restMin * 0.5 * 0.5;
  }

  const denom = Math.max(1, totalMin);
  const effIf = sport === 'cycling' ? Math.pow(weightedPower4 / denom, 0.25) : Math.sqrt(weightedHr2 / denom);
  return Math.max(8, Math.round((denom / 60) * effIf * effIf * 100));
}

function computeTotalWorkoutMinutes(steps: WorkoutStep[]): number {
  return Math.round(
    steps.reduce((sum, st) => {
      const reps = st.reps && st.reps > 1 ? st.reps : 1;
      const workMin = st.durationMinutes * reps;
      const restMin = st.restDurationMinutes && reps > 1 ? st.restDurationMinutes * (reps - 1) : 0;
      return sum + workMin + restMin;
    }, 0)
  );
}

function formatDailyFuelingSummary(
  durationMin: number,
  intensityFactor: number,
  sport: 'running' | 'cycling'
): string {
  const safeMin = Math.max(10, durationMin);
  const safeIf = Math.max(0.45, Math.min(1.25, intensityFactor));
  let carbsPerHourG = 0;
  if (safeMin < 45 || (safeMin < 60 && safeIf < 0.78)) {
    carbsPerHourG = 0;
  } else if (safeMin <= 75) {
    carbsPerHourG = safeIf >= 0.84 ? 40 : 30;
  } else if (safeMin <= 120) {
    const raw = safeIf >= 0.84 ? 70 : safeIf >= 0.74 ? 55 : 45;
    carbsPerHourG = sport === 'running' ? Math.min(60, raw) : raw;
  } else {
    const raw = safeIf >= 0.8 ? 90 : 75;
    carbsPerHourG = sport === 'running' ? Math.min(70, raw) : raw;
  }
  const baseFluid = sport === 'cycling' ? 600 : 520;
  const bonusFluid = safeIf >= 0.85 ? 160 : safeIf >= 0.74 ? 90 : 0;
  const fluidMl = Math.round((baseFluid + bonusFluid) / 50) * 50;
  if (carbsPerHourG === 0) return `0 g KH/h · ${fluidMl} ml/h Wasser/Elektrolyte`;
  const totalG = Math.round(carbsPerHourG * (safeMin / 60));
  return `${carbsPerHourG} g KH/h (${totalG} g ges.) · ${fluidMl} ml/h`;
}

function buildDailyWorkout(params: {
  sport: 'running' | 'cycling';
  level: DailyIntensityLevel;
  timeBudgetMin: DailyTimeBudgetMin;
  effectiveFtp: number;
  maxHr: number;
  effectiveRhr: number;
  runningPaces: ReturnType<typeof computeRunningPaceTargets>;
  estSpeedKmh: number;
  isHillyGoal: boolean;
  headlineReason: string;
  vo2Protocol?: 'ronnestad' | 'seiler';
  tidPreference?: TrainingTidPreference;
}): PlannedWorkout {
  const {
    sport,
    level,
    timeBudgetMin,
    effectiveFtp,
    maxHr,
    effectiveRhr,
    runningPaces,
    estSpeedKmh,
    isHillyGoal,
    headlineReason,
    vo2Protocol = 'ronnestad',
    tidPreference = 'adaptive',
  } = params;

  const meta = LEVEL_META[level];
  const targetTotalMin =
    timeBudgetMin === 'auto' ? meta.defaultDurationMin[sport] : Math.max(20, Math.min(180, timeBudgetMin));

  const makeStep = (cfg: {
    name: string;
    phase?: WorkoutStep['phase'];
    durationMinutes: number;
    reps?: number;
    restDurationMinutes?: number;
    ftpPct?: number;
    hrrLow: number;
    hrrHigh: number;
    paceSecKm?: number;
  }): WorkoutStep => {
    const hrr = computeKarvonenBpmRange(cfg.hrrLow, cfg.hrrHigh, maxHr, effectiveRhr);
    const midHrrPct = Math.round(((cfg.hrrLow + cfg.hrrHigh) / 2) * 100);
    const wattsMid = cfg.ftpPct ? Math.round((effectiveFtp * cfg.ftpPct) / 100) : undefined;
    const wattsRange: [number, number] | undefined = wattsMid
      ? [Math.round(wattsMid * 0.94), Math.round(wattsMid * 1.06)]
      : undefined;
    const paceRange: [number, number] | undefined = cfg.paceSecKm
      ? [Math.max(170, Math.round(cfg.paceSecKm * 0.97)), Math.round(cfg.paceSecKm * 1.04)]
      : undefined;

    return {
      name: cfg.name,
      phase: cfg.phase,
      durationMinutes: Math.max(0.25, Math.round(cfg.durationMinutes * 100) / 100),
      reps: cfg.reps,
      restDurationMinutes: cfg.restDurationMinutes,
      targetFtpPercent: cfg.ftpPct,
      targetWattsRange: wattsRange,
      targetHrrPercent: midHrrPct,
      targetHrPercent: Math.round((hrr.midBpm / Math.max(1, maxHr)) * 100),
      targetHrBpmRange: [hrr.lowBpm, hrr.highBpm],
      targetPaceRangeSecKm: paceRange,
    };
  };

  let steps: WorkoutStep[] = [];
  let title = '';
  let category: PlannedWorkout['category'] = 'endurance';
  let description = '';
  let scientificBasis = '';

  const warmupMin = targetTotalMin <= 35 ? 6 : targetTotalMin <= 50 ? 10 : 12;
  const cooldownMin = targetTotalMin <= 35 ? 5 : 8;
  const mainBudget = Math.max(10, targetTotalMin - warmupMin - cooldownMin);

  if (level === 'rest') {
    category = 'recovery';
    const flushMin = Math.min(40, targetTotalMin);
    title =
      sport === 'cycling'
        ? `Aktive Z1-Erholungsfahrt (${flushMin} Min)`
        : `Regenerations-Spaziergang / Lockerer Z1-Jog (${flushMin} Min)`;
    description =
      'Vollständiger Ruhetag empfohlen — falls du dich bewegen möchtest, maximal sehr lockere Durchblutung im tiefen Z1 ohne Laktat- oder Sehnenstress.';
    scientificBasis = 'Autonome Regeneration (Plews / Walsh) · Parasympathische Erholung & Glykogen-Resynthese';
    steps = [
      makeStep({
        name: 'Aktive Z1 Erholung (oder Pause)',
        phase: 'recovery',
        durationMinutes: flushMin,
        ftpPct: 48,
        hrrLow: 0.45,
        hrrHigh: 0.56,
        paceSecKm: runningPaces.easySecKm + 30,
      }),
    ];
  } else if (level === 'easy') {
    category = 'recovery';
    title =
      sport === 'cycling'
        ? `Lockere GA1-Regenerationsrunde (${targetTotalMin} Min)`
        : `Lockerer Erholungslauf (${targetTotalMin} Min)`;
    description =
      'Durchblutungsfördernde Bewegung unterhalb der aeroben Schwelle zur Beschleunigung der Erholung nach vorangegangener Belastung.';
    scientificBasis = 'Seiler Low-Intensity Recovery · Laktat-Clearance & aktive Kapillar-Durchblutung';
    steps = [
      makeStep({
        name: 'Einrollen / Einlaufen (Z1)',
        phase: 'warmup',
        durationMinutes: warmupMin,
        ftpPct: 52,
        hrrLow: 0.50,
        hrrHigh: 0.58,
        paceSecKm: runningPaces.easySecKm + 20,
      }),
      makeStep({
        name: 'Lockeres Grundtempo (Z1–Z2)',
        phase: 'work',
        durationMinutes: mainBudget,
        ftpPct: 60,
        hrrLow: 0.56,
        hrrHigh: 0.65,
        paceSecKm: runningPaces.easySecKm + 10,
      }),
      makeStep({
        name: 'Ausfahren / Auslaufen',
        phase: 'cooldown',
        durationMinutes: cooldownMin,
        ftpPct: 48,
        hrrLow: 0.48,
        hrrHigh: 0.56,
        paceSecKm: runningPaces.easySecKm + 25,
      }),
    ];
  } else if (level === 'endurance') {
    category = 'endurance';
    const isPyramidalTempo = tidPreference === 'pyramidal' && mainBudget >= 30;
    const includeStrides = !isPyramidalTempo && mainBudget >= 28;
    const tempoReserveMin = isPyramidalTempo ? Math.min(18, Math.round(mainBudget * 0.3)) : 0;
    const stridesReserveMin = includeStrides ? 4 : 0;
    const ga1Min = Math.max(15, mainBudget - stridesReserveMin - tempoReserveMin);
    title =
      isPyramidalTempo
        ? `Pyramidale Basis + GA2-Tempo (${targetTotalMin} Min)`
        : sport === 'cycling'
          ? includeStrides
            ? `Durability GA1 + 4×20s Antritte (${targetTotalMin} Min)`
            : `Stabile GA1 Grundlagenfahrt (${targetTotalMin} Min)`
          : includeStrides
            ? `GA1 Grundlage + 4×20s Steigerungen (${targetTotalMin} Min)`
            : `Ruhiger GA1 Ausdauerlauf (${targetTotalMin} Min)`;
    description =
      isPyramidalTempo
        ? 'Ausdauerblock mit kontrolliertem Tempoteil (GA2/Z3) im pyramidalen Belastungsaufbau.'
        : 'Strikter Fettstoffwechsel- und Kapillarisierungsreiz im sauberen Zone-2-Korridor (keine Grey-Zone-Beschleunigungen), abgeschlossen mit kurzen neuromuskulären Reizen.';
    scientificBasis = 'Seiler 80/20 & Maunder Durability (2021) · Mitochondriale Dichte + Lauf-/Trittökonomie';
    steps = [
      makeStep({
        name: 'Warm-up (Z1–Z2)',
        phase: 'warmup',
        durationMinutes: warmupMin,
        ftpPct: 56,
        hrrLow: 0.54,
        hrrHigh: 0.63,
        paceSecKm: runningPaces.easySecKm + 15,
      }),
      makeStep({
        name: 'Aerobe Grundlage GA1 (Z2)',
        phase: 'work',
        durationMinutes: ga1Min,
        ftpPct: 67,
        hrrLow: 0.62,
        hrrHigh: 0.71,
        paceSecKm: runningPaces.easySecKm,
      }),
      ...(isPyramidalTempo
        ? [
            makeStep({
              name: 'Kontrolliertes GA2-Tempo (Z3)',
              phase: 'work',
              durationMinutes: tempoReserveMin,
              ftpPct: 80,
              hrrLow: 0.73,
              hrrHigh: 0.79,
              paceSecKm: runningPaces.marathonSecKm,
            }),
          ]
        : []),
      ...(includeStrides
        ? [
            makeStep({
              name: sport === 'cycling' ? 'Neuromuskuläre Antritte (20s)' : 'Steigerungsläufe (20s)',
              phase: 'work',
              durationMinutes: 0.33,
              reps: 4,
              restDurationMinutes: 0.75,
              ftpPct: 120,
              hrrLow: 0.80,
              hrrHigh: 0.90,
              paceSecKm: runningPaces.intervalSecKm,
            }),
          ]
        : []),
      makeStep({
        name: 'Cool-down (Z1)',
        phase: 'cooldown',
        durationMinutes: cooldownMin,
        ftpPct: 50,
        hrrLow: 0.50,
        hrrHigh: 0.58,
        paceSecKm: runningPaces.easySecKm + 20,
      }),
    ];
  } else if (level === 'threshold') {
    const thresholdFtp = tidPreference === 'polarized' ? 95 : 91;
    const threshTitle = tidPreference === 'polarized' ? 'Polarisierte LT2-Schwelle' : 'Norwegische LT2-Schwelle';
    if (sport === 'cycling' && isHillyGoal) {
      category = 'climbing';
      const restMin = 1.5;
      const workMin = targetTotalMin <= 40 ? 6 : 8;
      const reps = Math.max(2, Math.min(5, Math.floor((mainBudget + restMin) / (workMin + restMin))));
      title = `Norwegische Berg-Schwelle ${reps}×${workMin}m`;
      description = `Kontrollierte Berg-LT2-Blöcke (89–92% FTP, 70–75 rpm am Berg) mit kurzen 90s-Pausen für hohe Schwellenzeit ohne Überzocken.`;
      scientificBasis = 'Norwegisches LT2-Modell (Tjelta / Casado) · Hohes Schwellenvolumen bei kontrolliertem Laktat';
      steps = [
        makeStep({
          name: 'Warm-up (GA1)',
          durationMinutes: warmupMin,
          ftpPct: 58,
          hrrLow: 0.56,
          hrrHigh: 0.65,
        }),
        makeStep({
          name: 'Berg-LT2 Schwelle (70 rpm)',
          durationMinutes: workMin,
          reps,
          restDurationMinutes: restMin,
          ftpPct: 90,
          hrrLow: 0.78,
          hrrHigh: 0.86,
        }),
        makeStep({
          name: 'Ausfahren (Z1)',
          durationMinutes: cooldownMin,
          ftpPct: 52,
          hrrLow: 0.50,
          hrrHigh: 0.59,
        }),
      ];
    } else if (sport === 'cycling') {
      category = 'threshold';
      const restMin = 1.5;
      const workMin = targetTotalMin <= 40 ? 6 : 8;
      const reps = Math.max(2, Math.min(5, Math.floor((mainBudget + restMin) / (workMin + restMin))));
      title = `${threshTitle} ${reps}×${workMin}m`;
      description = `Kontrolliertes Schwellenvolumen bei ${thresholdFtp - 2}–${thresholdFtp + 2}% FTP (${effectiveFtp} W Basis) mit kurzen 90s-Rollpausen im 2.5–3.5 mmol/L Laktat-Korridor.`;
      scientificBasis = 'Norwegisches LT2-Modell (Tjelta / Casado 2022) · Maximale mitochondriale Anpassung ohne Ausbrennen';
      steps = [
        makeStep({
          name: 'Warm-up (GA1 Progressiv)',
          phase: 'warmup',
          durationMinutes: warmupMin,
          ftpPct: 60,
          hrrLow: 0.56,
          hrrHigh: 0.66,
        }),
        makeStep({
          name: 'LT2 Kontroll-Schwelle (Z4)',
          phase: 'work',
          durationMinutes: workMin,
          reps,
          restDurationMinutes: restMin,
          ftpPct: thresholdFtp,
          hrrLow: 0.80,
          hrrHigh: 0.88,
        }),
        makeStep({
          name: 'Cool-down (Z1)',
          phase: 'cooldown',
          durationMinutes: cooldownMin,
          ftpPct: 52,
          hrrLow: 0.50,
          hrrHigh: 0.58,
        }),
      ];
    } else {
      category = 'threshold';
      const restMin = 1.5;
      const workMin = targetTotalMin <= 40 ? 5 : 6;
      const reps = Math.max(2, Math.min(5, Math.floor((mainBudget + restMin) / (workMin + restMin))));
      title = `Norwegische LT2-Schwelle ${reps}×${workMin}m`;
      description = `Kontrolliertes Schwellentempo (${formatPaceMinPerKm(runningPaces.thresholdSecKm)}, ${runningPaces.sourceLabel}) mit kurzen 90s-Trabpausen zur Steigerung der Laktat-Clearance.`;
      scientificBasis = 'Norwegisches LT2-Modell (Casado / Tjelta) · Hohes Schwellenvolumen bei geringer Sehnenlast';
      steps = [
        makeStep({
          name: 'Einlaufen (GA1)',
          durationMinutes: warmupMin,
          hrrLow: 0.56,
          hrrHigh: 0.66,
          paceSecKm: runningPaces.easySecKm,
        }),
        makeStep({
          name: 'LT2 Schwellenblock (Z4)',
          durationMinutes: workMin,
          reps,
          restDurationMinutes: restMin,
          hrrLow: 0.79,
          hrrHigh: 0.87,
          paceSecKm: runningPaces.thresholdSecKm,
        }),
        makeStep({
          name: 'Auslaufen (Locker)',
          durationMinutes: cooldownMin,
          hrrLow: 0.52,
          hrrHigh: 0.60,
          paceSecKm: runningPaces.easySecKm + 15,
        }),
      ];
    }
  } else {
    // vo2max — Rønnestad 30/15s (primary) or Seiler 4×4m (alternative)
    category = 'intensity';
    if (vo2Protocol === 'ronnestad') {
      const twoSeries = mainBudget >= 22;
      const repsPerSeries = twoSeries
        ? Math.max(8, Math.min(13, Math.floor((mainBudget - 4) / 2 / 0.75)))
        : Math.max(8, Math.min(13, Math.floor(mainBudget / 0.75)));
      const seriesLabel = twoSeries ? `2×(${repsPerSeries}×30/15s)` : `${repsPerSeries}×30/15s`;

      if (sport === 'cycling') {
        title = `Rønnestad VO2max ${seriesLabel}`;
        description = `Hochwirksame 30s-Intervalle bei 116–120% FTP mit 15s lockerer Pause halten Herzfrequenz & Sauerstoffaufnahme dauerhaft >90% VO2max.`;
        scientificBasis = 'Rønnestad et al. (2020, Scand J Med Sci Sports) · Höhere VO2max-Zuwächse als klassische Langintervalle';
        steps = [
          makeStep({
            name: 'Warm-up + 2×20s Antritte',
            durationMinutes: warmupMin,
            ftpPct: 60,
            hrrLow: 0.56,
            hrrHigh: 0.67,
          }),
          makeStep({
            name: 'Rønnestad Serie 1 (30/15s)',
            durationMinutes: 0.5,
            reps: repsPerSeries,
            restDurationMinutes: 0.25,
            ftpPct: 118,
            hrrLow: 0.87,
            hrrHigh: 0.95,
          }),
          ...(twoSeries
            ? [
                makeStep({
                  name: 'Serienpause Locker (Z1)',
                  durationMinutes: 4,
                  ftpPct: 50,
                  hrrLow: 0.48,
                  hrrHigh: 0.58,
                }),
                makeStep({
                  name: 'Rønnestad Serie 2 (30/15s)',
                  durationMinutes: 0.5,
                  reps: repsPerSeries,
                  restDurationMinutes: 0.25,
                  ftpPct: 118,
                  hrrLow: 0.87,
                  hrrHigh: 0.95,
                }),
              ]
            : []),
          makeStep({
            name: 'Cool-down (Z1)',
            durationMinutes: cooldownMin,
            ftpPct: 50,
            hrrLow: 0.50,
            hrrHigh: 0.58,
          }),
        ];
      } else {
        title = `Rønnestad 30/15s VO2max ${seriesLabel}`;
        description = `Elastische 30-Sekunden-Reize im VDOT-Intervalltempo (${formatPaceMinPerKm(runningPaces.intervalSecKm)}) mit 15s Trabpause für maximale vVO2max-Zeit.`;
        scientificBasis = 'Rønnestad / Billat 30/15s · Effiziente Zeit >90% VO2max bei kompakter Stoßbelastung';
        steps = [
          makeStep({
            name: 'Einlaufen + Lauf-ABC',
            durationMinutes: warmupMin,
            hrrLow: 0.56,
            hrrHigh: 0.66,
            paceSecKm: runningPaces.easySecKm,
          }),
          makeStep({
            name: '30/15s Serie 1 (Z5)',
            durationMinutes: 0.5,
            reps: repsPerSeries,
            restDurationMinutes: 0.25,
            hrrLow: 0.88,
            hrrHigh: 0.96,
            paceSecKm: runningPaces.intervalSecKm,
          }),
          ...(twoSeries
            ? [
                makeStep({
                  name: 'Serienpause Locker Trab',
                  durationMinutes: 4,
                  hrrLow: 0.50,
                  hrrHigh: 0.60,
                  paceSecKm: runningPaces.easySecKm + 25,
                }),
                makeStep({
                  name: '30/15s Serie 2 (Z5)',
                  durationMinutes: 0.5,
                  reps: repsPerSeries,
                  restDurationMinutes: 0.25,
                  hrrLow: 0.88,
                  hrrHigh: 0.96,
                  paceSecKm: runningPaces.intervalSecKm,
                }),
              ]
            : []),
          makeStep({
            name: 'Auslaufen',
            durationMinutes: cooldownMin,
            hrrLow: 0.52,
            hrrHigh: 0.60,
            paceSecKm: runningPaces.easySecKm + 20,
          }),
        ];
      }
    } else if (sport === 'cycling') {
      const restMin = 3;
      const workMin = targetTotalMin <= 38 ? 3 : 4;
      const reps = Math.max(3, Math.min(6, Math.floor((mainBudget + restMin) / (workMin + restMin))));
      title = `Seiler VO2max-Intervalle ${reps}×${workMin}m`;
      description = `Maximale Sauerstoffaufnahme-Steigerung bei 110–116% FTP — gleichmäßiges Pacing über alle Wiederholungen.`;
      scientificBasis = 'Seiler et al. · Klassisches 4×4- bis 4×8-Protokoll für maximale aerobe Kapazität';
      steps = [
        makeStep({
          name: 'Warm-up + 2×20s Antritte',
          durationMinutes: warmupMin,
          ftpPct: 60,
          hrrLow: 0.56,
          hrrHigh: 0.67,
        }),
        makeStep({
          name: 'VO2max Intervall (113% FTP)',
          durationMinutes: workMin,
          reps,
          restDurationMinutes: restMin,
          ftpPct: 113,
          hrrLow: 0.86,
          hrrHigh: 0.94,
        }),
        makeStep({
          name: 'Cool-down (Z1)',
          durationMinutes: cooldownMin,
          ftpPct: 50,
          hrrLow: 0.50,
          hrrHigh: 0.58,
        }),
      ];
    } else {
      const restMin = 2.5;
      const workMin = targetTotalMin <= 38 ? 2 : 3;
      const reps = Math.max(3, Math.min(6, Math.floor((mainBudget + restMin) / (workMin + restMin))));
      title = `Seiler VO2max-Intervalle ${reps}×${workMin}m`;
      description = `Schnelle aerobe Spitzenreize im VDOT-Intervalltempo (${formatPaceMinPerKm(runningPaces.intervalSecKm)}) mit Trabpausen.`;
      scientificBasis = 'Seiler et al. · Kontrollierte Langintervalle für maximale VO2max-Auslastung';
      steps = [
        makeStep({
          name: 'Einlaufen + Lauf-ABC',
          durationMinutes: warmupMin,
          hrrLow: 0.56,
          hrrHigh: 0.66,
          paceSecKm: runningPaces.easySecKm,
        }),
        makeStep({
          name: 'VO2max Intervall (Z5)',
          durationMinutes: workMin,
          reps,
          restDurationMinutes: restMin,
          hrrLow: 0.87,
          hrrHigh: 0.95,
          paceSecKm: runningPaces.intervalSecKm,
        }),
        makeStep({
          name: 'Auslaufen',
          durationMinutes: cooldownMin,
          hrrLow: 0.52,
          hrrHigh: 0.60,
          paceSecKm: runningPaces.easySecKm + 20,
        }),
      ];
    }
  }

  const totalBeforePad = computeTotalWorkoutMinutes(steps);
  if (timeBudgetMin !== 'auto' && level !== 'rest' && targetTotalMin - totalBeforePad >= 8) {
    const extraAerobMin = Math.round(targetTotalMin - totalBeforePad);
    const coolIdx = Math.max(1, steps.length - 1);
    const aerobPad = makeStep({
      name: sport === 'cycling' ? 'Aerobe GA1-Verlängerung (Z2)' : 'Ruhiges GA1-Auslaufen (Z2)',
      phase: 'work',
      durationMinutes: extraAerobMin,
      ftpPct: 65,
      hrrLow: 0.60,
      hrrHigh: 0.70,
      paceSecKm: runningPaces.easySecKm,
    });
    steps.splice(coolIdx, 0, aerobPad);
  }

  const totalMin = Math.max(15, computeTotalWorkoutMinutes(steps));
  const tss = computeStepWeightedTss(steps, sport, effectiveFtp);
  const effectiveIf = Math.max(0.45, Math.min(1.2, Math.sqrt(tss / (Math.max(0.2, totalMin / 60) * 100))));
  const estWorkoutSpeed =
    sport === 'cycling'
      ? Math.max(16, estSpeedKmh * (level === 'threshold' || level === 'vo2max' ? 1.03 : 0.9))
      : 3600 / (level === 'threshold' ? runningPaces.thresholdSecKm : runningPaces.easySecKm);
  const targetDistanceKm = Number(((totalMin / 60) * estWorkoutSpeed).toFixed(1));
  const fuelingSummary = formatDailyFuelingSummary(totalMin, effectiveIf, sport);

  return {
    dayLabel: 'Heute',
    title,
    category,
    description,
    rationale: headlineReason,
    scientificBasis,
    fuelingSummary,
    tss,
    estimatedDurationMin: totalMin,
    targetDistanceKm: level === 'rest' ? undefined : targetDistanceKm,
    steps,
  };
}

export function getWorkoutStepVisuals(
  workout: PlannedWorkout,
  sport: 'running' | 'cycling',
  ftp: number,
  maxHr: number,
  rhr: number
): StepVisualSegment[] {
  const segments: StepVisualSegment[] = [];
  const safeFtp = Math.max(80, ftp || 250);
  const safeMaxHr = Math.max(120, maxHr || 185);
  const safeRhr = Math.max(35, Math.min(safeMaxHr - 30, rhr || 55));

  const classifyPctToStyle = (
    intensityNorm: number,
    isRest: boolean,
    isHrrScale: boolean
  ): { heightPct: number; colorClass: string } => {
    if (isRest) return { heightPct: 28, colorClass: 'bg-sky-400 dark:bg-sky-500' };
    if (isHrrScale) {
      if (intensityNorm < 0.58) return { heightPct: 28, colorClass: 'bg-sky-400 dark:bg-sky-500' };
      if (intensityNorm < 0.72) return { heightPct: 48, colorClass: 'bg-emerald-500' };
      if (intensityNorm < 0.80) return { heightPct: 68, colorClass: 'bg-amber-400 dark:bg-amber-500' };
      if (intensityNorm < 0.88) return { heightPct: 86, colorClass: 'bg-orange-500' };
      return { heightPct: 100, colorClass: 'bg-rose-500' };
    }
    if (intensityNorm < 0.56) return { heightPct: 28, colorClass: 'bg-sky-400 dark:bg-sky-500' };
    if (intensityNorm < 0.76) return { heightPct: 48, colorClass: 'bg-emerald-500' };
    if (intensityNorm < 0.90) return { heightPct: 68, colorClass: 'bg-amber-400 dark:bg-amber-500' };
    if (intensityNorm < 1.05) return { heightPct: 86, colorClass: 'bg-orange-500' };
    return { heightPct: 100, colorClass: 'bg-rose-500' };
  };

  const getNormIntensity = (step: WorkoutStep): { value: number; isHrrScale: boolean } => {
    if (sport === 'cycling' && (step.targetFtpPercent || step.targetWattsRange)) {
      const pct = step.targetFtpPercent
        ? step.targetFtpPercent / 100
        : ((step.targetWattsRange![0] + step.targetWattsRange![1]) / 2) / safeFtp;
      return { value: Math.max(0.4, Math.min(1.25, pct)), isHrrScale: false };
    }
    if (step.targetHrrPercent) return { value: step.targetHrrPercent / 100, isHrrScale: true };
    if (step.targetHrBpmRange) {
      const mid = (step.targetHrBpmRange[0] + step.targetHrBpmRange[1]) / 2;
      return { value: (mid - safeRhr) / Math.max(30, safeMaxHr - safeRhr), isHrrScale: true };
    }
    if (step.targetHrPercent) return { value: step.targetHrPercent / 100, isHrrScale: true };
    return { value: 0.65, isHrrScale: true };
  };

  for (const step of workout.steps) {
    const reps = step.reps && step.reps > 1 ? step.reps : 1;
    const norm = getNormIntensity(step);
    const visual = classifyPctToStyle(
      norm.value,
      step.phase === 'recovery' || step.name.toLowerCase().includes('erhol'),
      norm.isHrrScale
    );
    if (reps > 1) {
      for (let r = 0; r < reps; r++) {
        segments.push({
          label: `${step.name} ${r + 1}/${reps}`,
          minutes: step.durationMinutes,
          ...visual,
          isRest: false,
        });
        if (step.restDurationMinutes && step.restDurationMinutes > 0 && r < reps - 1) {
          segments.push({
            label: 'Pause (Z1)',
            minutes: step.restDurationMinutes,
            heightPct: 24,
            colorClass: 'bg-slate-300 dark:bg-slate-600',
            isRest: true,
          });
        }
      }
    } else {
      segments.push({
        label: step.name,
        minutes: step.durationMinutes,
        ...visual,
        isRest: step.name.toLowerCase().includes('pause') || step.name.toLowerCase().includes('erhol'),
      });
    }
  }

  return segments;
}

export function suggestDailyWorkout(input: DailyWorkoutInput): DailyWorkoutRecommendation {
  const now = input.now ? new Date(input.now) : new Date();
  const nowMs = now.getTime();
  const { goal, athlete, load, recentActivities, vitals, useVitalsAdaptation } = input;

  const safeWeight = Math.max(35, Number(athlete.weightKg) || 75);
  const safeMaxHr = Math.max(110, Math.round(athlete.maxHr || 185));
  const safeRhr = Math.max(35, Math.min(Math.max(45, safeMaxHr - 35), Math.round(athlete.rhrBaseline || 55)));
  const effectiveFtp = Math.max(80, Math.round(athlete.ftp > 0 ? athlete.ftp : athlete.estimatedFtp || 220));
  const runningPaces = computeRunningPaceTargets(athlete.estimatedVdot, athlete.recentAvgRunningPaceSecKm);

  const elevDensity = goal.distanceKm > 0 ? goal.elevationM / goal.distanceKm : 0;
  const isHillyGoal = goal.isHillyGoal ?? (elevDensity >= 15 || goal.elevationM >= 1200);
  const estSpeedKmh = Math.max(18, Math.min(34, 17 + (effectiveFtp / safeWeight) * 3.6 - elevDensity * 0.25));

  // 1. Inspect recent 14 days of activities
  const validRecent = (recentActivities || [])
    .filter((a) => a && a.date && !isStopWatchType(a.type) && !isEBikeType(a.type, a.name))
    .map((a) => {
      const ts = parseLocalDateMs(a.date);
      return { ...a, ts };
    })
    .filter((a) => Number.isFinite(a.ts) && a.ts <= nowMs + 6 * 3600 * 1000 && nowMs - a.ts <= 14 * 86400 * 1000)
    .sort((a, b) => b.ts - a.ts);

  const isHardActivity = (a: (typeof validRecent)[number]): boolean => {
    const tssVal = Number(a.tss || 0);
    const ifVal = Number(a.ifScore || 0);
    const hrVal = Number(a.avg_hr || 0);
    const hrrRatio = hrVal > 0 ? (hrVal - safeRhr) / Math.max(30, safeMaxHr - safeRhr) : 0;
    return tssVal >= 85 || ifVal >= 0.84 || (hrrRatio >= 0.80 && Number(a.duration || 0) >= 1800);
  };

  let hoursSinceLastHardSession: number | null = null;
  let lastHardIsRun = false;
  let yesterdayTss = 0;
  let last48hTss = 0;
  let last7dHardSessionCount = 0;
  let last7dRunSessions = 0;
  let last7dBikeSessions = 0;
  let last4dRunSessions = 0;
  let daysSinceLastSession: number | null = null;

  const todayKey = toLocalDayKey(now);
  const yesterdayKey = toLocalDayKey(shiftCalendarDays(now, -1));
  const activeDayKeys = new Set<string>();

  for (const act of validRecent) {
    const diffHours = Math.max(0, (nowMs - act.ts) / 3600000);
    const dayKey = toLocalDayKey(new Date(act.ts));
    activeDayKeys.add(dayKey);

    if (daysSinceLastSession === null) {
      daysSinceLastSession = Number((diffHours / 24).toFixed(1));
    }

    const actTss = Number(act.tss || 0) > 0 ? Number(act.tss) : Math.round((Number(act.duration || 0) / 3600) * 52);
    if (dayKey === yesterdayKey) {
      yesterdayTss += actTss;
    }
    if (diffHours <= 48) {
      last48hTss += actTss;
    }

    const isRun = isStrictRunningType(act.type, act.name);
    const isBike = !isRunningType(act.type, act.name) && isCyclingType(act.type, act.name);

    if (diffHours <= 7 * 24) {
      if (isRun) last7dRunSessions++;
      if (isBike) last7dBikeSessions++;
      if (isHardActivity(act)) last7dHardSessionCount++;
    }
    if (diffHours <= 4 * 24 && isRun) {
      last4dRunSessions++;
    }
    if (hoursSinceLastHardSession === null && isHardActivity(act)) {
      hoursSinceLastHardSession = Math.round(diffHours);
      lastHardIsRun = isRun;
    }
  }

  yesterdayTss = Math.round(yesterdayTss);
  last48hTss = Math.round(last48hTss);

  let consecutiveTrainingDays = 0;
  for (let dOffset = activeDayKeys.has(todayKey) ? 0 : 1; dOffset <= 14; dOffset++) {
    const checkKey = toLocalDayKey(shiftCalendarDays(now, -dOffset));
    if (activeDayKeys.has(checkKey)) {
      consecutiveTrainingDays++;
    } else {
      break;
    }
  }

  // 2. Resolve Sport (Run vs Bike vs Smart Cross-Training)
  let resolvedSport: 'running' | 'cycling' = goal.sport;
  let sportReason = '';

  if (input.requestedSport !== 'auto') {
    resolvedSport = input.requestedSport;
    sportReason =
      resolvedSport === 'running'
        ? 'Manuell gewählt: Lauftraining auf VDOT- & Karvonen-Basis.'
        : 'Manuell gewählt: Radtraining auf FTP- & Karvonen-Basis.';
  } else {
    const canBikeCrossTrain = last7dBikeSessions > 0 || athlete.ftp > 0;
    if (goal.sport === 'running' && canBikeCrossTrain && ((lastHardIsRun && hoursSinceLastHardSession !== null && hoursSinceLastHardSession < 36) || last4dRunSessions >= 3)) {
      resolvedSport = 'cycling';
      sportReason =
        'Auto Cross-Training: Nach jüngster Laufbelastung schont lockeres/aerobes Radfahren Sehnen & Gelenke bei weiterem Herz-Kreislauf-Reiz.';
    } else if (goal.sport === 'cycling' && last7dRunSessions > 0 && last7dBikeSessions === 0 && athlete.estimatedVdot) {
      resolvedSport = 'running';
      sportReason = 'Auto-Auswahl anhand deiner dominierenden Laufaktivitäten der letzten 7 Tage.';
    } else {
      resolvedSport = goal.sport;
      sportReason = `Abgestimmt auf dein aktives Ziel (${goal.sport === 'running' ? 'Laufen' : 'Radsport'}).`;
    }
  }

  // 3. Score + Transparent Factors + Intensity Cap (start from neutral base to avoid double-penalizing vitals)
  const factors: DailyFactorAssessment[] = [];
  let score = 86 + (load.tsb >= 5 ? 3 : load.tsb <= -15 ? -4 : 0);
  let hardCap: DailyIntensityLevel = 'vo2max';
  const limitReasons: string[] = [];

  // Factor A: Vitals (last night / today + 7d baseline)
  if (useVitalsAdaptation && vitals) {
    const sleepNight = vitals.sleepHoursLatest ?? vitals.sleepHoursAvg7d;
    const rhrDelta = vitals.rhrTodayDelta ?? vitals.rhr7dDelta;
    const stressVal = vitals.stressLatest ?? vitals.stressAvg7d;

    if (sleepNight !== null && sleepNight !== undefined) {
      if (sleepNight < 5.5) {
        score -= 26;
        hardCap = clampIntensityCap(hardCap, 'rest');
        limitReasons.push(`Schlaf (${sleepNight.toFixed(1)} h) kritisch`);
        factors.push({
          label: 'Schlaf (letzte Nacht / 7d)',
          value: `${sleepNight.toFixed(1)} h`,
          impact: 'limit',
          detail: 'Unter 5.5 h Schlaf — hohe Infekt-/Verletzungsgefahr bei Intensität.',
        });
      } else if (sleepNight < 6.4) {
        score -= 12;
        hardCap = clampIntensityCap(hardCap, 'endurance');
        limitReasons.push(`Kurzer Schlaf (${sleepNight.toFixed(1)} h)`);
        factors.push({
          label: 'Schlaf (letzte Nacht / 7d)',
          value: `${sleepNight.toFixed(1)} h`,
          impact: 'caution',
          detail: 'Verkürzter Schlaf dämpft intensive Intervalle.',
        });
      } else {
        score += sleepNight >= 7.6 ? 6 : 0;
        factors.push({
          label: 'Schlaf',
          value: `${sleepNight.toFixed(1)} h`,
          impact: sleepNight >= 7.5 ? 'positive' : 'neutral',
          detail: 'Ausreichende Schlafdauer für heutige Trainingsreize.',
        });
      }
    }

    if (rhrDelta !== null && rhrDelta !== undefined) {
      const rhrZ = vitals.rhrZScore;
      const isSwcLimit = (rhrZ !== null && rhrZ !== undefined && rhrZ >= 1.5) || rhrDelta >= 4.5;
      const isSwcCaution = (rhrZ !== null && rhrZ !== undefined && rhrZ >= 0.85) || rhrDelta >= 2.2;
      const swcSuffix = rhrZ !== null && rhrZ !== undefined ? ` (Z ${rhrZ >= 0 ? '+' : ''}${rhrZ.toFixed(1)})` : '';

      if (isSwcLimit) {
        score -= 24;
        hardCap = clampIntensityCap(hardCap, 'rest');
        limitReasons.push(`Ruhepuls +${rhrDelta.toFixed(1)} bpm${swcSuffix}`);
        factors.push({
          label: 'Ruhepuls vs. 30d-SWC',
          value: `+${rhrDelta.toFixed(1)} bpm${swcSuffix}`,
          impact: 'limit',
          detail: 'Signifikant über individueller 30d-Baseline (Plews SWC) — Ruhetag oder nur Z1 sinnvoll.',
        });
      } else if (isSwcCaution) {
        score -= 10;
        hardCap = clampIntensityCap(hardCap, 'endurance');
        factors.push({
          label: 'Ruhepuls vs. 30d-SWC',
          value: `+${rhrDelta.toFixed(1)} bpm${swcSuffix}`,
          impact: 'caution',
          detail: 'Leicht über individueller Baseline: heute maximal aerobe Z2/Z1-Last.',
        });
      } else {
        score += rhrDelta <= -0.5 ? 4 : 0;
        factors.push({
          label: 'Ruhepuls vs. 30d-SWC',
          value: `${rhrDelta >= 0 ? '+' : ''}${rhrDelta.toFixed(1)} bpm${swcSuffix}`,
          impact: rhrDelta <= 0.5 ? 'positive' : 'neutral',
          detail: 'Vegetatives System stabil innerhalb der individuellen Schwankungsbreite.',
        });
      }
    }

    if (vitals.bodyBattery !== null && vitals.bodyBattery !== undefined) {
      const bbLabel = vitals.bodyBatterySource === 'manual' ? 'Body Battery (Uhr)' : 'Energie-Reserve';
      if (vitals.bodyBattery < 30) {
        score -= 22;
        hardCap = clampIntensityCap(hardCap, 'rest');
        limitReasons.push(`${bbLabel} ${Math.round(vitals.bodyBattery)}/100`);
        factors.push({
          label: bbLabel,
          value: `${Math.round(vitals.bodyBattery)}/100`,
          impact: 'limit',
          detail: 'Kritisch niedrige Energiereserve — heute konsequent regenerieren.',
        });
      } else if (vitals.bodyBattery < 50) {
        score -= 10;
        hardCap = clampIntensityCap(hardCap, 'endurance');
        factors.push({
          label: bbLabel,
          value: `${Math.round(vitals.bodyBattery)}/100`,
          impact: 'caution',
          detail: 'Reduzierte Energiereserve dämpft hochintensive Intervalle auf max. GA1 (Z2).',
        });
      } else if (vitals.bodyBattery >= 78) {
        score += 4;
        factors.push({
          label: bbLabel,
          value: `${Math.round(vitals.bodyBattery)}/100`,
          impact: 'positive',
          detail: 'Hohe Energiereserve unterstützt qualitativ hochwertige Trainingsreize.',
        });
      }
    }

    if (stressVal !== null && stressVal !== undefined && stressVal > 58) {
      score -= 10;
      hardCap = clampIntensityCap(hardCap, 'easy');
      factors.push({
        label: 'Alltagsstress',
        value: `${Math.round(stressVal)}/100`,
        impact: 'caution',
        detail: 'Hoher Stress reduziert die Stress-Toleranz für Schwellenreize.',
      });
    }
  } else {
    factors.push({
      label: 'Vitaldaten',
      value: useVitalsAdaptation ? 'Keine Daten' : 'Manuell aus',
      impact: 'neutral',
      detail: useVitalsAdaptation
        ? 'Steuerung erfolgt primär über Trainingslast & Aktivitätshistorie.'
        : 'Vitaldaten-Bremse deaktiviert.',
    });
  }

  // Factor B: Longitudinal ACWR & TSB
  if (load.acwr > 1.48 || load.tsb < -25) {
    score -= 25;
    hardCap = clampIntensityCap(hardCap, 'rest');
    limitReasons.push(load.acwr > 1.48 ? `ACWR ${load.acwr.toFixed(2)}` : `TSB ${load.tsb}`);
    factors.push({
      label: 'Belastungs-Ratio (ACWR / TSB)',
      value: `${load.acwr.toFixed(2)} / TSB ${load.tsb}`,
      impact: 'limit',
      detail: 'Akute Überlastung — dringende Entlastung zur Vermeidung von Übertraining.',
    });
  } else if (load.acwr > 1.30 || load.tsb < -14) {
    score -= 12;
    hardCap = clampIntensityCap(hardCap, 'easy');
    limitReasons.push(`Ermüdungsbilanz (ACWR ${load.acwr.toFixed(2)}, TSB ${load.tsb})`);
    factors.push({
      label: 'Belastungs-Ratio (ACWR / TSB)',
      value: `${load.acwr.toFixed(2)} / TSB ${load.tsb}`,
      impact: 'caution',
      detail: 'Erhöhte akute Ermüdung: heute lockeres aerobes Training.',
    });
  } else {
    if (load.tsb >= 0 && load.acwr >= 0.8 && load.acwr <= 1.25) score += 6;
    factors.push({
      label: 'Belastungs-Ratio (ACWR / TSB)',
      value: `${load.acwr.toFixed(2)} / TSB ${load.tsb}`,
      impact: load.tsb >= -6 ? 'positive' : 'neutral',
      detail: 'Trainingslast im produktiven Sweet-Spot-Korridor.',
    });
  }

  // Factor C: Recent 48h & Hard Session Spacing
  if (hoursSinceLastHardSession !== null && hoursSinceLastHardSession < 36) {
    score -= 14;
    hardCap = clampIntensityCap(hardCap, 'easy');
    limitReasons.push(`Harte Einheit vor ${hoursSinceLastHardSession} h`);
    factors.push({
      label: 'Erholung seit letztem Hartreiz',
      value: `${hoursSinceLastHardSession} h`,
      impact: 'limit',
      detail: 'Keine Back-to-Back-Intervalle unter 36–48 h Regeneration.',
    });
  } else if (yesterdayTss >= 95 || last48hTss >= 175) {
    score -= 10;
    hardCap = clampIntensityCap(hardCap, 'endurance');
    limitReasons.push(`Vorlast ${yesterdayTss} TSS gestern`);
    factors.push({
      label: '48h-Vorbelastung',
      value: `${yesterdayTss} TSS gestern / ${last48hTss} TSS (48h)`,
      impact: 'caution',
      detail: 'Gestrige hohe Umfangslast — heute kontrollierte Z2-Grundlage ohne Druck.',
    });
  } else {
    factors.push({
      label: 'Abstand zur letzten harten Einheit',
      value: hoursSinceLastHardSession !== null ? `${hoursSinceLastHardSession} h` : 'Frisch (>14d)',
      impact: 'positive',
      detail: 'Muskulär & metabolisch wieder bereit für gezielte Reize.',
    });
  }

  // Factor D: Consecutive training streak & weekly polarization
  if (consecutiveTrainingDays >= 6) {
    score -= 16;
    hardCap = clampIntensityCap(hardCap, 'rest');
    limitReasons.push(`${consecutiveTrainingDays} Trainingstage am Stück`);
    factors.push({
      label: 'Trainingsserie',
      value: `${consecutiveTrainingDays} Tage in Folge`,
      impact: 'limit',
      detail: 'Mindestens 1 Ruhe- oder aktiver Regenerationstag pro Woche einhalten.',
    });
  } else if (last7dHardSessionCount >= 2 || (load.monotony ?? 0) > 2.0) {
    hardCap = clampIntensityCap(hardCap, 'endurance');
    factors.push({
      label: 'Wochen-Polarisierung (7d)',
      value: `${last7dHardSessionCount} harte Einheiten`,
      impact: 'caution',
      detail: '80/20-Regel schützt dich heute vor einer 3. intensiven Einheit in 7 Tagen.',
    });
  } else if ((load.z3GreyZonePct ?? 0) > 22 || input.polarization8020?.status === 'grey_zone_trap') {
    const z3Val = Math.round(input.polarization8020?.moderatePct ?? load.z3GreyZonePct ?? 0);
    factors.push({
      label: '80/20 Intensitätsbalance (TID)',
      value: `${z3Val}% Grey-Zone (Z3)`,
      impact: 'caution',
      detail: 'Seiler/Treff-Guard: Über 22% Z3-Anteil — lockere Tage strikt in Z1/Z2 halten, harte Tage klar in Z4/Z5.',
    });
  }

  if (athlete.age >= 50) {
    // Masters recovery spacing guard after >=85 TSS within 48h
    if (hoursSinceLastHardSession !== null && hoursSinceLastHardSession < 48) {
      hardCap = clampIntensityCap(hardCap, 'endurance');
    }
  }

  const dailyReadinessScore = Math.max(15, Math.min(99, Math.round(score)));

  // Determine base intensity from score
  let level: DailyIntensityLevel;
  if (dailyReadinessScore < 46) level = 'rest';
  else if (dailyReadinessScore < 62) level = 'easy';
  else if (dailyReadinessScore < 76) level = 'endurance';
  else if (dailyReadinessScore < 88) level = 'threshold';
  else level = 'vo2max';

  // Honor safety hardCap
  level = clampIntensityCap(level, hardCap);

  // User subjective feel adjustment
  if (input.userFeel === 'tired') {
    level = clampIntensityCap(stepIntensityDown(level, 1), 'easy');
    factors.push({
      label: 'Tagesgefühl',
      value: 'Müde / Schwer',
      impact: 'caution',
      detail: 'Subjektives Feedback senkt die heutige Zielintensität auf maximal Locker (Z1–Z2).',
    });
  } else if (input.userFeel === 'fresh') {
    // Only boost if hardCap permits
    const nudged = stepIntensityUp(level);
    level = clampIntensityCap(nudged, hardCap);
    factors.push({
      label: 'Tagesgefühl',
      value: 'Frisch / Bereit',
      impact: 'positive',
      detail: 'Nutzt die volle physiologisch sichere Trainingsfreigabe.',
    });
  }

  const meta = LEVEL_META[level];
  const headlineReason =
    limitReasons.length > 0
      ? `Steuerung über: ${limitReasons.slice(0, 2).join(' · ')}.`
      : `Readiness ${dailyReadinessScore}/100, TSB ${load.tsb} & ${
          hoursSinceLastHardSession !== null ? `${hoursSinceLastHardSession} h seit Hartreiz` : 'frische Beine'
        } erlauben ${meta.zoneBadge}.`;

  const primaryWorkout = buildDailyWorkout({
    sport: resolvedSport,
    level,
    timeBudgetMin: input.timeBudgetMin,
    effectiveFtp,
    maxHr: safeMaxHr,
    effectiveRhr: safeRhr,
    runningPaces,
    estSpeedKmh,
    isHillyGoal,
    headlineReason,
    tidPreference: input.tidPreference,
  });

  // Build helpful 1-click alternatives
  const alternatives: DailyWorkoutOption[] = [];

  // Alt 0 (when VO2max): Offer Seiler 4x4m alongside primary Rønnestad 30/15s
  if (level === 'vo2max') {
    alternatives.push({
      label: 'Klassische VO2max-Alternative: Seiler 4×4m',
      sport: resolvedSport,
      intensityLevel: 'vo2max',
      zoneBadge: meta.zoneBadge,
      tone: meta.tone,
      estimatedRecoveryHours: meta.recoveryHours,
      targetIf: meta.targetIf,
      rpeRange: meta.rpeRange,
      workout: buildDailyWorkout({
        sport: resolvedSport,
        level: 'vo2max',
        timeBudgetMin: input.timeBudgetMin,
        effectiveFtp,
        maxHr: safeMaxHr,
        effectiveRhr: safeRhr,
        runningPaces,
        estSpeedKmh,
        isHillyGoal,
        headlineReason: 'Bewährte Langintervall-Alternative (Seiler) zur 30/15s-Mikrointervall-Struktur.',
        vo2Protocol: 'seiler',
        tidPreference: input.tidPreference,
      }),
    });
  }

  // Alt 1: Gentler or compact alternative
  const gentlerLevel: DailyIntensityLevel =
    level === 'vo2max' || level === 'threshold' ? 'endurance' : level === 'endurance' ? 'easy' : 'rest';
  if (gentlerLevel !== level || input.timeBudgetMin === 'auto') {
    const altLevel = gentlerLevel === level ? 'easy' : gentlerLevel;
    const altMeta = LEVEL_META[altLevel];
    const altPrefix = level === 'rest' && altLevel === 'easy' ? 'Aktive Alternative' : 'Sanftere Option';
    alternatives.push({
      label: `${altPrefix}: ${altMeta.zoneBadge}`,
      sport: resolvedSport,
      intensityLevel: altLevel,
      zoneBadge: altMeta.zoneBadge,
      tone: altMeta.tone,
      estimatedRecoveryHours: altMeta.recoveryHours,
      targetIf: altMeta.targetIf,
      rpeRange: altMeta.rpeRange,
      workout: buildDailyWorkout({
        sport: resolvedSport,
        level: altLevel,
        timeBudgetMin: altLevel === 'easy' || altLevel === 'rest' ? 30 : input.timeBudgetMin,
        effectiveFtp,
        maxHr: safeMaxHr,
        effectiveRhr: safeRhr,
        runningPaces,
        estSpeedKmh,
        isHillyGoal,
        headlineReason: 'Bewusst gelenkschonendere / stressärmere Alternative für heute.',
      }),
    });
  }

  // Alt 2: Cross-training sport switch at the same safe intensity level
  const otherSport: 'running' | 'cycling' = resolvedSport === 'running' ? 'cycling' : 'running';
  alternatives.push({
    label: otherSport === 'cycling' ? 'Wechsel zu Radfahren' : 'Wechsel zu Laufen',
    sport: otherSport,
    intensityLevel: level,
    zoneBadge: meta.zoneBadge,
    tone: meta.tone,
    estimatedRecoveryHours: meta.recoveryHours,
    targetIf: meta.targetIf,
    rpeRange: meta.rpeRange,
    workout: buildDailyWorkout({
      sport: otherSport,
      level,
      timeBudgetMin: input.timeBudgetMin,
      effectiveFtp,
      maxHr: safeMaxHr,
      effectiveRhr: safeRhr,
      runningPaces,
      estSpeedKmh,
      isHillyGoal,
      headlineReason: `Alternativer Cross-Training-Vorschlag (${otherSport === 'cycling' ? 'Radsport' : 'Laufen'}) im selben Zielbereich.`,
    }),
  });

  return {
    resolvedSport,
    sportReason,
    dailyReadinessScore,
    intensityLevel: level,
    intensityLabel: meta.label,
    zoneBadge: meta.zoneBadge,
    tone: meta.tone,
    rpeRange: meta.rpeRange,
    targetIf: meta.targetIf,
    estimatedRecoveryHours: meta.recoveryHours,
    headline: `${meta.label} (${meta.zoneBadge}) — RPE ${meta.rpeRange[0]}–${meta.rpeRange[1]} · Ziel-IF ${meta.targetIf.toFixed(2)}`,
    factors,
    recentSummary: {
      hoursSinceLastHardSession,
      yesterdayTss,
      last48hTss,
      consecutiveTrainingDays,
      last7dHardSessionCount,
      daysSinceLastSession,
    },
    primaryWorkout,
    alternatives,
  };
}
