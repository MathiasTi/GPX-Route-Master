import { isCyclingType, isEBikeType, isRunningType, isStopWatchType, isStrictRunningType } from './gpxUtils';
import {
  suggestDailyWorkout,
  type DailyActivitySummary,
  type DailyIntensityLevel,
  type DailyWorkoutRecommendation
} from './dailyWorkoutEngine';
import {
  computeKarvonenBpmRange,
  computeRunningPaceTargets,
  type PlannedWorkout,
  type TrainingVitalsSnapshot
} from './trainingPlanEngine';
import { formatPaceMinPerKm, type TrackSportsMetrics } from './sportsMetricsEngine';
import type { IntensiveAnalysisResult } from './intensiveAnalysis';
import type { RunningMetricsResult } from './runningMetricsEngine';

export interface ActivityAdviceRecord extends DailyActivitySummary {
  id?: string | number;
  normalizedPower?: number | null;
  avgPower?: number | null;
  decouplingPct?: number | null;
  efficiencyFactor?: number | null;
  z3Pct?: number | null;
}

export interface NamedActivityCitation {
  name: string;
  sport: 'running' | 'cycling';
  date: string;
  relativeDayLabel: string;
  distanceKm: number;
  ascentM: number;
  durationMin: number;
  tss: number;
  summaryText: string;
}

export interface CoachingWarningFlag {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  sport: 'both' | 'running' | 'cycling';
  title: string;
  metricBadge: string;
  detail: string;
}

export interface MissingStimulusItem {
  id: 'long_session' | 'threshold' | 'climbing' | 'vo2max_speed';
  label: string;
  daysSinceLast: number | null;
  actionHint: string;
}

export interface SportCoachAdvice {
  sport: 'running' | 'cycling';
  sportLabel: string;
  hasRecentActivities: boolean;
  readinessScore: number; // 0-100
  readinessStatus: 'optimal' | 'moderate' | 'fatigued' | 'rest';
  readinessLabel: string;
  last7dSessions: number;
  last7dDistanceKm: number;
  last7dDurationHrs: number;
  last7dAscentM: number;
  last7dTss: number;
  weeklyBaselineDistanceKm: number;
  weeklyBaselineTss: number;
  recommendedWeeklyKmRange: [number, number];
  recommendedWeeklyHoursRange: [number, number];
  impactLoadScore: number | null; // Running musculoskeletal impact 0-100 (null for cycling)
  efficiencyTrend: {
    available: boolean;
    avgDecouplingPct: number | null;
    efDeltaPct: number | null;
    status: 'improving' | 'stable' | 'drifting' | 'unavailable';
    summary: string;
  };
  sevenDayFocusTitle: string;
  sevenDayFocusDetail: string;
  latestNamedActivity: NamedActivityCitation | null;
  missingStimuli: MissingStimulusItem[];
  warnings: CoachingWarningFlag[];
  primaryTargetsSummary: {
    easyTarget: string;
    thresholdTarget: string;
    hrTarget: string;
  };
  nextRecommendation: DailyWorkoutRecommendation;
  nextWorkout: PlannedWorkout;
}

export interface DualSportTrainingAdviceResult {
  generatedAtIso: string;
  overallHeadline: string;
  crossTrainingSynergy: {
    recommendedSport: 'running' | 'cycling';
    badge: string;
    title: string;
    rationale: string;
  };
  running: SportCoachAdvice;
  cycling: SportCoachAdvice;
  latestCitations: NamedActivityCitation[];
  warnings: CoachingWarningFlag[];
  weeklyDashboardSummary: {
    total7dSessions: number;
    run7dKm: number;
    bike7dKm: number;
    total7dHours: number;
    total7dTss: number;
    headline: string;
    focusAction: string;
    topWarning: CoachingWarningFlag | null;
    latestNamedRun: NamedActivityCitation | null;
    latestNamedRide: NamedActivityCitation | null;
  };
}

export interface DualSportAdviceInput {
  now?: Date;
  activities: ActivityAdviceRecord[];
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
  load?: {
    ctl: number;
    atl: number;
    tsb: number;
    acwr: number;
    monotony?: number | null;
    z3GreyZonePct?: number;
  };
  vitals?: TrainingVitalsSnapshot | null;
  useVitalsAdaptation?: boolean;
  goal?: {
    sport: 'running' | 'cycling';
    distanceKm: number;
    elevationM: number;
    phase?: string;
    isHillyGoal?: boolean;
  };
}

export interface PostActivityNextStepAdvice {
  recoveryHours: number;
  recoveryReadinessLabel: string;
  recoveryTone: 'emerald' | 'amber' | 'rose';
  headline: string;
  rationale: string;
  fuelingPriority: string;
  recommendedTomorrowSport: 'running' | 'cycling';
  crossTrainingSwapSuggested: boolean;
  tomorrowSessionTitle: string;
  tomorrowDurationMin: number;
  tomorrowIntensityLabel: string;
  tomorrowTargets: string;
  tomorrowDetail: string;
  deepLinks: Array<{
    label: string;
    targetTab: 'metrics' | 'nutrition' | 'climbs' | 'splits';
  }>;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function parseDateMs(raw: string | undefined | null): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const isoCandidate = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T12:00:00` : trimmed;
  const ms = new Date(isoCandidate).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function formatRelativeDay(daysAgo: number): string {
  if (daysAgo <= 0) return 'heute';
  if (daysAgo === 1) return 'gestern';
  if (daysAgo === 2) return 'vorgestern';
  return `vor ${daysAgo} Tagen`;
}

function estimateActivityTss(act: ActivityAdviceRecord, sport: 'running' | 'cycling', maxHr: number): number {
  if (typeof act.tss === 'number' && Number.isFinite(act.tss) && act.tss > 0) {
    return Math.round(act.tss);
  }
  const durSec = Math.max(0, Number(act.duration) || 0);
  const durHrs = durSec / 3600;
  if (durHrs <= 0.03) return 0;

  let intensityFactor = sport === 'running' ? 0.78 : 0.72;
  if (typeof act.ifScore === 'number' && Number.isFinite(act.ifScore) && act.ifScore > 0.35 && act.ifScore <= 1.35) {
    intensityFactor = act.ifScore;
  } else if (typeof act.avg_hr === 'number' && Number.isFinite(act.avg_hr) && act.avg_hr > 70 && maxHr > 120) {
    const hrRatio = clamp(act.avg_hr / maxHr, 0.52, 0.98);
    intensityFactor = clamp(hrRatio * 0.96, 0.55, 1.05);
  }
  const climbBonus = Math.min(0.14, ((Number(act.ascent) || 0) / 1000) * 0.08);
  return Math.round(durHrs * Math.pow(intensityFactor + climbBonus, 2) * 100);
}

function estimateActivityIf(act: ActivityAdviceRecord, sport: 'running' | 'cycling', maxHr: number): number {
  if (typeof act.ifScore === 'number' && Number.isFinite(act.ifScore) && act.ifScore > 0.3 && act.ifScore <= 1.4) {
    return act.ifScore;
  }
  if (typeof act.avg_hr === 'number' && Number.isFinite(act.avg_hr) && act.avg_hr > 70 && maxHr > 120) {
    return clamp((act.avg_hr / maxHr) * 0.95, 0.52, 1.08);
  }
  const durHrs = Math.max(0.15, (Number(act.duration) || 0) / 3600);
  const tss = estimateActivityTss(act, sport, maxHr);
  if (tss > 0) {
    return clamp(Math.sqrt(tss / (durHrs * 100)), 0.5, 1.15);
  }
  return sport === 'running' ? 0.78 : 0.72;
}

function classifyActivitySport(act: ActivityAdviceRecord): 'running' | 'cycling' | null {
  const rawType = String(act.type || '').trim();
  if (isStopWatchType(rawType) || isEBikeType(rawType, act.name)) return null;
  if (isStrictRunningType(rawType, act.name)) return 'running';
  if (isCyclingType(rawType, act.name)) return 'cycling';
  const nameLower = String(act.name || '').toLowerCase();
  if (/(lauf|run|jog|marathon|halbmarathon|5k|10k)/i.test(nameLower)) return 'running';
  if (/(rad|bike|cycl|gravel|mtb|rennrad|ride|zwift|peloton|velo)/i.test(nameLower)) return 'cycling';
  return null;
}

interface NormalizedSportActivity {
  raw: ActivityAdviceRecord;
  sport: 'running' | 'cycling';
  name: string;
  dateStr: string;
  timeMs: number;
  daysAgo: number;
  distanceKm: number;
  ascentM: number;
  durationSec: number;
  tss: number;
  ifScore: number;
  avgHr: number | null;
  avgPower: number | null;
  decouplingPct: number | null;
  efficiencyFactor: number | null;
  z3Pct: number | null;
}

function buildCitation(act: NormalizedSportActivity): NamedActivityCitation {
  const rel = formatRelativeDay(act.daysAgo);
  const distStr = `${act.distanceKm.toFixed(1)} km`;
  const ascentStr = act.ascentM >= 40 ? `, +${Math.round(act.ascentM)} Hm` : '';
  const tssStr = act.tss > 0 ? `, ${act.tss} TSS` : '';
  return {
    name: act.name,
    sport: act.sport,
    date: act.dateStr,
    relativeDayLabel: rel,
    distanceKm: Number(act.distanceKm.toFixed(1)),
    ascentM: Math.round(act.ascentM),
    durationMin: Math.round(act.durationSec / 60),
    tss: act.tss,
    summaryText: `„${act.name}“ (${rel}: ${distStr}${ascentStr}${tssStr})`
  };
}

function deriveSyntheticLoadFromActivities(
  allNorm: NormalizedSportActivity[],
  nowMs: number
): { ctl: number; atl: number; tsb: number; acwr: number; z3GreyZonePct: number } {
  if (allNorm.length === 0) {
    return { ctl: 0, atl: 0, tsb: 0, acwr: 1.0, z3GreyZonePct: 0 };
  }
  let ctl = 0;
  let atl = 0;
  const dailyTss = new Map<number, number>();
  for (const a of allNorm) {
    const dayIdx = Math.floor((nowMs - a.timeMs) / 86400000);
    if (dayIdx >= 0 && dayIdx <= 42) {
      dailyTss.set(dayIdx, (dailyTss.get(dayIdx) || 0) + a.tss);
    }
  }
  // Seed exponentially weighted load over 42 days
  for (let d = 42; d >= 0; d--) {
    const dayLoad = dailyTss.get(d) || 0;
    ctl = ctl + (dayLoad - ctl) / 42;
    atl = atl + (dayLoad - atl) / 7;
  }
  const tsb = Math.round(ctl - atl);
  const acwr = ctl >= 5 ? Number((atl / ctl).toFixed(2)) : 1.0;

  // Estimate grey-zone Z3 share from recent 14d activities (IF 0.78–0.88 without true Z2 or Z4 polarization)
  const last14 = allNorm.filter((a) => a.daysAgo <= 14);
  let z3Count = 0;
  let explicitZ3Sum = 0;
  let explicitZ3Cnt = 0;
  for (const a of last14) {
    if (typeof a.z3Pct === 'number' && Number.isFinite(a.z3Pct)) {
      explicitZ3Sum += a.z3Pct;
      explicitZ3Cnt++;
    } else if (a.ifScore >= 0.77 && a.ifScore <= 0.87) {
      z3Count++;
    }
  }
  const z3GreyZonePct =
    explicitZ3Cnt > 0
      ? Math.round(explicitZ3Sum / explicitZ3Cnt)
      : last14.length >= 3
      ? Math.round((z3Count / last14.length) * 100)
      : 18;

  return {
    ctl: Math.round(ctl),
    atl: Math.round(atl),
    tsb,
    acwr,
    z3GreyZonePct
  };
}

function computeEfficiencySignal(
  sportActs14d: NormalizedSportActivity[],
  sportActs28d: NormalizedSportActivity[]
): SportCoachAdvice['efficiencyTrend'] {
  const withDecoupling = sportActs14d.filter(
    (a) => typeof a.decouplingPct === 'number' && Number.isFinite(a.decouplingPct)
  );
  const withEf = sportActs28d
    .filter((a) => typeof a.efficiencyFactor === 'number' && Number.isFinite(a.efficiencyFactor) && a.efficiencyFactor! > 0)
    .sort((a, b) => a.timeMs - b.timeMs);

  // Also derive proxy EF (speed/hr or power/hr) ONLY when real HR + speed/power exist
  const derivedEfSeries: Array<{ timeMs: number; ef: number }> = [];
  if (withEf.length >= 2) {
    for (const a of withEf) {
      derivedEfSeries.push({ timeMs: a.timeMs, ef: a.efficiencyFactor! });
    }
  } else {
    const sorted28 = [...sportActs28d].sort((a, b) => a.timeMs - b.timeMs);
    for (const a of sorted28) {
      if (a.avgHr && a.avgHr >= 95 && a.durationSec >= 900) {
        if (a.sport === 'cycling' && a.avgPower && a.avgPower > 60) {
          derivedEfSeries.push({ timeMs: a.timeMs, ef: a.avgPower / a.avgHr });
        } else if (a.sport === 'running' && a.distanceKm >= 2) {
          const metersPerMin = (a.distanceKm * 1000) / (a.durationSec / 60);
          if (metersPerMin >= 80 && metersPerMin <= 360) {
            derivedEfSeries.push({ timeMs: a.timeMs, ef: metersPerMin / a.avgHr });
          }
        }
      }
    }
  }

  const avgDecouplingPct =
    withDecoupling.length > 0
      ? Number(
          (
            withDecoupling.reduce((acc, a) => acc + a.decouplingPct!, 0) / withDecoupling.length
          ).toFixed(1)
        )
      : null;

  let efDeltaPct: number | null = null;
  if (derivedEfSeries.length >= 3) {
    const half = Math.max(1, Math.floor(derivedEfSeries.length / 2));
    const earlyAvg = derivedEfSeries.slice(0, half).reduce((s, p) => s + p.ef, 0) / half;
    const recentAvg =
      derivedEfSeries.slice(derivedEfSeries.length - half).reduce((s, p) => s + p.ef, 0) / half;
    if (earlyAvg > 0) {
      efDeltaPct = Number((((recentAvg - earlyAvg) / earlyAvg) * 100).toFixed(1));
    }
  }

  if (avgDecouplingPct === null && efDeltaPct === null) {
    return {
      available: false,
      avgDecouplingPct: null,
      efDeltaPct: null,
      status: 'unavailable',
      summary: 'Keine aktuellen Herzfrequenz-/Leistungsdaten für aeroben Drift-Trend vorhanden.'
    };
  }

  if ((avgDecouplingPct !== null && avgDecouplingPct >= 8.0) || (efDeltaPct !== null && efDeltaPct <= -4.0)) {
    const parts: string[] = [];
    if (avgDecouplingPct !== null) parts.push(`Ø Drift +${avgDecouplingPct}%`);
    if (efDeltaPct !== null) parts.push(`EF ${efDeltaPct > 0 ? '+' : ''}${efDeltaPct}%`);
    return {
      available: true,
      avgDecouplingPct,
      efDeltaPct,
      status: 'drifting',
      summary: `Erhöhter Herzfrequenz-Drift (${parts.join(' · ')}) – mehr lockere Z2-Grundlage und Regeneration einplanen.`
    };
  }

  if ((avgDecouplingPct !== null && avgDecouplingPct <= 4.5) || (efDeltaPct !== null && efDeltaPct >= 2.5)) {
    const parts: string[] = [];
    if (avgDecouplingPct !== null) parts.push(`Ø Drift ${avgDecouplingPct > 0 ? '+' : ''}${avgDecouplingPct}%`);
    if (efDeltaPct !== null) parts.push(`EF ${efDeltaPct > 0 ? '+' : ''}${efDeltaPct}%`);
    return {
      available: true,
      avgDecouplingPct,
      efDeltaPct,
      status: 'improving',
      summary: `Starke aerobe Effizienz (${parts.join(' · ')}) – bereit für gezielte Schwellen- oder Tempo-Reize.`
    };
  }

  const parts: string[] = [];
  if (avgDecouplingPct !== null) parts.push(`Ø Drift ${avgDecouplingPct > 0 ? '+' : ''}${avgDecouplingPct}%`);
  if (efDeltaPct !== null) parts.push(`EF ${efDeltaPct > 0 ? '+' : ''}${efDeltaPct}%`);
  return {
    available: true,
    avgDecouplingPct,
    efDeltaPct,
    status: 'stable',
    summary: `Stabile aerobe Ökonomie (${parts.join(' · ')}) über die letzten Einheiten.`
  };
}

function detectMissingStimuli(
  sport: 'running' | 'cycling',
  sportActs14d: NormalizedSportActivity[],
  sportActs28d: NormalizedSportActivity[]
): MissingStimulusItem[] {
  const items: MissingStimulusItem[] = [];
  const findDaysSince = (pred: (a: NormalizedSportActivity) => boolean): number | null => {
    const match = sportActs28d.find(pred);
    return match ? match.daysAgo : null;
  };

  if (sport === 'running') {
    const hasLongRun14d = sportActs14d.some((a) => a.distanceKm >= 14 || a.durationSec >= 4500);
    if (!hasLongRun14d) {
      items.push({
        id: 'long_session',
        label: 'Langer Dauerlauf (> 75 min / 14 km)',
        daysSinceLast: findDaysSince((a) => a.distanceKm >= 14 || a.durationSec >= 4500),
        actionHint: 'Stabilisiert Fettstoffwechsel & Sehnen-Ausdauer im Z2-Bereich.'
      });
    }
    const hasThreshold14d = sportActs14d.some((a) => a.ifScore >= 0.85 && a.durationSec >= 1800);
    if (!hasThreshold14d) {
      items.push({
        id: 'threshold',
        label: 'Schwellen- / Tempo-Lauf',
        daysSinceLast: findDaysSince((a) => a.ifScore >= 0.85 && a.durationSec >= 1800),
        actionHint: 'Hebt die Laktatschwelle (z. B. 3×8 min oder 20 min Tempo).'
      });
    }
    const hasHills14d = sportActs14d.some((a) => a.ascentM >= 180);
    if (!hasHills14d) {
      items.push({
        id: 'climbing',
        label: 'Hügel- / Höhenmeter-Reiz',
        daysSinceLast: findDaysSince((a) => a.ascentM >= 180),
        actionHint: 'Kurze Bergsprints oder profilierte Trail-Runde stärken Laufökonomie.'
      });
    }
  } else {
    const hasLongRide14d = sportActs14d.some((a) => a.distanceKm >= 60 || a.durationSec >= 7200);
    if (!hasLongRide14d) {
      items.push({
        id: 'long_session',
        label: 'Lange Grundlageneinheit (> 2h / 60 km)',
        daysSinceLast: findDaysSince((a) => a.distanceKm >= 60 || a.durationSec >= 7200),
        actionHint: 'Fördert Ermüdungsresistenz (Durability) & aerobe Kapazität.'
      });
    }
    const hasThreshold14d = sportActs14d.some((a) => a.ifScore >= 0.84 && a.durationSec >= 2400);
    if (!hasThreshold14d) {
      items.push({
        id: 'threshold',
        label: 'Sweetspot- / FTP-Schwellenblock',
        daysSinceLast: findDaysSince((a) => a.ifScore >= 0.84 && a.durationSec >= 2400),
        actionHint: '2×15 min bei 88–95% FTP bringt den effizientesten FTP-Fortschritt.'
      });
    }
    const hasClimb14d = sportActs14d.some((a) => a.ascentM >= 550);
    if (!hasClimb14d) {
      items.push({
        id: 'climbing',
        label: 'Kletter-Block (> 550 Hm)',
        daysSinceLast: findDaysSince((a) => a.ascentM >= 550),
        actionHint: 'Längere Anstiege verbessern Kraftausdauer und W/kg-Effizienz.'
      });
    }
  }

  return items.slice(0, 3);
}

/**
 * Computes comprehensive dual-sport (Running & Cycling) training advice driven directly
 * by the athlete's latest 7–14 day activities, 28-day baseline, running impact load,
 * sensor-gated aerobic efficiency trends, missing stimuli, and recovery vitals.
 */
export function analyzeDualSportTrainingAdvice(input: DualSportAdviceInput): DualSportTrainingAdviceResult {
  const now = input.now || new Date();
  const nowMs = now.getTime();
  const maxHr = clamp(Math.round(input.athlete.maxHr || 185), 130, 225);
  const rhrBaseline = clamp(Math.round(input.athlete.rhrBaseline || 55), 35, 95);
  const ftp = clamp(Math.round(input.athlete.ftp || input.athlete.estimatedFtp || 220), 90, 550);
  const useVitals = input.useVitalsAdaptation !== false;

  // Normalize all valid running & cycling activities sorted newest-first
  const normalized: NormalizedSportActivity[] = [];
  for (const raw of input.activities || []) {
    const sport = classifyActivitySport(raw);
    if (!sport) continue;
    const ms = parseDateMs(raw.date);
    if (ms === null) continue;
    const daysAgo = Math.max(0, Math.floor((nowMs - ms) / 86400000));
    if (daysAgo > 60) continue; // Only look at recent 60 days for advice
    const tss = estimateActivityTss(raw, sport, maxHr);
    const ifScore = estimateActivityIf(raw, sport, maxHr);
    normalized.push({
      raw,
      sport,
      name: (raw.name || (sport === 'running' ? 'Lauf-Einheit' : 'Rad-Ausfahrt')).trim(),
      dateStr: raw.date.slice(0, 10),
      timeMs: ms,
      daysAgo,
      distanceKm: Math.max(0, Number(raw.distance) || 0),
      ascentM: Math.max(0, Number(raw.ascent) || 0),
      durationSec: Math.max(0, Number(raw.duration) || 0),
      tss,
      ifScore,
      avgHr: typeof raw.avg_hr === 'number' && Number.isFinite(raw.avg_hr) && raw.avg_hr > 40 ? raw.avg_hr : null,
      avgPower:
        typeof raw.normalizedPower === 'number' && raw.normalizedPower > 0
          ? raw.normalizedPower
          : typeof raw.avgPower === 'number' && raw.avgPower > 0
          ? raw.avgPower
          : null,
      decouplingPct:
        typeof raw.decouplingPct === 'number' && Number.isFinite(raw.decouplingPct) ? raw.decouplingPct : null,
      efficiencyFactor:
        typeof raw.efficiencyFactor === 'number' && Number.isFinite(raw.efficiencyFactor)
          ? raw.efficiencyFactor
          : null,
      z3Pct: typeof raw.z3Pct === 'number' && Number.isFinite(raw.z3Pct) ? raw.z3Pct : null
    });
  }
  normalized.sort((a, b) => b.timeMs - a.timeMs);

  const load = input.load || deriveSyntheticLoadFromActivities(normalized, nowMs);
  const runActs = normalized.filter((a) => a.sport === 'running');
  const bikeActs = normalized.filter((a) => a.sport === 'cycling');

  const run7d = runActs.filter((a) => a.daysAgo < 7);
  const run72h = runActs.filter((a) => a.daysAgo < 3);
  const run14d = runActs.filter((a) => a.daysAgo < 14);
  const run28d = runActs.filter((a) => a.daysAgo < 28);

  const bike7d = bikeActs.filter((a) => a.daysAgo < 7);
  const bike72h = bikeActs.filter((a) => a.daysAgo < 3);
  const bike14d = bikeActs.filter((a) => a.daysAgo < 14);
  const bike28d = bikeActs.filter((a) => a.daysAgo < 28);

  // Running Musculoskeletal Impact Score (0-100):
  // Heavy weighting on recent 72h distance, elevation/descent stress, and intensity
  const run72hKm = run72h.reduce((s, a) => s + a.distanceKm, 0);
  const run72hAscent = run72h.reduce((s, a) => s + a.ascentM, 0);
  const run72hHardCount = run72h.filter((a) => a.ifScore >= 0.84 || a.tss >= 75 || a.distanceKm >= 15).length;
  const run7dKm = run7d.reduce((s, a) => s + a.distanceKm, 0);
  const run7dAscent = run7d.reduce((s, a) => s + a.ascentM, 0);
  const runBaselineKm = run28d.reduce((s, a) => s + a.distanceKm, 0) / 4;

  const rawImpact =
    run72hKm * 2.3 +
    (run72hAscent / 100) * 6.5 +
    run72hHardCount * 18 +
    Math.max(0, run7dKm - Math.max(15, runBaselineKm * 1.15)) * 1.4;
  const runningImpactScore = Math.round(clamp(rawImpact, 0, 100));

  // Shared global warning flags
  const globalWarnings: CoachingWarningFlag[] = [];
  if (load.acwr >= 1.45 || load.tsb <= -22) {
    globalWarnings.push({
      id: 'overload-acwr',
      severity: 'critical',
      sport: 'both',
      title: 'Überlastungs-Risiko erkannt',
      metricBadge: `ACWR ${load.acwr.toFixed(2)} · TSB ${load.tsb > 0 ? '+' : ''}${load.tsb}`,
      detail: 'Die akute Trainingslast steigt deutlich schneller als deine chronische Basis – 1–2 lockere Tage oder Ruhetag einlegen.'
    });
  } else if (load.acwr >= 1.3 || load.tsb <= -15) {
    globalWarnings.push({
      id: 'load-caution',
      severity: 'warning',
      sport: 'both',
      title: 'Erhöhte Gesamt-Ermüdung',
      metricBadge: `ACWR ${load.acwr.toFixed(2)} · TSB ${load.tsb}`,
      detail: 'Volumen stabil halten und harte Schwellen-/VO2max-Intervalle erst nach spürbarer Erholung ansetzen.'
    });
  }

  if ((load.z3GreyZonePct ?? 0) >= 34 && normalized.filter((a) => a.daysAgo <= 14).length >= 3) {
    globalWarnings.push({
      id: 'grey-zone-trap',
      severity: 'warning',
      sport: 'both',
      title: 'Grey-Zone-Falle (zu viel mittelhartes Z3-Tempo)',
      metricBadge: `${Math.round(load.z3GreyZonePct || 0)}% im Mittelbereich`,
      detail: 'Viele Einheiten liegen zwischen locker und hart – stärker polarisieren: 80% klar locker (Z1/Z2) und 20% gezielt intensiv (Z4/Z5).'
    });
  }

  if (useVitals && input.vitals) {
    const sleepLow =
      (input.vitals.sleepHoursLatest !== null && input.vitals.sleepHoursLatest !== undefined && input.vitals.sleepHoursLatest < 6.0) ||
      (input.vitals.sleepScoreLatest !== null && input.vitals.sleepScoreLatest !== undefined && input.vitals.sleepScoreLatest < 60);
    const rhrSpike =
      (input.vitals.rhrTodayDelta !== null && input.vitals.rhrTodayDelta !== undefined && input.vitals.rhrTodayDelta >= 5) ||
      (input.vitals.rhr7dDelta !== null && input.vitals.rhr7dDelta >= 5);
    if (sleepLow || rhrSpike) {
      globalWarnings.push({
        id: 'vitals-alert',
        severity: 'warning',
        sport: 'both',
        title: 'Vitaldaten signalisieren Erholungsbedarf',
        metricBadge: rhrSpike
          ? `Ruhepuls +${Math.round(input.vitals.rhrTodayDelta ?? input.vitals.rhr7dDelta ?? 5)} bpm`
          : `Schlaf ${input.vitals.sleepHoursLatest?.toFixed(1) ?? '–'}h`,
        detail: 'Intensität heute deckeln (maximal Z1/Z2) und Schlaf sowie Hydration priorisieren.'
      });
    }
  }

  if (runningImpactScore >= 65) {
    globalWarnings.push({
      id: 'running-impact-high',
      severity: runningImpactScore >= 82 ? 'critical' : 'warning',
      sport: 'running',
      title: 'Hohe muskuläre Lauf-Stoßbelastung (72h)',
      metricBadge: `Impact ${runningImpactScore}/100 · ${run72hKm.toFixed(1)} km`,
      detail: 'Sehnen & Muskulatur brauchen Aufprall-Entlastung – heute lieber locker auf dem Rad kurbeln statt erneut hart zu laufen.'
    });
  }

  const recentSummaries: DailyActivitySummary[] = normalized.map((n) => ({
    date: n.dateStr,
    type: n.sport,
    name: n.name,
    distance: n.distanceKm,
    duration: n.durationSec,
    ascent: n.ascentM,
    tss: n.tss,
    avg_hr: n.avgHr ?? undefined,
    ifScore: n.ifScore
  }));

  const buildSportAdvice = (
    sport: 'running' | 'cycling',
    acts7d: NormalizedSportActivity[],
    acts72h: NormalizedSportActivity[],
    acts14d: NormalizedSportActivity[],
    acts28d: NormalizedSportActivity[]
  ): SportCoachAdvice => {
    const isRun = sport === 'running';
    const dist7d = Number(acts7d.reduce((s, a) => s + a.distanceKm, 0).toFixed(1));
    const dur7dHrs = Number((acts7d.reduce((s, a) => s + a.durationSec, 0) / 3600).toFixed(1));
    const ascent7d = Math.round(acts7d.reduce((s, a) => s + a.ascentM, 0));
    const tss7d = Math.round(acts7d.reduce((s, a) => s + a.tss, 0));
    const baselineDist = Number((acts28d.reduce((s, a) => s + a.distanceKm, 0) / 4).toFixed(1));
    const baselineTss = Math.round(acts28d.reduce((s, a) => s + a.tss, 0) / 4);

    const effTrend = computeEfficiencySignal(acts14d, acts28d);
    const missingStimuli = detectMissingStimuli(sport, acts14d, acts28d);

    const sportRec = suggestDailyWorkout({
      now,
      requestedSport: sport,
      timeBudgetMin: 'auto',
      userFeel: 'auto',
      useVitalsAdaptation: useVitals,
      goal: {
        sport,
        distanceKm: input.goal?.sport === sport ? input.goal.distanceKm : isRun ? 21.1 : 100,
        elevationM: input.goal?.sport === sport ? input.goal.elevationM : isRun ? 250 : 1200,
        phase: input.goal?.phase || 'Aufbau',
        isHillyGoal: input.goal?.isHillyGoal || (isRun ? ascent7d >= 350 : ascent7d >= 1200)
      },
      athlete: input.athlete,
      load: {
        ctl: load.ctl,
        atl: load.atl,
        tsb: load.tsb,
        acwr: load.acwr,
        monotony: 'monotony' in load ? load.monotony : undefined,
        z3GreyZonePct: load.z3GreyZonePct
      },
      recentActivities: recentSummaries,
      vitals: input.vitals
    });

    // Sport-specific readiness adjustment (impact fatigue penalizes running more than cycling)
    let sportReadiness = sportRec.dailyReadinessScore;
    if (isRun) {
      if (runningImpactScore >= 75) sportReadiness -= 22;
      else if (runningImpactScore >= 55) sportReadiness -= 12;
      else if (acts72h.length === 0) sportReadiness += 6;
    } else {
      const bike72hTss = acts72h.reduce((s, a) => s + a.tss, 0);
      if (bike72hTss >= 240) sportReadiness -= 16;
      else if (bike72hTss <= 70 && runningImpactScore >= 55) {
        // Low-impact cycling is fresher when legs only have running impact fatigue
        sportReadiness += 8;
      }
    }
    if (effTrend.status === 'drifting') sportReadiness -= 8;
    if (effTrend.status === 'improving') sportReadiness += 4;
    sportReadiness = clamp(Math.round(sportReadiness), 10, 99);

    const readinessStatus: SportCoachAdvice['readinessStatus'] =
      sportReadiness >= 76
        ? 'optimal'
        : sportReadiness >= 56
        ? 'moderate'
        : sportReadiness >= 38
        ? 'fatigued'
        : 'rest';
    const readinessLabel =
      readinessStatus === 'optimal'
        ? 'Voll belastbar'
        : readinessStatus === 'moderate'
        ? 'Aerob bereit'
        : readinessStatus === 'fatigued'
        ? 'Erholungs-Fokus'
        : 'Ruhe / Kompensation';

    // 7-day volume guidance (progressive +5% to +10% if fresh, hold/deload if fatigued)
    const volScale =
      readinessStatus === 'optimal' && load.acwr < 1.25
        ? 1.07
        : readinessStatus === 'fatigued' || readinessStatus === 'rest' || load.acwr >= 1.35
        ? 0.82
        : 1.0;
    const baseKmRef = baselineDist > 0 ? baselineDist : isRun ? 22 : 95;
    const minKm = Math.max(isRun ? 10 : 35, Math.round(baseKmRef * volScale * 0.9));
    const maxKm = Math.max(minKm + (isRun ? 5 : 20), Math.round(baseKmRef * volScale * 1.1));
    const baseHrsRef = Math.max(isRun ? 1.8 : 3.0, acts28d.reduce((s, a) => s + a.durationSec, 0) / 3600 / 4);
    const minHrs = Number(Math.max(1.0, baseHrsRef * volScale * 0.88).toFixed(1));
    const maxHrs = Number(Math.max(minHrs + 0.8, baseHrsRef * volScale * 1.12).toFixed(1));

    // Exact physiological target summary
    const z2Hr = computeKarvonenBpmRange(0.60, 0.72, maxHr, rhrBaseline);
    const z4Hr = computeKarvonenBpmRange(0.82, 0.90, maxHr, rhrBaseline);
    const paceTargets = computeRunningPaceTargets(
      input.athlete.estimatedVdot,
      input.athlete.recentAvgRunningPaceSecKm
    );

    const primaryTargetsSummary = isRun
      ? {
          easyTarget: `${formatPaceMinPerKm(paceTargets.easySecKm)} – ${formatPaceMinPerKm(paceTargets.easySecKm + 22)} /km`,
          thresholdTarget: `${formatPaceMinPerKm(paceTargets.thresholdSecKm)} /km`,
          hrTarget: `Z2 ${z2Hr.lowBpm}–${z2Hr.highBpm} · Z4 ${z4Hr.lowBpm}–${z4Hr.highBpm} bpm`
        }
      : {
          easyTarget: `${Math.round(ftp * 0.56)}–${Math.round(ftp * 0.74)} W (56–74% FTP)`,
          thresholdTarget: `${Math.round(ftp * 0.90)}–${Math.round(ftp * 1.02)} W (90–102% FTP)`,
          hrTarget: `Z2 ${z2Hr.lowBpm}–${z2Hr.highBpm} · Z4 ${z4Hr.lowBpm}–${z4Hr.highBpm} bpm`
        };

    // Named latest activity citation
    const latestAct = acts28d[0] || null;
    const latestNamedActivity = latestAct ? buildCitation(latestAct) : null;

    // Sport-specific warnings
    const sportWarnings = globalWarnings.filter((w) => w.sport === 'both' || w.sport === sport);
    if (effTrend.status === 'drifting') {
      sportWarnings.push({
        id: `${sport}-drift`,
        severity: 'warning',
        sport,
        title: isRun ? 'Erhöhter Pa:Hr Pulsdrift beim Laufen' : 'Erhöhter Pw:Hr Pulsdrift am Rad',
        metricBadge: effTrend.avgDecouplingPct !== null ? `+${effTrend.avgDecouplingPct}% Drift` : `EF ${effTrend.efDeltaPct}%`,
        detail: 'Herzfrequenz steigt gegenüber dem Output an – lockere Grundlage (Z2) und bessere Verpflegung stabilisieren die Basis.'
      });
    }

    // 7-day focus headline & rationale citing actual named activity
    let sevenDayFocusTitle = isRun ? 'Aerobe Basis & Laufökonomie festigen' : 'Grundlagenausdauer & Druck am Berg';
    let sevenDayFocusDetail = '';

    if (readinessStatus === 'rest' || readinessStatus === 'fatigued') {
      sevenDayFocusTitle = isRun ? 'Aufprall-Entlastung & Regeneration priorisieren' : 'Lockere Regeneration & Druck rausnehmen';
      sevenDayFocusDetail = latestNamedActivity
        ? `Nach ${latestNamedActivity.summaryText} stehen Erholung und niedrige Intensität im Vordergrund, bevor der nächste Qualitätsblock folgt.`
        : 'Aktuelle Gesamtbelastung ist hoch – 1–2 lockere Z1/Z2-Tage schützen die Form.';
    } else if (missingStimuli.length > 0) {
      const topGap = missingStimuli[0];
      sevenDayFocusTitle = `Fehlender Reiz: ${topGap.label}`;
      sevenDayFocusDetail = latestNamedActivity
        ? `Zuletzt ${latestNamedActivity.summaryText}. In den letzten 14 Tagen fehlte ein gezielter Block (${topGap.label}) – ${topGap.actionHint}`
        : `In den letzten 14 Tagen fehlte ${topGap.label}. ${topGap.actionHint}`;
    } else {
      sevenDayFocusDetail = latestNamedActivity
        ? `Starke Kontinuität nach ${latestNamedActivity.summaryText} (${acts7d.length} Einheiten / ${dist7d} km in 7 Tagen).`
        : `Zielkorridor diese Woche: ${minKm}–${maxKm} km (${minHrs}–${maxHrs} h).`;
    }

    return {
      sport,
      sportLabel: isRun ? 'Laufsport' : 'Radsport',
      hasRecentActivities: acts28d.length > 0,
      readinessScore: sportReadiness,
      readinessStatus,
      readinessLabel,
      last7dSessions: acts7d.length,
      last7dDistanceKm: dist7d,
      last7dDurationHrs: dur7dHrs,
      last7dAscentM: ascent7d,
      last7dTss: tss7d,
      weeklyBaselineDistanceKm: baselineDist,
      weeklyBaselineTss: baselineTss,
      recommendedWeeklyKmRange: [minKm, maxKm],
      recommendedWeeklyHoursRange: [minHrs, maxHrs],
      impactLoadScore: isRun ? runningImpactScore : null,
      efficiencyTrend: effTrend,
      sevenDayFocusTitle,
      sevenDayFocusDetail,
      latestNamedActivity,
      missingStimuli,
      warnings: sportWarnings,
      primaryTargetsSummary,
      nextRecommendation: sportRec,
      nextWorkout: sportRec.primaryWorkout
    };
  };

  const running = buildSportAdvice('running', run7d, run72h, run14d, run28d);
  const cycling = buildSportAdvice('cycling', bike7d, bike72h, bike14d, bike28d);

  // Cross-training synergy engine: decide whether Running or Cycling is smarter today
  let crossRecommended: 'running' | 'cycling' = input.goal?.sport || (cycling.readinessScore >= running.readinessScore ? 'cycling' : 'running');
  let crossBadge = 'Dual-Sport Balance';
  let crossTitle = 'Ausgewogene Kombi aus Laufen & Radfahren';
  let crossRationale = '';

  if (runningImpactScore >= 60 && cycling.readinessScore >= running.readinessScore + 8) {
    crossRecommended = 'cycling';
    crossBadge = 'Cross-Training Empfehlung';
    crossTitle = 'Rad-Ausgleich statt weiterem Lauf-Impact';
    crossRationale = running.latestNamedActivity
      ? `Hohe Lauf-Stoßbelastung (${runningImpactScore}/100) nach ${running.latestNamedActivity.summaryText}. Eine gelenkschonende Z2-Radeinheit (${cycling.primaryTargetsSummary.easyTarget}) hält das Herz-Kreislauf-System aktiv und entlastet Sehnen.`
      : `Hohe Lauf-Stoßbelastung (${runningImpactScore}/100) – lockere Z2-Radkilometer fördern die Durchblutung ohne Aufprallstress.`;
  } else if (bike72h.reduce((s, a) => s + a.durationSec, 0) >= 14400 && running.readinessScore >= 65 && runningImpactScore < 45) {
    crossRecommended = 'running';
    crossBadge = 'Lauf-Impuls frei';
    crossTitle = 'Frische Laufbeine nach Rad-Volumenblock';
    crossRationale = cycling.latestNamedActivity
      ? `Nach umfangreichen Rad-Kilometern (${cycling.latestNamedActivity.summaryText}) ist die Lauf-Stoßbelastung niedrig (${runningImpactScore}/100) – ideal für einen fokussierten Lauf (${running.primaryTargetsSummary.easyTarget}).`
      : 'Geringe Lauf-Stoßbelastung bei guter Basis – ideal für eine gezielte Laufeinheit.';
  } else if (running.readinessScore > cycling.readinessScore + 10) {
    crossRecommended = 'running';
    crossBadge = 'Laufen bevorzugt';
    crossTitle = 'Laufsport aktuell am frischesten';
    crossRationale = `Lauf-Readiness ${running.readinessScore}/100 vs. Rad ${cycling.readinessScore}/100. Fokus: ${running.sevenDayFocusTitle}.`;
  } else if (cycling.readinessScore > running.readinessScore + 10) {
    crossRecommended = 'cycling';
    crossBadge = 'Radsport bevorzugt';
    crossTitle = 'Radsport aktuell am frischesten';
    crossRationale = `Rad-Readiness ${cycling.readinessScore}/100 vs. Laufen ${running.readinessScore}/100. Fokus: ${cycling.sevenDayFocusTitle}.`;
  } else {
    crossRationale = `Beide Sportarten sind gut balanciert (Laufen ${running.readinessScore}/100 · Rad ${cycling.readinessScore}/100). Wähle heute ${crossRecommended === 'running' ? running.nextWorkout.title : cycling.nextWorkout.title}.`;
  }

  const latestCitations = normalized.slice(0, 4).map(buildCitation);
  const allWarningsMap = new Map<string, CoachingWarningFlag>();
  for (const w of [...globalWarnings, ...running.warnings, ...cycling.warnings]) {
    if (!allWarningsMap.has(w.id)) allWarningsMap.set(w.id, w);
  }
  const allWarnings = Array.from(allWarningsMap.values()).sort((a, b) => {
    const sevOrder = { critical: 0, warning: 1, info: 2 };
    return sevOrder[a.severity] - sevOrder[b.severity];
  });

  const total7dSessions = running.last7dSessions + cycling.last7dSessions;
  const total7dHours = Number((running.last7dDurationHrs + cycling.last7dDurationHrs).toFixed(1));
  const total7dTss = running.last7dTss + cycling.last7dTss;

  const overallHeadline =
    allWarnings[0]?.severity === 'critical'
      ? `${allWarnings[0].title}: Regeneration vor Intensität`
      : crossTitle;

  const topWarning = allWarnings[0] || null;
  const pickSummaryTarget = (advice: typeof cycling) =>
    advice.nextWorkout.category === 'intensity' || advice.nextWorkout.category === 'threshold' || advice.nextWorkout.category === 'climbing'
      ? advice.primaryTargetsSummary.thresholdTarget
      : advice.primaryTargetsSummary.easyTarget;
  const focusAction =
    crossRecommended === 'cycling'
      ? `Nächster Reiz Rad: ${cycling.nextWorkout.title} (${cycling.nextWorkout.estimatedDurationMin} min · ${pickSummaryTarget(cycling)})`
      : `Nächster Reiz Laufen: ${running.nextWorkout.title} (${running.nextWorkout.estimatedDurationMin} min · ${pickSummaryTarget(running)})`;

  return {
    generatedAtIso: now.toISOString(),
    overallHeadline,
    crossTrainingSynergy: {
      recommendedSport: crossRecommended,
      badge: crossBadge,
      title: crossTitle,
      rationale: crossRationale
    },
    running,
    cycling,
    latestCitations,
    warnings: allWarnings,
    weeklyDashboardSummary: {
      total7dSessions,
      run7dKm: running.last7dDistanceKm,
      bike7dKm: cycling.last7dDistanceKm,
      total7dHours,
      total7dTss,
      headline: overallHeadline,
      focusAction,
      topWarning,
      latestNamedRun: running.latestNamedActivity,
      latestNamedRide: cycling.latestNamedActivity
    }
  };
}

/**
 * Generates an actionable Post-Activity Next-Step card inside the Track Analysis Cockpit
 * based directly on the inspected track's real load, decoupling, durability, climbs, and sport.
 */
export function buildPostActivityNextStepAdvice(params: {
  activityType: 'cycling' | 'running';
  analysis: IntensiveAnalysisResult;
  sportsMetrics: TrackSportsMetrics;
  runningMetrics: RunningMetricsResult | null;
  ftp: number;
  maxHr: number;
  rhrBaseline?: number;
}): PostActivityNextStepAdvice {
  const { activityType, analysis, sportsMetrics, runningMetrics, ftp, maxHr } = params;
  const isRun = activityType === 'running';
  const rhr = clamp(params.rhrBaseline || 55, 38, 90);

  const sessionLoad =
    isRun && runningMetrics?.rTss !== null && runningMetrics?.rTss !== undefined
      ? runningMetrics.rTss
      : sportsMetrics.recovery.sessionTss;
  const recoveryHours = sportsMetrics.recovery.estimatedHours;
  const decoupling = sportsMetrics.efficiency.decouplingPct;
  const durability = sportsMetrics.durability.retentionPct;
  const ascentM = Math.round(analysis.totalAscentMeters);
  const distKm = analysis.totalDistanceKm;

  const isHeavyRunImpact = isRun && (distKm >= 14 || ascentM >= 260 || sessionLoad >= 85);
  const isHighDrift = decoupling !== null && decoupling >= 8.5;
  const isFatiguedFinish = durability !== null && durability < 88;
  const isVeryHard = sessionLoad >= 130 || recoveryHours >= 36;
  const isModerateHard = sessionLoad >= 75 || recoveryHours >= 24;

  const z1Hr = computeKarvonenBpmRange(0.50, 0.62, maxHr, rhr);
  const z2Hr = computeKarvonenBpmRange(0.62, 0.74, maxHr, rhr);
  const z4Hr = computeKarvonenBpmRange(0.82, 0.90, maxHr, rhr);
  const paceTargets = computeRunningPaceTargets(
    sportsMetrics.performance.vdot,
    isRun && distKm > 0.5 && analysis.estimatedMovingTimeSeconds > 60
      ? analysis.estimatedMovingTimeSeconds / distKm
      : null
  );

  const recoveryTone: PostActivityNextStepAdvice['recoveryTone'] = isVeryHard
    ? 'rose'
    : isModerateHard || isHighDrift
    ? 'amber'
    : 'emerald';

  const recoveryReadinessLabel = isVeryHard
    ? 'Hoher Regenerationsbedarf'
    : isModerateHard
    ? 'Gezielte Erholung sinnvoll'
    : 'Schnell wieder belastbar';

  let recommendedTomorrowSport: 'running' | 'cycling' = activityType;
  let crossTrainingSwapSuggested = false;
  let tomorrowSessionTitle = '';
  let tomorrowDurationMin = 45;
  let tomorrowIntensityLabel: DailyIntensityLevel | string = 'Locker (Z1–Z2)';
  let tomorrowTargets = '';
  let tomorrowDetail = '';
  let headline = '';

  if (isHeavyRunImpact) {
    recommendedTomorrowSport = 'cycling';
    crossTrainingSwapSuggested = true;
    headline = 'Gelenkschonender Rad-Ausgleich für morgen empfohlen';
    tomorrowSessionTitle = 'Regeneratives Z1/Z2-Ausrollen auf dem Rad';
    tomorrowDurationMin = isVeryHard ? 45 : 60;
    tomorrowIntensityLabel = 'Kompensation / Locker Z1–Z2';
    tomorrowTargets = `${Math.round(ftp * 0.52)}–${Math.round(ftp * 0.68)} W · ${z1Hr.lowBpm}–${z2Hr.highBpm} bpm · >85 rpm`;
    tomorrowDetail = `Dieser Lauf (${distKm.toFixed(1)} km, +${ascentM} Hm, ${sessionLoad} ${isRun && runningMetrics?.rTss !== null && runningMetrics?.rTss !== undefined ? 'rTSS' : 'TSS'}) erzeugt spürbare exzentrische Muskel- & Sehnenlast. Eine lockere Radeinheit fördert die Durchblutung ohne Aufprallstress.`;
  } else if (isVeryHard || isHighDrift || isFatiguedFinish) {
    recommendedTomorrowSport = activityType;
    headline = isHighDrift
      ? `Spürbarer Pulsdrift (+${decoupling}%) – morgen Basis stabilisieren`
      : 'Hoher Trainingsreiz – morgen aktiv regenerieren';
    tomorrowSessionTitle = isRun ? 'Sehr lockerer Regenerationslauf oder Ruhetag' : 'Lockere Kompensationsfahrt (Z1)';
    tomorrowDurationMin = isRun ? 35 : 50;
    tomorrowIntensityLabel = 'Regeneration (Z1)';
    tomorrowTargets = isRun
      ? `${formatPaceMinPerKm(paceTargets.easySecKm + 20)} /km · ${z1Hr.lowBpm}–${z1Hr.highBpm} bpm`
      : `${Math.round(ftp * 0.5)}–${Math.round(ftp * 0.62)} W · ${z1Hr.lowBpm}–${z1Hr.highBpm} bpm`;
    tomorrowDetail = isHighDrift
      ? 'Der kardiale Drift deutet auf Ermüdung oder Flüssigkeits-/Carb-Defizit hin. Morgen strikt unterhalb der aeroben Schwelle bleiben.'
      : `Nach ${sessionLoad} ${isRun && runningMetrics?.rTss !== null && runningMetrics?.rTss !== undefined ? 'rTSS' : 'TSS'} und ~${recoveryHours} h Erholungszeit bringt lockere Bewegung mehr Anpassung als der nächste intensive Reiz.`;
  } else if (isModerateHard) {
    recommendedTomorrowSport = activityType;
    headline = 'Solider Reiz – morgen lockere aerobe Grundlage anschließen';
    tomorrowSessionTitle = isRun ? 'Lockerer Z2-Dauerlauf' : 'Gleichmäßige Z2-Grundlagenausfahrt';
    tomorrowDurationMin = isRun ? 45 : 75;
    tomorrowIntensityLabel = 'Grundlage (Z2)';
    tomorrowTargets = isRun
      ? `${formatPaceMinPerKm(paceTargets.easySecKm)} /km · ${z2Hr.lowBpm}–${z2Hr.highBpm} bpm`
      : `${Math.round(ftp * 0.6)}–${Math.round(ftp * 0.74)} W · ${z2Hr.lowBpm}–${z2Hr.highBpm} bpm`;
    tomorrowDetail = 'Baut aerobe Effizienz aus und konsolidiert den heutigen Trainingsreiz ohne zusätzliche Schwellenermüdung.';
  } else {
    recommendedTomorrowSport = activityType;
    headline = 'Moderater Reiz – bereit für eine gezielte Qualitätseinheit';
    tomorrowSessionTitle = isRun ? 'Schwellen-Intervalle (3×8 min Tempo)' : 'Sweetspot / Schwellenblock (2×15 min)';
    tomorrowDurationMin = isRun ? 50 : 70;
    tomorrowIntensityLabel = 'Schwelle / Tempo (Z3–Z4)';
    tomorrowTargets = isRun
      ? `${formatPaceMinPerKm(paceTargets.thresholdSecKm)} /km · ${z4Hr.lowBpm}–${z4Hr.highBpm} bpm`
      : `${Math.round(ftp * 0.88)}–${Math.round(ftp * 0.98)} W · ${z4Hr.lowBpm}–${z4Hr.highBpm} bpm`;
    tomorrowDetail = 'Die geringe Ermüdung dieser Einheit lässt Spielraum für einen gezielten Leistungs- oder Kletterreiz am Folgetag.';
  }

  const fuelingPriority =
    sportsMetrics.fueling.totalCarbsG >= 80
      ? `Glykogen-Refill priorisieren: ~${Math.min(120, Math.round(sportsMetrics.fueling.totalCarbsG * 0.65))} g Carbs + 25–35 g Protein innerhalb von 60 min sowie ${(sportsMetrics.fueling.totalFluidMl / 1000).toFixed(1)} L Flüssigkeit ausgleichen.`
      : `Ausgewogene Erholungsmahlzeit (Kohlenhydrate + 20–30 g Protein) und ~${Math.max(500, Math.round(sportsMetrics.fueling.fluidPerHourMl))} ml Elektrolyt-Flüssigkeit.`;

  const rationaleParts: string[] = [
    `${sessionLoad} ${isRun && runningMetrics?.rTss !== null && runningMetrics?.rTss !== undefined ? 'rTSS' : 'TSS'}`,
    `~${recoveryHours} h Erholung`
  ];
  if (decoupling !== null) rationaleParts.push(`Drift ${decoupling > 0 ? '+' : ''}${decoupling}%`);
  if (durability !== null) rationaleParts.push(`Q4/Q1 ${durability}%`);
  if (ascentM >= 150) rationaleParts.push(`+${ascentM} Hm`);

  const deepLinks: PostActivityNextStepAdvice['deepLinks'] = [
    { label: 'Sport-Metriken', targetTab: 'metrics' },
    { label: 'Verpflegung', targetTab: 'nutrition' }
  ];
  if (analysis.climbs.length > 0) {
    deepLinks.push({ label: 'Anstiege', targetTab: 'climbs' });
  } else {
    deepLinks.push({ label: 'Splits', targetTab: 'splits' });
  }

  return {
    recoveryHours,
    recoveryReadinessLabel,
    recoveryTone,
    headline,
    rationale: rationaleParts.join(' · '),
    fuelingPriority,
    recommendedTomorrowSport,
    crossTrainingSwapSuggested,
    tomorrowSessionTitle,
    tomorrowDurationMin,
    tomorrowIntensityLabel,
    tomorrowTargets,
    tomorrowDetail,
    deepLinks
  };
}
