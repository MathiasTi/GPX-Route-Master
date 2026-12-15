import { parseLocalCalendarDate } from './trainingLoadEngine';

export type SeasonMetricKey = 'distanceKm' | 'ascentM' | 'durationHours' | 'tss';

export interface SeasonActivityInput {
  id: string;
  name: string;
  date: string;
  sport: 'cycling' | 'running' | 'other';
  distanceKm: number;
  durationSec: number;
  ascentM: number;
  tss: number;
  avgHr: number | null;
  intensityFactor: number | null;
  hrSamples?: number[];
  powerSamples?: number[];
}

export interface YearSummaryTotals {
  year: number;
  sessions: number;
  distanceKm: number;
  ascentM: number;
  durationHours: number;
  tss: number;
}

export interface CumulativeSeasonPoint {
  dayOfYear: number;
  label: string; // e.g. "Jan", "Mär", "15.05"
  valuesByYear: Record<number, number>;
}

export interface MonthlyComparisonPoint {
  monthIndex: number; // 0..11
  monthLabel: string;
  valuesByYear: Record<number, number>;
}

export interface SeasonComparisonResult {
  availableYears: number[];
  primaryYear: number | null;
  compareYear: number | null;
  ytdCutoffDay: number;
  ytdPrimaryValue: number;
  ytdCompareValue: number;
  ytdDeltaValue: number;
  ytdDeltaPct: number | null;
  totalsByYear: YearSummaryTotals[];
  cumulativeSeries: CumulativeSeasonPoint[];
  monthlySeries: MonthlyComparisonPoint[];
}

export interface WeeklyPolarizedBucket {
  weekKey: string; // YYYY-Www
  weekLabel: string; // e.g. "KW 42"
  weekStartIso: string;
  totalMinutes: number;
  lowMinutes: number; // Seiler Z1-Z2 (aerobic base)
  moderateMinutes: number; // Seiler Z3 (tempo / grey zone)
  highMinutes: number; // Seiler Z4-Z5 (threshold / VO2max)
  lowPct: number;
  moderatePct: number;
  highPct: number;
  sessions: number;
}

export type PolarizationStatus =
  | 'polarized'
  | 'pyramidal'
  | 'grey_zone_trap'
  | 'base_only'
  | 'high_intensity_heavy'
  | 'insufficient_data';

export interface PolarizedDistributionResult {
  weeks: WeeklyPolarizedBucket[];
  totalMinutes: number;
  totalSessions: number;
  lowPct: number;
  moderatePct: number;
  highPct: number;
  polarizationIndex: number | null;
  status: PolarizationStatus;
  statusLabel: string;
  coachingNote: string;
  sensorSessions?: number;
  estimatedSessions?: number;
  estimatedSharePct?: number;
}

const MONTH_LABELS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

function getIsoWeekInfoFromLocalParts(year: number, month: number, day: number): {
  weekKey: string;
  weekLabel: string;
  weekStartIso: string;
} {
  const utc = new Date(Date.UTC(year, month, day));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);

  const monday = new Date(Date.UTC(year, month, day));
  const mondayOffset = (monday.getUTCDay() || 7) - 1;
  monday.setUTCDate(monday.getUTCDate() - mondayOffset);
  const weekStartIso = monday.toISOString().slice(0, 10);

  return {
    weekKey: `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`,
    weekLabel: `KW ${weekNo}`,
    weekStartIso
  };
}

function extractMetricValue(act: SeasonActivityInput, metric: SeasonMetricKey): number {
  switch (metric) {
    case 'distanceKm':
      return Math.max(0, Number(act.distanceKm) || 0);
    case 'ascentM':
      return Math.max(0, Number(act.ascentM) || 0);
    case 'durationHours':
      return Math.max(0, (Number(act.durationSec) || 0) / 3600);
    case 'tss':
      return Math.max(0, Number(act.tss) || 0);
  }
}

export function computeSeasonComparison(
  activities: SeasonActivityInput[],
  options: {
    sportFilter?: 'all' | 'running' | 'cycling';
    metric?: SeasonMetricKey;
    primaryYear?: number | null;
    compareYear?: number | null;
    referenceDate?: Date;
  } = {}
): SeasonComparisonResult {
  const sportFilter = options.sportFilter || 'all';
  const metric: SeasonMetricKey = options.metric || 'distanceKm';

  const filtered = activities
    .map((a) => ({ act: a, cal: parseLocalCalendarDate(a.date) }))
    .filter((entry): entry is { act: SeasonActivityInput; cal: NonNullable<ReturnType<typeof parseLocalCalendarDate>> } => {
      if (!entry.cal) return false;
      if (sportFilter !== 'all' && entry.act.sport !== sportFilter) return false;
      return true;
    });

  const yearSet = new Set<number>();
  for (const { cal } of filtered) {
    yearSet.add(cal.year);
  }

  const availableYears = Array.from(yearSet).sort((a, b) => b - a);
  if (availableYears.length === 0) {
    return {
      availableYears: [],
      primaryYear: null,
      compareYear: null,
      ytdCutoffDay: 365,
      ytdPrimaryValue: 0,
      ytdCompareValue: 0,
      ytdDeltaValue: 0,
      ytdDeltaPct: null,
      totalsByYear: [],
      cumulativeSeries: [],
      monthlySeries: MONTH_LABELS.map((m, i) => ({
        monthIndex: i,
        monthLabel: m,
        valuesByYear: {}
      }))
    };
  }

  const primaryYear =
    options.primaryYear && availableYears.includes(options.primaryYear)
      ? options.primaryYear
      : availableYears[0];
  const compareYear =
    options.compareYear && availableYears.includes(options.compareYear) && options.compareYear !== primaryYear
      ? options.compareYear
      : availableYears.find((y) => y !== primaryYear) ?? null;

  // Determine YTD cutoff day using local calendar date
  const refDate = options.referenceDate || new Date();
  const refCal = parseLocalCalendarDate(refDate)!;
  let ytdCutoffDay = 365;
  if (primaryYear === refCal.year) {
    ytdCutoffDay = refCal.dayOfYear;
  } else {
    let maxDayInPrimary = 1;
    for (const { cal } of filtered) {
      if (cal.year === primaryYear && cal.dayOfYear > maxDayInPrimary) {
        maxDayInPrimary = cal.dayOfYear;
      }
    }
    ytdCutoffDay = maxDayInPrimary >= 350 ? 365 : maxDayInPrimary;
  }

  // Per-year daily arrays (1..366) & monthly buckets (0..11)
  const dailyMap = new Map<number, Float64Array>();
  const monthlyMap = new Map<number, Float64Array>();
  const totalsMap = new Map<number, YearSummaryTotals>();

  for (const yr of availableYears) {
    dailyMap.set(yr, new Float64Array(367));
    monthlyMap.set(yr, new Float64Array(12));
    totalsMap.set(yr, {
      year: yr,
      sessions: 0,
      distanceKm: 0,
      ascentM: 0,
      durationHours: 0,
      tss: 0
    });
  }

  for (const { act, cal } of filtered) {
    const yr = cal.year;
    const doy = cal.dayOfYear;
    const month = cal.month;
    const val = extractMetricValue(act, metric);

    dailyMap.get(yr)![doy] += val;
    monthlyMap.get(yr)![month] += val;

    const tot = totalsMap.get(yr)!;
    tot.sessions += 1;
    tot.distanceKm += Math.max(0, Number(act.distanceKm) || 0);
    tot.ascentM += Math.max(0, Number(act.ascentM) || 0);
    tot.durationHours += Math.max(0, (Number(act.durationSec) || 0) / 3600);
    tot.tss += Math.max(0, Number(act.tss) || 0);
  }

  const totalsByYear = availableYears.map((yr) => {
    const t = totalsMap.get(yr)!;
    return {
      year: yr,
      sessions: t.sessions,
      distanceKm: Number(t.distanceKm.toFixed(1)),
      ascentM: Math.round(t.ascentM),
      durationHours: Number(t.durationHours.toFixed(1)),
      tss: Math.round(t.tss)
    };
  });

  // Compute cumulative sums at 24 evenly spaced checkpoints across the year (approx. every 15 days + exact YTD day)
  const checkpointsSet = new Set<number>([1, 15, 31, 45, 59, 74, 90, 105, 120, 135, 151, 166, 181, 196, 212, 227, 243, 258, 273, 288, 304, 319, 334, 349, 365, 366]);
  checkpointsSet.add(ytdCutoffDay);
  const checkpoints = Array.from(checkpointsSet).sort((a, b) => a - b);

  // Prefix sums per year
  const prefixByYear = new Map<number, Float64Array>();
  for (const yr of availableYears) {
    const daily = dailyMap.get(yr)!;
    const prefix = new Float64Array(367);
    let acc = 0;
    for (let day = 1; day <= 366; day++) {
      acc += daily[day];
      prefix[day] = acc;
    }
    prefixByYear.set(yr, prefix);
  }

  const selectedYears = availableYears.slice(0, 4);
  if (compareYear && !selectedYears.includes(compareYear)) {
    selectedYears.push(compareYear);
  }

  const cumulativeSeries: CumulativeSeasonPoint[] = checkpoints.map((doy) => {
    const approxDate = new Date(Date.UTC(2025, 0, doy));
    const mLabel = MONTH_LABELS[approxDate.getUTCMonth()];
    const dayNum = approxDate.getUTCDate();
    const label = dayNum <= 3 ? mLabel : `${dayNum}.${approxDate.getUTCMonth() + 1}.`;
    const valuesByYear: Record<number, number> = {};

    for (const yr of selectedYears) {
      // Do not plot flat future line beyond YTD cutoff for the current incomplete calendar year
      if (yr === refCal.year && doy > ytdCutoffDay) {
        continue;
      }
      const rawVal = prefixByYear.get(yr)![doy];
      valuesByYear[yr] = metric === 'ascentM' || metric === 'tss' ? Math.round(rawVal) : Number(rawVal.toFixed(1));
    }

    return { dayOfYear: doy, label, valuesByYear };
  });

  const monthlySeries: MonthlyComparisonPoint[] = MONTH_LABELS.map((monthLabel, monthIndex) => {
    const valuesByYear: Record<number, number> = {};
    for (const yr of selectedYears) {
      const rawVal = monthlyMap.get(yr)![monthIndex];
      valuesByYear[yr] = metric === 'ascentM' || metric === 'tss' ? Math.round(rawVal) : Number(rawVal.toFixed(1));
    }
    return { monthIndex, monthLabel, valuesByYear };
  });

  const rawPrimaryYtd = prefixByYear.get(primaryYear)![ytdCutoffDay];
  const rawCompareYtd = compareYear ? prefixByYear.get(compareYear)![ytdCutoffDay] : 0;
  const roundFn = (v: number) => (metric === 'ascentM' || metric === 'tss' ? Math.round(v) : Number(v.toFixed(1)));
  const ytdPrimaryValue = roundFn(rawPrimaryYtd);
  const ytdCompareValue = roundFn(rawCompareYtd);
  const ytdDeltaValue = roundFn(rawPrimaryYtd - rawCompareYtd);
  const ytdDeltaPct =
    compareYear && rawCompareYtd > 0.01
      ? Number((((rawPrimaryYtd - rawCompareYtd) / rawCompareYtd) * 100).toFixed(1))
      : null;

  return {
    availableYears,
    primaryYear,
    compareYear,
    ytdCutoffDay,
    ytdPrimaryValue,
    ytdCompareValue,
    ytdDeltaValue,
    ytdDeltaPct,
    totalsByYear,
    cumulativeSeries,
    monthlySeries
  };
}

/**
 * Classifies weekly training time into Seiler's 3-Zone Polarized Model:
 *   - Low (Z1–Z2): aerobic base (< 75% FTP or < 78% HRmax / < 72% HRR)
 *   - Moderate (Z3): tempo / grey zone (75–90% FTP or 78–87% HRmax)
 *   - High (Z4–Z5): threshold / VO2max (>= 90% FTP or >= 87% HRmax)
 */
export function computePolarizedDistribution(
  activities: SeasonActivityInput[],
  options: {
    sportFilter?: 'all' | 'running' | 'cycling';
    ftp?: number;
    maxHr?: number;
    rhr?: number;
    maxWeeks?: number;
    yearFilter?: number | null;
  } = {}
): PolarizedDistributionResult {
  const sportFilter = options.sportFilter || 'all';
  const ftp = Math.max(80, options.ftp || 240);
  const maxHr = Math.max(120, options.maxHr || 185);
  const rhr = Math.max(35, Math.min(maxHr - 40, options.rhr || 55));
  const maxWeeks = options.maxWeeks || 16;

  const filtered = activities
    .map((a) => ({ act: a, cal: parseLocalCalendarDate(a.date) }))
    .filter((entry): entry is { act: SeasonActivityInput; cal: NonNullable<ReturnType<typeof parseLocalCalendarDate>> } => {
      if (!entry.cal || !(Number(entry.act.durationSec) > 0)) return false;
      if (sportFilter !== 'all' && entry.act.sport !== sportFilter) return false;
      if (options.yearFilter && entry.cal.year !== options.yearFilter) return false;
      return true;
    });

  const weekBuckets = new Map<
    string,
    {
      weekKey: string;
      weekLabel: string;
      weekStartIso: string;
      lowMin: number;
      modMin: number;
      highMin: number;
      sessions: number;
      sensorSessions: number;
      estimatedSessions: number;
    }
  >();

  // HR boundaries via Karvonen HRR
  const hrLowMax = rhr + (maxHr - rhr) * 0.72;
  const hrModMax = rhr + (maxHr - rhr) * 0.85;
  const pwrLowMax = ftp * 0.75;
  const pwrModMax = ftp * 0.90;

  for (const { act, cal } of filtered) {
    const { weekKey, weekLabel, weekStartIso } = getIsoWeekInfoFromLocalParts(cal.year, cal.month, cal.day);
    const durMin = Math.max(1, (Number(act.durationSec) || 0) / 60);

    let lowShare = 0;
    let modShare = 0;
    let highShare = 0;
    let usedSensor = false;

    if (act.sport === 'cycling' && Array.isArray(act.powerSamples) && act.powerSamples.length >= 10) {
      let lowCnt = 0;
      let modCnt = 0;
      let highCnt = 0;
      for (const w of act.powerSamples) {
        if (typeof w !== 'number' || !Number.isFinite(w) || w < 0) continue;
        if (w < pwrLowMax) lowCnt++;
        else if (w < pwrModMax) modCnt++;
        else highCnt++;
      }
      const tot = lowCnt + modCnt + highCnt;
      if (tot > 0) {
        lowShare = lowCnt / tot;
        modShare = modCnt / tot;
        highShare = highCnt / tot;
        usedSensor = true;
      }
    } else if (Array.isArray(act.hrSamples) && act.hrSamples.length >= 10) {
      let lowCnt = 0;
      let modCnt = 0;
      let highCnt = 0;
      for (const h of act.hrSamples) {
        if (typeof h !== 'number' || !Number.isFinite(h) || h <= 35 || h >= 245) continue;
        if (h < hrLowMax) lowCnt++;
        else if (h < hrModMax) modCnt++;
        else highCnt++;
      }
      const tot = lowCnt + modCnt + highCnt;
      if (tot > 0) {
        lowShare = lowCnt / tot;
        modShare = modCnt / tot;
        highShare = highCnt / tot;
        usedSensor = true;
      }
    } else if (typeof act.avgHr === 'number' && act.avgHr > 40) {
      usedSensor = true;
      // Distribute session smoothly around average HR
      if (act.avgHr < hrLowMax) {
        lowShare = 0.92;
        modShare = 0.08;
      } else if (act.avgHr < hrModMax) {
        lowShare = 0.30;
        modShare = 0.62;
        highShare = 0.08;
      } else {
        lowShare = 0.25;
        modShare = 0.20;
        highShare = 0.55;
      }
    } else if (typeof act.intensityFactor === 'number' && act.intensityFactor > 0) {
      if (act.intensityFactor < 0.75) {
        lowShare = 0.92;
        modShare = 0.08;
      } else if (act.intensityFactor < 0.88) {
        lowShare = 0.30;
        modShare = 0.60;
        highShare = 0.10;
      } else {
        lowShare = 0.25;
        modShare = 0.20;
        highShare = 0.55;
      }
    } else {
      // Conservative base assumption when neither HR nor Power exists
      lowShare = 0.80;
      modShare = 0.15;
      highShare = 0.05;
    }

    const bucket = weekBuckets.get(weekKey) || {
      weekKey,
      weekLabel,
      weekStartIso,
      lowMin: 0,
      modMin: 0,
      highMin: 0,
      sessions: 0,
      sensorSessions: 0,
      estimatedSessions: 0
    };
    bucket.lowMin += durMin * lowShare;
    bucket.modMin += durMin * modShare;
    bucket.highMin += durMin * highShare;
    bucket.sessions += 1;
    if (usedSensor) bucket.sensorSessions += 1;
    else bucket.estimatedSessions += 1;
    weekBuckets.set(weekKey, bucket);
  }

  const sortedWeeks = Array.from(weekBuckets.values())
    .sort((a, b) => a.weekStartIso.localeCompare(b.weekStartIso))
    .slice(-maxWeeks);

  const weeks: WeeklyPolarizedBucket[] = sortedWeeks.map((b) => {
    const total = Math.max(0.1, b.lowMin + b.modMin + b.highMin);
    const lowPct = Math.round((b.lowMin / total) * 100);
    const highPct = Math.round((b.highMin / total) * 100);
    const moderatePct = Math.max(0, 100 - lowPct - highPct);
    return {
      weekKey: b.weekKey,
      weekLabel: b.weekLabel,
      weekStartIso: b.weekStartIso,
      totalMinutes: Math.round(total),
      lowMinutes: Math.round(b.lowMin),
      moderateMinutes: Math.round(b.modMin),
      highMinutes: Math.round(b.highMin),
      lowPct,
      moderatePct,
      highPct,
      sessions: b.sessions
    };
  });

  const totalLow = sortedWeeks.reduce((acc, w) => acc + w.lowMin, 0);
  const totalMod = sortedWeeks.reduce((acc, w) => acc + w.modMin, 0);
  const totalHigh = sortedWeeks.reduce((acc, w) => acc + w.highMin, 0);
  const totalMinutes = Math.round(totalLow + totalMod + totalHigh);
  const totalSessions = sortedWeeks.reduce((acc, w) => acc + w.sessions, 0);
  const sensorSessions = sortedWeeks.reduce((acc, w) => acc + w.sensorSessions, 0);
  const estimatedSessions = sortedWeeks.reduce((acc, w) => acc + w.estimatedSessions, 0);
  const estimatedSharePct = totalSessions > 0 ? Math.round((estimatedSessions / totalSessions) * 100) : 0;

  if (totalMinutes < 30 || totalSessions < 2) {
    return {
      weeks,
      totalMinutes,
      totalSessions,
      lowPct: 0,
      moderatePct: 0,
      highPct: 0,
      polarizationIndex: null,
      status: 'insufficient_data',
      statusLabel: 'Zu wenig Daten',
      coachingNote: 'Mindestens 2 Aktivitäten im gewählten Zeitraum erforderlich, um die 80/20-Verteilung zu bewerten.',
      sensorSessions,
      estimatedSessions,
      estimatedSharePct
    };
  }

  const lowPct = Math.round((totalLow / totalMinutes) * 100);
  const highPct = Math.round((totalHigh / totalMinutes) * 100);
  const moderatePct = Math.max(0, 100 - lowPct - highPct);

  // Treff et al. (2019) Polarization Index: log10((Z1 / Z2) * Z3), strictly 0 when Z2 >= Z1 or Z3 === 0
  let polarizationIndex: number | null = null;
  const lowExact = (totalLow / totalMinutes) * 100;
  const modExact = (totalMod / totalMinutes) * 100;
  const highExact = (totalHigh / totalMinutes) * 100;
  if (lowExact > 0 && highExact > 0) {
    if (modExact > lowExact) {
      polarizationIndex = 0;
    } else {
      const safeMod = Math.max(1, modExact);
      const pi = Math.log10((lowExact / safeMod) * highExact);
      if (Number.isFinite(pi)) {
        polarizationIndex = Number(pi.toFixed(2));
      }
    }
  }

  let status: PolarizationStatus = 'pyramidal';
  let statusLabel = 'Pyramidal';
  let coachingNote = '';

  if (lowPct >= 72 && moderatePct <= 14 && highPct >= 10) {
    status = 'polarized';
    statusLabel = 'Polarisiert (80/20-Zielbereich)';
    coachingNote =
      'Starke 80/20-Balance: Hoher Grundlagenanteil kombiniert mit klaren hochintensiven Reizen und wenig Grauzone.';
  } else if (moderatePct >= 26) {
    status = 'grey_zone_trap';
    statusLabel = 'Grauzonen-Lastig (Z3 hoch)';
    coachingNote = `${moderatePct}% deiner Trainingszeit liegt im moderaten Z3-Bereich. Mache lockere Einheiten bewusst entspannter (Z1–Z2), damit die intensiven Einheiten frischer bleiben.`;
  } else if (highPct < 6 && lowPct >= 78) {
    status = 'base_only';
    statusLabel = 'Grundlagen-Fokus (Base)';
    coachingNote =
      'Sehr ruhiger aerober Aufbau. Sobald die Basis steht, bringt 1 gezielte Schwellen- oder VO2max-Einheit pro Woche den nächsten Leistungssprung.';
  } else if (highPct >= 30) {
    status = 'high_intensity_heavy';
    statusLabel = 'Sehr intensitätslastig';
    coachingNote = `${highPct}% hochintensive Belastung erhöht das Ermüdungs- und Verletzungsrisiko. Baue mindestens 2–3 lockere Einheiten je harter Einheit ein.`;
  } else {
    status = 'pyramidal';
    statusLabel = 'Pyramidal (ausgewogen)';
    coachingNote =
      'Solide pyramidale Verteilung (viel Basis, etwas Tempo, gezielte Spitze) — gut geeignet für Halbmarathon-, Marathon- und Langdistanz-Vorbereitung.';
  }

  return {
    weeks,
    totalMinutes,
    totalSessions,
    lowPct,
    moderatePct,
    highPct,
    polarizationIndex,
    status,
    statusLabel,
    coachingNote,
    sensorSessions,
    estimatedSessions,
    estimatedSharePct
  };
}
