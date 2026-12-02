import type { GPXPoint, GPXTrack } from '../types';
import {
  calculateDistance,
  estimateMedianSamplingIntervalSec,
  isRecordingPauseGap
} from './gpxUtils';
import type { IntensiveClimb } from './intensiveAnalysis';
import { formatPaceSeconds, minettiGapFactor } from './runningMetricsEngine';

export interface ClimbCheckpoint {
  lat: number;
  lng: number;
  ele?: number;
  progressPct: number; // 0..100
}

export interface ClimbFingerprint {
  climbIndex: number;
  categoryLabel: string;
  startPoint: { lat: number; lng: number };
  peakPoint: { lat: number; lng: number };
  bounds: {
    minLat: number;
    maxLat: number;
    minLng: number;
    maxLng: number;
  };
  distanceKm: number;
  ascentMeters: number;
  avgGradePercent: number;
  checkpoints: ClimbCheckpoint[];
}

export interface ClimbSlopeBand {
  id: 'easy' | 'moderate' | 'steep' | 'very_steep' | 'extreme';
  label: string;
  color: string;
  distanceKm: number;
  sharePct: number;
}

export interface ClimbSparklinePoint {
  progressPct: number;
  ele: number;
  gradePct: number;
}

export interface ClimbProgressSample {
  progressPct: number; // 0, 5, 10, ..., 100
  elapsedSec: number;
  ele: number;
  speedKmh: number | null;
  powerW: number | null;
  hr: number | null;
}

export interface RealClimbTelemetry {
  hasRealTimestamps: boolean;
  actualElapsedSec: number | null;
  actualMovingSec: number | null;
  actualSpeedKmh: number | null;
  actualPaceFormatted: string | null;
  actualGapPaceFormatted: string | null;
  actualVam: number | null;
  actualAvgPowerW: number | null;
  actualMaxPowerW: number | null;
  actualWkg: number | null;
  wkgSource: 'power' | 'vam_model' | null;
  actualAvgHr: number | null;
  actualMaxHr: number | null;
  actualAvgCadence: number | null;
  climbingEfficiency: number | null; // W/bpm or VAM/bpm
  efficiencyUnit: 'W/bpm' | 'VAM/bpm' | null;
  fietsScore: number;
  steepest100mGradePct: number;
  firstHalfSpeedKmh: number | null;
  secondHalfSpeedKmh: number | null;
  pacingSplitPct: number | null; // positive = 2nd half faster (negative split)
  pacingLabel: 'negative' | 'even' | 'positive' | null;
  slopeDistribution: ClimbSlopeBand[];
  sparklinePoints: ClimbSparklinePoint[];
  progressProfile: ClimbProgressSample[];
}

export interface HistoricalClimbAttempt {
  attemptKey: string;
  activityId: string;
  activityName: string;
  source: 'garmin' | 'library' | 'workspace' | 'current';
  activityDate: string; // ISO or YYYY-MM-DD
  activityType: 'cycling' | 'running';
  repIndex: number;
  repCountInActivity: number;
  matchedDistanceKm: number;
  matchedAscentMeters: number;
  overlapPct: number;
  hasRealTimestamps: boolean;
  elapsedSec: number | null;
  movingSec: number | null;
  avgSpeedKmh: number | null;
  paceFormatted: string | null;
  gapPaceFormatted: string | null;
  vam: number | null;
  avgPowerW: number | null;
  maxPowerW: number | null;
  wkg: number | null;
  avgHr: number | null;
  maxHr: number | null;
  avgCadence: number | null;
  progressProfile: ClimbProgressSample[];
}

export interface RankedClimbAttempt extends HistoricalClimbAttempt {
  rank: number | null;
  isPr: boolean;
  isCurrent: boolean;
  deltaTimeSec: number | null; // attempt - current (negative means attempt was faster)
  deltaVam: number | null;
  deltaPowerW: number | null;
  deltaHr: number | null;
}

export interface ClimbComparisonSeriesPoint {
  progressPct: number;
  ele: number;
  timeDeltaSec: number | null; // currentElapsed - historicalElapsed (negative = current ahead)
  currentSpeedKmh: number | null;
  historySpeedKmh: number | null;
  currentPowerW: number | null;
  historyPowerW: number | null;
  currentHr: number | null;
  historyHr: number | null;
}

export interface RawCandidateActivity {
  id: string;
  name: string;
  source: 'garmin' | 'library' | 'workspace';
  date: string;
  activityType: 'cycling' | 'running';
  points: unknown[];
}

export interface ClimbMatchOptions {
  toleranceMeters?: number;
  weightKg?: number;
  activityType?: 'cycling' | 'running';
}

interface NormalizedPoint {
  lat: number;
  lng: number;
  ele: number;
  timeMs: number | null;
  hr: number | null;
  power: number | null;
  cadence: number | null;
  speedKmh: number | null;
}

function parseTimestampMs(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Support seconds vs milliseconds epoch
    return raw > 1e11 ? raw : raw > 1e8 ? raw * 1000 : null;
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function normalizeRawPoints(rawPoints: unknown[]): NormalizedPoint[] {
  if (!Array.isArray(rawPoints) || rawPoints.length < 2) return [];
  const out: NormalizedPoint[] = [];
  for (let i = 0; i < rawPoints.length; i++) {
    const pt = rawPoints[i] as any;
    if (!pt) continue;
    let lat: number | undefined;
    let lng: number | undefined;
    let ele = 0;
    let timeMs: number | null = null;
    let hr: number | null = null;
    let power: number | null = null;
    let cadence: number | null = null;
    let speedKmh: number | null = null;

    if (Array.isArray(pt)) {
      lng = Number(pt[0]);
      lat = Number(pt[1]);
      ele = pt[2] !== undefined && Number.isFinite(Number(pt[2])) ? Number(pt[2]) : 0;
      timeMs = parseTimestampMs(pt[3]);
    } else if (typeof pt === 'object') {
      lat = Number(pt.lat ?? pt.latitude);
      lng = Number(pt.lng ?? pt.lon ?? pt.longitude);
      const rawEle = pt.ele ?? pt.elevation ?? pt.alt ?? pt.altitude;
      ele = rawEle !== undefined && Number.isFinite(Number(rawEle)) ? Number(rawEle) : 0;
      timeMs = parseTimestampMs(pt.time ?? pt.timestamp ?? pt.t);
      const rawHr = Number(pt.hr ?? pt.heartRate ?? pt.heart_rate);
      if (Number.isFinite(rawHr) && rawHr > 35 && rawHr < 245) hr = rawHr;
      const rawPwr = Number(pt.power ?? pt.watts);
      if (Number.isFinite(rawPwr) && rawPwr >= 0 && rawPwr < 2500) power = rawPwr;
      const rawCad = Number(pt.cadence ?? pt.cad);
      if (Number.isFinite(rawCad) && rawCad > 0 && rawCad < 260) cadence = rawCad;
      const rawSpd = Number(pt.speed);
      if (Number.isFinite(rawSpd) && rawSpd > 0 && rawSpd < 130) {
        speedKmh = rawSpd;
      }
    }

    if (
      lat === undefined ||
      lng === undefined ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180
    ) {
      continue;
    }

    out.push({ lat, lng, ele, timeMs, hr, power, cadence, speedKmh });
  }
  return out;
}

/** Fast equirectangular distance in meters (accurate to <0.2% under 5km) */
export function fastDistanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad * Math.cos(((lat1 + lat2) * 0.5) * rad);
  const R = 6371000;
  return R * Math.sqrt(dLat * dLat + dLng * dLng);
}

/** Ferrari gradient factor for estimating cycling W/kg from VAM */
function estimateFerrariWkgFromVam(vam: number, avgGradePercent: number): number | null {
  if (!Number.isFinite(vam) || vam <= 100 || !Number.isFinite(avgGradePercent) || avgGradePercent < 2.5) {
    return null;
  }
  const gradientFactor = 2 + Math.max(2.5, Math.min(18, avgGradePercent)) / 10;
  const wkg = vam / (gradientFactor * 100);
  if (!Number.isFinite(wkg) || wkg < 0.8 || wkg > 8.5) return null;
  return Number(wkg.toFixed(2));
}

function computeProgressProfile(
  pts: NormalizedPoint[],
  cumDistsKm: number[],
  totalDistKm: number,
  medianSampleSec: number
): ClimbProgressSample[] {
  if (pts.length < 2 || totalDistKm <= 0.05) return [];

  // Precompute cumulative moving elapsed time at each point
  const hasTime = pts[0].timeMs !== null && pts[pts.length - 1].timeMs !== null && (pts[pts.length - 1].timeMs! > pts[0].timeMs!);
  const cumTimeSec: number[] = [0];
  const segSpeeds: Array<number | null> = [pts[0].speedKmh];

  for (let i = 1; i < pts.length; i++) {
    const dKm = Math.max(0, cumDistsKm[i] - cumDistsKm[i - 1]);
    let dt = 0;
    if (hasTime && pts[i].timeMs !== null && pts[i - 1].timeMs !== null) {
      const rawDt = (pts[i].timeMs! - pts[i - 1].timeMs!) / 1000;
      if (rawDt > 0 && !isRecordingPauseGap(rawDt, dKm, medianSampleSec)) {
        dt = rawDt;
      }
    }
    cumTimeSec.push(cumTimeSec[i - 1] + dt);

    let spd: number | null = pts[i].speedKmh;
    if (dt > 0.2 && dKm > 0) {
      const derived = (dKm / dt) * 3600;
      if (derived >= 1.5 && derived <= 95) spd = derived;
    }
    segSpeeds.push(spd);
  }

  const samples: ClimbProgressSample[] = [];
  const BUCKETS = 20; // 0%, 5%, ..., 100% -> 21 points

  for (let b = 0; b <= BUCKETS; b++) {
    const pct = b * 5;
    const targetKm = (pct / 100) * totalDistKm;
    const windowHalfKm = Math.max(0.03, totalDistKm * 0.04);

    // Find closest index for elevation & elapsed time
    let closestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < cumDistsKm.length; i++) {
      const diff = Math.abs(cumDistsKm[i] - targetKm);
      if (diff < bestDiff) {
        bestDiff = diff;
        closestIdx = i;
      }
    }

    // Window averages for smooth speed / power / HR
    let spdSum = 0;
    let spdCnt = 0;
    let pwrSum = 0;
    let pwrCnt = 0;
    let hrSum = 0;
    let hrCnt = 0;

    for (let i = 0; i < pts.length; i++) {
      if (Math.abs(cumDistsKm[i] - targetKm) <= windowHalfKm) {
        if (segSpeeds[i] !== null) {
          spdSum += segSpeeds[i]!;
          spdCnt++;
        }
        if (pts[i].power !== null && pts[i].power! > 0) {
          pwrSum += pts[i].power!;
          pwrCnt++;
        }
        if (pts[i].hr !== null) {
          hrSum += pts[i].hr!;
          hrCnt++;
        }
      }
    }

    samples.push({
      progressPct: pct,
      elapsedSec: hasTime ? Math.round(cumTimeSec[closestIdx]) : 0,
      ele: Math.round(pts[closestIdx].ele),
      speedKmh: spdCnt > 0 ? Number((spdSum / spdCnt).toFixed(1)) : null,
      powerW: pwrCnt > 0 ? Math.round(pwrSum / pwrCnt) : null,
      hr: hrCnt > 0 ? Math.round(hrSum / hrCnt) : null
    });
  }

  return samples;
}

/**
 * Computes rich recorded telemetry, slope distribution, pacing split, and inline sparkline
 * for an identified IntensiveClimb from its track points.
 */
export function computeRealClimbTelemetry(
  climb: IntensiveClimb,
  trackPoints: GPXPoint[],
  options: {
    activityType?: 'cycling' | 'running';
    weightKg?: number;
  } = {}
): RealClimbTelemetry {
  const activityType = options.activityType || 'cycling';
  const weightKg = Math.max(40, Math.min(150, options.weightKg || 75));

  const startIdx = Math.max(0, climb.startIndex);
  const endIdx = Math.min(trackPoints.length - 1, climb.endIndex);
  const rawSlice =
    endIdx > startIdx ? trackPoints.slice(startIdx, endIdx + 1) : (climb.points || []);
  const pts = normalizeRawPoints(rawSlice);

  const defaultBands: ClimbSlopeBand[] = [
    { id: 'easy', label: '< 4%', color: '#10b981', distanceKm: 0, sharePct: 0 },
    { id: 'moderate', label: '4–7%', color: '#f59e0b', distanceKm: 0, sharePct: 0 },
    { id: 'steep', label: '7–10%', color: '#f97316', distanceKm: 0, sharePct: 0 },
    { id: 'very_steep', label: '10–14%', color: '#ef4444', distanceKm: 0, sharePct: 0 },
    { id: 'extreme', label: '> 14%', color: '#991b1b', distanceKm: 0, sharePct: 0 }
  ];

  const fietsBase =
    climb.distanceKm > 0.05
      ? (climb.ascentMeters * climb.ascentMeters) / (climb.distanceKm * 1000 * 10) +
        Math.max(0, (climb.endElevationM - 1000) / 1000)
      : 0;
  const fietsScore = Number(Math.max(0, fietsBase).toFixed(1));

  if (pts.length < 2) {
    return {
      hasRealTimestamps: false,
      actualElapsedSec: null,
      actualMovingSec: null,
      actualSpeedKmh: null,
      actualPaceFormatted: null,
      actualGapPaceFormatted: null,
      actualVam: null,
      actualAvgPowerW: null,
      actualMaxPowerW: null,
      actualWkg: null,
      wkgSource: null,
      actualAvgHr: null,
      actualMaxHr: null,
      actualAvgCadence: null,
      climbingEfficiency: null,
      efficiencyUnit: null,
      fietsScore,
      steepest100mGradePct: climb.maxGradePercent,
      firstHalfSpeedKmh: null,
      secondHalfSpeedKmh: null,
      pacingSplitPct: null,
      pacingLabel: null,
      slopeDistribution: defaultBands,
      sparklinePoints: [],
      progressProfile: []
    };
  }

  const cumDistsKm: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    const dKm = calculateDistance(pts[i - 1], pts[i]);
    cumDistsKm.push(cumDistsKm[i - 1] + (Number.isFinite(dKm) && dKm > 0 ? dKm : 0));
  }
  const totalDistKm = Math.max(0.05, cumDistsKm[cumDistsKm.length - 1]);
  const medianSampleSec = estimateMedianSamplingIntervalSec(rawSlice);

  // Compute slope bands over ~60m micro-windows to suppress GPS jitter
  const bandDistKm = { easy: 0, moderate: 0, steep: 0, very_steep: 0, extreme: 0 };
  let winStart = 0;
  for (let i = 1; i < pts.length; i++) {
    const segKm = cumDistsKm[i] - cumDistsKm[winStart];
    if (segKm >= 0.06 || i === pts.length - 1) {
      const segM = segKm * 1000;
      const grade = segM > 5 ? ((pts[i].ele - pts[winStart].ele) / segM) * 100 : 0;
      if (grade >= 14) bandDistKm.extreme += segKm;
      else if (grade >= 10) bandDistKm.very_steep += segKm;
      else if (grade >= 7) bandDistKm.steep += segKm;
      else if (grade >= 4) bandDistKm.moderate += segKm;
      else bandDistKm.easy += segKm;
      winStart = i;
    }
  }

  const bandTotal = Math.max(
    0.001,
    bandDistKm.easy + bandDistKm.moderate + bandDistKm.steep + bandDistKm.very_steep + bandDistKm.extreme
  );
  const slopeDistribution: ClimbSlopeBand[] = defaultBands.map((b) => ({
    ...b,
    distanceKm: Number(bandDistKm[b.id].toFixed(2)),
    sharePct: Math.round((bandDistKm[b.id] / bandTotal) * 100)
  }));

  // Steepest 100m ramp
  let steepest100m = climb.avgGradePercent;
  let left = 0;
  for (let right = 1; right < pts.length; right++) {
    while (left < right - 1 && cumDistsKm[right] - cumDistsKm[left + 1] >= 0.1) {
      left++;
    }
    const spanM = (cumDistsKm[right] - cumDistsKm[left]) * 1000;
    if (spanM >= 85) {
      const g = ((pts[right].ele - pts[left].ele) / spanM) * 100;
      if (Number.isFinite(g) && g > steepest100m && g < 45) {
        steepest100m = g;
      }
    }
  }

  // Downsampled sparkline (24 points)
  const sparklinePoints: ClimbSparklinePoint[] = [];
  const SPARK_STEPS = 24;
  for (let s = 0; s <= SPARK_STEPS; s++) {
    const pct = (s / SPARK_STEPS) * 100;
    const targetKm = (pct / 100) * totalDistKm;
    let idx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < cumDistsKm.length; i++) {
      const diff = Math.abs(cumDistsKm[i] - targetKm);
      if (diff < bestDiff) {
        bestDiff = diff;
        idx = i;
      }
    }
    const prevIdx = Math.max(0, idx - 1);
    const nextIdx = Math.min(pts.length - 1, idx + 1);
    const spanM = Math.max(1, (cumDistsKm[nextIdx] - cumDistsKm[prevIdx]) * 1000);
    const gradePct = Number((((pts[nextIdx].ele - pts[prevIdx].ele) / spanM) * 100).toFixed(1));
    sparklinePoints.push({
      progressPct: Math.round(pct),
      ele: Math.round(pts[idx].ele),
      gradePct: Number.isFinite(gradePct) ? Math.max(-25, Math.min(35, gradePct)) : 0
    });
  }

  // Real recorded timing & sensors
  const firstTime = pts.find((p) => p.timeMs !== null)?.timeMs ?? null;
  let lastTime: number | null = null;
  for (let i = pts.length - 1; i >= 0; i--) {
    if (pts[i].timeMs !== null) {
      lastTime = pts[i].timeMs;
      break;
    }
  }
  const hasRealTimestamps =
    firstTime !== null && lastTime !== null && lastTime > firstTime + 5000;

  let actualElapsedSec: number | null = null;
  let actualMovingSec: number | null = null;
  let firstHalfDist = 0;
  let firstHalfTime = 0;
  let secondHalfDist = 0;
  let secondHalfTime = 0;
  let gapWeightedTime = 0;
  let gapDistKm = 0;

  let pwrSum = 0;
  let pwrWeight = 0;
  let maxPower = 0;
  let hrSum = 0;
  let hrWeight = 0;
  let maxHr = 0;
  let cadSum = 0;
  let cadWeight = 0;

  const halfDistKm = totalDistKm * 0.5;
  const cadNorm = (raw: number) => (activityType === 'running' && raw < 125 ? raw * 2 : raw);

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const dtPrev =
      i > 0 && p.timeMs !== null && pts[i - 1].timeMs !== null
        ? (p.timeMs! - pts[i - 1].timeMs!) / 1000
        : medianSampleSec;
    const dKmStep = i > 0 ? Math.max(0, cumDistsKm[i] - cumDistsKm[i - 1]) : 0;
    const w =
      dtPrev > 0 && !isRecordingPauseGap(dtPrev, dKmStep, medianSampleSec)
        ? Math.min(dtPrev, 15)
        : 1;
    if (p.power !== null && p.power >= 0) {
      pwrSum += p.power * w;
      pwrWeight += w;
      if (p.power > maxPower) maxPower = p.power;
    }
    if (p.hr !== null) {
      hrSum += p.hr * w;
      hrWeight += w;
      if (p.hr > maxHr) maxHr = p.hr;
    }
    if (p.cadence !== null) {
      cadSum += cadNorm(p.cadence) * w;
      cadWeight += w;
    }
  }

  // Build 3-point smoothed elevation to suppress GPS vertical jitter for climb GAP & VAM
  const smoothedEle = new Float64Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const lo = Math.max(0, i - 1);
    const hi = Math.min(pts.length - 1, i + 1);
    let eSum = 0;
    for (let k = lo; k <= hi; k++) eSum += pts[k].ele;
    smoothedEle[i] = eSum / (hi - lo + 1);
  }

  if (hasRealTimestamps && firstTime !== null && lastTime !== null) {
    actualElapsedSec = Math.round((lastTime - firstTime) / 1000);
    let movingSec = 0;
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].timeMs === null || pts[i - 1].timeMs === null) continue;
      const dt = (pts[i].timeMs! - pts[i - 1].timeMs!) / 1000;
      const dKm = Math.max(0, cumDistsKm[i] - cumDistsKm[i - 1]);
      if (dt > 0 && !isRecordingPauseGap(dt, dKm, medianSampleSec)) {
        movingSec += dt;
        const midKm = (cumDistsKm[i] + cumDistsKm[i - 1]) * 0.5;
        if (midKm <= halfDistKm) {
          firstHalfDist += dKm;
          firstHalfTime += dt;
        } else {
          secondHalfDist += dKm;
          secondHalfTime += dt;
        }
        if (activityType === 'running' && dKm > 0.001) {
          let lo = i - 1;
          let hi = i;
          while (lo > 0 && cumDistsKm[hi] - cumDistsKm[lo] < 0.015) lo--;
          while (hi < pts.length - 1 && cumDistsKm[hi] - cumDistsKm[lo] < 0.015) hi++;
          const spanM = Math.max(5, (cumDistsKm[hi] - cumDistsKm[lo]) * 1000);
          const gradeDec = (smoothedEle[hi] - smoothedEle[lo]) / spanM;
          const factor = minettiGapFactor(Math.max(-0.3, Math.min(0.35, gradeDec)));
          gapWeightedTime += dt / Math.max(0.5, factor);
          gapDistKm += dKm;
        }
      }
    }
    actualMovingSec = movingSec >= 5 ? Math.round(movingSec) : actualElapsedSec;
  }

  const effectiveTimeSec = actualMovingSec && actualMovingSec >= 5 ? actualMovingSec : actualElapsedSec;
  const actualSpeedKmh =
    effectiveTimeSec && effectiveTimeSec > 0
      ? Number(((totalDistKm / effectiveTimeSec) * 3600).toFixed(1))
      : null;

  const actualPaceFormatted =
    effectiveTimeSec && effectiveTimeSec > 0 && totalDistKm > 0.05
      ? formatPaceSeconds(effectiveTimeSec / totalDistKm)
      : null;

  const actualGapPaceFormatted =
    activityType === 'running' && gapWeightedTime > 5 && gapDistKm > 0.05
      ? formatPaceSeconds(gapWeightedTime / gapDistKm)
      : null;

  const actualVam =
    effectiveTimeSec && effectiveTimeSec >= 15 && climb.ascentMeters > 5
      ? Math.round((climb.ascentMeters / effectiveTimeSec) * 3600)
      : null;

  const actualAvgPowerW = pwrWeight >= 2 && maxPower > 0 ? Math.round(pwrSum / pwrWeight) : null;
  const actualMaxPowerW = pwrWeight >= 2 && maxPower > 0 ? Math.round(maxPower) : null;
  let actualWkg: number | null = null;
  let wkgSource: 'power' | 'vam_model' | null = null;

  if (actualAvgPowerW !== null && actualAvgPowerW > 0) {
    actualWkg = Number((actualAvgPowerW / weightKg).toFixed(2));
    wkgSource = 'power';
  } else if (activityType === 'cycling' && actualVam !== null) {
    const ferrari = estimateFerrariWkgFromVam(actualVam, climb.avgGradePercent);
    if (ferrari !== null) {
      actualWkg = ferrari;
      wkgSource = 'vam_model';
    }
  }

  const actualAvgHr = hrWeight >= 2 ? Math.round(hrSum / hrWeight) : null;
  const actualMaxHr = hrWeight >= 2 ? Math.round(maxHr) : null;
  const actualAvgCadence = cadWeight >= 2 ? Math.round(cadSum / cadWeight) : null;

  let climbingEfficiency: number | null = null;
  let efficiencyUnit: 'W/bpm' | 'VAM/bpm' | null = null;
  if (actualAvgHr && actualAvgHr > 50) {
    if (actualAvgPowerW && actualAvgPowerW > 0) {
      climbingEfficiency = Number((actualAvgPowerW / actualAvgHr).toFixed(2));
      efficiencyUnit = 'W/bpm';
    } else if (actualVam && actualVam > 0) {
      climbingEfficiency = Number((actualVam / actualAvgHr).toFixed(2));
      efficiencyUnit = 'VAM/bpm';
    }
  }

  const firstHalfSpeedKmh =
    firstHalfTime >= 10 && firstHalfDist > 0.05
      ? Number(((firstHalfDist / firstHalfTime) * 3600).toFixed(1))
      : null;
  const secondHalfSpeedKmh =
    secondHalfTime >= 10 && secondHalfDist > 0.05
      ? Number(((secondHalfDist / secondHalfTime) * 3600).toFixed(1))
      : null;

  let pacingSplitPct: number | null = null;
  let pacingLabel: 'negative' | 'even' | 'positive' | null = null;
  if (firstHalfSpeedKmh && secondHalfSpeedKmh && firstHalfSpeedKmh > 0.5) {
    pacingSplitPct = Number((((secondHalfSpeedKmh - firstHalfSpeedKmh) / firstHalfSpeedKmh) * 100).toFixed(1));
    if (pacingSplitPct >= 3) pacingLabel = 'negative';
    else if (pacingSplitPct <= -3) pacingLabel = 'positive';
    else pacingLabel = 'even';
  }

  const progressProfile = computeProgressProfile(pts, cumDistsKm, totalDistKm, medianSampleSec);

  return {
    hasRealTimestamps,
    actualElapsedSec,
    actualMovingSec,
    actualSpeedKmh,
    actualPaceFormatted,
    actualGapPaceFormatted,
    actualVam,
    actualAvgPowerW,
    actualMaxPowerW,
    actualWkg,
    wkgSource,
    actualAvgHr,
    actualMaxHr,
    actualAvgCadence,
    climbingEfficiency,
    efficiencyUnit,
    fietsScore,
    steepest100mGradePct: Number(steepest100m.toFixed(1)),
    firstHalfSpeedKmh,
    secondHalfSpeedKmh,
    pacingSplitPct,
    pacingLabel,
    slopeDistribution,
    sparklinePoints,
    progressProfile
  };
}

/**
 * Builds a compact GPS fingerprint for a climb so it can be matched efficiently
 * against historical activities on the server or client.
 */
export function buildClimbFingerprint(
  climb: IntensiveClimb,
  trackPoints: GPXPoint[]
): ClimbFingerprint {
  const startIdx = Math.max(0, climb.startIndex);
  const endIdx = Math.min(trackPoints.length - 1, climb.endIndex);
  const rawSlice =
    endIdx > startIdx ? trackPoints.slice(startIdx, endIdx + 1) : (climb.points || []);

  let minLat = Math.min(climb.startPoint.lat, climb.peakPoint.lat);
  let maxLat = Math.max(climb.startPoint.lat, climb.peakPoint.lat);
  let minLng = Math.min(climb.startPoint.lng, climb.peakPoint.lng);
  let maxLng = Math.max(climb.startPoint.lng, climb.peakPoint.lng);

  const checkpoints: ClimbCheckpoint[] = [];
  if (rawSlice.length >= 2) {
    const cumDists: number[] = [0];
    for (let i = 0; i < rawSlice.length; i++) {
      const p = rawSlice[i];
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
      if (i > 0) {
        const d = calculateDistance(rawSlice[i - 1], p);
        cumDists.push(cumDists[i - 1] + (Number.isFinite(d) && d > 0 ? d : 0));
      }
    }

    const totalKm = Math.max(0.05, cumDists[cumDists.length - 1]);
    const CHECKPOINT_COUNT = 16;
    for (let c = 0; c <= CHECKPOINT_COUNT; c++) {
      const pct = Math.round((c / CHECKPOINT_COUNT) * 100);
      const targetKm = (c / CHECKPOINT_COUNT) * totalKm;
      let bestIdx = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < cumDists.length; i++) {
        const diff = Math.abs(cumDists[i] - targetKm);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = i;
        }
      }
      const p = rawSlice[bestIdx];
      checkpoints.push({
        lat: Number(p.lat.toFixed(6)),
        lng: Number(p.lng.toFixed(6)),
        ele: typeof p.ele === 'number' && Number.isFinite(p.ele) ? Math.round(p.ele) : undefined,
        progressPct: pct
      });
    }
  } else {
    checkpoints.push(
      { lat: climb.startPoint.lat, lng: climb.startPoint.lng, ele: Math.round(climb.startElevationM), progressPct: 0 },
      { lat: climb.peakPoint.lat, lng: climb.peakPoint.lng, ele: Math.round(climb.endElevationM), progressPct: 100 }
    );
  }

  return {
    climbIndex: climb.index,
    categoryLabel: climb.categoryLabel,
    startPoint: {
      lat: Number(climb.startPoint.lat.toFixed(6)),
      lng: Number(climb.startPoint.lng.toFixed(6))
    },
    peakPoint: {
      lat: Number(climb.peakPoint.lat.toFixed(6)),
      lng: Number(climb.peakPoint.lng.toFixed(6))
    },
    bounds: {
      minLat: Number(minLat.toFixed(6)),
      maxLat: Number(maxLat.toFixed(6)),
      minLng: Number(minLng.toFixed(6)),
      maxLng: Number(maxLng.toFixed(6))
    },
    distanceKm: climb.distanceKm,
    ascentMeters: Math.round(climb.ascentMeters),
    avgGradePercent: climb.avgGradePercent,
    checkpoints
  };
}

/**
 * Matches a climb fingerprint against a candidate historical activity in the forward climbing
 * direction only. Supports detecting multiple hill-repeat passes within the same activity.
 */
export function matchClimbAgainstActivity(
  fingerprint: ClimbFingerprint,
  activity: RawCandidateActivity,
  options: ClimbMatchOptions = {}
): HistoricalClimbAttempt[] {
  const toleranceM = Math.max(25, Math.min(250, options.toleranceMeters ?? 85));
  const weightKg = Math.max(40, Math.min(150, options.weightKg ?? 75));
  const pts = normalizeRawPoints(activity.points);
  if (pts.length < 4) return [];

  // Stage 1: Quick bounding-box overlap check
  const padDeg = (toleranceM / 111000) * 1.6;
  let actMinLat = Infinity;
  let actMaxLat = -Infinity;
  let actMinLng = Infinity;
  let actMaxLng = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.lat < actMinLat) actMinLat = p.lat;
    if (p.lat > actMaxLat) actMaxLat = p.lat;
    if (p.lng < actMinLng) actMinLng = p.lng;
    if (p.lng > actMaxLng) actMaxLng = p.lng;
  }
  if (
    actMaxLat < fingerprint.bounds.minLat - padDeg ||
    actMinLat > fingerprint.bounds.maxLat + padDeg ||
    actMaxLng < fingerprint.bounds.minLng - padDeg ||
    actMinLng > fingerprint.bounds.maxLng + padDeg
  ) {
    return [];
  }

  // Stage 2: Build cumulative distance array for candidate activity
  const cumDistsKm: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    const dKm = calculateDistance(pts[i - 1], pts[i]);
    cumDistsKm.push(cumDistsKm[i - 1] + (Number.isFinite(dKm) && dKm > 0 ? dKm : 0));
  }

  // Locate local-minimum entry passes near startPoint and exit passes near peakPoint
  const findPassesNear = (target: { lat: number; lng: number }): number[] => {
    const indices: number[] = [];
    let inZone = false;
    let bestIdx = -1;
    let bestDist = Infinity;

    for (let i = 0; i < pts.length; i++) {
      const d = fastDistanceMeters(pts[i].lat, pts[i].lng, target.lat, target.lng);
      if (d <= toleranceM) {
        if (!inZone) {
          inZone = true;
          bestIdx = i;
          bestDist = d;
        } else if (d < bestDist) {
          bestIdx = i;
          bestDist = d;
        }
      } else if (inZone) {
        if (bestIdx >= 0) indices.push(bestIdx);
        inZone = false;
        bestIdx = -1;
        bestDist = Infinity;
      }
    }
    if (inZone && bestIdx >= 0) indices.push(bestIdx);
    return indices;
  };

  const startPasses = findPassesNear(fingerprint.startPoint);
  const peakPasses = findPassesNear(fingerprint.peakPoint);
  if (startPasses.length === 0 || peakPasses.length === 0) return [];

  const targetDistKm = Math.max(0.15, fingerprint.distanceKm);
  const minAllowedKm = targetDistKm * 0.55;
  const maxAllowedKm = Math.max(targetDistKm * 1.65, targetDistKm + 0.5);
  const corridorM = toleranceM * 1.25;
  const checkpoints = fingerprint.checkpoints;

  // Pair forward passes (startIdx < peakIdx) without overlapping segments
  const matchedRanges: Array<{ startIdx: number; peakIdx: number; overlapPct: number }> = [];
  let minNextStart = 0;

  for (const sIdx of startPasses) {
    if (sIdx < minNextStart) continue;

    // Pick the earliest peak pass after sIdx whose segment distance is within bounds
    let chosenPeak: { peakIdx: number; overlapPct: number } | null = null;
    for (const pIdx of peakPasses) {
      if (pIdx <= sIdx + 1) continue;
      const segDistKm = cumDistsKm[pIdx] - cumDistsKm[sIdx];
      if (segDistKm < minAllowedKm) continue;
      if (segDistKm > maxAllowedKm) break;

      // Verify checkpoints lie along the matched sub-segment in forward order
      let matchedCps = 0;
      let cursor = sIdx;
      for (let c = 0; c < checkpoints.length; c++) {
        const cp = checkpoints[c];
        let foundNear = false;
        let localBestIdx = cursor;
        // Scan forward from cursor (with a small backtrack allowance for switchbacks)
        const scanStart = Math.max(sIdx, cursor - 2);
        for (let k = scanStart; k <= pIdx; k++) {
          const d = fastDistanceMeters(pts[k].lat, pts[k].lng, cp.lat, cp.lng);
          if (d <= corridorM) {
            foundNear = true;
            localBestIdx = k;
            break;
          }
        }
        if (foundNear) {
          matchedCps++;
          cursor = localBestIdx;
        }
      }

      const overlapPct = checkpoints.length > 0 ? Math.round((matchedCps / checkpoints.length) * 100) : 100;
      if (overlapPct >= 75) {
        chosenPeak = { peakIdx: pIdx, overlapPct };
        break;
      }
    }

    if (chosenPeak) {
      matchedRanges.push({
        startIdx: sIdx,
        peakIdx: chosenPeak.peakIdx,
        overlapPct: chosenPeak.overlapPct
      });
      minNextStart = chosenPeak.peakIdx + 1;
    }
  }

  if (matchedRanges.length === 0) return [];

  const medianSampleSec = estimateMedianSamplingIntervalSec(
    pts.map((p) => ({ lat: p.lat, lng: p.lng, ele: p.ele, time: p.timeMs ? new Date(p.timeMs) : undefined }))
  );

  const attempts: HistoricalClimbAttempt[] = matchedRanges.map((range, repIdx) => {
    const segPts = pts.slice(range.startIdx, range.peakIdx + 1);
    const segCumDists = cumDistsKm
      .slice(range.startIdx, range.peakIdx + 1)
      .map((d) => Math.max(0, d - cumDistsKm[range.startIdx]));
    const matchedDistanceKm = Number(Math.max(0.05, segCumDists[segCumDists.length - 1]).toFixed(2));

    const segSmoothedEle = new Float64Array(segPts.length);
    for (let i = 0; i < segPts.length; i++) {
      const lo = Math.max(0, i - 1);
      const hi = Math.min(segPts.length - 1, i + 1);
      let sEle = 0;
      for (let k = lo; k <= hi; k++) sEle += segPts[k].ele;
      segSmoothedEle[i] = sEle / (hi - lo + 1);
    }

    let rawAscent = 0;
    for (let i = 1; i < segPts.length; i++) {
      const diff = segSmoothedEle[i] - segSmoothedEle[i - 1];
      if (diff > 0) rawAscent += diff;
    }
    const netElevationGain = Math.max(0, segSmoothedEle[segPts.length - 1] - segSmoothedEle[0]);
    const matchedAscentMeters = Math.round(
      rawAscent > 5 ? Math.max(netElevationGain, rawAscent) : fingerprint.ascentMeters
    );

    const firstTime = segPts.find((p) => p.timeMs !== null)?.timeMs ?? null;
    let lastTime: number | null = null;
    for (let i = segPts.length - 1; i >= 0; i--) {
      if (segPts[i].timeMs !== null) {
        lastTime = segPts[i].timeMs;
        break;
      }
    }
    const hasRealTimestamps =
      firstTime !== null && lastTime !== null && lastTime > firstTime + 5000;

    let elapsedSec: number | null = null;
    let movingSec: number | null = null;
    let gapWeightedTime = 0;
    let gapDistKm = 0;

    if (hasRealTimestamps && firstTime !== null && lastTime !== null) {
      elapsedSec = Math.round((lastTime - firstTime) / 1000);
      let mov = 0;
      for (let i = 1; i < segPts.length; i++) {
        if (segPts[i].timeMs === null || segPts[i - 1].timeMs === null) continue;
        const dt = (segPts[i].timeMs! - segPts[i - 1].timeMs!) / 1000;
        const dKm = Math.max(0, segCumDists[i] - segCumDists[i - 1]);
        if (dt > 0 && !isRecordingPauseGap(dt, dKm, medianSampleSec)) {
          mov += dt;
          if (activity.activityType === 'running' && dKm > 0.001) {
            let lo = i - 1;
            let hi = i;
            while (lo > 0 && segCumDists[hi] - segCumDists[lo] < 0.015) lo--;
            while (hi < segPts.length - 1 && segCumDists[hi] - segCumDists[lo] < 0.015) hi++;
            const spanM = Math.max(5, (segCumDists[hi] - segCumDists[lo]) * 1000);
            const gradeDec = (segSmoothedEle[hi] - segSmoothedEle[lo]) / spanM;
            const factor = minettiGapFactor(Math.max(-0.3, Math.min(0.35, gradeDec)));
            gapWeightedTime += dt / Math.max(0.5, factor);
            gapDistKm += dKm;
          }
        }
      }
      movingSec = mov >= 5 ? Math.round(mov) : elapsedSec;
    }

    const effTime = movingSec && movingSec >= 5 ? movingSec : elapsedSec;
    const avgSpeedKmh =
      effTime && effTime > 0 ? Number(((matchedDistanceKm / effTime) * 3600).toFixed(1)) : null;
    const paceFormatted =
      effTime && effTime > 0 && matchedDistanceKm > 0.05
        ? formatPaceSeconds(effTime / matchedDistanceKm)
        : null;
    const gapPaceFormatted =
      activity.activityType === 'running' && gapWeightedTime > 5 && gapDistKm > 0.05
        ? formatPaceSeconds(gapWeightedTime / gapDistKm)
        : null;
    const ascentForVam = matchedAscentMeters > 5 ? matchedAscentMeters : fingerprint.ascentMeters;
    const vam = effTime && effTime >= 15 && ascentForVam > 5 ? Math.round((ascentForVam / effTime) * 3600) : null;

    let pwrSum = 0;
    let pwrWeight = 0;
    let maxPower = 0;
    let hrSum = 0;
    let hrWeight = 0;
    let maxHr = 0;
    let cadSum = 0;
    let cadWeight = 0;
    const cadNorm = (raw: number) => (activity.activityType === 'running' && raw < 125 ? raw * 2 : raw);
    for (let i = 0; i < segPts.length; i++) {
      const p = segPts[i];
      const dtPrev =
        i > 0 && p.timeMs !== null && segPts[i - 1].timeMs !== null
          ? (p.timeMs! - segPts[i - 1].timeMs!) / 1000
          : medianSampleSec;
      const dKmStep = i > 0 ? Math.max(0, segCumDists[i] - segCumDists[i - 1]) : 0;
      const w =
        dtPrev > 0 && !isRecordingPauseGap(dtPrev, dKmStep, medianSampleSec)
          ? Math.min(dtPrev, 15)
          : 1;
      if (p.power !== null && p.power >= 0) {
        pwrSum += p.power * w;
        pwrWeight += w;
        if (p.power > maxPower) maxPower = p.power;
      }
      if (p.hr !== null) {
        hrSum += p.hr * w;
        hrWeight += w;
        if (p.hr > maxHr) maxHr = p.hr;
      }
      if (p.cadence !== null) {
        cadSum += cadNorm(p.cadence) * w;
        cadWeight += w;
      }
    }

    const avgPowerW = pwrWeight >= 2 && maxPower > 0 ? Math.round(pwrSum / pwrWeight) : null;
    const maxPowerW = pwrWeight >= 2 && maxPower > 0 ? Math.round(maxPower) : null;
    const wkg =
      avgPowerW !== null
        ? Number((avgPowerW / weightKg).toFixed(2))
        : activity.activityType === 'cycling' && vam !== null
        ? estimateFerrariWkgFromVam(vam, fingerprint.avgGradePercent)
        : null;

    const avgHr = hrWeight >= 2 ? Math.round(hrSum / hrWeight) : null;
    const maxHrVal = hrWeight >= 2 ? Math.round(maxHr) : null;
    const avgCadence = cadWeight >= 2 ? Math.round(cadSum / cadWeight) : null;

    const progressProfile = computeProgressProfile(segPts, segCumDists, matchedDistanceKm, medianSampleSec);

    return {
      attemptKey: `${activity.source}:${activity.id}:rep-${repIdx + 1}`,
      activityId: activity.id,
      activityName: activity.name || 'Aktivität',
      source: activity.source,
      activityDate: activity.date || '',
      activityType: activity.activityType,
      repIndex: repIdx + 1,
      repCountInActivity: matchedRanges.length,
      matchedDistanceKm,
      matchedAscentMeters,
      overlapPct: range.overlapPct,
      hasRealTimestamps,
      elapsedSec,
      movingSec,
      avgSpeedKmh,
      paceFormatted,
      gapPaceFormatted,
      vam,
      avgPowerW,
      maxPowerW,
      wkg,
      avgHr,
      maxHr: maxHrVal,
      avgCadence,
      progressProfile
    };
  });

  return attempts;
}

/**
 * Builds a HistoricalClimbAttempt representing the current active track's climb effort.
 */
export function buildCurrentClimbAttempt(
  track: GPXTrack,
  climb: IntensiveClimb,
  realTelemetry: RealClimbTelemetry,
  activityType: 'cycling' | 'running'
): HistoricalClimbAttempt {
  const firstPointTime: unknown = track.points?.[0]?.time;
  const isoDate =
    firstPointTime instanceof Date
      ? firstPointTime.toISOString().slice(0, 10)
      : typeof firstPointTime === 'string' && firstPointTime.length >= 10
      ? firstPointTime.slice(0, 10)
      : track.dateCreated
      ? String(track.dateCreated).slice(0, 10)
      : new Date().toISOString().slice(0, 10);

  return {
    attemptKey: `current:${track.id}:climb-${climb.index}`,
    activityId: track.id,
    activityName: track.name || 'Aktuelle Aktivität',
    source: 'current',
    activityDate: isoDate,
    activityType,
    repIndex: 1,
    repCountInActivity: 1,
    matchedDistanceKm: climb.distanceKm,
    matchedAscentMeters: Math.round(climb.ascentMeters),
    overlapPct: 100,
    hasRealTimestamps: realTelemetry.hasRealTimestamps,
    elapsedSec: realTelemetry.actualElapsedSec,
    movingSec: realTelemetry.actualMovingSec,
    avgSpeedKmh: realTelemetry.actualSpeedKmh,
    paceFormatted: realTelemetry.actualPaceFormatted,
    gapPaceFormatted: realTelemetry.actualGapPaceFormatted,
    vam: realTelemetry.actualVam,
    avgPowerW: realTelemetry.actualAvgPowerW,
    maxPowerW: realTelemetry.actualMaxPowerW,
    wkg: realTelemetry.actualWkg,
    avgHr: realTelemetry.actualAvgHr,
    maxHr: realTelemetry.actualMaxHr,
    avgCadence: realTelemetry.actualAvgCadence,
    progressProfile: realTelemetry.progressProfile
  };
}

/**
 * Deduplicates, merges, and ranks the current climb effort against historical attempts by fastest time.
 */
export function rankClimbAttempts(
  currentAttempt: HistoricalClimbAttempt,
  historicalAttempts: HistoricalClimbAttempt[]
): RankedClimbAttempt[] {
  const seen = new Set<string>();
  const dedupedHistorical: HistoricalClimbAttempt[] = [];

  for (const att of historicalAttempts) {
    // Avoid duplicating the exact same activity ID as current
    if (att.activityId === currentAttempt.activityId && att.repIndex === 1) {
      continue;
    }
    const dedupeSig = `${att.activityId}::${att.repIndex}::${att.elapsedSec ?? 'nt'}`;
    if (seen.has(dedupeSig)) continue;
    seen.add(dedupeSig);
    dedupedHistorical.push(att);
  }

  const all: HistoricalClimbAttempt[] = [currentAttempt, ...dedupedHistorical];

  const getSortTime = (a: HistoricalClimbAttempt): number => {
    const t = a.movingSec ?? a.elapsedSec;
    return t !== null && t > 0 ? t : Number.POSITIVE_INFINITY;
  };

  const sorted = [...all].sort((a, b) => {
    const ta = getSortTime(a);
    const tb = getSortTime(b);
    if (ta !== tb) return ta - tb;
    return (b.activityDate || '').localeCompare(a.activityDate || '');
  });

  const timedAttempts = sorted.filter((a) => Number.isFinite(getSortTime(a)));
  const bestTime = timedAttempts.length > 0 ? getSortTime(timedAttempts[0]) : null;
  const currentTime = currentAttempt.movingSec ?? currentAttempt.elapsedSec;

  let currentRank = 0;
  return sorted.map((attempt) => {
    const attemptTime = attempt.movingSec ?? attempt.elapsedSec;
    const isTimed = attemptTime !== null && attemptTime > 0;
    if (isTimed) currentRank++;

    const isCurrent = attempt.source === 'current';
    const isPr = isTimed && bestTime !== null && attemptTime === bestTime && timedAttempts.length >= 1;

    return {
      ...attempt,
      rank: isTimed ? currentRank : null,
      isPr,
      isCurrent,
      deltaTimeSec:
        !isCurrent && isTimed && currentTime !== null && currentTime > 0
          ? attemptTime - currentTime
          : null,
      deltaVam:
        !isCurrent && attempt.vam !== null && currentAttempt.vam !== null
          ? attempt.vam - currentAttempt.vam
          : null,
      deltaPowerW:
        !isCurrent && attempt.avgPowerW !== null && currentAttempt.avgPowerW !== null
          ? attempt.avgPowerW - currentAttempt.avgPowerW
          : null,
      deltaHr:
        !isCurrent && attempt.avgHr !== null && currentAttempt.avgHr !== null
          ? attempt.avgHr - currentAttempt.avgHr
          : null
    };
  });
}

/**
 * Aligns two climb efforts across 0..100% climb progress to compute the virtual ghost
 * time gap (currentElapsed - historyElapsed) and side-by-side speed/power/HR series.
 */
export function buildClimbComparisonSeries(
  currentAttempt: HistoricalClimbAttempt,
  historicalAttempt: HistoricalClimbAttempt
): ClimbComparisonSeriesPoint[] {
  const curProf = currentAttempt.progressProfile || [];
  const histProf = historicalAttempt.progressProfile || [];
  const len = Math.max(curProf.length, histProf.length);
  if (len === 0) return [];

  const points: ClimbComparisonSeriesPoint[] = [];
  const bothTimed = currentAttempt.hasRealTimestamps && historicalAttempt.hasRealTimestamps;

  for (let i = 0; i < len; i++) {
    const c = curProf[i];
    const h = histProf[i];
    const progressPct = c?.progressPct ?? h?.progressPct ?? Math.round((i / Math.max(1, len - 1)) * 100);
    const ele = c?.ele ?? h?.ele ?? 0;

    const timeDeltaSec =
      bothTimed && c && h
        ? c.elapsedSec - h.elapsedSec
        : null;

    points.push({
      progressPct,
      ele,
      timeDeltaSec,
      currentSpeedKmh: c?.speedKmh ?? null,
      historySpeedKmh: h?.speedKmh ?? null,
      currentPowerW: c?.powerW ?? null,
      historyPowerW: h?.powerW ?? null,
      currentHr: c?.hr ?? null,
      historyHr: h?.hr ?? null
    });
  }

  return points;
}
