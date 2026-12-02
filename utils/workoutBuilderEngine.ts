import {
  PlannedWorkout,
  WorkoutCategory,
  WorkoutStep,
  TrainingVitalsSnapshot,
  TrainingTidPreference,
  RunningPaceTargets,
  computeKarvonenBpmRange,
  computeRunningPaceTargets,
  formatPaceMinPerKm,
} from './trainingPlanEngine';
import { getWorkoutStepVisuals, StepVisualSegment, DailyActivitySummary } from './dailyWorkoutEngine';
import {
  computeLongitudinalFitnessMetrics,
  calculateVdotFromEffort,
  LongitudinalActivityInput,
  LongitudinalDailyPoint,
} from './sportsMetricsEngine';
import {
  computePolarizedDistribution,
  PolarizedDistributionResult,
  SeasonActivityInput,
} from './seasonAndPolarizationEngine';
import { estimateFtpFromActivities, FtpEstimationReport } from './ftpEstimator';
import { isCyclingType, isEBikeType, isRunningType, isStopWatchType, isStrictRunningType } from './gpxUtils';

export type WorkoutBuilderZone = 1 | 2 | 3 | 4 | 5;
export type WorkoutBuilderPhase = 'warmup' | 'work' | 'recovery' | 'cooldown';

export interface WorkoutBuilderStep {
  id: string;
  name: string;
  phase: WorkoutBuilderPhase;
  durationMinutes: number; // Supports >= 0.25 (15s)
  reps: number; // >= 1
  restDurationMinutes: number; // Used when reps > 1, supports >= 0.25 (15s)
  zone: WorkoutBuilderZone;
  customFtpPercent?: number;
}

export interface WorkoutBuilderDraft {
  id: string;
  title: string;
  sport: 'cycling' | 'running';
  category: WorkoutCategory;
  description: string;
  scientificBasis?: string;
  steps: WorkoutBuilderStep[];
}

export interface WorkoutFuelingGuidance {
  carbsPerHourG: number;
  totalCarbsG: number;
  fluidPerHourMl: number;
  totalFluidMl: number;
  summary: string;
  protocolNote: string;
}

export interface CompiledWorkoutPreview {
  workout: PlannedWorkout;
  totalMinutes: number;
  estimatedTss: number;
  estimatedIf: number;
  zone8020: {
    lowPct: number;
    moderatePct: number;
    highPct: number;
  };
  fueling: WorkoutFuelingGuidance;
  visualSegments: StepVisualSegment[];
}

export interface RawHealthMetricActivity {
  id?: string | number;
  name?: string;
  type?: string;
  date?: string;
  distance?: number;
  duration?: number;
  ascent?: number;
  avg_hr?: number;
  max_hr?: number;
  calories?: number;
  avg_power?: number;
  tss?: number;
  points_json?: string | null;
  powerTelemetry?: {
    hasPower?: boolean;
    avgPower?: number | null;
    maxPower?: number | null;
    np?: number | null;
    variabilityIndex?: number | null;
    peaks?: Record<number, number> | Record<string, number> | null;
  } | null;
}

export interface SportHistorySlice {
  avgWeeklySessions: number;
  avgWeeklyDistanceKm: number;
  avgWeeklyDurationHrs: number;
  avgWeeklyAscentM: number;
  longestSessionDistanceKm: number;
  longestSessionDurationMin: number;
}

export interface RawRhrRow {
  date: string;
  rhr?: number | null;
  resting_hr?: number | null;
  value?: number | null;
}

export interface RawSleepRow {
  date: string;
  duration?: number | null; // SQLite garmin_sleep stores minutes (e.g., 450 = 7.5h)
  duration_seconds?: number | null;
  duration_sec?: number | null;
  sleep_seconds?: number | null;
  sleep_score?: number | null;
  sleepScore?: number | null;
  score?: number | null;
}

export interface RawStressRow {
  date: string;
  avg_stress?: number | null;
  stress_level?: number | null;
  value?: number | null;
}

export interface RawStepsRow {
  date: string;
  steps?: number | null;
  total_steps?: number | null;
}

export interface TrainingStudioContextInput {
  now?: Date;
  activities: RawHealthMetricActivity[];
  rhrRows: RawRhrRow[];
  sleepRows: RawSleepRow[];
  stressRows: RawStressRow[];
  stepsRows?: RawStepsRow[];
  athlete: {
    ftp: number;
    weightKg: number;
    bikeWeightKg?: number;
    age: number;
    maxHr: number;
    rhrBaseline: number;
  };
  manualBodyBatteryOverride?: number | null;
  tidPreference?: TrainingTidPreference;
}

export interface TrainingStudioContext {
  vitals: TrainingVitalsSnapshot;
  rhrSwcThresholdBpm: number | null;
  load: {
    ctl: number;
    atl: number;
    tsb: number;
    acwr: number;
    acwrStatus: string;
    monotony: number | null;
    strain: number | null;
    weeklyRampRate: number | null;
    z3GreyZonePct: number;
    polarizationClass: string;
  };
  polarization: PolarizedDistributionResult;
  dualSportLoad72h: {
    runTss: number;
    runMinutes: number;
    bikeTss: number;
    bikeMinutes: number;
    mechanicalRunFatigue: 'low' | 'moderate' | 'high';
  };
  ftpReport: FtpEstimationReport;
  effectiveFtp: number;
  estimatedVdot: number | null;
  runningPaces: RunningPaceTargets;
  history: {
    avgWeeklySessions: number;
    avgWeeklyDistanceKm: number;
    avgWeeklyDurationHrs: number;
    avgWeeklyAscentM: number;
    longestSessionDistanceKm: number;
    longestSessionDurationMin: number;
    recentAvgCyclingSpeedKmh: number | null;
    recentAvgRunningPaceSecKm: number | null;
    estimatedVdot: number | null;
    bySport: {
      cycling: SportHistorySlice;
      running: SportHistorySlice;
    };
  };
  recentActivities: DailyActivitySummary[];
  dominantSport: 'cycling' | 'running';
  tidRecommendation: {
    activeModel: 'polarized' | 'pyramidal';
    label: string;
    detail: string;
  };
}

export const ZONE_PRESETS: Record<
  WorkoutBuilderZone,
  {
    shortLabel: string;
    label: string;
    ftpPct: number;
    hrrLow: number;
    hrrHigh: number;
    ifFactor: number;
    seilerBucket: 'low' | 'moderate' | 'high';
    colorClass: string;
  }
> = {
  1: {
    shortLabel: 'Z1',
    label: 'Z1 · Regeneration',
    ftpPct: 50,
    hrrLow: 0.46,
    hrrHigh: 0.56,
    ifFactor: 0.52,
    seilerBucket: 'low',
    colorClass: 'bg-sky-400 dark:bg-sky-500',
  },
  2: {
    shortLabel: 'Z2',
    label: 'Z2 · Grundlage (GA1)',
    ftpPct: 68,
    hrrLow: 0.60,
    hrrHigh: 0.71,
    ifFactor: 0.70,
    seilerBucket: 'low',
    colorClass: 'bg-emerald-500',
  },
  3: {
    shortLabel: 'Z3',
    label: 'Z3 · Tempo (GA2)',
    ftpPct: 82,
    hrrLow: 0.72,
    hrrHigh: 0.80,
    ifFactor: 0.82,
    seilerBucket: 'moderate',
    colorClass: 'bg-amber-400 dark:bg-amber-500',
  },
  4: {
    shortLabel: 'Z4',
    label: 'Z4 · LT2-Schwelle',
    ftpPct: 92,
    hrrLow: 0.80,
    hrrHigh: 0.88,
    ifFactor: 0.92,
    seilerBucket: 'high',
    colorClass: 'bg-orange-500',
  },
  5: {
    shortLabel: 'Z5',
    label: 'Z5 · VO2max',
    ftpPct: 116,
    hrrLow: 0.88,
    hrrHigh: 0.96,
    ifFactor: 1.12,
    seilerBucket: 'high',
    colorClass: 'bg-rose-500',
  },
};

/**
 * Peer-reviewed carbohydrate & hydration guidance (Jeukendrup 2014 / Podlogar & Wallis 2022)
 * scaled by total duration, Intensity Factor (IF), and sport GI tolerance.
 */
export function computeWorkoutFuelingGuidance(
  durationMin: number,
  intensityFactor: number,
  sport: 'cycling' | 'running'
): WorkoutFuelingGuidance {
  const safeMin = Math.max(10, Number(durationMin) || 30);
  const safeIf = Math.max(0.45, Math.min(1.25, Number(intensityFactor) || 0.7));
  const durationHrs = safeMin / 60;

  let carbsPerHourG = 0;
  let protocolNote = 'Unter 60 Min locker reicht Wasser/Elektrolyte ohne extra Kohlenhydrate.';

  if (safeMin < 45 || (safeMin < 60 && safeIf < 0.78)) {
    carbsPerHourG = 0;
    protocolNote = 'Kurze oder lockere Einheit — Glykogenspeicher reichen voll aus (Wasser + Prise Salz).';
  } else if (safeMin <= 75) {
    carbsPerHourG = safeIf >= 0.84 ? 40 : 30;
    protocolNote =
      safeIf >= 0.84
        ? 'Hochintensiv: 30–45 g KH/h (z. B. 1 Gel oder Sportgetränk) stabilisieren Qualität in den letzten Intervallen.'
        : '1 kleine Portion (~30 g KH/h) hält den Blutzucker stabil.';
  } else if (safeMin <= 120) {
    const raw = safeIf >= 0.84 ? 70 : safeIf >= 0.74 ? 55 : 45;
    carbsPerHourG = sport === 'running' ? Math.min(60, raw) : raw;
    protocolNote =
      'Jeukendrup-Korridor (45–70 g KH/h): konstante Zufuhr alle 20–25 Min verhindert späteres Ausbrennen (Durability).';
  } else {
    const raw = safeIf >= 0.80 ? 90 : 75;
    carbsPerHourG = sport === 'running' ? Math.min(70, raw) : raw;
    protocolNote =
      sport === 'cycling'
        ? '1:0.8 Glukose:Fruktose (75–90 g KH/h) maximiert die exogene Oxidation auf langen Fahrten (Podlogar).'
        : 'Lange Laufbelastung: 60–70 g KH/h gut verträglicher Mix (Gel/Isodrink) für maximale Magenverträglichkeit.';
  }

  const baseFluidMl = sport === 'cycling' ? 600 : 520;
  const intensityBonusMl = safeIf >= 0.85 ? 160 : safeIf >= 0.74 ? 90 : 0;
  const fluidPerHourMl = Math.round((baseFluidMl + intensityBonusMl) / 50) * 50;

  const totalCarbsG = Math.round(carbsPerHourG * durationHrs);
  const totalFluidMl = Math.round((fluidPerHourMl * durationHrs) / 50) * 50;

  const summary =
    carbsPerHourG === 0
      ? `0 g KH/h · ${fluidPerHourMl} ml/h Wasser`
      : `${carbsPerHourG} g KH/h (${totalCarbsG} g ges.) · ${fluidPerHourMl} ml/h`;

  return {
    carbsPerHourG,
    totalCarbsG,
    fluidPerHourMl,
    totalFluidMl,
    summary,
    protocolNote,
  };
}

/**
 * Formats step duration cleanly in German (supports 15s / 20s / 30s / 90s / minutes).
 */
export function formatStepDurationLabel(durationMinutes: number): string {
  const sec = Math.round((Number(durationMinutes) || 0) * 60);
  if (sec < 60) return `${sec} s`;
  if (sec % 60 === 0) return `${sec / 60} Min`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')} Min`;
}

/**
 * Built-in evidence-based workout templates grounded in 2020–2025 endurance physiology.
 */
export const SCIENTIFIC_WORKOUT_TEMPLATES: WorkoutBuilderDraft[] = [
  {
    id: 'ronnestad-30-15-bike',
    title: 'Rønnestad 30/15s VO2max (2×13)',
    sport: 'cycling',
    category: 'intensity',
    description:
      'Kurze 30-Sekunden-Belastungen bei ~118% FTP mit nur 15 Sekunden lockerer Pause halten Herzfrequenz & Sauerstoffaufnahme dauerhaft über 90% VO2max.',
    scientificBasis: 'Rønnestad et al. (2020, Scand J Med Sci Sports) · Höhere VO2max- & Leistungssprünge als klassische Langintervalle',
    steps: [
      { id: 'r30b-1', name: 'Warm-up Progressiv', phase: 'warmup', durationMinutes: 12, reps: 1, restDurationMinutes: 0, zone: 2, customFtpPercent: 60 },
      { id: 'r30b-2', name: 'Rønnestad Serie 1 (30/15s)', phase: 'work', durationMinutes: 0.5, reps: 13, restDurationMinutes: 0.25, zone: 5, customFtpPercent: 118 },
      { id: 'r30b-3', name: 'Serienpause Locker', phase: 'recovery', durationMinutes: 4, reps: 1, restDurationMinutes: 0, zone: 1, customFtpPercent: 50 },
      { id: 'r30b-4', name: 'Rønnestad Serie 2 (30/15s)', phase: 'work', durationMinutes: 0.5, reps: 13, restDurationMinutes: 0.25, zone: 5, customFtpPercent: 118 },
      { id: 'r30b-5', name: 'Cool-down Locker', phase: 'cooldown', durationMinutes: 10, reps: 1, restDurationMinutes: 0, zone: 1, customFtpPercent: 50 },
    ],
  },
  {
    id: 'norwegian-lt2-bike',
    title: 'Norwegische LT2-Schwelle (4×8 Min)',
    sport: 'cycling',
    category: 'threshold',
    description:
      'Kontrolliertes hohes Schwellenvolumen bei 90–93% FTP (2.5–3.5 mmol/L Laktat-Korridor) mit kurzen 90-Sekunden-Pausen für maximale mitochondriale Anpassung.',
    scientificBasis: 'Norwegisches LT2-Modell (Tjelta / Casado 2022) · Hohes Schwellenvolumen ohne metabolische Erschöpfung',
    steps: [
      { id: 'nltb-1', name: 'Warm-up GA1', phase: 'warmup', durationMinutes: 12, reps: 1, restDurationMinutes: 0, zone: 2, customFtpPercent: 60 },
      { id: 'nltb-2', name: 'LT2 Kontroll-Schwelle', phase: 'work', durationMinutes: 8, reps: 4, restDurationMinutes: 1.5, zone: 4, customFtpPercent: 91 },
      { id: 'nltb-3', name: 'Cool-down Z1', phase: 'cooldown', durationMinutes: 10, reps: 1, restDurationMinutes: 0, zone: 1, customFtpPercent: 50 },
    ],
  },
  {
    id: 'seiler-4x4-bike',
    title: 'Seiler 4×4 Min VO2max (Rad)',
    sport: 'cycling',
    category: 'intensity',
    description:
      'Klassischer hochintensiver Polarized-Reiz: gleichmäßiges Pacing über alle 4 Wiederholungen statt All-out-Start im ersten Intervall.',
    scientificBasis: 'Seiler et al. · Bewährtes 4×4- bis 4×8-Protokoll für maximale aerobe Kapazität',
    steps: [
      { id: 's4b-1', name: 'Warm-up + 2 Antritte', phase: 'warmup', durationMinutes: 12, reps: 1, restDurationMinutes: 0, zone: 2, customFtpPercent: 60 },
      { id: 's4b-2', name: 'VO2max Intervall (Z5)', phase: 'work', durationMinutes: 4, reps: 4, restDurationMinutes: 3, zone: 5, customFtpPercent: 112 },
      { id: 's4b-3', name: 'Cool-down Z1', phase: 'cooldown', durationMinutes: 10, reps: 1, restDurationMinutes: 0, zone: 1, customFtpPercent: 50 },
    ],
  },
  {
    id: 'durability-ga1-bike',
    title: 'Durability GA1 + 4×20s Antritte',
    sport: 'cycling',
    category: 'endurance',
    description:
      'Stabile aerobe Zone-2-Grundlage kombiniert mit kurzen neuromuskulären Reizen zur Verbesserung der späten Ermüdungsresistenz (Durability).',
    scientificBasis: 'Maunder et al. (2021) Durability & Seiler 80/20 · Kapillarisierung + neuromuskuläre Rekrutierung',
    steps: [
      { id: 'dgb-1', name: 'Einrollen Z1–Z2', phase: 'warmup', durationMinutes: 10, reps: 1, restDurationMinutes: 0, zone: 1, customFtpPercent: 55 },
      { id: 'dgb-2', name: 'Aerobe Grundlage GA1 (Z2)', phase: 'work', durationMinutes: 55, reps: 1, restDurationMinutes: 0, zone: 2, customFtpPercent: 68 },
      { id: 'dgb-3', name: 'Neuromuskuläre Antritte (20s)', phase: 'work', durationMinutes: 0.33, reps: 4, restDurationMinutes: 0.75, zone: 5, customFtpPercent: 120 },
      { id: 'dgb-4', name: 'Ausfahren Z1', phase: 'cooldown', durationMinutes: 10, reps: 1, restDurationMinutes: 0, zone: 1, customFtpPercent: 50 },
    ],
  },
  {
    id: 'norwegian-lt2-run',
    title: 'Norwegische LT2-Schwelle (5×6 Min)',
    sport: 'running',
    category: 'threshold',
    description:
      'Gleichmäßige 6-Minuten-Schwellenblöcke exakt an der Laktatschwelle mit 90 Sekunden lockerer Trabpause — sauber kontrolliert statt überzockt.',
    scientificBasis: 'Norwegisches LT2-Modell (Casado / Tjelta) · Maximale Laktat-Clearance bei geringer Sehnenlast',
    steps: [
      { id: 'nltr-1', name: 'Einlaufen + Lauf-ABC', phase: 'warmup', durationMinutes: 12, reps: 1, restDurationMinutes: 0, zone: 2 },
      { id: 'nltr-2', name: 'LT2 Schwellenlauf (Z4)', phase: 'work', durationMinutes: 6, reps: 5, restDurationMinutes: 1.5, zone: 4 },
      { id: 'nltr-3', name: 'Auslaufen Locker', phase: 'cooldown', durationMinutes: 8, reps: 1, restDurationMinutes: 0, zone: 1 },
    ],
  },
  {
    id: 'ronnestad-30-15-run',
    title: 'Rønnestad 30/15s VO2max (2×10)',
    sport: 'running',
    category: 'intensity',
    description:
      'Kurze, elastische 30-Sekunden-VO2max-Läufe mit 15 Sekunden Trabpause verbessern Laufökonomie und maximale Sauerstoffaufnahme bei kompakter Stoßbelastung.',
    scientificBasis: 'Rønnestad / Billat 30/15s · Effiziente Zeit nahe vVO2max mit hohem technischen Fokus',
    steps: [
      { id: 'r30r-1', name: 'Einlaufen + 3 Steigerungen', phase: 'warmup', durationMinutes: 12, reps: 1, restDurationMinutes: 0, zone: 2 },
      { id: 'r30r-2', name: '30/15s Serie 1 (Z5)', phase: 'work', durationMinutes: 0.5, reps: 10, restDurationMinutes: 0.25, zone: 5 },
      { id: 'r30r-3', name: 'Serienpause Locker Trab', phase: 'recovery', durationMinutes: 4, reps: 1, restDurationMinutes: 0, zone: 1 },
      { id: 'r30r-4', name: '30/15s Serie 2 (Z5)', phase: 'work', durationMinutes: 0.5, reps: 10, restDurationMinutes: 0.25, zone: 5 },
      { id: 'r30r-5', name: 'Auslaufen Locker', phase: 'cooldown', durationMinutes: 8, reps: 1, restDurationMinutes: 0, zone: 1 },
    ],
  },
  {
    id: 'durability-ga1-run',
    title: 'GA1 Grundlage + 6×20s Steigerungen',
    sport: 'running',
    category: 'endurance',
    description:
      'Ruhiger aerobes Fundamentlauf unterhalb der aeroben Schwelle gefolgt von 6 lockeren 20-Sekunden-Steigerungen für saubere Schrittfrequenz.',
    scientificBasis: 'Seiler 80/20 + Neuromuskuläre Laufökonomie · Hoher GA1-Anteil ohne Grey-Zone-Drift',
    steps: [
      { id: 'dgr-1', name: 'Einlaufen Z1', phase: 'warmup', durationMinutes: 8, reps: 1, restDurationMinutes: 0, zone: 1 },
      { id: 'dgr-2', name: 'Ruhiger GA1 Dauerlauf (Z2)', phase: 'work', durationMinutes: 35, reps: 1, restDurationMinutes: 0, zone: 2 },
      { id: 'dgr-3', name: 'Steigerungsläufe (20s)', phase: 'work', durationMinutes: 0.33, reps: 6, restDurationMinutes: 0.75, zone: 5 },
      { id: 'dgr-4', name: 'Auslaufen Locker', phase: 'cooldown', durationMinutes: 6, reps: 1, restDurationMinutes: 0, zone: 1 },
    ],
  },
];

/**
 * Compiles an editable WorkoutBuilderDraft into a full PlannedWorkout with exact Watt, Karvonen HR,
 * and VDOT running pace ranges, plus TSS, IF, 80/20 split, Jeukendrup fueling, and visual segments.
 */
export function compileDraftToPlannedWorkout(
  draft: WorkoutBuilderDraft,
  athlete: {
    ftp: number;
    maxHr: number;
    rhrBaseline: number;
    estimatedVdot?: number | null;
    recentAvgRunningPaceSecKm?: number | null;
  }
): CompiledWorkoutPreview {
  const safeFtp = Math.max(80, Math.round(athlete.ftp || 230));
  const safeMaxHr = Math.max(110, Math.round(athlete.maxHr || 185));
  const safeRhr = Math.max(35, Math.min(safeMaxHr - 30, Math.round(athlete.rhrBaseline || 55)));
  const runningPaces = computeRunningPaceTargets(athlete.estimatedVdot, athlete.recentAvgRunningPaceSecKm);

  const paceForZone = (zone: WorkoutBuilderZone, phase: WorkoutBuilderPhase): number => {
    if (zone === 1) return runningPaces.easySecKm + 20;
    if (phase === 'recovery') return runningPaces.easySecKm + 15;
    if ((phase === 'warmup' || phase === 'cooldown') && zone <= 2) return runningPaces.easySecKm + 15;
    if (zone === 2) return runningPaces.easySecKm;
    if (zone === 3) return runningPaces.marathonSecKm;
    if (zone === 4) return runningPaces.thresholdSecKm;
    return runningPaces.intervalSecKm;
  };

  let totalRawMinutes = 0;
  let weightedPower4Min = 0;
  let weightedIfSqMin = 0;
  let lowMin = 0;
  let modMin = 0;
  let highMin = 0;

  const compiledSteps: WorkoutStep[] = draft.steps.map((st) => {
    const preset = ZONE_PRESETS[st.zone] || ZONE_PRESETS[2];
    const dur = Math.max(0.25, Math.min(240, Number(st.durationMinutes) || 1));
    const reps = Math.max(1, Math.min(40, Math.round(Number(st.reps) || 1)));
    const rest = reps > 1 ? Math.max(0.25, Math.min(30, Number(st.restDurationMinutes) || 0.5)) : 0;

    const ftpPct =
      draft.sport === 'cycling'
        ? Math.max(40, Math.min(160, Math.round(st.customFtpPercent || preset.ftpPct)))
        : undefined;

    const hrr = computeKarvonenBpmRange(preset.hrrLow, preset.hrrHigh, safeMaxHr, safeRhr);
    const midHrrPct = Math.round(((preset.hrrLow + preset.hrrHigh) / 2) * 100);
    const wattsMid = ftpPct ? Math.round((safeFtp * ftpPct) / 100) : undefined;
    const wattsRange: [number, number] | undefined = wattsMid
      ? [Math.round(wattsMid * 0.94), Math.round(wattsMid * 1.06)]
      : undefined;

    const paceSec = draft.sport === 'running' ? paceForZone(st.zone, st.phase) : undefined;
    const paceRange: [number, number] | undefined = paceSec
      ? [Math.max(170, Math.round(paceSec * 0.97)), Math.round(paceSec * 1.04)]
      : undefined;

    const workTotalMin = dur * reps;
    const restTotalMin = reps > 1 ? rest * (reps - 1) : 0;
    const stepIf = ftpPct ? ftpPct / 100 : preset.ifFactor;

    totalRawMinutes += workTotalMin + restTotalMin;
    weightedPower4Min += workTotalMin * Math.pow(stepIf, 4) + restTotalMin * Math.pow(0.5, 4);
    weightedIfSqMin += workTotalMin * stepIf * stepIf + restTotalMin * 0.5 * 0.5;

    const effectiveBucket: 'low' | 'moderate' | 'high' =
      ftpPct !== undefined
        ? ftpPct < 76
          ? 'low'
          : ftpPct < 90
            ? 'moderate'
            : 'high'
        : preset.seilerBucket;

    if (effectiveBucket === 'low') lowMin += workTotalMin;
    else if (effectiveBucket === 'moderate') modMin += workTotalMin;
    else highMin += workTotalMin;
    lowMin += restTotalMin;

    return {
      name: st.name.trim() || preset.label,
      phase: st.phase,
      durationMinutes: Number(dur.toFixed(2)),
      reps: reps > 1 ? reps : undefined,
      restDurationMinutes: reps > 1 ? Number(rest.toFixed(2)) : undefined,
      targetFtpPercent: ftpPct,
      targetWattsRange: wattsRange,
      targetHrrPercent: midHrrPct,
      targetHrPercent: Math.round((hrr.midBpm / Math.max(1, safeMaxHr)) * 100),
      targetHrBpmRange: [hrr.lowBpm, hrr.highBpm],
      targetPaceRangeSecKm: paceRange,
    };
  });

  const totalMinutes = Math.max(5, Math.round(totalRawMinutes));
  const safeDenom = Math.max(1, totalRawMinutes);
  const rawIf =
    draft.sport === 'cycling'
      ? Math.pow(weightedPower4Min / safeDenom, 0.25)
      : Math.sqrt(weightedIfSqMin / safeDenom);
  const estimatedIf = Number(rawIf.toFixed(2));
  const estimatedTss = Math.max(6, Math.round((safeDenom / 60) * estimatedIf * estimatedIf * 100));

  const lowPct = Math.round((lowMin / safeDenom) * 100);
  const moderatePct = Math.round((modMin / safeDenom) * 100);
  const highPct = Math.max(0, 100 - lowPct - moderatePct);

  const fueling = computeWorkoutFuelingGuidance(totalMinutes, estimatedIf, draft.sport);

  const workout: PlannedWorkout = {
    dayLabel: 'Custom',
    title: draft.title.trim() || 'Eigenes Workout',
    category: draft.category,
    description: draft.description.trim() || 'Individuell zusammengestellte Trainingseinheit im Workout-Baukasten.',
    rationale: draft.scientificBasis || 'Individuell konfiguriert auf Basis deiner Zonen (FTP / Karvonen / VDOT).',
    scientificBasis: draft.scientificBasis,
    fuelingSummary: fueling.summary,
    tss: estimatedTss,
    estimatedDurationMin: totalMinutes,
    steps: compiledSteps,
  };

  const visualSegments = getWorkoutStepVisuals(workout, draft.sport, safeFtp, safeMaxHr, safeRhr);

  return {
    workout,
    totalMinutes,
    estimatedTss,
    estimatedIf,
    zone8020: { lowPct, moderatePct, highPct },
    fueling,
    visualSegments,
  };
}

/**
 * Losslessly converts any PlannedWorkout (from Today or Weekly Plan) into an editable WorkoutBuilderDraft.
 */
export function plannedWorkoutToDraft(
  workout: PlannedWorkout,
  sport: 'cycling' | 'running',
  ftp: number,
  maxHr: number,
  rhr: number
): WorkoutBuilderDraft {
  const safeFtp = Math.max(80, ftp || 230);
  const safeMaxHr = Math.max(110, maxHr || 185);
  const safeRhr = Math.max(35, Math.min(safeMaxHr - 30, rhr || 55));

  const inferZone = (step: WorkoutStep): WorkoutBuilderZone => {
    if (sport === 'cycling' && (step.targetFtpPercent || step.targetWattsRange)) {
      const pct = step.targetFtpPercent
        ? step.targetFtpPercent
        : Math.round((((step.targetWattsRange![0] + step.targetWattsRange![1]) / 2) / safeFtp) * 100);
      if (pct < 58) return 1;
      if (pct < 76) return 2;
      if (pct < 87) return 3;
      if (pct < 103) return 4;
      return 5;
    }
    const hrrPct =
      step.targetHrrPercent ??
      (step.targetHrBpmRange
        ? Math.round(((((step.targetHrBpmRange[0] + step.targetHrBpmRange[1]) / 2) - safeRhr) / Math.max(30, safeMaxHr - safeRhr)) * 100)
        : 65);
    if (hrrPct < 58) return 1;
    if (hrrPct < 72) return 2;
    if (hrrPct < 81) return 3;
    if (hrrPct < 89) return 4;
    return 5;
  };

  const inferPhase = (name: string, idx: number, total: number): WorkoutBuilderPhase => {
    const low = (name || '').toLowerCase();
    if (low.includes('warm') || low.includes('einlauf') || low.includes('einroll') || low.includes('einfahr')) return 'warmup';
    if (low.includes('cool') || low.includes('auslauf') || low.includes('ausfahr')) return 'cooldown';
    if (low.includes('pause') || low.includes('erhol')) return 'recovery';
    if (idx === 0 && total > 2) return 'warmup';
    if (idx === total - 1 && total > 2) return 'cooldown';
    return 'work';
  };

  const steps: WorkoutBuilderStep[] = (workout.steps || []).map((st, idx, arr) => {
    const zone = inferZone(st);
    return {
      id: `step-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      name: st.name || `Block ${idx + 1}`,
      phase: st.phase || inferPhase(st.name, idx, arr.length),
      durationMinutes: Math.max(0.25, Number(st.durationMinutes) || 5),
      reps: st.reps && st.reps > 1 ? st.reps : 1,
      restDurationMinutes: st.reps && st.reps > 1 ? Math.max(0.25, Number(st.restDurationMinutes) || 1) : 0,
      zone,
      customFtpPercent: sport === 'cycling' ? st.targetFtpPercent || ZONE_PRESETS[zone].ftpPct : undefined,
    };
  });

  return {
    id: `draft-${Date.now()}`,
    title: workout.title,
    sport,
    category: workout.category,
    description: workout.description,
    scientificBasis: workout.scientificBasis || workout.rationale,
    steps:
      steps.length > 0
        ? steps
        : [
            {
              id: `step-${Date.now()}-0`,
              name: 'Grundlage Z2',
              phase: 'work',
              durationMinutes: 45,
              reps: 1,
              restDurationMinutes: 0,
              zone: 2,
              customFtpPercent: sport === 'cycling' ? 68 : undefined,
            },
          ],
  };
}

const SAVED_TEMPLATES_STORAGE_KEY = 'gpx_rm_custom_workout_templates_v1';

export function loadSavedWorkoutTemplates(): WorkoutBuilderDraft[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(SAVED_TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item) => item && typeof item.id === 'string' && typeof item.title === 'string' && Array.isArray(item.steps)
    );
  } catch {
    return [];
  }
}

export function saveWorkoutTemplate(draft: WorkoutBuilderDraft): WorkoutBuilderDraft[] {
  const existing = loadSavedWorkoutTemplates();
  const normalized: WorkoutBuilderDraft = {
    ...draft,
    id: draft.id.startsWith('custom-') ? draft.id : `custom-${Date.now()}`,
  };
  const updated = [normalized, ...existing.filter((t) => t.id !== normalized.id)].slice(0, 20);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(SAVED_TEMPLATES_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignore quota errors gracefully
    }
  }
  return updated;
}

export function deleteWorkoutTemplate(id: string): WorkoutBuilderDraft[] {
  const updated = loadSavedWorkoutTemplates().filter((t) => t.id !== id);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(SAVED_TEMPLATES_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignore storage errors
    }
  }
  return updated;
}

// ---------------------------------------------------------------------------
// Unified Scientific Telemetry & Context Aggregator
// ---------------------------------------------------------------------------

function toIsoDay(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseLocalActivityMs(rawDate: string): number {
  const trimmed = String(rawDate || '').trim();
  if (!trimmed) return NaN;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T12:00:00` : trimmed;
  return new Date(iso).getTime();
}

function calendarDaysFromNow(dateStr: string, now: Date): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
  if (!m) return Infinity;
  const rowNoon = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
  const nowNoon = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0);
  return Math.round((nowNoon.getTime() - rowNoon.getTime()) / 86400000);
}

/**
 * Shared Banister exponential EWMA daily series calculator (42d CTL, 7d ATL)
 * safe across DST transitions via local calendar day stepping.
 */
export function computeBanisterEwmaSeries(
  dailyTssMap: Map<string, number>,
  nowMs: number,
  daysWindow: number = 90
): LongitudinalDailyPoint[] {
  const ref = new Date(nowMs);
  const series: LongitudinalDailyPoint[] = [];
  let ctl = 0;
  let atl = 0;
  const ctlAlpha = 1 - Math.exp(-1 / 42);
  const atlAlpha = 1 - Math.exp(-1 / 7);

  for (let i = daysWindow - 1; i >= 0; i--) {
    const d = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - i, 12, 0, 0);
    const key = toIsoDay(d);
    const tssDay = dailyTssMap.get(key) || 0;
    ctl = ctl + (tssDay - ctl) * ctlAlpha;
    atl = atl + (tssDay - atl) * atlAlpha;
    const tsb = ctl - atl;
    series.push({
      date: key,
      formattedDate: `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`,
      tss: Math.round(tssDay),
      ctl: Number(ctl.toFixed(1)),
      atl: Number(atl.toFixed(1)),
      tsb: Number(tsb.toFixed(1)),
    });
  }
  return series;
}

function estimateActivityTss(
  act: RawHealthMetricActivity,
  ftp: number,
  maxHr: number,
  rhr: number
): { tss: number; ifScore: number } {
  const isRunOrWalk = isRunningType(act.type, act.name);
  const isEbike = isEBikeType(act.type, act.name);
  const durSec = Math.max(60, Number(act.duration || 0));
  const durHrs = durSec / 3600;

  if (Number(act.tss) > 0 && !isEbike) {
    const estIf = Math.sqrt(Math.max(0.1, Number(act.tss) / Math.max(0.05, durHrs * 100)));
    return { tss: Math.round(Number(act.tss)), ifScore: Number(Math.min(1.3, estIf).toFixed(2)) };
  }

  // Only divide cycling power by cycling FTP (prevents Garmin wrist running power exploding TSS)
  const rawCyclingPower =
    !isRunOrWalk && !isEbike
      ? Number(act.powerTelemetry?.np || act.powerTelemetry?.avgPower || act.avg_power || 0)
      : 0;
  if (rawCyclingPower > 40 && ftp > 60) {
    const ifVal = Math.max(0.42, Math.min(1.25, rawCyclingPower / ftp));
    return { tss: Math.max(5, Math.round(durHrs * ifVal * ifVal * 100)), ifScore: Number(ifVal.toFixed(2)) };
  }

  if (Number(act.avg_hr) > rhr + 10) {
    const hrr = Math.max(0.30, Math.min(1.05, (Number(act.avg_hr) - rhr) / Math.max(30, maxHr - rhr)));
    const rawIf = hrr / 0.88;
    const ebikeFactor = isEbike ? 0.85 : 1.0;
    const ifVal = Math.max(0.45, Math.min(1.10, rawIf * ebikeFactor));
    return { tss: Math.max(5, Math.round(durHrs * ifVal * ifVal * 100)), ifScore: Number(ifVal.toFixed(2)) };
  }
  const fallbackIf = isEbike ? 0.52 : 0.7;
  return { tss: Math.max(5, Math.round(durHrs * fallbackIf * fallbackIf * 100)), ifScore: fallbackIf };
}

function extractActivityTelemetrySamples(
  act: RawHealthMetricActivity,
  allowCyclingPower: boolean
): { hrSamples: number[]; powerSamples: number[] } {
  const hrSamples: number[] = [];
  const powerSamples: number[] = [];
  if (typeof act.points_json !== 'string' || !act.points_json.trim().startsWith('[')) {
    return { hrSamples, powerSamples };
  }
  try {
    const parsed = JSON.parse(act.points_json);
    if (!Array.isArray(parsed)) return { hrSamples, powerSamples };
    for (const pt of parsed) {
      if (!pt || typeof pt !== 'object') continue;
      const hr = Number(pt.hr ?? pt.heartRate ?? pt.heart_rate);
      if (Number.isFinite(hr) && hr > 35 && hr < 245) hrSamples.push(hr);
      if (allowCyclingPower) {
        const pw = Number(pt.power ?? pt.watts);
        if (Number.isFinite(pw) && pw >= 0 && pw <= 2500) powerSamples.push(pw);
      }
    }
  } catch {
    // ignore malformed points_json
  }
  return { hrSamples, powerSamples };
}

export function buildTrainingStudioContext(input: TrainingStudioContextInput): TrainingStudioContext {
  const now = input.now ? new Date(input.now) : new Date();
  const nowMs = now.getTime();
  const safeMaxHr = Math.max(110, Math.round(input.athlete.maxHr || 185));
  const safeRhrFallback = Math.max(35, Math.min(safeMaxHr - 30, Math.round(input.athlete.rhrBaseline || 55)));
  const safeWeight = Math.max(35, Number(input.athlete.weightKg) || 75);
  const safeBikeWeight = Math.max(5, Number(input.athlete.bikeWeightKg) || 9);

  // 1. Parse & sort RHR rows for SWC / Z-Score (Plews et al. 2013) gated by freshness
  const cleanRhr = (input.rhrRows || [])
    .map((r) => {
      const date = String(r.date || '').slice(0, 10);
      return {
        date,
        daysOld: calendarDaysFromNow(date, now),
        val: Number(r.rhr ?? r.resting_hr ?? r.value),
      };
    })
    .filter((r) => r.date && r.daysOld >= -1 && Number.isFinite(r.val) && r.val >= 30 && r.val <= 110)
    .sort((a, b) => b.date.localeCompare(a.date));

  const rhr30d = cleanRhr.filter((r) => r.daysOld <= 30);
  const rhr7d = cleanRhr.filter((r) => r.daysOld <= 7);
  const rhrLatestRow = cleanRhr.find((r) => r.daysOld <= 2) || null;
  const rhrLatest = rhrLatestRow ? rhrLatestRow.val : null;
  const rhrBaseline30d =
    rhr30d.length >= 3
      ? Number((rhr30d.reduce((s, r) => s + r.val, 0) / rhr30d.length).toFixed(1))
      : rhrLatest ?? safeRhrFallback;

  let rhrStdDev30d: number | null = null;
  let rhrSwcThresholdBpm: number | null = null;
  let rhrZScore: number | null = null;

  if (rhr30d.length >= 5) {
    const variance =
      rhr30d.reduce((sum, r) => sum + (r.val - rhrBaseline30d) * (r.val - rhrBaseline30d), 0) / rhr30d.length;
    const sd = Math.sqrt(variance);
    rhrStdDev30d = Number(sd.toFixed(2));
    rhrSwcThresholdBpm = Number(Math.max(1.8, 0.5 * sd).toFixed(1));
    if (rhrLatest !== null) {
      const denom = Math.max(1.2, sd);
      rhrZScore = Number(((rhrLatest - rhrBaseline30d) / denom).toFixed(2));
    }
  }

  const rhr7dAvg =
    rhr7d.length > 0 ? rhr7d.reduce((s, r) => s + r.val, 0) / rhr7d.length : null;
  const rhr7dDelta = rhr7dAvg !== null ? Number((rhr7dAvg - rhrBaseline30d).toFixed(1)) : null;
  const rhrTodayDelta = rhrLatest !== null ? Number((rhrLatest - rhrBaseline30d).toFixed(1)) : null;

  // 2. Parse Sleep rows (Walsh IOC Consensus) gated by freshness
  const cleanSleep = (input.sleepRows || [])
    .map((s) => {
      const sec = Number(s.duration_seconds ?? s.duration_sec ?? s.sleep_seconds ?? 0);
      const rawDur = Number(s.duration ?? 0);
      // garmin_sleep.duration is in minutes (e.g. 420–540); if > 1440 treat as seconds
      const hoursFromMinOrSec =
        sec > 0
          ? sec / 3600
          : rawDur > 0
            ? rawDur > 1440
              ? rawDur / 3600
              : rawDur / 60
            : null;
      const score = Number(s.sleep_score ?? s.sleepScore ?? s.score);
      const date = String(s.date || '').slice(0, 10);
      return {
        date,
        daysOld: calendarDaysFromNow(date, now),
        hours: hoursFromMinOrSec !== null ? Number(hoursFromMinOrSec.toFixed(2)) : null,
        score: Number.isFinite(score) && score > 0 ? Math.round(score) : null,
      };
    })
    .filter((s) => s.date && s.daysOld >= -1 && (s.hours !== null || s.score !== null))
    .sort((a, b) => b.date.localeCompare(a.date));

  const sleep7d = cleanSleep.filter((s) => s.daysOld <= 7);
  const sleepHoursLatest = cleanSleep.find((s) => s.daysOld <= 2 && s.hours !== null)?.hours ?? null;
  const sleepScoreLatest = cleanSleep.find((s) => s.daysOld <= 2 && s.score !== null)?.score ?? null;
  const validSleepHours7d = sleep7d.filter((s) => s.hours !== null) as Array<{ hours: number }>;
  const validSleepScores7d = sleep7d.filter((s) => s.score !== null) as Array<{ score: number }>;
  const sleepHoursAvg7d =
    validSleepHours7d.length > 0
      ? Number((validSleepHours7d.reduce((acc, s) => acc + s.hours, 0) / validSleepHours7d.length).toFixed(1))
      : null;
  const sleepScoreAvg7d =
    validSleepScores7d.length > 0
      ? Math.round(validSleepScores7d.reduce((acc, s) => acc + s.score, 0) / validSleepScores7d.length)
      : null;

  // 3. Parse Stress & Steps gated by freshness
  const cleanStress = (input.stressRows || [])
    .map((s) => {
      const date = String(s.date || '').slice(0, 10);
      return {
        date,
        daysOld: calendarDaysFromNow(date, now),
        val: Number(s.avg_stress ?? s.stress_level ?? s.value),
      };
    })
    .filter((s) => s.date && s.daysOld >= -1 && Number.isFinite(s.val) && s.val > 0 && s.val <= 100)
    .sort((a, b) => b.date.localeCompare(a.date));

  const stress7d = cleanStress.filter((s) => s.daysOld <= 7);
  const stressLatestRow = cleanStress.find((s) => s.daysOld <= 2) || null;
  const stressLatest = stressLatestRow ? Math.round(stressLatestRow.val) : null;
  const stressAvg7d =
    stress7d.length > 0 ? Math.round(stress7d.reduce((acc, s) => acc + s.val, 0) / stress7d.length) : null;

  const cleanSteps = (input.stepsRows || [])
    .map((s) => {
      const date = String(s.date || '').slice(0, 10);
      return {
        date,
        daysOld: calendarDaysFromNow(date, now),
        val: Number(s.steps ?? s.total_steps),
      };
    })
    .filter((s) => s.date && s.daysOld >= -1 && Number.isFinite(s.val) && s.val >= 0)
    .sort((a, b) => b.date.localeCompare(a.date));
  const steps7d = cleanSteps.filter((s) => s.daysOld <= 7);
  const stepsAvg7d =
    steps7d.length > 0 ? Math.round(steps7d.reduce((acc, s) => acc + s.val, 0) / steps7d.length) : null;

  // 4. Filter valid activities & estimate FTP (forwarding powerTelemetry peaks/hasPower)
  const validActs = (input.activities || []).filter((a) => a && a.date && !isStopWatchType(a.type));

  const ftpReport = estimateFtpFromActivities(
    validActs.map((a) => ({
      ...a,
      id: a.id !== undefined ? String(a.id) : undefined,
      hasPower: a.powerTelemetry?.hasPower ?? undefined,
      peaks: (a.powerTelemetry?.peaks as Record<number, number> | undefined) ?? undefined,
    })),
    {
      userWeightKg: safeWeight,
      bikeWeightKg: safeBikeWeight,
      now,
    }
  );

  const effectiveFtp = Math.max(
    80,
    Math.round(input.athlete.ftp > 0 ? input.athlete.ftp : ftpReport.recommendedFtp || 225)
  );
  const effectiveRhr = Math.round(rhrBaseline30d || safeRhrFallback);

  // 5. Compute 90-day daily TSS series -> CTL, ATL, TSB, ACWR, Monotony, Strain
  const dailyTssMap = new Map<string, number>();
  const longitudinalActivities: LongitudinalActivityInput[] = [];
  const seasonActivities: SeasonActivityInput[] = [];
  const recentActivities: DailyActivitySummary[] = [];

  let runTss72h = 0;
  let runMin72h = 0;
  let bikeTss72h = 0;
  let bikeMin72h = 0;
  let last48hTss = 0;

  // 8-week history aggregates (combined + strict per-sport slices)
  const cutoff56d = nowMs - 56 * 86400 * 1000;
  let count56d = 0;
  let dist56d = 0;
  let durSec56d = 0;
  let ascent56d = 0;
  let longestKm = 0;
  let longestMin = 0;

  let runSessions56d = 0;
  let runDist56d = 0;
  let runDurSec56d = 0;
  let runAscent56d = 0;
  let runLongestKm = 0;
  let runLongestMin = 0;

  let bikeSessions56d = 0;
  let bikeDist56d = 0;
  let bikeDurSec56d = 0;
  let bikeAscent56d = 0;
  let bikeLongestKm = 0;
  let bikeLongestMin = 0;

  const cyclingSpeeds: number[] = [];
  const runningPacesSecKm: number[] = [];
  let bestVdot: number | null = null;

  for (const act of validActs) {
    const ts = parseLocalActivityMs(act.date!);
    if (!Number.isFinite(ts) || ts > nowMs + 12 * 3600 * 1000) continue;

    const isEbike = isEBikeType(act.type, act.name);
    const isStrictRun = isStrictRunningType(act.type, act.name);
    const isAnyRun = isRunningType(act.type, act.name);
    const isBike = !isAnyRun && isCyclingType(act.type, act.name);
    const sport: 'cycling' | 'running' = isAnyRun ? 'running' : 'cycling';
    const { tss, ifScore } = estimateActivityTss(act, effectiveFtp, safeMaxHr, effectiveRhr);

    const dayKey = toIsoDay(new Date(ts));
    dailyTssMap.set(dayKey, (dailyTssMap.get(dayKey) || 0) + tss);

    const distKm = Math.max(0, Number(act.distance || 0));
    const durSec = Math.max(0, Number(act.duration || 0));
    const ascM = Math.max(0, Number(act.ascent || 0));
    const diffHours = (nowMs - ts) / 3600000;

    if (diffHours <= 48 && diffHours >= -6) {
      last48hTss += tss;
    }
    if (diffHours <= 72 && diffHours >= -6) {
      if (isStrictRun) {
        runTss72h += tss;
        runMin72h += durSec / 60;
      } else if (isBike && !isEbike) {
        bikeTss72h += tss;
        bikeMin72h += durSec / 60;
      }
    }

    if (diffHours <= 21 * 24) {
      recentActivities.push({
        date: act.date!,
        type: act.type,
        name: act.name,
        distance: distKm,
        duration: durSec,
        ascent: ascM,
        tss,
        avg_hr: Number(act.avg_hr || 0) || undefined,
        ifScore,
      });
    }

    const cyclingAvgPower =
      !isAnyRun && !isEbike
        ? Number(act.powerTelemetry?.avgPower || act.avg_power || 0) || null
        : null;
    const cyclingNp =
      !isAnyRun && !isEbike
        ? Number(act.powerTelemetry?.np || act.powerTelemetry?.avgPower || act.avg_power || 0) || null
        : null;
    const cyclingPeaks =
      !isAnyRun && !isEbike && act.powerTelemetry?.peaks
        ? (act.powerTelemetry.peaks as Record<number, number>)
        : null;
    const samples = extractActivityTelemetrySamples(act, !isAnyRun && !isEbike);

    if (!isEbike) {
      longitudinalActivities.push({
        id: String(act.id ?? `${dayKey}-${act.name ?? 'act'}`),
        name: String(act.name || (sport === 'running' ? 'Lauf' : 'Radfahrt')),
        date: dayKey,
        sport,
        distanceKm: distKm,
        durationSec: durSec,
        ascentM: ascM,
        tss,
        avgHr: Number(act.avg_hr || 0) || null,
        avgPower: cyclingAvgPower,
        normalizedPower: cyclingNp,
        peaks: cyclingPeaks,
      });

      seasonActivities.push({
        id: String(act.id ?? `${dayKey}-${act.name ?? 'act'}`),
        name: String(act.name || 'Aktivität'),
        date: dayKey,
        sport,
        distanceKm: distKm,
        durationSec: durSec,
        ascentM: ascM,
        tss,
        avgHr: Number(act.avg_hr || 0) || null,
        intensityFactor: ifScore,
        hrSamples: samples.hrSamples.length >= 10 ? samples.hrSamples : undefined,
        powerSamples: samples.powerSamples.length >= 10 ? samples.powerSamples : undefined,
      });
    }

    if (ts >= cutoff56d) {
      count56d++;
      dist56d += distKm;
      durSec56d += durSec;
      ascent56d += ascM;
      if (distKm > longestKm) longestKm = distKm;
      if (durSec / 60 > longestMin) longestMin = Math.round(durSec / 60);

      if (isStrictRun) {
        runSessions56d++;
        runDist56d += distKm;
        runDurSec56d += durSec;
        runAscent56d += ascM;
        if (distKm > runLongestKm) runLongestKm = distKm;
        if (durSec / 60 > runLongestMin) runLongestMin = Math.round(durSec / 60);
        if (distKm >= 3 && durSec >= 600) {
          const paceSecKm = durSec / distKm;
          if (paceSecKm >= 170 && paceSecKm <= 600) runningPacesSecKm.push(paceSecKm);
          const vdot = calculateVdotFromEffort(distKm * 1000, durSec);
          if (vdot && (!bestVdot || vdot > bestVdot)) bestVdot = vdot;
        }
      } else if (isBike && !isEbike) {
        bikeSessions56d++;
        bikeDist56d += distKm;
        bikeDurSec56d += durSec;
        bikeAscent56d += ascM;
        if (distKm > bikeLongestKm) bikeLongestKm = distKm;
        if (durSec / 60 > bikeLongestMin) bikeLongestMin = Math.round(durSec / 60);
        if (distKm >= 10 && durSec >= 1200) {
          const kmh = distKm / (durSec / 3600);
          if (kmh >= 12 && kmh <= 48) cyclingSpeeds.push(kmh);
        }
      }
    }
  }

  // Build 90-day continuous daily CTL/ATL/TSB series using shared Banister EWMA
  const dailySeries = computeBanisterEwmaSeries(dailyTssMap, nowMs, 90);

  const latestPoint = dailySeries[dailySeries.length - 1] || { ctl: 0, atl: 0, tsb: 0 };
  const longitudinal = computeLongitudinalFitnessMetrics(longitudinalActivities, dailySeries, {
    ftp: effectiveFtp,
    weightKg: safeWeight,
  });

  // 6. Compute 80/20 Polarized Distribution (recent 8 weeks)
  const polarization = computePolarizedDistribution(seasonActivities, {
    sportFilter: 'all',
    ftp: effectiveFtp,
    maxHr: safeMaxHr,
    rhr: effectiveRhr,
    maxWeeks: 8,
  });

  // 7. Compute Transparent Energy Reserve / Body Battery (0–100) + Readiness Score
  const hasManualBb =
    input.manualBodyBatteryOverride !== null &&
    input.manualBodyBatteryOverride !== undefined &&
    Number.isFinite(input.manualBodyBatteryOverride) &&
    input.manualBodyBatteryOverride >= 5 &&
    input.manualBodyBatteryOverride <= 100;

  let bodyBattery: number | null = null;
  let bodyBatterySource: 'manual' | 'derived' | 'unavailable' = 'unavailable';

  if (hasManualBb) {
    bodyBattery = Math.round(input.manualBodyBatteryOverride!);
    bodyBatterySource = 'manual';
  } else if (sleepHoursLatest !== null || sleepScoreLatest !== null || stressLatest !== null || rhrLatest !== null) {
    // Transparent derived physiological energy reserve (0–100)
    const sleepHrsBase =
      sleepHoursLatest !== null
        ? Math.max(30, Math.min(95, 50 + (sleepHoursLatest - 5.5) * 16))
        : 74;
    const sleepComponent =
      sleepScoreLatest !== null ? sleepHrsBase * 0.5 + sleepScoreLatest * 0.5 : sleepHrsBase;
    const stressPenalty = stressLatest !== null ? Math.max(0, (stressLatest - 28) * 0.48) : 0;
    const rhrPenalty = rhrZScore !== null && rhrZScore > 0.5 ? (rhrZScore - 0.5) * 9 : 0;
    const loadPenalty = Math.min(22, Math.max(0, last48hTss - 65) * 0.14);
    bodyBattery = Math.max(10, Math.min(98, Math.round(sleepComponent - stressPenalty - rhrPenalty - loadPenalty)));
    bodyBatterySource = 'derived';
  }

  // Synthesize composite vitals readiness score
  let readinessScore: number | null = null;
  if (sleepHoursLatest !== null || rhrLatest !== null || stressLatest !== null || bodyBattery !== null) {
    let score = 80;
    const sleepRef = sleepHoursLatest ?? sleepHoursAvg7d;
    if (sleepRef !== null) {
      if (sleepRef >= 7.8) score += 8;
      else if (sleepRef >= 7.0) score += 3;
      else if (sleepRef < 5.5) score -= 28;
      else if (sleepRef < 6.4) score -= 14;
    }
    if (rhrZScore !== null) {
      if (rhrZScore >= 1.5) score -= 22;
      else if (rhrZScore >= 0.85) score -= 10;
      else if (rhrZScore <= -0.3) score += 4;
    } else if (rhrTodayDelta !== null) {
      if (rhrTodayDelta >= 4.5) score -= 22;
      else if (rhrTodayDelta >= 2.2) score -= 10;
    }
    const stressRef = stressLatest ?? stressAvg7d;
    if (stressRef !== null && stressRef > 45) {
      score -= Math.min(18, Math.round((stressRef - 45) * 0.55));
    }
    if (bodyBattery !== null) {
      // Blend 30% energy reserve so manual watch Body Battery genuinely steers readiness
      score = Math.round(score * 0.7 + bodyBattery * 0.3);
    }
    readinessScore = Math.max(18, Math.min(98, Math.round(score)));
  }

  const readinessTone: 'emerald' | 'amber' | 'rose' | 'slate' =
    readinessScore === null
      ? 'slate'
      : readinessScore >= 76
        ? 'emerald'
        : readinessScore >= 56
          ? 'amber'
          : 'rose';
  const readinessLabel =
    readinessScore === null
      ? 'Keine Vitaldaten'
      : readinessScore >= 76
        ? 'Bereit für Qualität'
        : readinessScore >= 56
          ? 'Moderat / Grundlage'
          : 'Erholung priorisieren';

  const vitals: TrainingVitalsSnapshot = {
    readinessScore,
    readinessLabel,
    readinessTone,
    sleepHoursAvg7d,
    sleepScoreAvg7d,
    sleepHoursLatest,
    sleepScoreLatest,
    rhrLatest,
    rhrBaseline: rhrBaseline30d,
    rhr7dDelta,
    rhrTodayDelta,
    rhrStdDev30d,
    rhrZScore,
    bodyBattery,
    bodyBatterySource,
    stressAvg7d,
    stressLatest,
    stepsAvg7d,
  };

  // Dual-sport mechanical run fatigue classification
  const mechanicalRunFatigue: 'low' | 'moderate' | 'high' =
    runTss72h >= 140 || runMin72h >= 135
      ? 'high'
      : runTss72h >= 75 || runMin72h >= 75
        ? 'moderate'
        : 'low';

  const recentAvgCyclingSpeedKmh =
    cyclingSpeeds.length > 0
      ? Number((cyclingSpeeds.reduce((s, v) => s + v, 0) / cyclingSpeeds.length).toFixed(1))
      : null;
  const recentAvgRunningPaceSecKm =
    runningPacesSecKm.length > 0
      ? Math.round(runningPacesSecKm.reduce((s, v) => s + v, 0) / runningPacesSecKm.length)
      : null;

  const runningPaces = computeRunningPaceTargets(bestVdot, recentAvgRunningPaceSecKm);
  const dominantSport: 'cycling' | 'running' =
    runSessions56d > bikeSessions56d ? 'running' : 'cycling';

  // Phase-adaptive TID recommendation (Seiler, Treff, Casado)
  const pref = input.tidPreference || 'adaptive';
  const activeTidModel: 'polarized' | 'pyramidal' =
    pref === 'polarized'
      ? 'polarized'
      : pref === 'pyramidal'
        ? 'pyramidal'
        : polarization.moderatePct > 22 || latestPoint.ctl >= 45
          ? 'polarized'
          : 'pyramidal';

  const tidRecommendation =
    activeTidModel === 'polarized'
      ? {
          activeModel: 'polarized' as const,
          label: 'Polarisiert (80/20)',
          detail:
            polarization.moderatePct > 22
              ? `Aktuell ${polarization.moderatePct}% in Z3 (Grey Zone) — strikte Trennung in Z1/Z2 + gezielte Z4/Z5-Reize.`
              : '~80% strikt aerob (Z1–Z2) und ~20% hochwertige LT2/VO2max-Reize (Seiler / Treff).',
        }
      : {
          activeModel: 'pyramidal' as const,
          label: 'Pyramidal (Basis-Aufbau)',
          detail:
            '~75–80% Z1–Z2, ~15% kontrollierte Z3-Tempoblöcke und ~5–10% Z4/Z5-Spitzen (Casado).',
        };

  const recentSorted = recentActivities.sort((a, b) => String(b.date).localeCompare(String(a.date)));

  return {
    vitals,
    rhrSwcThresholdBpm,
    load: {
      ctl: Math.round(latestPoint.ctl),
      atl: Math.round(latestPoint.atl),
      tsb: Math.round(latestPoint.tsb),
      acwr: longitudinal.acwr.current ?? 1.0,
      acwrStatus: longitudinal.acwr.status,
      monotony: longitudinal.monotonyStrain.monotony7d,
      strain: longitudinal.monotonyStrain.strain7d,
      weeklyRampRate: longitudinal.rampRate.weeklyCtlDelta,
      z3GreyZonePct: polarization.moderatePct,
      polarizationClass: polarization.statusLabel,
    },
    polarization,
    dualSportLoad72h: {
      runTss: Math.round(runTss72h),
      runMinutes: Math.round(runMin72h),
      bikeTss: Math.round(bikeTss72h),
      bikeMinutes: Math.round(bikeMin72h),
      mechanicalRunFatigue,
    },
    ftpReport,
    effectiveFtp,
    estimatedVdot: bestVdot,
    runningPaces,
    history: {
      avgWeeklySessions: Number((count56d / 8).toFixed(1)),
      avgWeeklyDistanceKm: Number((dist56d / 8).toFixed(1)),
      avgWeeklyDurationHrs: Number((durSec56d / 3600 / 8).toFixed(1)),
      avgWeeklyAscentM: Math.round(ascent56d / 8),
      longestSessionDistanceKm: Number(longestKm.toFixed(1)),
      longestSessionDurationMin: longestMin,
      recentAvgCyclingSpeedKmh,
      recentAvgRunningPaceSecKm,
      estimatedVdot: bestVdot,
      bySport: {
        cycling: {
          avgWeeklySessions: Number((bikeSessions56d / 8).toFixed(1)),
          avgWeeklyDistanceKm: Number((bikeDist56d / 8).toFixed(1)),
          avgWeeklyDurationHrs: Number((bikeDurSec56d / 3600 / 8).toFixed(1)),
          avgWeeklyAscentM: Math.round(bikeAscent56d / 8),
          longestSessionDistanceKm: Number(bikeLongestKm.toFixed(1)),
          longestSessionDurationMin: bikeLongestMin,
        },
        running: {
          avgWeeklySessions: Number((runSessions56d / 8).toFixed(1)),
          avgWeeklyDistanceKm: Number((runDist56d / 8).toFixed(1)),
          avgWeeklyDurationHrs: Number((runDurSec56d / 3600 / 8).toFixed(1)),
          avgWeeklyAscentM: Math.round(runAscent56d / 8),
          longestSessionDistanceKm: Number(runLongestKm.toFixed(1)),
          longestSessionDurationMin: runLongestMin,
        },
      },
    },
    recentActivities: recentSorted,
    dominantSport,
    tidRecommendation,
  };
}

export { formatPaceMinPerKm };
