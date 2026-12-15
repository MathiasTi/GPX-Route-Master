import {
  isCyclingType,
  isEBikeType,
  isRunningType,
  isStopWatchType,
  isStrictRunningType
} from './gpxUtils';
import type { TrainingVitalsSnapshot } from './trainingPlanEngine';

export type ActivitySportCategory = 'cycling' | 'running' | 'other';
export type LoadCalculationSource = 'power' | 'hr' | 'estimated';

export interface ActivityClassification {
  category: ActivitySportCategory;
  isRunning: boolean;
  isStrictRunning: boolean;
  isCycling: boolean;
  isEBike: boolean;
  isStopWatch: boolean;
  isCogganPowerEligible: boolean;
}

export interface UnifiedLoadResult {
  tss: number;
  intensityFactor: number;
  source: LoadCalculationSource;
  sourceLabel: string;
  isEstimated: boolean;
}

export interface ExtractedTelemetrySamples {
  powerSamples: number[];
  hrSamples: number[];
  powerSum: number;
  hrSum: number;
  pointCount: number;
  hrSpikeCount: number;
  powerSpikeCount: number;
  usedTupleFormat: boolean;
}

export interface BanisterDailyPoint {
  date: string; // YYYY-MM-DD (local calendar day)
  formattedDate: string;
  tss: number;
  ctl: number;
  atl: number;
  tsb: number;
  endTsb: number;
  acwr: number | null;
  endAcwr: number | null;
  acuteLoad7d: number;
  chronicLoad42d: number;
}

export interface CompositeRecoveryFactor {
  id: string;
  label: string;
  impact: 'positive' | 'neutral' | 'limiting';
  detail: string;
}

export interface CompositeRecoveryResult {
  estimatedHours: number;
  latestSessionTss: number;
  readinessLabel: 'fresh' | 'light' | 'moderate' | 'hard' | 'very_hard';
  statusText: string;
  factors: CompositeRecoveryFactor[];
}

export interface DatasetQualityWarning {
  id: string;
  severity: 'info' | 'warning';
  title: string;
  detail: string;
}

export interface DatasetQualityReport {
  totalActivities: number;
  powerCount: number;
  hrCount: number;
  estimatedCount: number;
  estimatedSharePct: number;
  otherSportCount: number;
  ebikeCount: number;
  historySpanDays: number;
  hrSpikeActivities: number;
  powerSpikeActivities: number;
  warnings: DatasetQualityWarning[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Formats a Date object as local calendar YYYY-MM-DD (never shifting late-night local workouts into next/prev UTC day).
 */
export function formatLocalIsoDay(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Normalizes any activity date string or Date into a local YYYY-MM-DD calendar key.
 * - Bare date strings ("2026-05-12") and space-separated Garmin local timestamps ("2026-05-12 08:30:00")
 *   preserve their explicit calendar date prefix.
 * - Timezone-qualified ISO timestamps ("2026-05-12T23:30:00+02:00" or "...Z") are converted to local calendar date.
 */
export function toLocalIsoDay(raw: unknown): string | null {
  if (raw instanceof Date) {
    return Number.isFinite(raw.getTime()) ? formatLocalIsoDay(raw) : null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const d = new Date(raw);
    return Number.isFinite(d.getTime()) ? formatLocalIsoDay(d) : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Bare YYYY-MM-DD or local timestamp without explicit timezone suffix (Z / ±HH:MM)
  const dateOnlyOrLocal = trimmed.match(/^(\d{4}-\d{2}-\d{2})(?:$|[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$)/);
  if (dateOnlyOrLocal) {
    const parts = dateOnlyOrLocal[1].split('-').map(Number);
    const check = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    if (
      check.getUTCFullYear() === parts[0] &&
      check.getUTCMonth() === parts[1] - 1 &&
      check.getUTCDate() === parts[2]
    ) {
      return dateOnlyOrLocal[1];
    }
    return null;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    const fallbackPrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    return fallbackPrefix ? fallbackPrefix[1] : null;
  }
  return formatLocalIsoDay(parsed);
}

/**
 * Parses a date input into exact local calendar parts (year, 0-based month, day, 1..366 dayOfYear, YYYY-MM-DD).
 */
export function parseLocalCalendarDate(raw: unknown): {
  year: number;
  month: number;
  day: number;
  dayOfYear: number;
  isoDay: string;
} | null {
  const isoDay = toLocalIsoDay(raw);
  if (!isoDay) return null;
  const [year, monthOneBased, day] = isoDay.split('-').map(Number);
  const month = monthOneBased - 1;
  const start = Date.UTC(year, 0, 1);
  const curr = Date.UTC(year, month, day);
  const dayOfYear = Math.max(1, Math.min(366, Math.floor((curr - start) / 86400000) + 1));
  return { year, month, day, dayOfYear, isoDay };
}

/**
 * Exact integer calendar day delta (dayB - dayA), immune to DST 23h/25h transitions.
 */
export function calendarDaysBetween(dayA: string, dayB: string): number {
  const [yA, mA, dA] = dayA.split('-').map(Number);
  const [yB, mB, dB] = dayB.split('-').map(Number);
  const utcA = Date.UTC(yA, mA - 1, dA, 12, 0, 0);
  const utcB = Date.UTC(yB, mB - 1, dB, 12, 0, 0);
  return Math.round((utcB - utcA) / 86400000);
}

/**
 * Adds signed calendar days to a YYYY-MM-DD key.
 */
export function addCalendarDays(isoDay: string, deltaDays: number): string {
  const [y, m, d] = isoDay.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Classifies an activity cleanly into cycling / running / other (preventing hiking, strength, swimming,
 * or walking from being misclassified as cycling) and gates Coggan cycling power eligibility.
 */
export function classifyActivityCategory(
  type?: string | null,
  name?: string | null
): ActivityClassification {
  const rawType = String(type || '').trim();
  const rawName = String(name || '').trim();
  const isStopWatch = isStopWatchType(rawType);
  const isEBike = isEBikeType(rawType, rawName);
  const isStrictRunning = isStrictRunningType(rawType, rawName);
  const isRunning = isStrictRunning;
  const isCycling = !isRunning && !isRunningType(rawType, rawName) && (isEBike || isCyclingType(rawType, rawName));

  let category: ActivitySportCategory = 'other';
  if (isStrictRunning) category = 'running';
  else if (isCycling) category = 'cycling';

  const isCogganPowerEligible = category === 'cycling' && !isEBike && !isStopWatch;

  return {
    category,
    isRunning,
    isStrictRunning,
    isCycling,
    isEBike,
    isStopWatch,
    isCogganPowerEligible
  };
}

/**
 * Extracts clean HR & Power samples from both object-based GPX point arrays and compact
 * tuple arrays `[lng, lat, ele?, hr?, power?, time?]`, filtering non-physiological sensor spikes.
 */
export function extractActivitySamples(
  rawPoints: unknown,
  options: { allowPower?: boolean } = {}
): ExtractedTelemetrySamples {
  const allowPower = options.allowPower !== false;
  const powerSamples: number[] = [];
  const hrSamples: number[] = [];
  let powerSum = 0;
  let hrSum = 0;
  let hrSpikeCount = 0;
  let powerSpikeCount = 0;
  let usedTupleFormat = false;

  if (!Array.isArray(rawPoints)) {
    return {
      powerSamples,
      hrSamples,
      powerSum,
      hrSum,
      pointCount: 0,
      hrSpikeCount,
      powerSpikeCount,
      usedTupleFormat
    };
  }

  for (let i = 0; i < rawPoints.length; i++) {
    const pt = rawPoints[i];
    let rawHr: unknown;
    let rawPower: unknown;

    if (Array.isArray(pt)) {
      usedTupleFormat = true;
      rawHr = pt[3];
      rawPower = pt[4];
    } else if (pt && typeof pt === 'object') {
      rawHr = (pt as Record<string, unknown>).hr;
      rawPower = (pt as Record<string, unknown>).power;
    } else {
      continue;
    }

    if (rawHr !== undefined && rawHr !== null) {
      const h = Number(rawHr);
      if (Number.isFinite(h) && h > 0) {
        if (h >= 35 && h <= 235) {
          hrSamples.push(h);
          hrSum += h;
        } else {
          hrSpikeCount++;
        }
      }
    }

    if (allowPower && rawPower !== undefined && rawPower !== null) {
      const pw = Number(rawPower);
      if (Number.isFinite(pw) && pw >= 0) {
        if (pw <= 2500) {
          powerSamples.push(pw);
          powerSum += pw;
        } else {
          powerSpikeCount++;
        }
      }
    }
  }

  return {
    powerSamples,
    hrSamples,
    powerSum,
    hrSum,
    pointCount: rawPoints.length,
    hrSpikeCount,
    powerSpikeCount,
    usedTupleFormat
  };
}

/**
 * Single-source-of-truth TSS & Intensity Factor calculation used consistently across
 * Fitness Dashboard, Load Safety, Training Studio, Dual-Sport Coaching, and Track Analysis.
 *
 * Hierarchy:
 *   1. Native Coggan Cycling Power (NP / FTP) — never used for Running wrist power or E-Bike motor power
 *   2. Karvonen Heart Rate Reserve hrTSS (uses RHR + MaxHR, no double-counted climb bonus)
 *   3. Conservative sport-specific duration estimate (explicitly flagged as `isEstimated: true`)
 */
export function computeUnifiedActivityLoad(params: {
  durationSec: number;
  category: ActivitySportCategory;
  isEBike?: boolean;
  isCogganPowerEligible?: boolean;
  normalizedPower?: number | null;
  avgHr?: number | null;
  ftp: number;
  maxHr: number;
  rhr: number;
  explicitSensorTss?: number | null;
  explicitIf?: number | null;
}): UnifiedLoadResult {
  const safeDuration = Number.isFinite(params.durationSec) && params.durationSec > 0 ? params.durationSec : 0;
  const durationHours = safeDuration / 3600;
  if (durationHours <= 0.005) {
    return {
      tss: 0,
      intensityFactor: 0,
      source: 'estimated',
      sourceLabel: 'Geschätzt (Dauer)',
      isEstimated: true
    };
  }

  const safeFtp = Math.max(80, Number(params.ftp) || 220);
  const safeMaxHr = clamp(Number(params.maxHr) || 185, 120, 230);
  const safeRhr = clamp(Number(params.rhr) || 55, 30, Math.max(45, safeMaxHr - 35));
  const useKarvonen = safeMaxHr > safeRhr + 30;
  const powerEligible =
    params.isCogganPowerEligible !== undefined
      ? params.isCogganPowerEligible
      : params.category === 'cycling' && !params.isEBike;

  const np = Number(params.normalizedPower || 0);
  if (powerEligible && Number.isFinite(np) && np > 30) {
    const intensityFactor = Number(clamp(np / safeFtp, 0.25, 1.45).toFixed(2));
    const rawTss = ((safeDuration * np * intensityFactor) / (safeFtp * 3600)) * 100;
    return {
      tss: Math.max(0, Math.round(rawTss)),
      intensityFactor,
      source: 'power',
      sourceLabel: 'Power (NP/FTP)',
      isEstimated: false
    };
  }

  const avgHr = Number(params.avgHr || 0);
  if (Number.isFinite(avgHr) && avgHr >= 45 && avgHr <= 235) {
    let rawIf: number;
    if (useKarvonen) {
      const hrrRatio = clamp((avgHr - safeRhr) / (safeMaxHr - safeRhr), 0.22, 1.15);
      rawIf = clamp(hrrRatio / 0.85, 0.35, 1.25);
    } else {
      const lthr = safeMaxHr * 0.85;
      rawIf = clamp(avgHr / lthr, 0.35, 1.25);
    }
    const intensityFactor = Number(rawIf.toFixed(2));
    const rawTss = durationHours * rawIf * rawIf * 100;
    return {
      tss: Math.max(0, Math.round(rawTss)),
      intensityFactor,
      source: 'hr',
      sourceLabel: 'Herzfrequenz (HRR)',
      isEstimated: false
    };
  }

  if (
    typeof params.explicitSensorTss === 'number' &&
    Number.isFinite(params.explicitSensorTss) &&
    params.explicitSensorTss > 0
  ) {
    const derivedIf =
      typeof params.explicitIf === 'number' && Number.isFinite(params.explicitIf) && params.explicitIf > 0.3
        ? clamp(params.explicitIf, 0.35, 1.35)
        : clamp(Math.sqrt(params.explicitSensorTss / (durationHours * 100)), 0.4, 1.25);
    return {
      tss: Math.round(params.explicitSensorTss),
      intensityFactor: Number(derivedIf.toFixed(2)),
      source: 'estimated',
      sourceLabel: 'Übernommener TSS',
      isEstimated: true
    };
  }

  // Fallback without Power or HR sensor: conservative sport-specific hourly TSS
  let tssPerHour = 45;
  if (params.category === 'running') {
    tssPerHour = 62;
  } else if (params.category === 'cycling') {
    tssPerHour = params.isEBike ? 32 : 45;
  } else {
    tssPerHour = 38;
  }

  const rawTss = durationHours * tssPerHour;
  const fallbackIf = Number(clamp(Math.sqrt(tssPerHour / 100), 0.45, 0.95).toFixed(2));
  return {
    tss: Math.max(0, Math.round(rawTss)),
    intensityFactor: fallbackIf,
    source: 'estimated',
    sourceLabel: 'Geschätzt (ohne Sensor)',
    isEstimated: true
  };
}

/**
 * Computes consistent Banister CTL (42d), ATL (7d), TSB, and finite-sample bias-corrected
 * EWMA ACWR (ATL_7d / CTL_42d) over calendar-day-aligned daily TSS values.
 *
 * Why bias-corrected EWMA ACWR for histories < 120d?
 * Starting CTL from 0 over only 28–42 days underestimates steady-state CTL by up to ~36%,
 * inflating ACWR artificially on completely steady training. Dividing by (1 - exp(-n/tau))
 * once n >= 14 removes cold-start distortion while converging seamlessly to raw ATL/CTL
 * on long histories (>120d) and faithfully flagging genuine 7-day load spikes (>1.5).
 */
export function computeUnifiedBanisterSeries(
  dailyTssMap: Map<string, number> | Record<string, number>,
  options: {
    startDay?: string;
    endDay?: string;
    locale?: string;
  } = {}
): BanisterDailyPoint[] {
  const map =
    dailyTssMap instanceof Map
      ? dailyTssMap
      : new Map<string, number>(Object.entries(dailyTssMap));

  const validDays = Array.from(map.keys())
    .filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k))
    .sort();

  const startDay = options.startDay || validDays[0];
  if (!startDay) return [];

  const todayLocal = formatLocalIsoDay(new Date());
  let endDay = options.endDay || validDays[validDays.length - 1] || todayLocal;
  if (endDay < startDay) endDay = startDay;

  const totalDays = Math.min(3650, calendarDaysBetween(startDay, endDay) + 1);
  const locale = options.locale || 'de-DE';

  const ctlLambda = Math.exp(-1 / 42);
  const atlLambda = Math.exp(-1 / 7);

  let ctl = 0;
  let atl = 0;
  const correctedCtlHistory: number[] = [];
  const result: BanisterDailyPoint[] = [];

  for (let idx = 0; idx < totalDays; idx++) {
    const date = addCalendarDays(startDay, idx);
    const tss = Math.max(0, Number(map.get(date)) || 0);

    const prevCtl = ctl;
    const prevAtl = atl;

    ctl = prevCtl * ctlLambda + tss * (1 - ctlLambda);
    atl = prevAtl * atlLambda + tss * (1 - atlLambda);

    const n = idx + 1;
    const ctlCorrection = 1 - Math.exp(-n / 42);
    const atlCorrection = 1 - Math.exp(-n / 7);
    const prevAtlCorrection = idx > 0 ? 1 - Math.exp(-idx / 7) : 1;

    const correctedPrevAtl = idx > 0 ? prevAtl / prevAtlCorrection : 0;
    const correctedCtl = ctl / ctlCorrection;
    const correctedAtl = atl / atlCorrection;
    correctedCtlHistory.push(correctedCtl);

    // Lolli et al. (2019) uncoupled EWMA ACWR: compare current 7d EWMA acute load against
    // the bias-corrected 42d chronic baseline from 7 days prior (eliminates coupling & cold-start distortion).
    const prevBaselineCtl = idx >= 14 ? correctedCtlHistory[idx - 8] : 0;
    const baselineCtl = n >= 14 ? correctedCtlHistory[idx - 7] : 0;

    const acwr =
      idx >= 14 && prevBaselineCtl >= 5
        ? Number(clamp(correctedPrevAtl / prevBaselineCtl, 0, 3.0).toFixed(2))
        : null;
    const endAcwr =
      n >= 14 && baselineCtl >= 5
        ? Number(clamp(correctedAtl / baselineCtl, 0, 3.0).toFixed(2))
        : null;

    const [yy, mm, dd] = date.split('-').map(Number);
    const displayDate = new Date(Date.UTC(yy, mm - 1, dd, 12, 0, 0));
    const formattedDate = displayDate.toLocaleDateString(locale, {
      day: '2-digit',
      month: '2-digit',
      timeZone: 'UTC'
    });

    result.push({
      date,
      formattedDate,
      tss: Math.round(tss),
      ctl: Math.round(ctl),
      atl: Math.round(atl),
      tsb: Math.round(prevCtl - prevAtl),
      endTsb: Math.round(ctl - atl),
      acwr,
      endAcwr,
      acuteLoad7d: Math.round(correctedAtl),
      chronicLoad42d: Math.round(n >= 14 ? baselineCtl : correctedCtl)
    });
  }

  return result;
}

/**
 * Computes uncoupled bias-corrected EWMA ACWR directly over an already-constructed daily TSS series
 * (used by Longitudinal Fitness Metrics so Load Safety and Fitness CTL always agree bit-for-bit).
 */
export function computeEwmaAcwrSeriesFromDaily(
  dailySeries: Array<{ date: string; formattedDate: string; tss: number }>
): Array<{
  date: string;
  formattedDate: string;
  acwr: number;
  acuteLoad: number;
  chronicLoad: number;
}> {
  if (dailySeries.length === 0) return [];
  const ctlLambda = Math.exp(-1 / 42);
  const atlLambda = Math.exp(-1 / 7);
  let ctl = 0;
  let atl = 0;
  const correctedCtlHistory: number[] = [];
  const out: Array<{
    date: string;
    formattedDate: string;
    acwr: number;
    acuteLoad: number;
    chronicLoad: number;
  }> = [];

  for (let i = 0; i < dailySeries.length; i++) {
    const tss = Math.max(0, Number(dailySeries[i].tss) || 0);
    ctl = ctl * ctlLambda + tss * (1 - ctlLambda);
    atl = atl * atlLambda + tss * (1 - atlLambda);

    const n = i + 1;
    const correctedCtl = ctl / (1 - Math.exp(-n / 42));
    const correctedAtl = atl / (1 - Math.exp(-n / 7));
    correctedCtlHistory.push(correctedCtl);

    const baselineCtl = n >= 14 ? correctedCtlHistory[i - 7] : 0;
    if (n >= 14 && baselineCtl >= 5) {
      const ratio = Number(clamp(correctedAtl / baselineCtl, 0, 3.0).toFixed(2));
      out.push({
        date: dailySeries[i].date,
        formattedDate: dailySeries[i].formattedDate,
        acwr: ratio,
        acuteLoad: Math.round(correctedAtl),
        chronicLoad: Math.round(baselineCtl)
      });
    }
  }

  return out;
}

/**
 * Multi-factor recovery time & readiness model incorporating:
 *  - Latest session acute load decayed over elapsed calendar days
 *  - Multi-day stacked fatigue (last 72h load + current TSB/ATL balance)
 *  - Physiological recovery vitals (sleep duration/score, RHR delta/Z-score, stress, Body Battery)
 */
export function computeCompositeRecovery(params: {
  dailySeries: Array<{ date: string; tss: number; ctl: number; atl: number; tsb: number }>;
  vitals?: TrainingVitalsSnapshot | null;
}): CompositeRecoveryResult {
  const { dailySeries, vitals } = params;
  const factors: CompositeRecoveryFactor[] = [];

  if (dailySeries.length === 0) {
    return {
      estimatedHours: 0,
      latestSessionTss: 0,
      readinessLabel: 'fresh',
      statusText: 'Vollständig erholt',
      factors: []
    };
  }

  const latestDay = dailySeries[dailySeries.length - 1];
  let latestNonZeroIdx = -1;
  for (let i = dailySeries.length - 1; i >= 0; i--) {
    if (dailySeries[i].tss > 0) {
      latestNonZeroIdx = i;
      break;
    }
  }

  const latestSessionTss = latestNonZeroIdx >= 0 ? dailySeries[latestNonZeroIdx].tss : 0;
  const daysSinceLatest = latestNonZeroIdx >= 0 ? Math.max(0, dailySeries.length - 1 - latestNonZeroIdx) : 99;

  // Base acute recovery from latest session
  const baseSessionHours =
    latestSessionTss <= 10
      ? 0
      : latestSessionTss < 45
      ? 10
      : latestSessionTss < 90
      ? 18
      : latestSessionTss < 150
      ? 28
      : latestSessionTss < 220
      ? 42
      : 58;
  let hours = Math.max(0, baseSessionHours - daysSinceLatest * 22);

  if (latestSessionTss > 10) {
    factors.push({
      id: 'latest-session',
      label: 'Letzte Einheit',
      impact: hours >= 24 ? 'limiting' : hours >= 12 ? 'neutral' : 'positive',
      detail:
        daysSinceLatest === 0
          ? `${latestSessionTss} TSS heute`
          : `${latestSessionTss} TSS vor ${daysSinceLatest} ${daysSinceLatest === 1 ? 'Tag' : 'Tagen'}`
    });
  }

  // Stacked 3-day fatigue & TSB debt
  const last3Days = dailySeries.slice(-3);
  const tss72h = last3Days.reduce((sum, d) => sum + Math.max(0, d.tss), 0);
  const activeLast3d = last3Days.filter((d) => d.tss >= 35).length;
  const currentTsb = latestDay.ctl - latestDay.atl;

  if (tss72h >= 220 && activeLast3d >= 2) {
    const stackAdd = Math.min(20, Math.round((tss72h - 180) * 0.08));
    hours += stackAdd;
    factors.push({
      id: 'stacked-72h',
      label: 'Belastungsblock (72h)',
      impact: 'limiting',
      detail: `${Math.round(tss72h)} TSS in 3 Tagen (+${stackAdd} h)`
    });
  }

  if (currentTsb <= -12) {
    const tsbAdd = Math.min(18, Math.round(Math.abs(currentTsb + 10) * 0.65));
    hours += tsbAdd;
    factors.push({
      id: 'tsb-fatigue',
      label: 'Form-Bilanz (TSB)',
      impact: 'limiting',
      detail: `TSB ${Math.round(currentTsb)} (+${tsbAdd} h Ermüdungsschuld)`
    });
  } else if (currentTsb >= 5 && hours <= 14) {
    factors.push({
      id: 'tsb-fresh',
      label: 'Form-Bilanz (TSB)',
      impact: 'positive',
      detail: `TSB +${Math.round(currentTsb)} (gute Frische)`
    });
  }

  // Optional Vitals integration (Sleep, RHR, Stress, Body Battery)
  if (vitals) {
    const sleepHrs = vitals.sleepHoursLatest ?? vitals.sleepHoursAvg7d ?? null;
    const sleepScore = vitals.sleepScoreLatest ?? vitals.sleepScoreAvg7d ?? null;
    if ((sleepHrs !== null && sleepHrs < 6.2) || (sleepScore !== null && sleepScore < 60)) {
      const sleepAdd = (sleepHrs !== null && sleepHrs < 5.5) || (sleepScore !== null && sleepScore < 50) ? 14 : 8;
      hours += sleepAdd;
      factors.push({
        id: 'sleep-deficit',
        label: 'Schlaf',
        impact: 'limiting',
        detail:
          sleepHrs !== null
            ? `${sleepHrs.toFixed(1)} h (+${sleepAdd} h Erholungsbedarf)`
            : `Score ${sleepScore} (+${sleepAdd} h)`
      });
    } else if (sleepHrs !== null && sleepHrs >= 7.6 && hours > 4) {
      hours = Math.max(0, hours - 4);
      factors.push({
        id: 'sleep-good',
        label: 'Schlaf',
        impact: 'positive',
        detail: `${sleepHrs.toFixed(1)} h (−4 h Regeneration)`
      });
    }

    const rhrDelta = vitals.rhrTodayDelta ?? vitals.rhr7dDelta ?? null;
    const rhrZ = vitals.rhrZScore ?? null;
    if ((rhrZ !== null && rhrZ >= 1.2) || (rhrDelta !== null && rhrDelta >= 4)) {
      const rhrAdd = (rhrZ !== null && rhrZ >= 1.8) || (rhrDelta !== null && rhrDelta >= 6) ? 14 : 8;
      hours += rhrAdd;
      factors.push({
        id: 'rhr-elevated',
        label: 'Ruhepuls',
        impact: 'limiting',
        detail:
          rhrDelta !== null
            ? `+${rhrDelta.toFixed(1)} bpm über Basis (+${rhrAdd} h)`
            : `Z-Score +${rhrZ?.toFixed(1)} (+${rhrAdd} h)`
      });
    }

    const stress = vitals.stressLatest ?? vitals.stressAvg7d ?? null;
    if (stress !== null && stress >= 55) {
      const stressAdd = stress >= 70 ? 10 : 5;
      hours += stressAdd;
      factors.push({
        id: 'stress-high',
        label: 'Alltagsstress',
        impact: 'limiting',
        detail: `Stress-Level ${Math.round(stress)}/100 (+${stressAdd} h)`
      });
    }

    if (vitals.bodyBattery !== null && vitals.bodyBattery !== undefined) {
      if (vitals.bodyBattery < 35) {
        hours += 10;
        factors.push({
          id: 'bb-low',
          label: 'Energie-Reserve',
          impact: 'limiting',
          detail: `Body Battery ${Math.round(vitals.bodyBattery)}/100 (+10 h)`
        });
      } else if (vitals.bodyBattery >= 78 && hours > 4) {
        hours = Math.max(0, hours - 3);
        factors.push({
          id: 'bb-high',
          label: 'Energie-Reserve',
          impact: 'positive',
          detail: `Body Battery ${Math.round(vitals.bodyBattery)}/100`
        });
      }
    }
  }

  const estimatedHours = Math.round(clamp(hours, 0, 96));

  let readinessLabel: CompositeRecoveryResult['readinessLabel'] = 'fresh';
  let statusText = 'Vollständig erholt';
  if (estimatedHours >= 44) {
    readinessLabel = 'very_hard';
    statusText = 'Hoher Erholungsbedarf';
  } else if (estimatedHours >= 28) {
    readinessLabel = 'hard';
    statusText = 'Deutliche Ermüdung — locker bleiben';
  } else if (estimatedHours >= 14) {
    readinessLabel = 'moderate';
    statusText = 'Aerob belastbar (Z1–Z2)';
  } else if (estimatedHours >= 4) {
    readinessLabel = 'light';
    statusText = 'Nahezu frisch';
  }

  return {
    estimatedHours,
    latestSessionTss,
    readinessLabel,
    statusText,
    factors
  };
}

/**
 * Generates transparent, factual dataset quality & plausibility diagnostics
 * so the user immediately sees sensor coverage, estimated TSS share, and history depth.
 */
export function computeDatasetQualityReport(params: {
  activities: Array<{
    date?: string | null;
    loadSource: LoadCalculationSource;
    category: ActivitySportCategory;
    isEBike?: boolean;
    hrSpikeCount?: number;
    powerSpikeCount?: number;
  }>;
  historySpanDays: number;
}): DatasetQualityReport {
  const total = params.activities.length;
  let powerCount = 0;
  let hrCount = 0;
  let estimatedCount = 0;
  let otherSportCount = 0;
  let ebikeCount = 0;
  let hrSpikeActivities = 0;
  let powerSpikeActivities = 0;

  for (const act of params.activities) {
    if (act.loadSource === 'power') powerCount++;
    else if (act.loadSource === 'hr') hrCount++;
    else estimatedCount++;

    if (act.category === 'other') otherSportCount++;
    if (act.isEBike) ebikeCount++;
    if ((act.hrSpikeCount || 0) > 0) hrSpikeActivities++;
    if ((act.powerSpikeCount || 0) > 0) powerSpikeActivities++;
  }

  const estimatedSharePct = total > 0 ? Math.round((estimatedCount / total) * 100) : 0;
  const warnings: DatasetQualityWarning[] = [];

  if (total > 0 && params.historySpanDays < 42) {
    warnings.push({
      id: 'short-history',
      severity: 'info',
      title: `Kurze Historie (${params.historySpanDays} Tage)`,
      detail:
        'CTL (42-Tage-Basis) befindet sich noch im Aufbau. ACWR wird ab 14 Tagen mit Kaltstart-Korrektur berechnet.'
    });
  }

  if (total >= 3 && estimatedSharePct >= 30) {
    warnings.push({
      id: 'high-estimated-share',
      severity: 'warning',
      title: `${estimatedSharePct}% der Einheiten ohne Power/HF geschätzt`,
      detail: `${estimatedCount} von ${total} Aktivitäten nutzen eine Dauer-Schätzung statt Powermeter- oder Herzfrequenz-Daten.`
    });
  }

  if (hrSpikeActivities > 0 || powerSpikeActivities > 0) {
    const parts: string[] = [];
    if (hrSpikeActivities > 0) parts.push(`${hrSpikeActivities}× HF-Ausreißer`);
    if (powerSpikeActivities > 0) parts.push(`${powerSpikeActivities}× Watt-Spikes`);
    warnings.push({
      id: 'sensor-spikes-filtered',
      severity: 'info',
      title: 'Unplausible Sensor-Spikes bereinigt',
      detail: `${parts.join(' · ')} automatisch aus Zonen- und Durchschnittswerten gefiltert.`
    });
  }

  if (otherSportCount > 0 || ebikeCount > 0) {
    const parts: string[] = [];
    if (otherSportCount > 0) parts.push(`${otherSportCount} sonstige Aktivitäten`);
    if (ebikeCount > 0) parts.push(`${ebikeCount} E-Bike-Fahrten`);
    warnings.push({
      id: 'non-standard-separated',
      severity: 'info',
      title: 'Sportarten sauber getrennt',
      detail: `${parts.join(' und ')} fließen in die Gesamt-Last ein, verzerren aber keine reinen Rad-/Lauf-Effizienz- und PR-Trends.`
    });
  }

  return {
    totalActivities: total,
    powerCount,
    hrCount,
    estimatedCount,
    estimatedSharePct,
    otherSportCount,
    ebikeCount,
    historySpanDays: params.historySpanDays,
    hrSpikeActivities,
    powerSpikeActivities,
    warnings
  };
}
