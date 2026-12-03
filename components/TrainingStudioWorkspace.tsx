import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bookmark,
  Calendar,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Download,
  FileJson,
  Flame,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Wrench,
} from 'lucide-react';
import {
  buildTrainingStudioContext,
  computeWorkoutFuelingGuidance,
  formatStepDurationLabel,
  plannedWorkoutToDraft,
  SCIENTIFIC_WORKOUT_TEMPLATES,
  WorkoutBuilderDraft,
  RawHealthMetricActivity,
  RawRhrRow,
  RawSleepRow,
  RawStressRow,
  RawStepsRow,
  formatPaceMinPerKm,
} from '../utils/workoutBuilderEngine';
import {
  suggestDailyWorkout,
  getWorkoutStepVisuals,
  DailySportChoice,
  DailyTimeBudgetMin,
  DailyFeelChoice,
} from '../utils/dailyWorkoutEngine';
import {
  generateAdaptiveTrainingPlan,
  PlannedWorkout,
  TrainingGoalType,
  TrainingTidPreference,
} from '../utils/trainingPlanEngine';
import {
  GarminExportTargetMode,
  downloadTrainingPlanAsIcs,
  downloadWorkoutAsFit,
  downloadWorkoutAsTcx,
  downloadWorkoutAsZwo,
} from '../utils/garminWorkoutExporter';
import {
  GarminConnectPasteBundle,
  addDaysToIsoDate,
  buildGarminConnectSingleBundle,
  buildGarminConnectWeekBundle,
  copyTextToClipboard,
  downloadGarminConnectWeekJson,
  downloadGarminConnectWorkoutJson,
  formatGermanShortDate,
  generateGarminConnectConsoleSnippet,
  getMondayIsoForWeekOffset,
  getTodayIsoDate,
  resolveWeekdayDateFromMonday,
} from '../utils/garminConnectPasteKit';
import { detectActivityType, isCyclingType, isEBikeType, isRunningType, parseGPX } from '../utils/gpxUtils';
import { apiFetch, getApiUrl } from '../utils/api';
import { WorkoutBuilderPanel } from './training/WorkoutBuilderPanel';
import {
  ActiveGarminPasteNotice,
  GarminConnectPasteDrawer,
} from './training/GarminConnectPasteDrawer';
import { DualSportCoachCards } from './analysis/DualSportCoachCards';
import { analyzeDualSportTrainingAdvice } from '../utils/dualSportTrainingAdvice';
import { NumericProfileInput } from './NumericProfileInput';

export interface TrainingStudioUserProfile {
  weight: number;
  bikeWeight: number;
  ftp: number;
  age?: number;
  maxHr?: number;
  rhr?: number;
}

export interface TrainingStudioWorkspaceProps {
  userProfile: TrainingStudioUserProfile;
  onUpdateUserProfile?: (patch: Partial<TrainingStudioUserProfile>) => void;
}

type StudioMode = 'today' | 'week' | 'builder';

interface HealthMetricsApiData {
  activities: RawHealthMetricActivity[];
  rhr: RawRhrRow[];
  sleep: RawSleepRow[];
  stress: RawStressRow[];
  steps: RawStepsRow[];
}

const GOAL_PRESETS: Record<
  TrainingGoalType,
  { label: string; sport: 'running' | 'cycling'; distanceKm: number; elevationM: number; planWeeks: 4 | 8 | 12 }
> = {
  '10k': { label: '10 km Lauf', sport: 'running', distanceKm: 10, elevationM: 80, planWeeks: 8 },
  halfmarathon: { label: 'Halbmarathon', sport: 'running', distanceKm: 21.1, elevationM: 150, planWeeks: 8 },
  marathon: { label: 'Marathon', sport: 'running', distanceKm: 42.2, elevationM: 250, planWeeks: 12 },
  granfondo: { label: 'Gran Fondo / Radmarathon', sport: 'cycling', distanceKm: 135, elevationM: 2100, planWeeks: 12 },
  tour: { label: 'Alpentour / Mehrtagesfahrt', sport: 'cycling', distanceKm: 110, elevationM: 2600, planWeeks: 8 },
};

const CATEGORY_LABEL_DE: Record<PlannedWorkout['category'], string> = {
  endurance: 'Grundlage',
  threshold: 'Schwelle',
  intensity: 'VO2max',
  climbing: 'Berg / Kraft',
  recovery: 'Erholung',
};

const TONE_DOT_CLASS: Record<'emerald' | 'amber' | 'rose' | 'slate' | 'sky', string> = {
  emerald: 'bg-emerald-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  slate: 'bg-slate-400',
  sky: 'bg-sky-500',
};

export const TrainingStudioWorkspace: React.FC<TrainingStudioWorkspaceProps> = ({
  userProfile,
  onUpdateUserProfile,
}) => {
  const [mode, setMode] = useState<StudioMode>('today');
  const [exportTargetMode, setExportTargetMode] = useState<GarminExportTargetMode>('auto');
  const [showParamsDrawer, setShowParamsDrawer] = useState(false);
  const [showFactorsDrawer, setShowFactorsDrawer] = useState(false);
  const [showGarminPasteDrawer, setShowGarminPasteDrawer] = useState(false);
  const [activeGarminNotice, setActiveGarminNotice] = useState<ActiveGarminPasteNotice | null>(null);
  const [dailyScheduleDate, setDailyScheduleDate] = useState<string>(() => getTodayIsoDate());
  const [planWeek1MondayDate, setPlanWeek1MondayDate] = useState<string>(() =>
    getMondayIsoForWeekOffset(0)
  );

  // Health & Activity Data
  const [healthData, setHealthData] = useState<HealthMetricsApiData>({
    activities: [],
    rhr: [],
    sleep: [],
    stress: [],
    steps: [],
  });
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Scientific Controls (Progressive Disclosure)
  const [useVitalsAdaptation, setUseVitalsAdaptation] = useState(true);
  const [manualBodyBatteryInput, setManualBodyBatteryInput] = useState<string>('');
  const [tidPreference, setTidPreference] = useState<TrainingTidPreference>('adaptive');

  // Local athlete overrides (synced with userProfile prop)
  const [localFtp, setLocalFtp] = useState<number>(userProfile.ftp || 230);
  const [localMaxHr, setLocalMaxHr] = useState<number>(userProfile.maxHr || 185);
  const [localRhr, setLocalRhr] = useState<number>(userProfile.rhr || 55);
  const [localAge, setLocalAge] = useState<number>(userProfile.age || 35);

  useEffect(() => {
    setLocalFtp(userProfile.ftp || 230);
    setLocalMaxHr(userProfile.maxHr || 185);
    setLocalRhr(userProfile.rhr || 55);
    setLocalAge(userProfile.age || 35);
  }, [userProfile.ftp, userProfile.maxHr, userProfile.rhr, userProfile.age]);

  // Daily Mode Filters
  const [dailySport, setDailySport] = useState<DailySportChoice>('auto');
  const [dailyTimeBudget, setDailyTimeBudget] = useState<DailyTimeBudgetMin>('auto');
  const [dailyFeel, setDailyFeel] = useState<DailyFeelChoice>('auto');

  // Weekly Plan Goal State
  const [goalType, setGoalType] = useState<TrainingGoalType>('granfondo');
  const [goalName, setGoalName] = useState<string>('Gran Fondo / Radmarathon');
  const [goalSport, setGoalSport] = useState<'running' | 'cycling'>('cycling');
  const [goalDistanceKm, setGoalDistanceKm] = useState<number>(135);
  const [goalElevationM, setGoalElevationM] = useState<number>(2100);
  const [planWeeks, setPlanWeeks] = useState<4 | 8 | 12>(8);
  const [sessionsPerWeek, setSessionsPerWeek] = useState<'auto' | 3 | 4 | 5 | 6>('auto');
  const [selectedWeekIndex, setSelectedWeekIndex] = useState<number>(0);
  const [gpxUploadNote, setGpxUploadNote] = useState<string | null>(null);
  const gpxInputRef = useRef<HTMLInputElement | null>(null);

  // Workout Builder Draft State
  const [builderDraft, setBuilderDraft] = useState<WorkoutBuilderDraft>(() => ({
    ...SCIENTIFIC_WORKOUT_TEMPLATES[0],
    id: `draft-init-${Date.now()}`,
  }));

  const fetchTelemetry = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await apiFetch(getApiUrl('/api/health-metrics'));
      if (!res.ok) throw new Error(`Server meldet Status ${res.status}`);
      const json = await res.json();
      const payload = json?.data || json || {};
      setHealthData({
        activities: Array.isArray(payload.activities) ? payload.activities : [],
        rhr: Array.isArray(payload.rhr) ? payload.rhr : [],
        sleep: Array.isArray(payload.sleep) ? payload.sleep : [],
        stress: Array.isArray(payload.stress) ? payload.stress : [],
        steps: Array.isArray(payload.steps) ? payload.steps : [],
      });
    } catch (err: any) {
      setLoadError(err?.message || 'Gesundheits- und Aktivitätsdaten konnten nicht geladen werden.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTelemetry();
  }, [fetchTelemetry]);

  const manualBodyBatteryOverride = useMemo(() => {
    const trimmed = manualBodyBatteryInput.trim();
    if (!trimmed) return null;
    const val = Number(trimmed);
    return Number.isFinite(val) && val >= 5 && val <= 100 ? Math.round(val) : null;
  }, [manualBodyBatteryInput]);

  // Unified Scientific Context
  const studioContext = useMemo(
    () =>
      buildTrainingStudioContext({
        activities: healthData.activities,
        rhrRows: healthData.rhr,
        sleepRows: healthData.sleep,
        stressRows: healthData.stress,
        stepsRows: healthData.steps,
        athlete: {
          ftp: localFtp,
          weightKg: userProfile.weight || 75,
          bikeWeightKg: userProfile.bikeWeight || 9,
          age: localAge,
          maxHr: localMaxHr,
          rhrBaseline: localRhr,
        },
        manualBodyBatteryOverride,
        tidPreference,
      }),
    [
      healthData,
      localFtp,
      userProfile.weight,
      userProfile.bikeWeight,
      localAge,
      localMaxHr,
      localRhr,
      manualBodyBatteryOverride,
      tidPreference,
    ]
  );

  // Sync default weekly goal sport once if athlete clearly dominates running and user hasn't customized
  const hasAutoAlignedSportRef = useRef(false);
  useEffect(() => {
    if (!isLoading && !hasAutoAlignedSportRef.current && healthData.activities.length > 0) {
      hasAutoAlignedSportRef.current = true;
      if (studioContext.dominantSport === 'running') {
        const preset = GOAL_PRESETS.halfmarathon;
        setGoalType('halfmarathon');
        setGoalName(preset.label);
        setGoalSport('running');
        setGoalDistanceKm(preset.distanceKm);
        setGoalElevationM(preset.elevationM);
      }
    }
  }, [isLoading, healthData.activities.length, studioContext.dominantSport]);

  // Daily Adaptive Recommendation
  const dailyRec = useMemo(
    () =>
      suggestDailyWorkout({
        requestedSport: dailySport,
        timeBudgetMin: dailyTimeBudget,
        userFeel: dailyFeel,
        useVitalsAdaptation,
        tidPreference,
        polarization8020: {
          lowPct: studioContext.polarization.lowPct,
          moderatePct: studioContext.polarization.moderatePct,
          highPct: studioContext.polarization.highPct,
          status: studioContext.polarization.status,
        },
        goal: {
          sport: goalSport,
          distanceKm: goalDistanceKm,
          elevationM: goalElevationM,
          phase: 'Build',
        },
        athlete: {
          ftp: localFtp,
          estimatedFtp: studioContext.ftpReport.recommendedFtp,
          weightKg: userProfile.weight || 75,
          age: localAge,
          maxHr: localMaxHr,
          rhrBaseline: studioContext.vitals.rhrBaseline || localRhr,
          estimatedVdot: studioContext.estimatedVdot,
          recentAvgRunningPaceSecKm: studioContext.history.recentAvgRunningPaceSecKm,
        },
        load: {
          ctl: studioContext.load.ctl,
          atl: studioContext.load.atl,
          tsb: studioContext.load.tsb,
          acwr: studioContext.load.acwr,
          monotony: studioContext.load.monotony,
          z3GreyZonePct: studioContext.load.z3GreyZonePct,
        },
        recentActivities: studioContext.recentActivities,
        vitals: studioContext.vitals,
      }),
    [
      dailySport,
      dailyTimeBudget,
      dailyFeel,
      useVitalsAdaptation,
      tidPreference,
      studioContext,
      goalSport,
      goalDistanceKm,
      goalElevationM,
      localFtp,
      userProfile.weight,
      localAge,
      localMaxHr,
      localRhr,
    ]
  );

  const weeklyPlanHistory = useMemo(
    () => ({
      ...studioContext.history,
      ...studioContext.history.bySport[goalSport],
    }),
    [studioContext.history, goalSport]
  );

  // Weekly Adaptive Periodized Plan
  const weeklyPlan = useMemo(
    () =>
      generateAdaptiveTrainingPlan({
        goal: {
          name: goalName,
          type: goalType,
          sport: goalSport,
          distanceKm: goalDistanceKm,
          elevationM: goalElevationM,
          planWeeks,
          sessionsPerWeek,
          useVitalsAdaptation,
          tidPreference,
        },
        athlete: {
          ftp: localFtp,
          estimatedFtp: studioContext.ftpReport.recommendedFtp,
          weightKg: userProfile.weight || 75,
          bikeWeightKg: userProfile.bikeWeight || 9,
          age: localAge,
          maxHr: localMaxHr,
          rhrBaseline: studioContext.vitals.rhrBaseline || localRhr,
        },
        load: {
          ctl: studioContext.load.ctl,
          atl: studioContext.load.atl,
          tsb: studioContext.load.tsb,
          acwr: studioContext.load.acwr,
          weeklyRampRate: studioContext.load.weeklyRampRate,
          monotony: studioContext.load.monotony,
          strain: studioContext.load.strain,
          polarizationClass: studioContext.load.polarizationClass,
          z3GreyZonePct: studioContext.load.z3GreyZonePct,
        },
        history: weeklyPlanHistory,
        vitals: studioContext.vitals,
      }),
    [
      goalName,
      goalType,
      goalSport,
      goalDistanceKm,
      goalElevationM,
      planWeeks,
      sessionsPerWeek,
      useVitalsAdaptation,
      tidPreference,
      localFtp,
      studioContext,
      weeklyPlanHistory,
      userProfile.weight,
      userProfile.bikeWeight,
      localAge,
      localMaxHr,
      localRhr,
    ]
  );

  const dualSportAdvice = useMemo(
    () =>
      analyzeDualSportTrainingAdvice({
        activities: healthData.activities.map((a, idx) => ({
          id: String(a.id ?? `act-${idx}`),
          date: a.date,
          type: a.type,
          name: a.name || 'Aktivität',
          distance: Number(a.distance || 0),
          duration: Number(a.duration || 0),
          ascent: Number(a.ascent || 0),
          avg_hr: a.avg_hr ?? undefined,
        })),
        athlete: {
          ftp: localFtp,
          estimatedFtp: studioContext.ftpReport.recommendedFtp,
          weightKg: userProfile.weight || 75,
          age: localAge,
          maxHr: localMaxHr,
          rhrBaseline: studioContext.vitals.rhrBaseline || localRhr,
        },
        vitals: studioContext.vitals,
      }),
    [healthData.activities, localFtp, studioContext.ftpReport.recommendedFtp, studioContext.vitals, userProfile.weight, localAge, localMaxHr, localRhr]
  );

  const currentWeekAdherence = useMemo(() => {
    const targetTss = Math.max(0, weeklyPlan.weeks[0]?.targetTss || 0);
    const targetSessions = Math.max(0, weeklyPlan.weeks[0]?.workouts.length || 0);
    const now = new Date();
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dayOffset = (monday.getDay() + 6) % 7;
    monday.setDate(monday.getDate() - dayOffset);
    const startYmd = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
    const completed = studioContext.recentActivities.filter((a) => {
      if (!a.date || a.date.slice(0, 10) < startYmd) return false;
      if (isEBikeType(a.type, a.name)) return false;
      return goalSport === 'running'
        ? isRunningType(a.type, a.name)
        : isCyclingType(a.type, a.name) && !isRunningType(a.type, a.name);
    });
    const actualTss = Math.round(completed.reduce((s, a) => s + (a.tss || 0), 0));
    const pct = targetTss > 0 ? Math.min(100, Math.round((actualTss / targetTss) * 100)) : 0;
    return { actualTss, targetTss, sessionsCount: completed.length, targetSessions, pct };
  }, [weeklyPlan.weeks, studioContext.recentActivities, goalSport]);

  useEffect(() => {
    if (selectedWeekIndex >= weeklyPlan.weeks.length) {
      setSelectedWeekIndex(0);
    }
  }, [selectedWeekIndex, weeklyPlan.weeks.length]);

  const activeWeek = weeklyPlan.weeks[selectedWeekIndex] || weeklyPlan.weeks[0];
  const activeWeekMondayIso = useMemo(
    () => addDaysToIsoDate(planWeek1MondayDate, selectedWeekIndex * 7),
    [planWeek1MondayDate, selectedWeekIndex]
  );

  const buildGarminExportOpts = useCallback(
    (sport: 'cycling' | 'running') => ({
      sport,
      targetMode: exportTargetMode,
      ftp: studioContext.effectiveFtp,
      maxHr: localMaxHr,
      rhr: studioContext.vitals.rhrBaseline || localRhr,
    }),
    [exportTargetMode, studioContext.effectiveFtp, localMaxHr, studioContext.vitals.rhrBaseline, localRhr]
  );

  const handleCopyJsonBundle = useCallback(
    async (bundle: GarminConnectPasteBundle, label: string) => {
      await copyTextToClipboard(JSON.stringify(bundle, null, 2));
      setActiveGarminNotice({
        id: Date.now(),
        label,
        bundle,
        copiedMode: 'json',
      });
    },
    []
  );

  const handleCopyConsoleSnippet = useCallback(
    async (bundle: GarminConnectPasteBundle, label: string) => {
      const snippet = generateGarminConnectConsoleSnippet(bundle);
      await copyTextToClipboard(snippet);
      setActiveGarminNotice({
        id: Date.now(),
        label,
        bundle,
        copiedMode: 'console',
      });
    },
    []
  );

  const handleCopyWorkoutForGarmin = useCallback(
    async (workout: PlannedWorkout, sport: 'cycling' | 'running', dateIso: string) => {
      const bundle = buildGarminConnectSingleBundle(workout, dateIso, buildGarminExportOpts(sport));
      await handleCopyJsonBundle(bundle, workout.title);
    },
    [buildGarminExportOpts, handleCopyJsonBundle]
  );

  const handleCopyWeekForGarmin = useCallback(async () => {
    if (!activeWeek) return;
    const bundle = buildGarminConnectWeekBundle(
      activeWeek,
      activeWeekMondayIso,
      buildGarminExportOpts(goalSport)
    );
    await handleCopyJsonBundle(bundle, `Woche ${activeWeek.weekNumber}: ${activeWeek.phase}`);
  }, [activeWeek, activeWeekMondayIso, buildGarminExportOpts, goalSport, handleCopyJsonBundle]);

  const primaryVisuals = useMemo(
    () =>
      getWorkoutStepVisuals(
        dailyRec.primaryWorkout,
        dailyRec.resolvedSport,
        studioContext.effectiveFtp,
        localMaxHr,
        studioContext.vitals.rhrBaseline || localRhr
      ),
    [dailyRec.primaryWorkout, dailyRec.resolvedSport, studioContext.effectiveFtp, localMaxHr, studioContext.vitals.rhrBaseline, localRhr]
  );

  const primaryVisualTotalMin = useMemo(
    () => Math.max(1, primaryVisuals.reduce((s, seg) => s + seg.minutes, 0)),
    [primaryVisuals]
  );

  const openInBuilder = (workout: PlannedWorkout, sport: 'cycling' | 'running') => {
    const converted = plannedWorkoutToDraft(
      workout,
      sport,
      studioContext.effectiveFtp,
      localMaxHr,
      studioContext.vitals.rhrBaseline || localRhr
    );
    setBuilderDraft(converted);
    setMode('builder');
  };

  const handleGoalPresetChange = (nextType: TrainingGoalType) => {
    const preset = GOAL_PRESETS[nextType];
    setGoalType(nextType);
    setGoalName(preset.label);
    setGoalSport(preset.sport);
    setGoalDistanceKm(preset.distanceKm);
    setGoalElevationM(preset.elevationM);
    setPlanWeeks(preset.planWeeks);
    setGpxUploadNote(null);
  };

  const handleGoalGpxUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const track = await parseGPX(text, file.name);
      if (track) {
        const dist = Math.max(5, Math.round((track.distance || 0) * 10) / 10);
        const elev = Math.max(0, Math.round(track.ascent || 0));
        const detectedSport = detectActivityType(track.points || [], track.name || '', file.name, track.activityType) === 'running' ? 'running' : 'cycling';
        setGoalName(track.name || file.name.replace(/\.gpx$/i, ''));
        setGoalSport(detectedSport);
        setGoalDistanceKm(dist);
        setGoalElevationM(elev);
        setGpxUploadNote(`GPX geladen (${detectedSport === 'running' ? 'Laufen' : 'Radsport'}): ${dist} km · ${elev} hm`);
      }
    } catch {
      setGpxUploadNote('GPX-Datei konnte nicht gelesen werden.');
    } finally {
      e.target.value = '';
    }
  };

  const applyAthletePatch = (patch: Partial<TrainingStudioUserProfile>) => {
    if (patch.ftp !== undefined) setLocalFtp(patch.ftp);
    if (patch.maxHr !== undefined) setLocalMaxHr(patch.maxHr);
    if (patch.rhr !== undefined) setLocalRhr(patch.rhr);
    if (patch.age !== undefined) setLocalAge(patch.age);
    onUpdateUserProfile?.(patch);
  };

  const readinessTone: 'emerald' | 'amber' | 'rose' | 'slate' =
    dailyRec.dailyReadinessScore >= 75
      ? 'emerald'
      : dailyRec.dailyReadinessScore >= 45
        ? 'amber'
        : 'rose';
  const bbLabel =
    studioContext.vitals.bodyBatterySource === 'manual' ? 'Body Battery' : 'Energie-Res.';

  return (
    <div className="w-full h-full overflow-y-auto bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 space-y-5">
        {/* 1. Compact Single-Line Readiness & Telemetry Strip */}
        <section
          aria-label="Bereitschaft und Trainings-Telemetrie"
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl"
        >
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            {isLoading ? (
              <div className="flex items-center gap-4 animate-pulse w-full max-w-2xl">
                <div className="h-4 w-32 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-4 w-24 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-4 w-28 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-4 w-36 bg-slate-200 dark:bg-slate-800 rounded hidden sm:block" />
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full ${TONE_DOT_CLASS[readinessTone]}`} />
                  <span className="text-slate-500 dark:text-slate-400">Bereitschaft</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                    {dailyRec.dailyReadinessScore}/100
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500 dark:text-slate-400">{bbLabel}</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                    {studioContext.vitals.bodyBattery !== null && studioContext.vitals.bodyBattery !== undefined
                      ? `${studioContext.vitals.bodyBattery}`
                      : '–'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500 dark:text-slate-400">Schlaf</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                    {studioContext.vitals.sleepHoursLatest !== null &&
                    studioContext.vitals.sleepHoursLatest !== undefined
                      ? `${studioContext.vitals.sleepHoursLatest.toFixed(1)} h`
                      : studioContext.vitals.sleepHoursAvg7d !== null
                        ? `Ø ${studioContext.vitals.sleepHoursAvg7d.toFixed(1)} h`
                        : '–'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500 dark:text-slate-400">RHR</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                    {studioContext.vitals.rhrLatest !== null
                      ? `${studioContext.vitals.rhrLatest} bpm`
                      : `${localRhr} bpm`}
                  </span>
                  {studioContext.vitals.rhrTodayDelta !== null &&
                    studioContext.vitals.rhrTodayDelta !== undefined && (
                      <span
                        className={`font-mono tabular-nums text-[11px] ${
                          studioContext.vitals.rhrTodayDelta >= 2.5
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        ({studioContext.vitals.rhrTodayDelta >= 0 ? '+' : ''}
                        {studioContext.vitals.rhrTodayDelta.toFixed(1)})
                      </span>
                    )}
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500 dark:text-slate-400">CTL / TSB / ACWR</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                    {studioContext.load.ctl} · {studioContext.load.tsb >= 0 ? '+' : ''}
                    {studioContext.load.tsb} · {studioContext.load.acwr.toFixed(2)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500 dark:text-slate-400">80/20</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                    {studioContext.polarization.totalMinutes > 0
                      ? `${studioContext.polarization.lowPct}/${studioContext.polarization.moderatePct}/${studioContext.polarization.highPct}%`
                      : '–'}
                  </span>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowParamsDrawer((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Datenbasis & Parameter
              {showParamsDrawer ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>

          {/* Progressive Disclosure Parameter Drawer */}
          {showParamsDrawer && (
            <div className="px-4 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="space-y-1.5">
                  <div className="font-medium text-slate-700 dark:text-slate-300">Vitaldaten-Schutz</div>
                  <label className="flex items-center gap-2 cursor-pointer text-slate-600 dark:text-slate-400">
                    <input
                      type="checkbox"
                      checked={useVitalsAdaptation}
                      onChange={(e) => setUseVitalsAdaptation(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>Schlaf, RHR (30d-SWC) & Stress aktiv drosseln</span>
                  </label>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {studioContext.rhrSwcThresholdBpm
                      ? `Individuelle RHR-Schwelle (SWC): ±${studioContext.rhrSwcThresholdBpm} bpm`
                      : 'Mindestens 5 RHR-Werte für individuelle SWC-Berechnung.'}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block font-medium text-slate-700 dark:text-slate-300">
                    Body Battery Override (Garmin Uhr, optional)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={5}
                      max={100}
                      placeholder={
                        studioContext.vitals.bodyBattery !== null &&
                        studioContext.vitals.bodyBattery !== undefined
                          ? `Abgeleitet: ${studioContext.vitals.bodyBattery}`
                          : '5–100'
                      }
                      value={manualBodyBatteryInput}
                      onChange={(e) => setManualBodyBatteryInput(e.target.value)}
                      className="w-28 px-2.5 py-1.5 font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    />
                    {manualBodyBatteryInput && (
                      <button
                        type="button"
                        onClick={() => setManualBodyBatteryInput('')}
                        className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 underline"
                      >
                        Auto
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Leer = transparente Ableitung aus Schlaf, Stress, RHR-Z & 48h-TSS.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block font-medium text-slate-700 dark:text-slate-300">
                    Intensitätsverteilung (TID)
                  </label>
                  <select
                    value={tidPreference}
                    onChange={(e) => setTidPreference(e.target.value as TrainingTidPreference)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  >
                    <option value="adaptive">Adaptiv (Pyramidal → Polarisiert)</option>
                    <option value="polarized">Polarisiert (80/20 Seiler)</option>
                    <option value="pyramidal">Pyramidal (Basis-Aufbau)</option>
                  </select>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Aktiv: {studioContext.tidRecommendation.label}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <div className="font-medium text-slate-700 dark:text-slate-300">
                    Athleten-Zonen (FTP / HF / Alter)
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={80}
                      max={600}
                      value={localFtp}
                      onChange={(e) => applyAthletePatch({ ftp: Math.max(80, Number(e.target.value) || 200) })}
                      title="FTP (Watt)"
                      className="w-16 px-2 py-1 font-mono tabular-nums rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <span className="text-slate-400">W</span>
                    <input
                      type="number"
                      min={120}
                      max={230}
                      value={localMaxHr}
                      onChange={(e) =>
                        applyAthletePatch({ maxHr: Math.max(120, Number(e.target.value) || 185) })
                      }
                      title="Maximalpuls"
                      className="w-16 px-2 py-1 font-mono tabular-nums rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <span className="text-slate-400">HF</span>
                    <input
                      type="number"
                      min={16}
                      max={90}
                      value={localAge}
                      onChange={(e) =>
                        applyAthletePatch({ age: Math.max(16, Number(e.target.value) || 35) })
                      }
                      title="Alter (Masters 2:1 ab 45 J.)"
                      className="w-14 px-2 py-1 font-mono tabular-nums rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <span className="text-slate-400">J.</span>
                  </div>
                  {studioContext.ftpReport.recommendedFtp &&
                    Math.abs(studioContext.ftpReport.recommendedFtp - localFtp) >= 10 && (
                      <button
                        type="button"
                        onClick={() =>
                          applyAthletePatch({ ftp: studioContext.ftpReport.recommendedFtp! })
                        }
                        className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline font-mono tabular-nums"
                      >
                        eFTP {studioContext.ftpReport.recommendedFtp} W übernehmen
                      </button>
                    )}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
                  <span>
                    72h Lauf-Last: {studioContext.dualSportLoad72h.runTss} TSS ({studioContext.dualSportLoad72h.runMinutes}m ·{' '}
                    {studioContext.dualSportLoad72h.mechanicalRunFatigue === 'high'
                      ? 'hoch'
                      : studioContext.dualSportLoad72h.mechanicalRunFatigue === 'moderate'
                        ? 'moderat'
                        : 'niedrig'}
                    )
                  </span>
                  <span>
                    72h Rad-Last: {studioContext.dualSportLoad72h.bikeTss} TSS ({studioContext.dualSportLoad72h.bikeMinutes}m)
                  </span>
                  <span>
                    Schwellenpace: {formatPaceMinPerKm(studioContext.runningPaces.thresholdSecKm)} ({studioContext.runningPaces.sourceLabel})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={fetchTelemetry}
                  className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400"
                >
                  <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
                  Daten neu laden
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Non-blocking warning if API failed or no activities yet */}
        {loadError && (
          <div className="px-4 py-2.5 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
            <span>{loadError} — Baukasten und manuelle Planung funktionieren weiterhin vollständig.</span>
            <button
              type="button"
              onClick={fetchTelemetry}
              className="font-semibold underline shrink-0"
            >
              Erneut laden
            </button>
          </div>
        )}

        {!isLoading && !loadError && healthData.activities.length === 0 && (
          <div className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-600 dark:text-slate-400">
            Noch keine Aktivitäten oder Garmin-Vitaldaten in der Datenbank — Empfehlungen nutzen dein Athleten-Profil (FTP {localFtp} W, MaxHF {localMaxHr}). Synchronisiere Garmin unter „Dashboard“, um Schlaf, RHR und 80/20 automatisch einzubinden.
          </div>
        )}

        {/* 2. Mode Switcher Row + Single Export Target Selector */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Trainings-Modus"
            className="inline-flex rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1"
          >
            {(
              [
                { id: 'today', label: 'Heute' },
                { id: 'week', label: 'Wochenplan' },
                { id: 'builder', label: 'Baukasten' },
              ] as Array<{ id: StudioMode; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                role="tab"
                aria-selected={mode === tab.id}
                type="button"
                onClick={() => setMode(tab.id)}
                className={`px-4 py-1.5 text-sm font-medium rounded-lg transition-colors ${
                  mode === tab.id
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <button
              type="button"
              onClick={() => setShowGarminPasteDrawer((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-medium rounded-lg border transition-colors ${
                showGarminPasteDrawer
                  ? 'bg-indigo-600 border-indigo-600 text-white'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
              title="Trainings ohne Intervals.icu direkt auf connect.garmin.com einfügen"
            >
              <Bookmark className="w-3.5 h-3.5" />
              Garmin Paste-Kit
              {showGarminPasteDrawer ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>

            <div className="flex items-center gap-2">
              <span className="text-slate-500 dark:text-slate-400">Export-Ziel:</span>
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-0.5">
                {(
                  [
                    { id: 'auto', label: 'Auto' },
                    { id: 'power', label: 'Watt' },
                    { id: 'hr', label: 'Puls' },
                    { id: 'pace', label: 'Pace' },
                  ] as Array<{ id: GarminExportTargetMode; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setExportTargetMode(opt.id)}
                    className={`px-2.5 py-1 font-medium rounded-md transition-colors ${
                      exportTargetMode === opt.id
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Garmin Connect Paste-Kit Drawer & Copy Confirmation Strip */}
        <GarminConnectPasteDrawer
          isOpen={showGarminPasteDrawer}
          onClose={() => setShowGarminPasteDrawer(false)}
          activeNotice={activeGarminNotice}
          onDismissNotice={() => setActiveGarminNotice(null)}
          onCopyConsoleSnippet={handleCopyConsoleSnippet}
          onCopyJsonBundle={handleCopyJsonBundle}
        />

        {/* 3. MODE: HEUTE (Adaptive Daily Workout) */}
        {mode === 'today' && (
          <div className="space-y-5">
            {/* Clean 3-Filter Toolbar */}
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-slate-500 dark:text-slate-400">Sport</span>
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-0.5">
                  {(
                    [
                      { id: 'auto', label: 'Auto' },
                      { id: 'cycling', label: 'Rad' },
                      { id: 'running', label: 'Laufen' },
                    ] as Array<{ id: DailySportChoice; label: string }>
                  ).map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setDailySport(s.id)}
                      className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                        dailySport === s.id
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-slate-500 dark:text-slate-400">Zeit</span>
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-0.5">
                  {(['auto', 30, 45, 60, 90, 120] as DailyTimeBudgetMin[]).map((t) => (
                    <button
                      key={String(t)}
                      type="button"
                      onClick={() => setDailyTimeBudget(t)}
                      className={`px-2 py-1 rounded-md font-mono tabular-nums font-medium transition-colors ${
                        dailyTimeBudget === t
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      {t === 'auto' ? 'Auto' : `${t}m`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-slate-500 dark:text-slate-400">Gefühl</span>
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-0.5">
                  {(
                    [
                      { id: 'auto', label: 'Auto' },
                      { id: 'fresh', label: 'Frisch' },
                      { id: 'normal', label: 'Normal' },
                      { id: 'tired', label: 'Müde' },
                    ] as Array<{ id: DailyFeelChoice; label: string }>
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setDailyFeel(f.id)}
                      className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                        dailyFeel === f.id
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Single Dominant Primary Workout Surface */}
            <article className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 space-y-5">
              {/* Header */}
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5 max-w-3xl">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span className={`w-2 h-2 rounded-full ${TONE_DOT_CLASS[dailyRec.tone]}`} />
                    <span className="font-sans font-semibold text-slate-700 dark:text-slate-200">
                      {dailyRec.resolvedSport === 'cycling' ? 'Radfahren' : 'Laufen'}
                    </span>
                    <span>·</span>
                    <span>{dailyRec.zoneBadge}</span>
                    <span>·</span>
                    <span>RPE {dailyRec.rpeRange[0]}–{dailyRec.rpeRange[1]}</span>
                    <span>·</span>
                    <span>IF {dailyRec.targetIf.toFixed(2)}</span>
                    <span>·</span>
                    <span>Erholung ~{dailyRec.estimatedRecoveryHours} h</span>
                  </div>

                  <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                    {dailyRec.primaryWorkout.title}
                  </h1>
                  <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                    {dailyRec.primaryWorkout.description}
                  </p>
                </div>

                <div className="flex items-center gap-5 font-mono tabular-nums shrink-0">
                  <div>
                    <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Dauer</div>
                    <div className="text-lg font-semibold text-slate-900 dark:text-white">
                      {dailyRec.primaryWorkout.estimatedDurationMin} Min
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">TSS</div>
                    <div className="text-lg font-semibold text-slate-900 dark:text-white">
                      {dailyRec.primaryWorkout.tss}
                    </div>
                  </div>
                  {dailyRec.primaryWorkout.targetDistanceKm && (
                    <div>
                      <div className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Distanz</div>
                      <div className="text-lg font-semibold text-slate-900 dark:text-white">
                        ~{dailyRec.primaryWorkout.targetDistanceKm} km
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Evidence & Fueling Metadata Line */}
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-600 dark:text-slate-300 pt-1">
                {dailyRec.primaryWorkout.scientificBasis && (
                  <span className="inline-flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                    <span>{dailyRec.primaryWorkout.scientificBasis}</span>
                  </span>
                )}
                {dailyRec.primaryWorkout.fuelingSummary && (
                  <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                    <Flame className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    <span>Verpflegung: {dailyRec.primaryWorkout.fuelingSummary}</span>
                  </span>
                )}
              </div>

              {/* Proportional Step Intensity Bar */}
              <div className="h-20 w-full flex items-end gap-px rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 p-2 overflow-hidden">
                {primaryVisuals.map((seg, idx) => (
                  <div
                    key={`${seg.label}-${idx}`}
                    title={`${seg.label} (${formatStepDurationLabel(seg.minutes)})`}
                    style={{ flexGrow: Math.max(0.1, seg.minutes), flexBasis: 0, height: `${seg.heightPct}%` }}
                    className={`${seg.colorClass} rounded-t-xs`}
                  />
                ))}
              </div>

              {/* Compact Tabular Step List */}
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Block</th>
                      <th className="py-2 px-3 font-medium">Dauer / Intervalle</th>
                      <th className="py-2 px-3 font-medium">
                        {dailyRec.resolvedSport === 'cycling' ? 'Ziel-Leistung' : 'Ziel-Pace'}
                      </th>
                      <th className="py-2 pl-3 font-medium text-right">Ziel-HF (Karvonen)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {dailyRec.primaryWorkout.steps.map((st, idx) => (
                      <tr key={`${st.name}-${idx}`}>
                        <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-slate-100">
                          {st.name}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {st.reps && st.reps > 1
                            ? `${st.reps} × ${formatStepDurationLabel(st.durationMinutes)}${
                                st.restDurationMinutes
                                  ? ` / ${formatStepDurationLabel(st.restDurationMinutes)} Pause`
                                  : ''
                              }`
                            : formatStepDurationLabel(st.durationMinutes)}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {dailyRec.resolvedSport === 'cycling' && st.targetWattsRange
                            ? `${st.targetWattsRange[0]}–${st.targetWattsRange[1]} W${
                                st.targetFtpPercent ? ` (${st.targetFtpPercent}%)` : ''
                              }`
                            : dailyRec.resolvedSport === 'running' && st.targetPaceRangeSecKm
                              ? `${formatPaceMinPerKm(st.targetPaceRangeSecKm[0])}–${formatPaceMinPerKm(
                                  st.targetPaceRangeSecKm[1]
                                )}`
                              : 'Locker nach Gefühl'}
                        </td>
                        <td className="py-2.5 pl-3 font-mono tabular-nums text-right text-slate-600 dark:text-slate-400">
                          {st.targetHrBpmRange
                            ? `${st.targetHrBpmRange[0]}–${st.targetHrBpmRange[1]} bpm`
                            : '–'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Action Row */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="date"
                    value={dailyScheduleDate}
                    onChange={(e) => setDailyScheduleDate(e.target.value)}
                    aria-label="Zieldatum im Garmin Kalender"
                    className="h-9 px-2.5 text-xs font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      handleCopyWorkoutForGarmin(
                        dailyRec.primaryWorkout,
                        dailyRec.resolvedSport,
                        dailyScheduleDate
                      )
                    }
                    className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ClipboardCopy className="w-3.5 h-3.5" />
                    Für Garmin kopieren
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadGarminConnectWorkoutJson(
                        dailyRec.primaryWorkout,
                        buildGarminExportOpts(dailyRec.resolvedSport)
                      )
                    }
                    className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    title="Natives Garmin Connect Workout .json herunterladen"
                  >
                    <FileJson className="w-3.5 h-3.5 text-indigo-500" />
                    Garmin JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => openInBuilder(dailyRec.primaryWorkout, dailyRec.resolvedSport)}
                    className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    Baukasten
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadWorkoutAsFit(
                        dailyRec.primaryWorkout,
                        buildGarminExportOpts(dailyRec.resolvedSport)
                      )
                    }
                    className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    FIT
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadWorkoutAsTcx(
                        dailyRec.primaryWorkout,
                        buildGarminExportOpts(dailyRec.resolvedSport)
                      )
                    }
                    className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    TCX
                  </button>
                  {dailyRec.resolvedSport === 'cycling' && (
                    <button
                      type="button"
                      onClick={() =>
                        downloadWorkoutAsZwo(
                          dailyRec.primaryWorkout,
                          buildGarminExportOpts('cycling')
                        )
                      }
                      className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      ZWO
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setShowFactorsDrawer((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap cursor-pointer"
                >
                  <Activity className="w-3.5 h-3.5" />
                  Steuerungs-Signale ({dailyRec.factors.length})
                  {showFactorsDrawer ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
              </div>

              {/* Collapsible Scientific Rationale / Factors */}
              {showFactorsDrawer && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    <span className="font-medium text-slate-800 dark:text-slate-200">Sport-Steuerung: </span>
                    {dailyRec.sportReason}
                  </p>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                    {dailyRec.factors.map((f, idx) => {
                      const dotClass =
                        f.impact === 'positive'
                          ? 'bg-emerald-500'
                          : f.impact === 'limit'
                            ? 'bg-rose-500'
                            : f.impact === 'caution'
                              ? 'bg-amber-500'
                              : 'bg-slate-400';
                      return (
                        <div key={`${f.label}-${idx}`} className="py-2 flex flex-wrap items-baseline justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
                            <span className="font-medium text-slate-800 dark:text-slate-200">{f.label}</span>
                            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">{f.value}</span>
                          </div>
                          <span className="text-slate-500 dark:text-slate-400">{f.detail}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </article>

            {/* Slim Single-Line Alternatives */}
            {dailyRec.alternatives.length > 0 && (
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-600 dark:text-slate-400">
                  Alternativen für heute
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {dailyRec.alternatives.map((alt, idx) => (
                    <div
                      key={`${alt.label}-${idx}`}
                      className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {alt.workout.title}
                        </div>
                        <div className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          {alt.label} · {alt.workout.estimatedDurationMin} Min · {alt.workout.tss} TSS · {alt.zoneBadge}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyWorkoutForGarmin(alt.workout, alt.sport, dailyScheduleDate)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
                        >
                          <ClipboardCopy className="w-3 h-3" />
                          Garmin
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            downloadGarminConnectWorkoutJson(
                              alt.workout,
                              buildGarminExportOpts(alt.sport)
                            )
                          }
                          className="px-2.5 py-1.5 font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          JSON
                        </button>
                        <button
                          type="button"
                          onClick={() => openInBuilder(alt.workout, alt.sport)}
                          className="px-2.5 py-1.5 font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          Baukasten
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            downloadWorkoutAsFit(alt.workout, buildGarminExportOpts(alt.sport))
                          }
                          className="px-2.5 py-1.5 font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          FIT
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <DualSportCoachCards
              advice={dualSportAdvice}
              activeSportChoice={dailySport}
              onSelectSportWorkout={(sport, workout) => openInBuilder(workout, sport)}
              onCopyGarminConnect={(workout, sport) =>
                handleCopyWorkoutForGarmin(workout, sport, dailyScheduleDate)
              }
              onExportGarminJson={(workout, sport) =>
                downloadGarminConnectWorkoutJson(workout, buildGarminExportOpts(sport))
              }
              onExportFit={(workout, sport) =>
                downloadWorkoutAsFit(workout, buildGarminExportOpts(sport))
              }
              onExportTcx={(workout, sport) =>
                downloadWorkoutAsTcx(workout, buildGarminExportOpts(sport))
              }
              onExportZwo={(workout, sport) =>
                downloadWorkoutAsZwo(workout, buildGarminExportOpts(sport))
              }
            />
          </div>
        )}

        {/* 4. MODE: WOCHENPLAN (Periodized 4/8/12-Week Plan) */}
        {mode === 'week' && (
          <div className="space-y-4">
            {/* Compact Single-Line Goal Bar */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-end gap-3 text-xs">
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Ziel-Vorlage</label>
                  <select
                    value={goalType}
                    onChange={(e) => handleGoalPresetChange(e.target.value as TrainingGoalType)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-medium"
                  >
                    {(Object.keys(GOAL_PRESETS) as TrainingGoalType[]).map((key) => (
                      <option key={key} value={key}>
                        {GOAL_PRESETS[key].label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Distanz (km)</label>
                  <NumericProfileInput
                    min={5}
                    max={400}
                    step={0.5}
                    allowDecimal
                    value={goalDistanceKm}
                    onChange={(val) => setGoalDistanceKm(Math.max(5, val))}
                    className="w-20 px-2.5 py-1.5 font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    ariaLabel="Distanz (km)"
                  />
                </div>

                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Höhenmeter</label>
                  <NumericProfileInput
                    min={0}
                    max={10000}
                    step={50}
                    value={goalElevationM}
                    onChange={(val) => setGoalElevationM(Math.max(0, val))}
                    className="w-24 px-2.5 py-1.5 font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    ariaLabel="Höhenmeter"
                  />
                </div>

                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Wochen</label>
                  <select
                    value={planWeeks}
                    onChange={(e) => setPlanWeeks(Number(e.target.value) as 4 | 8 | 12)}
                    className="px-2.5 py-1.5 font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value={4}>4 W</option>
                    <option value={8}>8 W</option>
                    <option value={12}>12 W</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Einheiten / W</label>
                  <select
                    value={String(sessionsPerWeek)}
                    onChange={(e) =>
                      setSessionsPerWeek(
                        e.target.value === 'auto' ? 'auto' : (Number(e.target.value) as 3 | 4 | 5 | 6)
                      )
                    }
                    className="px-2.5 py-1.5 font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="auto">Auto ({weeklyPlan.resolvedSessionsPerWeek})</option>
                    <option value="3">3</option>
                    <option value="4">4</option>
                    <option value="5">5</option>
                    <option value="6">6</option>
                  </select>
                </div>

                <div className="ml-auto flex items-center gap-2">
                  <input
                    ref={gpxInputRef}
                    type="file"
                    accept=".gpx"
                    onChange={handleGoalGpxUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => gpxInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Ziel-GPX
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadTrainingPlanAsIcs(weeklyPlan, goalName)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                    title="Trainingsplan als Kalender (.ics) exportieren"
                  >
                    <Calendar className="w-3.5 h-3.5" />
                    Kalender (.ics)
                  </button>
                </div>
              </div>

              {/* Compact Summary Line */}
              <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                <span>
                  <strong className="font-sans text-slate-900 dark:text-slate-100">{goalName}</strong>
                </span>
                <span>Ziel-Readiness {weeklyPlan.assessment.readinessScore}/100</span>
                <span>Ziel-CTL {weeklyPlan.assessment.targetCtl}</span>
                <span>Rhythmus {weeklyPlan.assessment.deloadRatioLabel}</span>
                <span>TID: {studioContext.tidRecommendation.label}</span>
                {gpxUploadNote && <span className="text-indigo-600 dark:text-indigo-400">{gpxUploadNote}</span>}
              </div>

              {weeklyPlan.coachingSignals.length > 0 && (
                <div className="text-xs text-slate-600 dark:text-slate-400 flex flex-wrap gap-x-4 gap-y-1">
                  {weeklyPlan.coachingSignals.slice(0, 2).map((sig, idx) => (
                    <span key={idx} className="inline-flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          sig.tone === 'rose'
                            ? 'bg-rose-500'
                            : sig.tone === 'amber'
                              ? 'bg-amber-500'
                              : sig.tone === 'emerald'
                                ? 'bg-emerald-500'
                                : 'bg-indigo-500'
                        }`}
                      />
                      <span className="font-medium text-slate-800 dark:text-slate-200">{sig.title}:</span>
                      <span>{sig.detail}</span>
                    </span>
                  ))}
                </div>
              )}

              {/* Current-Week Adherence Tracker */}
              <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Aktuelle Woche (Mo–Heute · {goalSport === 'running' ? 'Laufen' : 'Radsport'})
                  </span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {currentWeekAdherence.actualTss} / {currentWeekAdherence.targetTss} TSS ({currentWeekAdherence.pct}%) · {currentWeekAdherence.sessionsCount}/{currentWeekAdherence.targetSessions} Einheiten
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      currentWeekAdherence.pct >= 80
                        ? 'bg-emerald-500'
                        : currentWeekAdherence.pct >= 40
                          ? 'bg-indigo-500'
                          : 'bg-amber-500'
                    }`}
                    style={{ width: `${Math.min(100, currentWeekAdherence.pct)}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Horizontal Week Selector Tabs */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {weeklyPlan.weeks.map((wk, idx) => (
                <button
                  key={wk.weekNumber}
                  type="button"
                  onClick={() => setSelectedWeekIndex(idx)}
                  className={`px-3 py-2 rounded-lg border text-xs font-mono tabular-nums shrink-0 transition-colors ${
                    selectedWeekIndex === idx
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="font-semibold">
                    W{wk.weekNumber}
                    {wk.isDeload ? ' · Entlast.' : ''}
                  </div>
                  <div className="text-[10px] opacity-75">{wk.targetTss} TSS</div>
                </button>
              ))}
            </div>

            {/* Selected Week Tabular Workout List */}
            {activeWeek && (
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Woche {activeWeek.weekNumber}: {activeWeek.phase}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {activeWeek.phaseDesc} ·{' '}
                      <span className="font-mono tabular-nums">
                        {activeWeek.targetTss} TSS · ~{activeWeek.estimatedHours.toFixed(1)} h ·{' '}
                        {activeWeek.workouts.length} Einheiten
                        {activeWeek.vitalsAdapted ? ' · Vitaldaten-angepasst' : ''}
                      </span>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <label className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                      <span>Montag:</span>
                      <input
                        type="date"
                        value={activeWeekMondayIso}
                        onChange={(e) => {
                          if (!e.target.value) return;
                          setPlanWeek1MondayDate(
                            addDaysToIsoDate(e.target.value, -selectedWeekIndex * 7)
                          );
                        }}
                        aria-label="Start-Montag für Woche"
                        className="h-9 px-2.5 font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={handleCopyWeekForGarmin}
                      className="inline-flex items-center gap-1.5 h-9 px-3.5 font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <ClipboardCopy className="w-3.5 h-3.5" />
                      Woche für Garmin kopieren ({activeWeek.workouts.length})
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadGarminConnectWeekJson(
                          activeWeek,
                          activeWeekMondayIso,
                          buildGarminExportOpts(goalSport)
                        )
                      }
                      className="inline-flex items-center gap-1.5 h-9 px-3 font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      title="Wochenpaket als Garmin Connect JSON herunterladen"
                    >
                      <FileJson className="w-3.5 h-3.5 text-indigo-500" />
                      Woche JSON
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {activeWeek.workouts.map((wkt, idx) => {
                    const estIf = Math.sqrt(
                      Math.max(0.25, wkt.tss / Math.max(15, (wkt.estimatedDurationMin / 60) * 100))
                    );
                    const fueling = computeWorkoutFuelingGuidance(wkt.estimatedDurationMin, estIf, goalSport);
                    const scheduledDateIso = resolveWeekdayDateFromMonday(
                      activeWeekMondayIso,
                      wkt.dayLabel,
                      idx
                    );
                    return (
                      <div
                        key={`${wkt.dayLabel}-${idx}`}
                        className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-mono font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                              {wkt.dayLabel} {formatGermanShortDate(scheduledDateIso).slice(0, 6)}
                            </span>
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {wkt.title}
                            </span>
                            <span className="text-slate-400">·</span>
                            <span className="text-slate-600 dark:text-slate-400">
                              {CATEGORY_LABEL_DE[wkt.category]}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-400">
                            {wkt.description}
                          </p>
                          <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {wkt.estimatedDurationMin} Min · {wkt.tss} TSS
                            {wkt.targetDistanceKm ? ` · ~${wkt.targetDistanceKm} km` : ''} · {fueling.summary}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              handleCopyWorkoutForGarmin(wkt, goalSport, scheduledDateIso)
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors"
                            title={`Für ${formatGermanShortDate(scheduledDateIso)} in Garmin Connect kopieren`}
                          >
                            <ClipboardCopy className="w-3 h-3" />
                            Garmin
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              downloadGarminConnectWorkoutJson(wkt, buildGarminExportOpts(goalSport))
                            }
                            className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            JSON
                          </button>
                          <button
                            type="button"
                            onClick={() => openInBuilder(wkt, goalSport)}
                            className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            Baukasten
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              downloadWorkoutAsFit(wkt, buildGarminExportOpts(goalSport))
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Download className="w-3 h-3" />
                            FIT
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            <DualSportCoachCards
              advice={dualSportAdvice}
              activeSportChoice={dailySport}
              onSelectSportWorkout={(sport, workout) => openInBuilder(workout, sport)}
              onCopyGarminConnect={(workout, sport) =>
                handleCopyWorkoutForGarmin(workout, sport, dailyScheduleDate)
              }
              onExportGarminJson={(workout, sport) =>
                downloadGarminConnectWorkoutJson(workout, buildGarminExportOpts(sport))
              }
              onExportFit={(workout, sport) =>
                downloadWorkoutAsFit(workout, buildGarminExportOpts(sport))
              }
              onExportTcx={(workout, sport) =>
                downloadWorkoutAsTcx(workout, buildGarminExportOpts(sport))
              }
              onExportZwo={(workout, sport) =>
                downloadWorkoutAsZwo(workout, buildGarminExportOpts(sport))
              }
            />
          </div>
        )}

        {/* 5. MODE: BAUKASTEN (Interactive Workout Builder) */}
        {mode === 'builder' && (
          <WorkoutBuilderPanel
            draft={builderDraft}
            onChangeDraft={setBuilderDraft}
            exportTargetMode={exportTargetMode}
            defaultScheduleDate={dailyScheduleDate}
            onCopyGarminConnect={handleCopyWorkoutForGarmin}
            athlete={{
              ftp: studioContext.effectiveFtp,
              maxHr: localMaxHr,
              rhrBaseline: studioContext.vitals.rhrBaseline || localRhr,
              estimatedVdot: studioContext.estimatedVdot,
              recentAvgRunningPaceSecKm: studioContext.history.recentAvgRunningPaceSecKm,
            }}
          />
        )}
      </div>
    </div>
  );
};

export default TrainingStudioWorkspace;
