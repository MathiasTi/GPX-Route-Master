import type { GPXTrack } from '../types';
import {
  calculateDistance,
  estimateMedianSamplingIntervalSec,
  isRecordingPauseGap
} from './gpxUtils';
import { resolveTrackPointSpeedsKmh } from '../domain/telemetry/pointMetricsEngine';
import {
  formatPaceSeconds,
  minettiGapFactor
} from './runningMetricsEngine';
import {
  isFitTrackFile,
  resolveTrackCapabilities
} from './trackTelemetryCapabilities';

export interface DetectedInterval {
  repNumber: number;
  startIndex: number;
  endIndex: number;
  startKm: number;
  endKm: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  distanceM: number;
  avgPowerW: number | null;
  avgSpeedKmh: number;
  avgPaceSecKm: number | null;
  avgGapPaceSecKm: number | null;
  avgHr: number | null;
  maxHr: number | null;
  recoveryDurationSec: number | null;
  hrRecovery60s: number | null;
  deltaFromMeanPct: number;
}

export interface IntervalDetectionResult {
  sport: 'cycling' | 'running';
  signalUsed: 'power' | 'gap_speed' | 'speed';
  thresholdValue: number;
  thresholdLabel: string;
  intervals: DetectedInterval[];
  summaryLabel: string;
  fadePct: number | null; // positive means last rep was weaker/slower than first rep
  consistencyScore: number | null; // 0..100
  avgHrRecovery60s: number | null;
  totalWorkSec: number;
  reasonIfNone?: string;
}

export interface BestEffortEntry {
  id: string;
  label: string;
  sport: 'cycling' | 'running';
  kind: 'distance' | 'power';
  targetValue: number; // meters for distance, seconds for power
  timeSec: number;
  paceSecKm: number | null;
  gapPaceSecKm: number | null;
  speedKmh: number | null;
  watts: number | null;
  wkg: number | null;
  avgHr: number | null;
  startKm: number | null;
  endKm: number | null;
}

export interface ActivityBestEffortsInput {
  id: string;
  name: string;
  date: string;
  sport: 'cycling' | 'running';
  distanceKm: number;
  durationSec: number;
  avgHr?: number | null;
  peaks?: Record<number, number> | null;
  points?: Array<{
    lat?: number;
    lng?: number;
    lon?: number;
    ele?: number;
    time?: string | number | Date;
    hr?: number;
    power?: number;
    speed?: number;
  }>;
}

export interface RankedPrAttempt {
  rank: number;
  activityId: string;
  activityName: string;
  date: string;
  valueDisplay: string;
  secondaryDisplay: string;
  numericScore: number; // lower is better for time, higher is better for power
  avgHr: number | null;
}

export interface AllTimePrBenchmark {
  id: string;
  label: string;
  sport: 'cycling' | 'running';
  kind: 'distance' | 'power';
  targetValue: number;
  best: RankedPrAttempt | null;
  topAttempts: RankedPrAttempt[];
  progression: Array<{
    date: string;
    activityName: string;
    value: number; // seconds for running/distance, watts for power
    valueDisplay: string;
  }>;
}

export interface AllTimePrBoard {
  runningBenchmarks: AllTimePrBenchmark[];
  cyclingPowerBenchmarks: AllTimePrBenchmark[];
  cyclingDistanceBenchmarks: AllTimePrBenchmark[];
}

interface SeriesSample {
  idx: number;
  cumDistM: number;
  movingSec: number;
  elapsedSec: number;
  segmentBreak: boolean;
  dtSec: number;
  speedKmh: number;
  gapSpeedKmh: number;
  power: number | null;
  hr: number | null;
}

function parseTimeMs(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e11 ? raw : raw > 1e8 ? raw * 1000 : null;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function buildMovingSeries(
  track: GPXTrack,
  sport: 'cycling' | 'running'
): SeriesSample[] {
  const points = track.points || [];
  if (points.length < 4) return [];

  const resolvedSpeedsKmh = resolveTrackPointSpeedsKmh(points, {
    isFitFile: isFitTrackFile(track),
    activityType: sport,
    trackDistanceKm: track.distance,
    trackDurationSec: track.duration
  });

  const medianDt = estimateMedianSamplingIntervalSec(points);
  const times = points.map((p) => parseTimeMs(p.time));
  const hasTimestamps = times.filter((t) => t !== null).length >= Math.max(4, points.length * 0.6);

  // Smooth elevation (±3 points)
  const eles = new Float64Array(points.length);
  for (let i = 0; i < points.length; i++) {
    let sum = 0;
    let cnt = 0;
    for (let j = Math.max(0, i - 3); j <= Math.min(points.length - 1, i + 3); j++) {
      const e = Number(points[j]?.ele);
      if (Number.isFinite(e)) {
        sum += e;
        cnt++;
      }
    }
    eles[i] = cnt > 0 ? sum / cnt : 0;
  }

  const samples: SeriesSample[] = [];
  let cumDistM = 0;
  let movingSec = 0;
  let elapsedSec = 0;
  let pendingBreak = false;
  const cumPointDistM = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    const pA = points[i - 1];
    const pB = points[i];
    const d =
      Number.isFinite(pA.lat) && Number.isFinite(pA.lng) && Number.isFinite(pB.lat) && Number.isFinite(pB.lng)
        ? calculateDistance(pA, pB) * 1000
        : 0;
    cumPointDistM[i] = cumPointDistM[i - 1] + (Number.isFinite(d) && d >= 0 ? d : 0);
  }

  const fallbackTotalSec = Number(track.duration) > 0 ? Number(track.duration) : 0;
  const fallbackTotalM = Number(track.distance) > 0 ? Number(track.distance) * 1000 : 0;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    let stepDistM = i > 0 ? cumPointDistM[i] - cumPointDistM[i - 1] : 0;
    let dtSec = 0;

    if (i > 0) {
      if (hasTimestamps && times[i] !== null && times[i - 1] !== null) {
        dtSec = Math.max(0, (times[i]! - times[i - 1]!) / 1000);
        if (isRecordingPauseGap(dtSec, stepDistM / 1000, medianDt)) {
          elapsedSec += dtSec;
          pendingBreak = true;
          continue;
        }
        if (dtSec > 60) dtSec = medianDt;
      } else {
        const sp = resolvedSpeedsKmh[i] || (fallbackTotalSec > 0 && fallbackTotalM > 0 ? (fallbackTotalM / fallbackTotalSec) * 3.6 : sport === 'running' ? 11 : 25);
        dtSec = stepDistM > 0 && sp > 0.5 ? stepDistM / (sp / 3.6) : medianDt;
      }
    }

    if (stepDistM > 350 && dtSec < 3) {
      pendingBreak = true;
      continue;
    }

    cumDistM += stepDistM;
    movingSec += dtSec;
    elapsedSec += dtSec;

    const rawSpeed =
      resolvedSpeedsKmh[i] !== undefined && Number.isFinite(resolvedSpeedsKmh[i]!)
        ? resolvedSpeedsKmh[i]!
        : dtSec > 0
        ? (stepDistM / dtSec) * 3.6
        : 0;
    const speedKmh = Math.max(0, Math.min(sport === 'running' ? 32 : 95, rawSpeed));

    let gapSpeedKmh = speedKmh;
    if (sport === 'running' && i > 0 && stepDistM >= 1.5) {
      // Compute slope across a >=15m spatial span so 1Hz steps aren't shrunk by Math.max(stepDistM, 5)
      let lo = i - 1;
      let hi = i;
      while (lo > 0 && cumPointDistM[hi] - cumPointDistM[lo] < 15) lo--;
      while (hi < points.length - 1 && cumPointDistM[hi] - cumPointDistM[lo] < 15) hi++;
      const spanM = cumPointDistM[hi] - cumPointDistM[lo];
      const grade = spanM >= 8 ? Math.max(-0.35, Math.min(0.35, (eles[hi] - eles[lo]) / spanM)) : 0;
      gapSpeedKmh = Math.min(34, speedKmh * minettiGapFactor(grade));
    }

    const powerRaw = Number(pt.power);
    const hrRaw = Number(pt.hr);

    samples.push({
      idx: i,
      cumDistM,
      movingSec,
      elapsedSec,
      segmentBreak: pendingBreak,
      dtSec,
      speedKmh,
      gapSpeedKmh,
      power: Number.isFinite(powerRaw) && powerRaw >= 0 && powerRaw <= 2500 ? powerRaw : null,
      hr: Number.isFinite(hrRaw) && hrRaw >= 35 && hrRaw <= 235 ? hrRaw : null
    });
    pendingBreak = false;
  }

  return samples;
}

function smoothSignal(values: number[], radius: number, segmentBreaks?: boolean[]): number[] {
  const n = values.length;
  if (n === 0) return [];
  const out = new Array<number>(n);
  if (!segmentBreaks || segmentBreaks.length !== n) {
    let sum = 0;
    let left = 0;
    let right = -1;
    for (let i = 0; i < n; i++) {
      const targetRight = Math.min(n - 1, i + radius);
      const targetLeft = Math.max(0, i - radius);
      while (right < targetRight) {
        right++;
        sum += values[right];
      }
      while (left < targetLeft) {
        sum -= values[left];
        left++;
      }
      out[i] = sum / Math.max(1, right - left + 1);
    }
    return out;
  }

  // Smooth strictly within continuous segments separated by recording pauses
  let segStart = 0;
  for (let i = 0; i <= n; i++) {
    if (i === n || (i > segStart && segmentBreaks[i])) {
      const segLen = i - segStart;
      for (let k = segStart; k < i; k++) {
        const lo = Math.max(segStart, k - radius);
        const hi = Math.min(i - 1, k + radius);
        let sum = 0;
        for (let m = lo; m <= hi; m++) sum += values[m];
        out[k] = sum / Math.max(1, Math.min(segLen, hi - lo + 1));
      }
      segStart = i;
    }
  }
  return out;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(sorted.length * p)));
  return sorted[idx];
}

export function formatDurationCompact(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Automatically detects structured Work/Recovery intervals for Cycling (Power / Speed)
 * and Running (GAP Speed / Speed).
 */
export function detectTrackIntervals(
  track: GPXTrack,
  options: {
    sportOverride?: 'cycling' | 'running';
    ftp?: number;
  } = {}
): IntervalDetectionResult {
  const capabilities = resolveTrackCapabilities(track);
  const sport: 'cycling' | 'running' =
    options.sportOverride || (capabilities.isRunning ? 'running' : 'cycling');
  const ftp = Math.max(80, options.ftp || 240);

  const samples = buildMovingSeries(track, sport);
  if (samples.length < 20) {
    return {
      sport,
      signalUsed: sport === 'cycling' ? 'power' : 'gap_speed',
      thresholdValue: 0,
      thresholdLabel: '–',
      intervals: [],
      summaryLabel: 'Keine strukturierten Intervalle erkannt',
      fadePct: null,
      consistencyScore: null,
      avgHrRecovery60s: null,
      totalWorkSec: 0,
      reasonIfNone: 'Zu wenige GPS-/Zeitpunkte für eine Intervall-Erkennung.'
    };
  }

  const totalMovingSec = samples[samples.length - 1].movingSec;
  if (totalMovingSec < 180) {
    return {
      sport,
      signalUsed: sport === 'cycling' ? 'power' : 'gap_speed',
      thresholdValue: 0,
      thresholdLabel: '–',
      intervals: [],
      summaryLabel: 'Keine strukturierten Intervalle erkannt',
      fadePct: null,
      consistencyScore: null,
      avgHrRecovery60s: null,
      totalWorkSec: 0,
      reasonIfNone: 'Aktivität kürzer als 3 Minuten.'
    };
  }

  const validPowers = samples.filter((s) => s.power !== null && s.power > 20).map((s) => s.power!);
  const usePower = sport === 'cycling' && validPowers.length >= Math.max(15, samples.length * 0.45);
  const signalUsed: 'power' | 'gap_speed' | 'speed' = usePower
    ? 'power'
    : sport === 'running'
    ? 'gap_speed'
    : 'speed';

  const rawValues = samples.map((s) =>
    signalUsed === 'power'
      ? s.power ?? 0
      : signalUsed === 'gap_speed'
      ? s.gapSpeedKmh
      : s.speedKmh
  );

  // Smooth over ~8-12 seconds without blurring across paused stops
  const avgDt = Math.max(0.5, totalMovingSec / Math.max(1, samples.length - 1));
  const smoothRadius = Math.max(1, Math.min(8, Math.round(5 / avgDt)));
  const smoothed = smoothSignal(rawValues, smoothRadius, samples.map((s) => s.segmentBreak));

  const activeVals = smoothed.filter((v) => v > (signalUsed === 'power' ? 30 : 3)).sort((a, b) => a - b);
  if (activeVals.length < 15) {
    return {
      sport,
      signalUsed,
      thresholdValue: 0,
      thresholdLabel: '–',
      intervals: [],
      summaryLabel: 'Keine strukturierten Intervalle erkannt',
      fadePct: null,
      consistencyScore: null,
      avgHrRecovery60s: null,
      totalWorkSec: 0,
      reasonIfNone: 'Keine ausreichenden Geschwindigkeits- oder Leistungsdaten vorhanden.'
    };
  }

  const p20 = percentile(activeVals, 0.2);
  const p50 = percentile(activeVals, 0.5);
  const p90 = percentile(activeVals, 0.9);
  const spreadRatio = p50 > 0 ? (p90 - p20) / p50 : 0;

  // Threshold adapts to FTP for cycling power, or bimodal work/recovery midpoint for running/speed.
  // Using p20 & p90 avoids threshold inflation when work duration exceeds 50% of total moving time.
  let thresholdValue = 0;
  let thresholdLabel = '';
  if (signalUsed === 'power') {
    const bimodalMid = (p20 + p90) * 0.52;
    const ftpAnchor = ftp * 0.88;
    thresholdValue = Math.round(Math.max(ftp * 0.75, Math.min(ftp * 1.08, Math.max(bimodalMid, ftpAnchor * 0.9))));
    if (p90 > thresholdValue * 1.04 && p20 < thresholdValue * 0.88) {
      thresholdValue = Math.round(bimodalMid);
    }
    thresholdLabel = `≥ ${thresholdValue} W`;
  } else {
    thresholdValue = (p20 + p90) * 0.54;
    thresholdLabel =
      sport === 'running'
        ? `≥ ${formatPaceSeconds(3600 / Math.max(1, thresholdValue))} /km GAP`
        : `≥ ${thresholdValue.toFixed(1)} km/h`;
  }

  // Hysteresis enter/exit thresholds to prevent flickering
  const enterThresh = thresholdValue;
  const exitThresh = thresholdValue * 0.92;

  const isWork = new Array<boolean>(samples.length).fill(false);
  let active = false;
  for (let i = 0; i < samples.length; i++) {
    if (!active && smoothed[i] >= enterThresh) {
      active = true;
    } else if (active && smoothed[i] < exitThresh) {
      active = false;
    }
    isWork[i] = active;
  }

  // Extract raw work blocks (splitting cleanly at recording pause breaks)
  interface RawBlock {
    start: number;
    end: number;
  }
  const rawBlocks: RawBlock[] = [];
  let blockStart = -1;
  for (let i = 0; i < isWork.length; i++) {
    if (blockStart !== -1 && samples[i].segmentBreak) {
      rawBlocks.push({ start: blockStart, end: i - 1 });
      blockStart = -1;
    }
    if (isWork[i] && blockStart === -1) {
      blockStart = i;
    } else if (!isWork[i] && blockStart !== -1) {
      rawBlocks.push({ start: blockStart, end: i - 1 });
      blockStart = -1;
    }
  }
  if (blockStart !== -1) {
    rawBlocks.push({ start: blockStart, end: isWork.length - 1 });
  }

  // Merge blocks separated by very brief continuous dips (<= 12s with no pause break)
  const mergedBlocks: RawBlock[] = [];
  for (const blk of rawBlocks) {
    if (mergedBlocks.length === 0) {
      mergedBlocks.push({ ...blk });
      continue;
    }
    const prev = mergedBlocks[mergedBlocks.length - 1];
    let hasBreak = false;
    for (let k = prev.end + 1; k <= blk.start; k++) {
      if (samples[k].segmentBreak) {
        hasBreak = true;
        break;
      }
    }
    const gapSec = samples[blk.start].elapsedSec - samples[prev.end].elapsedSec;
    if (!hasBreak && gapSec <= 12) {
      prev.end = blk.end;
    } else {
      mergedBlocks.push({ ...blk });
    }
  }

  // Filter to genuine work reps (>= 30s and <= 75% of entire session)
  const validBlocks = mergedBlocks.filter((blk) => {
    const dur = samples[blk.end].movingSec - samples[blk.start].movingSec;
    const dist = samples[blk.end].cumDistM - samples[blk.start].cumDistM;
    return dur >= 30 && dur <= totalMovingSec * 0.72 && dist >= (sport === 'running' ? 120 : 200);
  });

  // Require at least 2 distinct structured reps (or clear bimodal effort spread)
  if (validBlocks.length < 2 || (spreadRatio < 0.14 && validBlocks.length < 3)) {
    return {
      sport,
      signalUsed,
      thresholdValue,
      thresholdLabel,
      intervals: [],
      summaryLabel: 'Gleichmäßige Dauerbelastung (keine Intervall-Blöcke)',
      fadePct: null,
      consistencyScore: null,
      avgHrRecovery60s: null,
      totalWorkSec: 0,
      reasonIfNone:
        'Keine wiederholten Belastungs-/Erholungs-Blöcke (≥ 2×30 s mit deutlicher Pause) erkannt — typisch für Grundlagen- oder Dauerläufe/-fahrten.'
    };
  }

  // Build detailed rep telemetry
  const preliminaryReps = validBlocks.map((blk, idx) => {
    const startSample = samples[blk.start];
    const endSample = samples[blk.end];
    const durationSec = Math.max(1, Math.round(endSample.movingSec - startSample.movingSec));
    const distanceM = Math.max(0, Math.round(endSample.cumDistM - startSample.cumDistM));

    let powerSum = 0;
    let powerCnt = 0;
    let hrSum = 0;
    let hrCnt = 0;
    let maxHr = 0;
    let gapWeightedSum = 0;
    let gapWeight = 0;

    for (let i = blk.start; i <= blk.end; i++) {
      const s = samples[i];
      const w = Math.max(0.5, s.dtSec);
      if (s.power !== null) {
        powerSum += s.power * w;
        powerCnt += w;
      }
      if (s.hr !== null) {
        hrSum += s.hr * w;
        hrCnt += w;
        if (s.hr > maxHr) maxHr = s.hr;
      }
      if (s.gapSpeedKmh > 0.5) {
        gapWeightedSum += s.gapSpeedKmh * w;
        gapWeight += w;
      }
    }

    const avgSpeedKmh = durationSec > 0 ? (distanceM / durationSec) * 3.6 : 0;
    const avgPaceSecKm = sport === 'running' && avgSpeedKmh > 2 ? 3600 / avgSpeedKmh : null;
    const avgGapSpeed = gapWeight > 0 ? gapWeightedSum / gapWeight : avgSpeedKmh;
    const avgGapPaceSecKm = sport === 'running' && avgGapSpeed > 2 ? 3600 / avgGapSpeed : null;
    const avgPowerW = powerCnt > 0 ? Math.round(powerSum / powerCnt) : null;
    const avgHr = hrCnt > 0 ? Math.round(hrSum / hrCnt) : null;

    // Recovery duration until next rep + 60-second HR recovery drop (using real elapsed time across paused rests)
    const nextBlk = validBlocks[idx + 1];
    const recoveryDurationSec = nextBlk
      ? Math.max(0, Math.round(samples[nextBlk.start].elapsedSec - endSample.elapsedSec))
      : null;

    let hrRecovery60s: number | null = null;
    if (maxHr > 0) {
      const endHr = endSample.hr ?? maxHr;
      const targetRecElapsed = endSample.elapsedSec + 60;
      const recLimitElapsed = nextBlk ? samples[nextBlk.start].elapsedSec : endSample.elapsedSec + 90;
      if (recLimitElapsed >= endSample.elapsedSec + 40) {
        let closestHr: number | null = null;
        let minDiff = Infinity;
        for (let i = blk.end + 1; i < samples.length; i++) {
          if (samples[i].elapsedSec > Math.min(recLimitElapsed, endSample.elapsedSec + 75)) break;
          if (samples[i].hr !== null) {
            const diff = Math.abs(samples[i].elapsedSec - targetRecElapsed);
            if (diff < minDiff) {
              minDiff = diff;
              closestHr = samples[i].hr!;
            }
          }
        }
        if (closestHr !== null && endHr > closestHr) {
          hrRecovery60s = Math.round(endHr - closestHr);
        }
      }
    }

    const scoreVal =
      signalUsed === 'power'
        ? avgPowerW ?? 0
        : signalUsed === 'gap_speed'
        ? avgGapSpeed
        : avgSpeedKmh;

    return {
      repNumber: idx + 1,
      startIndex: startSample.idx,
      endIndex: endSample.idx,
      startKm: Number((startSample.cumDistM / 1000).toFixed(2)),
      endKm: Number((endSample.cumDistM / 1000).toFixed(2)),
      startSec: Math.round(startSample.movingSec),
      endSec: Math.round(endSample.movingSec),
      durationSec,
      distanceM,
      avgPowerW,
      avgSpeedKmh: Number(avgSpeedKmh.toFixed(1)),
      avgPaceSecKm: avgPaceSecKm !== null ? Math.round(avgPaceSecKm) : null,
      avgGapPaceSecKm: avgGapPaceSecKm !== null ? Math.round(avgGapPaceSecKm) : null,
      avgHr,
      maxHr: maxHr > 0 ? Math.round(maxHr) : null,
      recoveryDurationSec,
      hrRecovery60s,
      scoreVal
    };
  });

  const meanScore =
    preliminaryReps.reduce((acc, r) => acc + r.scoreVal, 0) / Math.max(1, preliminaryReps.length);

  const intervals: DetectedInterval[] = preliminaryReps.map((rep) => {
    const deltaFromMeanPct =
      meanScore > 0 ? Number((((rep.scoreVal - meanScore) / meanScore) * 100).toFixed(1)) : 0;
    return {
      repNumber: rep.repNumber,
      startIndex: rep.startIndex,
      endIndex: rep.endIndex,
      startKm: rep.startKm,
      endKm: rep.endKm,
      startSec: rep.startSec,
      endSec: rep.endSec,
      durationSec: rep.durationSec,
      distanceM: rep.distanceM,
      avgPowerW: rep.avgPowerW,
      avgSpeedKmh: rep.avgSpeedKmh,
      avgPaceSecKm: rep.avgPaceSecKm,
      avgGapPaceSecKm: rep.avgGapPaceSecKm,
      avgHr: rep.avgHr,
      maxHr: rep.maxHr,
      recoveryDurationSec: rep.recoveryDurationSec,
      hrRecovery60s: rep.hrRecovery60s,
      deltaFromMeanPct
    };
  });

  // Fade % (first rep vs last rep; positive = performance drop)
  const firstScore = preliminaryReps[0].scoreVal;
  const lastScore = preliminaryReps[preliminaryReps.length - 1].scoreVal;
  const fadePct =
    firstScore > 0 ? Number((((firstScore - lastScore) / firstScore) * 100).toFixed(1)) : null;

  // Consistency score from coefficient of variation across reps
  const variance =
    preliminaryReps.reduce((acc, r) => acc + Math.pow(r.scoreVal - meanScore, 2), 0) /
    Math.max(1, preliminaryReps.length);
  const cvPct = meanScore > 0 ? (Math.sqrt(variance) / meanScore) * 100 : 0;
  const consistencyScore = Math.max(0, Math.min(100, Math.round(100 - cvPct * 4.5)));

  const hrrValues = intervals
    .map((r) => r.hrRecovery60s)
    .filter((v): v is number => v !== null && v > 0);
  const avgHrRecovery60s =
    hrrValues.length > 0
      ? Math.round(hrrValues.reduce((a, b) => a + b, 0) / hrrValues.length)
      : null;

  const totalWorkSec = intervals.reduce((acc, r) => acc + r.durationSec, 0);
  const avgDurSec = Math.round(totalWorkSec / intervals.length);
  const avgDistM = Math.round(
    intervals.reduce((acc, r) => acc + r.distanceM, 0) / intervals.length
  );
  const recList = intervals
    .map((r) => r.recoveryDurationSec)
    .filter((v): v is number => v !== null && v > 0);
  const avgRecSec =
    recList.length > 0 ? Math.round(recList.reduce((a, b) => a + b, 0) / recList.length) : null;

  let summaryLabel = '';
  if (sport === 'running') {
    const avgGapPace = formatPaceSeconds(
      Math.round(
        intervals.reduce((a, r) => a + (r.avgGapPaceSecKm || r.avgPaceSecKm || 300), 0) /
          intervals.length
      )
    );
    const distPart = avgDistM >= 800 ? `${(avgDistM / 1000).toFixed(2)} km` : `${avgDistM} m`;
    summaryLabel = `${intervals.length}× ${distPart} (${formatDurationCompact(avgDurSec)}) @ ${avgGapPace}/km${
      avgRecSec ? ` · Pause ${formatDurationCompact(avgRecSec)}` : ''
    }`;
  } else if (signalUsed === 'power') {
    const avgW = Math.round(
      intervals.reduce((a, r) => a + (r.avgPowerW || 0), 0) / intervals.length
    );
    summaryLabel = `${intervals.length}× ${formatDurationCompact(avgDurSec)} @ ${avgW} W${
      avgRecSec ? ` · Pause ${formatDurationCompact(avgRecSec)}` : ''
    }`;
  } else {
    const avgSpd = (
      intervals.reduce((a, r) => a + r.avgSpeedKmh, 0) / intervals.length
    ).toFixed(1);
    summaryLabel = `${intervals.length}× ${formatDurationCompact(avgDurSec)} @ ${avgSpd} km/h${
      avgRecSec ? ` · Pause ${formatDurationCompact(avgRecSec)}` : ''
    }`;
  }

  return {
    sport,
    signalUsed,
    thresholdValue,
    thresholdLabel,
    intervals,
    summaryLabel,
    fadePct,
    consistencyScore,
    avgHrRecovery60s,
    totalWorkSec
  };
}

const RUNNING_DISTANCE_TARGETS = [
  { id: 'run_400m', label: '400 m', meters: 400 },
  { id: 'run_1k', label: '1 km', meters: 1000 },
  { id: 'run_5k', label: '5 km', meters: 5000 },
  { id: 'run_10k', label: '10 km', meters: 10000 },
  { id: 'run_hm', label: 'Halbmarathon', meters: 21097 }
] as const;

const CYCLING_DISTANCE_TARGETS = [
  { id: 'bike_5k', label: '5 km', meters: 5000 },
  { id: 'bike_10k', label: '10 km', meters: 10000 },
  { id: 'bike_20k', label: '20 km', meters: 20000 },
  { id: 'bike_40k', label: '40 km', meters: 40000 }
] as const;

const CYCLING_POWER_TARGETS = [
  { id: 'pwr_60s', label: '1 Min Watt', seconds: 60 },
  { id: 'pwr_300s', label: '5 Min Watt', seconds: 300 },
  { id: 'pwr_1200s', label: '20 Min Watt', seconds: 1200 },
  { id: 'pwr_3600s', label: '60 Min Watt', seconds: 3600 }
] as const;

function findFastestDistanceSegment(
  samples: SeriesSample[],
  targetMeters: number,
  sport: 'cycling' | 'running'
): {
  timeSec: number;
  paceSecKm: number | null;
  gapPaceSecKm: number | null;
  speedKmh: number;
  avgHr: number | null;
  startKm: number;
  endKm: number;
} | null {
  const n = samples.length;
  if (n < 2 || samples[n - 1].cumDistM < targetMeters * 0.995) return null;

  let bestTimeSec = Infinity;
  let bestStart = 0;
  let bestEnd = 0;
  let right = 1;

  for (let left = 0; left < n - 1; left++) {
    const startDist = samples[left].cumDistM;
    const goalDist = startDist + targetMeters;
    if (right <= left) right = left + 1;
    while (right < n && !samples[right].segmentBreak && samples[right].cumDistM < goalDist) {
      right++;
    }
    if (right < n && samples[right].segmentBreak && samples[right].cumDistM < goalDist) {
      // Do not stitch PRs across a recording pause gap
      continue;
    }
    if (right >= n) break;
    let spanHasBreak = false;
    for (let k = left + 1; k <= right; k++) {
      if (samples[k].segmentBreak) {
        spanHasBreak = true;
        break;
      }
    }
    if (spanHasBreak) continue;

    // Interpolate exact crossing time between right-1 and right
    const prev = samples[right - 1];
    const curr = samples[right];
    const segDist = curr.cumDistM - prev.cumDistM;
    const frac = segDist > 0 ? Math.max(0, Math.min(1, (goalDist - prev.cumDistM) / segDist)) : 0;
    const crossTimeSec = prev.movingSec + frac * (curr.movingSec - prev.movingSec);
    const dt = crossTimeSec - samples[left].movingSec;

    // Sanity speed bounds to reject GPS glitches
    const speedKmh = dt > 0 ? (targetMeters / dt) * 3.6 : 999;
    const maxPlausibleSpeed = sport === 'running' ? 28.5 : 80;
    if (dt >= 15 && speedKmh <= maxPlausibleSpeed && dt < bestTimeSec) {
      bestTimeSec = dt;
      bestStart = left;
      bestEnd = right;
    }
  }

  if (!Number.isFinite(bestTimeSec)) return null;

  let hrSum = 0;
  let hrCnt = 0;
  let gapSpeedSum = 0;
  let gapWeight = 0;
  for (let i = bestStart; i <= bestEnd; i++) {
    const s = samples[i];
    const w = Math.max(0.5, s.dtSec);
    if (s.hr !== null) {
      hrSum += s.hr * w;
      hrCnt += w;
    }
    if (s.gapSpeedKmh > 0.5) {
      gapSpeedSum += s.gapSpeedKmh * w;
      gapWeight += w;
    }
  }

  const speedKmh = Number(((targetMeters / bestTimeSec) * 3.6).toFixed(1));
  const paceSecKm = sport === 'running' ? Math.round((bestTimeSec / targetMeters) * 1000) : null;
  const avgGapSpeed = gapWeight > 0 ? gapSpeedSum / gapWeight : speedKmh;
  const gapPaceSecKm =
    sport === 'running' && avgGapSpeed > 1 ? Math.round(3600 / avgGapSpeed) : null;

  return {
    timeSec: Math.round(bestTimeSec),
    paceSecKm,
    gapPaceSecKm,
    speedKmh,
    avgHr: hrCnt > 0 ? Math.round(hrSum / hrCnt) : null,
    startKm: Number((samples[bestStart].cumDistM / 1000).toFixed(2)),
    endKm: Number(((samples[bestStart].cumDistM + targetMeters) / 1000).toFixed(2))
  };
}

function findPeakPowerWindow(
  samples: SeriesSample[],
  targetSec: number
): { watts: number; avgHr: number | null; startKm: number; endKm: number } | null {
  const n = samples.length;
  if (n < 5 || samples[n - 1].movingSec < targetSec * 0.95) return null;

  const hasPowerCount = samples.reduce((acc, s) => acc + (s.power !== null ? 1 : 0), 0);
  if (hasPowerCount < Math.max(5, n * 0.4)) return null;

  let bestWatts = 0;
  let bestStart = 0;
  let bestEnd = 0;
  let right = 1;
  let weightedPower = 0;
  let weightedTime = 0;

  for (let left = 0; left < n - 1; left++) {
    if (right <= left) {
      right = left + 1;
      weightedPower = 0;
      weightedTime = 0;
    }
    const startSec = samples[left].movingSec;
    while (right < n && !samples[right].segmentBreak && samples[right].movingSec - startSec < targetSec) {
      const dt = Math.max(0.5, samples[right].dtSec);
      weightedPower += (samples[right].power ?? 0) * dt;
      weightedTime += dt;
      right++;
    }
    if (right < n && samples[right].segmentBreak && samples[right].movingSec - startSec < targetSec) {
      weightedPower = 0;
      weightedTime = 0;
      continue;
    }
    if (right >= n && samples[n - 1].movingSec - startSec < targetSec * 0.95) break;
    if (weightedTime >= targetSec * 0.92) {
      const avgW = weightedPower / weightedTime;
      if (avgW > bestWatts && avgW <= 2000) {
        bestWatts = avgW;
        bestStart = left;
        bestEnd = Math.max(left, Math.min(n - 1, right - 1));
      }
    }
    if (left + 1 < n) {
      const nextDt = Math.max(0.5, samples[left + 1].dtSec);
      weightedPower = Math.max(0, weightedPower - (samples[left + 1].power ?? 0) * nextDt);
      weightedTime = Math.max(0, weightedTime - nextDt);
    }
  }

  if (bestWatts <= 20) return null;

  let hrSum = 0;
  let hrWeight = 0;
  for (let i = bestStart; i <= bestEnd; i++) {
    if (samples[i].hr !== null) {
      const w = Math.max(0.5, samples[i].dtSec);
      hrSum += samples[i].hr! * w;
      hrWeight += w;
    }
  }

  return {
    watts: Math.round(bestWatts),
    avgHr: hrWeight > 0 ? Math.round(hrSum / hrWeight) : null,
    startKm: Number((samples[bestStart].cumDistM / 1000).toFixed(2)),
    endKm: Number((samples[bestEnd].cumDistM / 1000).toFixed(2))
  };
}

/**
 * Computes sliding-window Best Efforts for a single track (Running distances, Cycling distances & peak power).
 */
export function computeTrackBestEfforts(
  track: GPXTrack,
  options: {
    sportOverride?: 'cycling' | 'running';
    weightKg?: number;
  } = {}
): BestEffortEntry[] {
  const capabilities = resolveTrackCapabilities(track);
  const sport: 'cycling' | 'running' =
    options.sportOverride || (capabilities.isRunning ? 'running' : 'cycling');
  const weightKg = Math.max(35, options.weightKg || 75);
  const samples = buildMovingSeries(track, sport);
  const results: BestEffortEntry[] = [];

  if (sport === 'running') {
    for (const target of RUNNING_DISTANCE_TARGETS) {
      const seg = findFastestDistanceSegment(samples, target.meters, 'running');
      if (seg) {
        results.push({
          id: target.id,
          label: target.label,
          sport: 'running',
          kind: 'distance',
          targetValue: target.meters,
          timeSec: seg.timeSec,
          paceSecKm: seg.paceSecKm,
          gapPaceSecKm: seg.gapPaceSecKm,
          speedKmh: seg.speedKmh,
          watts: null,
          wkg: null,
          avgHr: seg.avgHr,
          startKm: seg.startKm,
          endKm: seg.endKm
        });
      }
    }
  } else {
    for (const target of CYCLING_POWER_TARGETS) {
      const pwr = findPeakPowerWindow(samples, target.seconds);
      if (pwr) {
        results.push({
          id: target.id,
          label: target.label,
          sport: 'cycling',
          kind: 'power',
          targetValue: target.seconds,
          timeSec: target.seconds,
          paceSecKm: null,
          gapPaceSecKm: null,
          speedKmh: null,
          watts: pwr.watts,
          wkg: Number((pwr.watts / weightKg).toFixed(2)),
          avgHr: pwr.avgHr,
          startKm: pwr.startKm,
          endKm: pwr.endKm
        });
      }
    }
    for (const target of CYCLING_DISTANCE_TARGETS) {
      const seg = findFastestDistanceSegment(samples, target.meters, 'cycling');
      if (seg) {
        results.push({
          id: target.id,
          label: `Schnellste ${target.label}`,
          sport: 'cycling',
          kind: 'distance',
          targetValue: target.meters,
          timeSec: seg.timeSec,
          paceSecKm: null,
          gapPaceSecKm: null,
          speedKmh: seg.speedKmh,
          watts: null,
          wkg: null,
          avgHr: seg.avgHr,
          startKm: seg.startKm,
          endKm: seg.endKm
        });
      }
    }
  }

  return results;
}

/**
 * Aggregates All-Time Personal Records and chronological PR Progression across all activities
 * for both Running and Cycling.
 */
export function computeAllTimePersonalRecords(
  activities: ActivityBestEffortsInput[],
  weightKg = 75
): AllTimePrBoard {
  const safeWeight = Math.max(35, weightKg || 75);

  type RawAttempt = {
    activityId: string;
    activityName: string;
    date: string;
    numericScore: number;
    valueDisplay: string;
    secondaryDisplay: string;
    avgHr: number | null;
  };

  const buckets = new Map<string, RawAttempt[]>();
  const addAttempt = (id: string, attempt: RawAttempt) => {
    const arr = buckets.get(id) || [];
    arr.push(attempt);
    buckets.set(id, arr);
  };

  for (const act of activities) {
    if (!act.date) continue;
    const distM = (Number(act.distanceKm) || 0) * 1000;
    const durSec = Number(act.durationSec) || 0;
    const avgHr = typeof act.avgHr === 'number' && act.avgHr > 30 ? Math.round(act.avgHr) : null;

    // 1. Cycling peak powers from precomputed peaks (fast O(1))
    if (act.sport === 'cycling' && act.peaks) {
      for (const target of CYCLING_POWER_TARGETS) {
        const w = act.peaks[target.seconds];
        if (typeof w === 'number' && Number.isFinite(w) && w > 30 && w <= 2200) {
          addAttempt(target.id, {
            activityId: act.id,
            activityName: act.name,
            date: act.date,
            numericScore: Math.round(w),
            valueDisplay: `${Math.round(w)} W`,
            secondaryDisplay: `${(w / safeWeight).toFixed(2)} W/kg`,
            avgHr
          });
        }
      }
    }

    // 2. If GPS points are available inline, run exact sliding-window best efforts
    if (Array.isArray(act.points) && act.points.length >= 10) {
      const pseudoTrack: GPXTrack = {
        id: act.id,
        name: act.name,
        color: '#2563eb',
        distance: act.distanceKm,
        duration: act.durationSec,
        ascent: 0,
        descent: 0,
        maxSlope: 0,
        visible: true,
        activityType: act.sport,
        points: act.points.map((p) => {
          const ms = parseTimeMs(p.time);
          return {
            lat: Number(p.lat ?? 0),
            lng: Number(p.lng ?? p.lon ?? 0),
            ele: Number(p.ele ?? 0),
            time: ms !== null ? new Date(ms) : undefined,
            hr: typeof p.hr === 'number' ? p.hr : undefined,
            power: typeof p.power === 'number' ? p.power : undefined,
            speed: typeof p.speed === 'number' ? p.speed : undefined
          };
        })
      };

      const efforts = computeTrackBestEfforts(pseudoTrack, {
        sportOverride: act.sport,
        weightKg: safeWeight
      });

      for (const eff of efforts) {
        if (eff.kind === 'power' && eff.watts && !act.peaks?.[eff.targetValue]) {
          addAttempt(eff.id, {
            activityId: act.id,
            activityName: act.name,
            date: act.date,
            numericScore: eff.watts,
            valueDisplay: `${eff.watts} W`,
            secondaryDisplay: `${(eff.watts / safeWeight).toFixed(2)} W/kg`,
            avgHr: eff.avgHr ?? avgHr
          });
        } else if (eff.kind === 'distance') {
          addAttempt(eff.id, {
            activityId: act.id,
            activityName: act.name,
            date: act.date,
            numericScore: eff.timeSec,
            valueDisplay: formatDurationCompact(eff.timeSec),
            secondaryDisplay:
              eff.sport === 'running'
                ? `${formatPaceSeconds(eff.paceSecKm)} /km`
                : `${eff.speedKmh?.toFixed(1) ?? '–'} km/h`,
            avgHr: eff.avgHr ?? avgHr
          });
        }
      }
    } else if (distM >= 400 && durSec >= 60) {
      // 3. Fallback summary-level estimation when full GPS points are not loaded inline
      const speedKmh = (distM / durSec) * 3.6;
      const targets = act.sport === 'running' ? RUNNING_DISTANCE_TARGETS : CYCLING_DISTANCE_TARGETS;
      const maxSpeed = act.sport === 'running' ? 24 : 65;

      if (speedKmh >= 3 && speedKmh <= maxSpeed) {
        for (const target of targets) {
          // Only match full-activity summary when activity distance is within 98%..135% of benchmark
          if (distM >= target.meters * 0.98 && distM <= target.meters * 1.35) {
            const estTimeSec = Math.round((durSec / distM) * target.meters);
            const paceSec = Math.round((estTimeSec / target.meters) * 1000);
            addAttempt(target.id, {
              activityId: act.id,
              activityName: act.name,
              date: act.date,
              numericScore: estTimeSec,
              valueDisplay: formatDurationCompact(estTimeSec),
              secondaryDisplay:
                act.sport === 'running'
                  ? `${formatPaceSeconds(paceSec)} /km`
                  : `${speedKmh.toFixed(1)} km/h`,
              avgHr
            });
          }
        }
      }
    }
  }

  const buildBenchmark = (
    id: string,
    label: string,
    sport: 'cycling' | 'running',
    kind: 'distance' | 'power',
    targetValue: number
  ): AllTimePrBenchmark => {
    const raw = buckets.get(id) || [];
    const higherIsBetter = kind === 'power';

    // Deduplicate per activityId keeping best score
    const byActivity = new Map<string, RawAttempt>();
    for (const item of raw) {
      const existing = byActivity.get(item.activityId);
      if (
        !existing ||
        (higherIsBetter ? item.numericScore > existing.numericScore : item.numericScore < existing.numericScore)
      ) {
        byActivity.set(item.activityId, item);
      }
    }

    const deduped = Array.from(byActivity.values());
    const sortedBest = [...deduped].sort((a, b) =>
      higherIsBetter ? b.numericScore - a.numericScore : a.numericScore - b.numericScore
    );

    const topAttempts: RankedPrAttempt[] = sortedBest.slice(0, 3).map((item, i) => ({
      rank: i + 1,
      activityId: item.activityId,
      activityName: item.activityName,
      date: item.date,
      valueDisplay: item.valueDisplay,
      secondaryDisplay: item.secondaryDisplay,
      numericScore: item.numericScore,
      avgHr: item.avgHr
    }));

    // Build chronological PR progression (each time a new record was broken)
    const chronological = [...deduped].sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
    );
    const progression: AllTimePrBenchmark['progression'] = [];
    let runningBest: number | null = null;
    for (const item of chronological) {
      const isNewPr =
        runningBest === null ||
        (higherIsBetter ? item.numericScore > runningBest : item.numericScore < runningBest);
      if (isNewPr) {
        runningBest = item.numericScore;
        progression.push({
          date: item.date.slice(0, 10),
          activityName: item.activityName,
          value: item.numericScore,
          valueDisplay: item.valueDisplay
        });
      }
    }

    return {
      id,
      label,
      sport,
      kind,
      targetValue,
      best: topAttempts[0] || null,
      topAttempts,
      progression
    };
  };

  return {
    runningBenchmarks: RUNNING_DISTANCE_TARGETS.map((t) =>
      buildBenchmark(t.id, t.label, 'running', 'distance', t.meters)
    ),
    cyclingPowerBenchmarks: CYCLING_POWER_TARGETS.map((t) =>
      buildBenchmark(t.id, t.label, 'cycling', 'power', t.seconds)
    ),
    cyclingDistanceBenchmarks: CYCLING_DISTANCE_TARGETS.map((t) =>
      buildBenchmark(t.id, `Schnellste ${t.label}`, 'cycling', 'distance', t.meters)
    )
  };
}
