import { GPXTrack } from '../types';
import {
  calculateDistance,
  computeActiveTrackStats,
  estimateMedianSamplingIntervalSec,
  isRecordingPauseGap,
} from './gpxUtils';
import { minettiGapFactor, formatPaceSeconds } from './runningMetricsEngine';

export type PacingStrategyMode = 'even' | 'variable_climb' | 'negative_split';

export interface PacingSimulationOptions {
  ftpWatts: number;
  riderWeightKg: number;
  bikeWeightKg: number;
  strategy: PacingStrategyMode;
  targetIfPct: number; // e.g., 75 means 0.75 IF
  windSpeedKmh: number; // positive = headwind, negative = tailwind
  cda: number; // e.g., 0.30 (aero), 0.33 (hoods), 0.38 (upright)
  crr: number; // e.g., 0.0040 (road), 0.0065 (gravel), 0.0095 (mtb)
  segmentLengthKm?: number;
}

export interface PacingSegmentSplit {
  segmentIndex: number;
  startKm: number;
  endKm: number;
  distanceKm: number;
  startEleM: number;
  endEleM: number;
  ascentM: number;
  descentM: number;
  avgGradePct: number;
  terrainType: 'climb' | 'flat' | 'descent';
  targetPowerW: number;
  targetWkg: number;
  targetPctFtp: number;
  simulatedSpeedKmh: number;
  segmentTimeSec: number;
  cumulativeTimeSec: number;
  actualCumulativeTimeSec: number | null;
  timeDeltaSec: number | null; // negative = faster than actual
  endWbalPct: number;
  nutritionCue: string | null;
  lat: number;
  lng: number;
}

export interface PacingSimulationResult {
  totalDistanceKm: number;
  simulatedTotalTimeSec: number;
  actualTotalTimeSec: number | null;
  totalTimeSavedSec: number | null;
  avgTargetPowerW: number;
  normalizedTargetPowerW: number;
  targetIf: number;
  estimatedTss: number;
  estimatedWorkKj: number;
  estimatedCarbsGrams: number;
  minWbalPct: number;
  splits: PacingSegmentSplit[];
}

/**
 * Solves for steady-state velocity v (m/s) given mechanical power P (Watts),
 * road gradient, mass, rolling resistance, aero drag, and headwind using
 * Newton-Raphson / binary search iteration.
 */
function solveVelocityMs(
  wheelPowerW: number,
  grade: number,
  totalMassKg: number,
  cda: number,
  crr: number,
  headwindMs: number
): number {
  const g = 9.81;
  const rho = 1.225;
  const fGravity = totalMassKg * g * Math.sin(Math.atan(grade));
  const fRoll = totalMassKg * g * crr * Math.cos(Math.atan(grade));

  let low = 1.2; // 4.3 km/h min climbing speed
  let high = 23.5; // 84.6 km/h max descent speed

  for (let iter = 0; iter < 22; iter++) {
    const mid = 0.5 * (low + high);
    const vAir = mid + headwindMs;
    const fAero = 0.5 * rho * cda * vAir * Math.abs(vAir);
    const requiredWheelPower = (fGravity + fRoll + fAero) * mid;

    if (requiredWheelPower < wheelPowerW) {
      low = mid;
    } else {
      high = mid;
    }
  }

  return 0.5 * (low + high);
}

/**
 * BestBikeSplit-inspired route pacing & target-time physics simulator.
 */
export function runPacingSimulation(
  track: GPXTrack,
  options: PacingSimulationOptions
): PacingSimulationResult {
  const points = track.points || [];
  const ftp = Math.max(80, options.ftpWatts || 250);
  const riderWeight = Math.max(35, options.riderWeightKg || 75);
  const bikeWeight = Math.max(0, options.bikeWeightKg ?? 8.5);
  const totalMassKg = riderWeight + bikeWeight;
  const baseTargetPower = ftp * (Math.max(40, Math.min(115, options.targetIfPct)) / 100);
  const headwindMs = (options.windSpeedKmh || 0) / 3.6;
  const cda = Math.max(0.18, Math.min(0.65, options.cda || 0.32));
  const crr = Math.max(0.002, Math.min(0.02, options.crr || 0.0045));

  const totalTrackKm = Math.max(0.1, track.distance || 1);
  const segLenKm =
    options.segmentLengthKm ||
    (totalTrackKm <= 25 ? 1 : totalTrackKm <= 80 ? 2.5 : totalTrackKm <= 160 ? 5 : 10);

  if (points.length < 2) {
    return {
      totalDistanceKm: 0,
      simulatedTotalTimeSec: 0,
      actualTotalTimeSec: null,
      totalTimeSavedSec: null,
      avgTargetPowerW: Math.round(baseTargetPower),
      normalizedTargetPowerW: Math.round(baseTargetPower),
      targetIf: Number((baseTargetPower / ftp).toFixed(2)),
      estimatedTss: 0,
      estimatedWorkKj: 0,
      estimatedCarbsGrams: 0,
      minWbalPct: 100,
      splits: []
    };
  }

  const cpWatts = ftp * 0.96;
  const wPrimeJ = 20000;
  let currentWbalJ = wPrimeJ;
  let minWbalPct = 100;

  const firstTimeMs =
    points[0].time instanceof Date
      ? points[0].time.getTime()
      : points[0].time
      ? new Date(points[0].time).getTime()
      : null;
  const lastPt = points[points.length - 1];
  const lastTimeMs =
    lastPt.time instanceof Date
      ? lastPt.time.getTime()
      : lastPt.time
      ? new Date(lastPt.time).getTime()
      : null;
  const hasRealTimestamps =
    firstTimeMs !== null &&
    lastTimeMs !== null &&
    Number.isFinite(firstTimeMs) &&
    Number.isFinite(lastTimeMs) &&
    lastTimeMs > firstTimeMs + 60000;

  const medianDtSec = estimateMedianSamplingIntervalSec(points);
  const splits: PacingSegmentSplit[] = [];
  let segStartKm = 0;
  let segStartEle = points[0].ele || 0;
  let segAscent = 0;
  let segDescent = 0;
  let cumDistKm = 0;
  let actualActiveSec = 0;
  let cumulativeSimSec = 0;
  let totalWorkJoules = 0;
  let sumFourthPowerSec = 0;
  let lastNutritionMarkSec = 0;
  let microBuffer: Array<{ distKm: number; grade: number }> = [];
  let microDistKm = 0;
  let microStartEle = points[0].ele || 0;

  const flushSplit = (endEle: number, endLat: number, endLng: number) => {
    const currentSegKm = cumDistKm - segStartKm;
    if (currentSegKm <= 0.05) return;
    if (microDistKm > 0) {
      const mGrade = Math.max(-0.28, Math.min(0.28, (endEle - microStartEle) / (microDistKm * 1000)));
      microBuffer.push({ distKm: microDistKm, grade: mGrade });
      microDistKm = 0;
      microStartEle = endEle;
    }

    const avgGrade = (endEle - segStartEle) / (currentSegKm * 1000);
    const avgGradePct = Number((avgGrade * 100).toFixed(1));
    const progressRatio = cumDistKm / Math.max(0.1, totalTrackKm);

    let terrainType: PacingSegmentSplit['terrainType'] = 'flat';
    if (avgGradePct >= 2.2) terrainType = 'climb';
    else if (avgGradePct <= -2.0) terrainType = 'descent';

    const chooseMultiplier = (gPct: number): number => {
      if (options.strategy === 'variable_climb') {
        if (gPct >= 7) return 1.13;
        if (gPct >= 4) return 1.09;
        if (gPct >= 2) return 1.05;
        if (gPct <= -4.5) return 0.25;
        if (gPct <= -2) return 0.62;
        return 0.96;
      }
      if (options.strategy === 'negative_split') {
        const ramp = 0.94 + 0.12 * progressRatio;
        if (gPct <= -4.5) return 0.3;
        if (gPct <= -2) return 0.68 * ramp;
        return ramp * (gPct >= 2.2 ? 1.04 : 1.0);
      }
      if (gPct <= -4.5) return 0.3;
      if (gPct <= -2) return 0.72;
      return 1.0;
    };

    const bins = microBuffer.length > 0 ? microBuffer : [{ distKm: currentSegKm, grade: avgGrade }];
    let segSimSec = 0;
    let segWorkJ = 0;
    let segFourthSec = 0;

    for (const mb of bins) {
      const mbGradePct = mb.grade * 100;
      let pW = Math.round(baseTargetPower * chooseMultiplier(mbGradePct));
      if (pW > cpWatts) {
        const maxSustainableOverCp = Math.max(cpWatts, cpWatts + (currentWbalJ * 0.65) / 300);
        pW = Math.round(Math.min(pW, maxSustainableOverCp));
      }
      const vMs = solveVelocityMs(pW * 0.972, mb.grade, totalMassKg, cda, crr, headwindMs);
      const mbSec = Math.max(1, (mb.distKm * 1000) / vMs);
      segSimSec += mbSec;
      segWorkJ += pW * mbSec;
      segFourthSec += Math.pow(pW, 4) * mbSec;
      if (pW > cpWatts) {
        currentWbalJ = Math.max(0, currentWbalJ - (pW - cpWatts) * mbSec);
      } else {
        const tauW = 546 * Math.exp(-0.01 * Math.max(0, cpWatts - pW)) + 316;
        currentWbalJ = wPrimeJ - (wPrimeJ - currentWbalJ) * Math.exp(-mbSec / tauW);
      }
    }

    const segmentTimeSec = Math.max(1, Math.round(segSimSec));
    const targetPowerW = Math.round(segWorkJ / Math.max(1, segSimSec));
    const simulatedSpeedKmh = Number((((currentSegKm * 1000) / segmentTimeSec) * 3.6).toFixed(1));
    cumulativeSimSec += segmentTimeSec;

    const endWbalPct = Math.max(0, Math.min(100, Math.round((currentWbalJ / wPrimeJ) * 100)));
    if (endWbalPct < minWbalPct) minWbalPct = endWbalPct;

    totalWorkJoules += segWorkJ;
    sumFourthPowerSec += segFourthSec;

    const actualCumulativeTimeSec = hasRealTimestamps ? Math.round(actualActiveSec) : null;
    const timeDeltaSec =
      actualCumulativeTimeSec !== null ? cumulativeSimSec - actualCumulativeTimeSec : null;

    let nutritionCue: string | null = null;
    if (cumulativeSimSec - lastNutritionMarkSec >= 1500) {
      const carbsNow = targetPowerW > ftp * 0.8 ? 30 : 25;
      nutritionCue = `${carbsNow}g KH (Gel / Drink) + 200ml Wasser`;
      lastNutritionMarkSec = cumulativeSimSec;
    }

    splits.push({
      segmentIndex: splits.length + 1,
      startKm: Number(segStartKm.toFixed(1)),
      endKm: Number(cumDistKm.toFixed(1)),
      distanceKm: Number(currentSegKm.toFixed(2)),
      startEleM: Math.round(segStartEle),
      endEleM: Math.round(endEle),
      ascentM: Math.round(segAscent),
      descentM: Math.round(segDescent),
      avgGradePct,
      terrainType,
      targetPowerW,
      targetWkg: Number((targetPowerW / riderWeight).toFixed(2)),
      targetPctFtp: Math.round((targetPowerW / ftp) * 100),
      simulatedSpeedKmh,
      segmentTimeSec,
      cumulativeTimeSec: cumulativeSimSec,
      actualCumulativeTimeSec,
      timeDeltaSec,
      endWbalPct,
      nutritionCue,
      lat: endLat,
      lng: endLng,
    });

    segStartKm = cumDistKm;
    segStartEle = endEle;
    segAscent = 0;
    segDescent = 0;
    microBuffer = [];
  };

  let lastValidPt = points[0];
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1];
    const p2 = points[i];
    const dKm = calculateDistance(p1, p2);
    if (!Number.isFinite(dKm) || dKm <= 0) continue;

    if (hasRealTimestamps && p1.time && p2.time) {
      const t2 = p2.time instanceof Date ? p2.time.getTime() : new Date(p2.time).getTime();
      const t1 = p1.time instanceof Date ? p1.time.getTime() : new Date(p1.time).getTime();
      const dt = (t2 - t1) / 1000;
      if (dt > 0 && !isRecordingPauseGap(dt, dKm, medianDtSec)) {
        actualActiveSec += dt;
      }
    }

    cumDistKm += dKm;
    microDistKm += dKm;
    lastValidPt = p2;
    const ele2 = p2.ele || 0;
    const dEle = ele2 - (p1.ele || 0);
    if (dEle > 0) segAscent += dEle;
    else segDescent += Math.abs(dEle);

    if (microDistKm >= 0.25) {
      const mGrade = Math.max(-0.28, Math.min(0.28, (ele2 - microStartEle) / (microDistKm * 1000)));
      microBuffer.push({ distKm: microDistKm, grade: mGrade });
      microDistKm = 0;
      microStartEle = ele2;
    }

    if (cumDistKm - segStartKm >= segLenKm) {
      flushSplit(ele2, p2.lat, p2.lng);
    }
  }

  // Flush final partial split even if track ended with stationary duplicate GPS points
  flushSplit(lastValidPt.ele || 0, lastValidPt.lat, lastValidPt.lng);

  const avgTargetPowerW =
    cumulativeSimSec > 0 ? Math.round(totalWorkJoules / cumulativeSimSec) : Math.round(baseTargetPower);
  const normalizedTargetPowerW =
    cumulativeSimSec > 0
      ? Math.max(avgTargetPowerW, Math.round(Math.pow(sumFourthPowerSec / cumulativeSimSec, 0.25)))
      : avgTargetPowerW;
  const targetIf = Number((normalizedTargetPowerW / ftp).toFixed(2));
  const estimatedTss = Math.round(((cumulativeSimSec * normalizedTargetPowerW * targetIf) / (ftp * 3600)) * 100);
  const estimatedWorkKj = Math.round(totalWorkJoules / 1000);
  const hours = cumulativeSimSec / 3600;
  const carbsPerHour = targetIf >= 0.85 ? 80 : targetIf >= 0.75 ? 65 : 50;
  const estimatedCarbsGrams = Math.round(hours * carbsPerHour);

  const activeStats = hasRealTimestamps ? computeActiveTrackStats(points) : null;
  const actualTotalTimeSec =
    activeStats && activeStats.activeDurationSeconds > 0
      ? Math.round(activeStats.activeDurationSeconds)
      : hasRealTimestamps && firstTimeMs !== null && lastTimeMs !== null
      ? Math.round((lastTimeMs - firstTimeMs) / 1000)
      : track.duration && track.duration > 60
      ? Math.round(track.duration)
      : null;

  const totalTimeSavedSec =
    actualTotalTimeSec !== null ? actualTotalTimeSec - cumulativeSimSec : null;

  return {
    totalDistanceKm: Number(cumDistKm.toFixed(1)),
    simulatedTotalTimeSec: cumulativeSimSec,
    actualTotalTimeSec,
    totalTimeSavedSec,
    avgTargetPowerW,
    normalizedTargetPowerW,
    targetIf,
    estimatedTss,
    estimatedWorkKj,
    estimatedCarbsGrams,
    minWbalPct,
    splits
  };
}

export interface RunningPacingSimulationOptions {
  criticalPaceSecKm: number; // e.g., 270 = 4:30 min/km
  dPrimeMeters?: number; // default 200m
  strategy: PacingStrategyMode;
  targetEffortPct: number; // e.g., 88 means 88% of Critical Speed
  subType?: 'road' | 'trail';
  segmentLengthKm?: number;
}

export interface RunningPacingSegmentSplit {
  segmentIndex: number;
  startKm: number;
  endKm: number;
  distanceKm: number;
  startEleM: number;
  endEleM: number;
  ascentM: number;
  descentM: number;
  avgGradePct: number;
  terrainType: 'climb' | 'flat' | 'descent';
  targetGapPaceFormatted: string;
  targetFlatPaceFormatted: string;
  targetEffortPctCs: number;
  simulatedSpeedKmh: number;
  segmentTimeSec: number;
  cumulativeTimeSec: number;
  actualCumulativeTimeSec: number | null;
  timeDeltaSec: number | null;
  endDbalPct: number;
  nutritionCue: string | null;
  lat: number;
  lng: number;
}

export interface RunningPacingSimulationResult {
  totalDistanceKm: number;
  simulatedTotalTimeSec: number;
  actualTotalTimeSec: number | null;
  totalTimeSavedSec: number | null;
  avgTargetPaceFormatted: string;
  avgGapPaceFormatted: string;
  targetIf: number;
  estimatedRtss: number;
  estimatedCarbsGrams: number;
  minDbalPct: number;
  splits: RunningPacingSegmentSplit[];
}

export function runRunningPacingSimulation(
  track: GPXTrack,
  options: RunningPacingSimulationOptions
): RunningPacingSimulationResult {
  const points = track.points || [];
  const csPaceSec = Math.max(150, Math.min(600, options.criticalPaceSecKm || 270));
  const csMs = 1000 / csPaceSec;
  const dPrimeM = Math.max(60, Math.min(600, options.dPrimeMeters || 200));
  const targetRatio = Math.max(0.6, Math.min(1.12, (options.targetEffortPct || 88) / 100));
  const baseTargetGapMs = csMs * targetRatio;
  const trailPenalty = options.subType === 'trail' ? 0.90 : 1.0;

  const totalTrackKm = Math.max(0.1, track.distance || 1);
  const segLenKm =
    options.segmentLengthKm ||
    (totalTrackKm <= 15 ? 1 : totalTrackKm <= 45 ? 2.5 : 5);

  if (points.length < 2) {
    return {
      totalDistanceKm: 0,
      simulatedTotalTimeSec: 0,
      actualTotalTimeSec: null,
      totalTimeSavedSec: null,
      avgTargetPaceFormatted: formatPaceSeconds(1000 / baseTargetGapMs),
      avgGapPaceFormatted: formatPaceSeconds(1000 / baseTargetGapMs),
      targetIf: Number(targetRatio.toFixed(2)),
      estimatedRtss: 0,
      estimatedCarbsGrams: 0,
      minDbalPct: 100,
      splits: [],
    };
  }

  let currentDbalM = dPrimeM;
  let minDbalPct = 100;

  const firstTimeMs =
    points[0].time instanceof Date
      ? points[0].time.getTime()
      : points[0].time
      ? new Date(points[0].time).getTime()
      : null;
  const lastPt = points[points.length - 1];
  const lastTimeMs =
    lastPt.time instanceof Date
      ? lastPt.time.getTime()
      : lastPt.time
      ? new Date(lastPt.time).getTime()
      : null;
  const hasRealTimestamps =
    firstTimeMs !== null &&
    lastTimeMs !== null &&
    Number.isFinite(firstTimeMs) &&
    Number.isFinite(lastTimeMs) &&
    lastTimeMs > firstTimeMs + 60000;

  const medianDtSec = estimateMedianSamplingIntervalSec(points);
  const splits: RunningPacingSegmentSplit[] = [];
  let segStartKm = 0;
  let segStartEle = points[0].ele || 0;
  let segAscent = 0;
  let segDescent = 0;
  let cumDistKm = 0;
  let actualActiveSec = 0;
  let cumulativeSimSec = 0;
  let gapEquivDistM = 0;
  let sumFourthMsSec = 0;
  let lastNutritionMarkSec = 0;
  let microBuffer: Array<{ distKm: number; grade: number }> = [];
  let microDistKm = 0;
  let microStartEle = points[0].ele || 0;

  const flushRunSplit = (endEle: number, endLat: number, endLng: number) => {
    const currentSegKm = cumDistKm - segStartKm;
    if (currentSegKm <= 0.05) return;
    if (microDistKm > 0) {
      const mGrade = Math.max(-0.30, Math.min(0.30, (endEle - microStartEle) / (microDistKm * 1000)));
      microBuffer.push({ distKm: microDistKm, grade: mGrade });
      microDistKm = 0;
      microStartEle = endEle;
    }

    const avgGrade = (endEle - segStartEle) / (currentSegKm * 1000);
    const avgGradePct = Number((avgGrade * 100).toFixed(1));
    const progressRatio = cumDistKm / Math.max(0.1, totalTrackKm);

    let terrainType: RunningPacingSegmentSplit['terrainType'] = 'flat';
    if (avgGradePct >= 2.2) terrainType = 'climb';
    else if (avgGradePct <= -2.0) terrainType = 'descent';

    const chooseEffortMult = (gPct: number): number => {
      if (options.strategy === 'variable_climb') {
        if (gPct >= 7) return 1.08;
        if (gPct >= 3) return 1.04;
        if (gPct <= -4) return 0.88;
        if (gPct <= -2) return 0.94;
        return 1.0;
      }
      if (options.strategy === 'negative_split') {
        const ramp = 0.95 + 0.10 * progressRatio;
        return ramp * (gPct >= 2.2 ? 1.02 : 1.0);
      }
      return 1.0;
    };

    const bins = microBuffer.length > 0 ? microBuffer : [{ distKm: currentSegKm, grade: avgGrade }];
    let segSimSec = 0;
    let segGapEquivM = 0;
    let segGapMsSum = 0;

    for (const mb of bins) {
      let targetGapMs = baseTargetGapMs * chooseEffortMult(mb.grade * 100);
      if (targetGapMs > csMs) {
        const maxSustainableMs = csMs + (currentDbalM * 0.65) / 240;
        targetGapMs = Math.min(targetGapMs, maxSustainableMs);
      }
      const gFactor = minettiGapFactor(mb.grade);
      const actualSpeedMs = Math.max(0.85, (targetGapMs / gFactor) * trailPenalty);
      const mbSec = Math.max(1, (mb.distKm * 1000) / actualSpeedMs);
      const effectiveGapMs = actualSpeedMs * gFactor;

      segSimSec += mbSec;
      segGapEquivM += mb.distKm * 1000 * gFactor;
      segGapMsSum += effectiveGapMs * mbSec;
      sumFourthMsSec += Math.pow(effectiveGapMs, 4) * mbSec;

      if (effectiveGapMs > csMs) {
        currentDbalM = Math.max(0, currentDbalM - (effectiveGapMs - csMs) * mbSec);
      } else {
        const dV = Math.max(0, csMs - effectiveGapMs);
        const tauD = 546 * Math.exp(-0.45 * dV) + 316;
        currentDbalM = dPrimeM - (dPrimeM - currentDbalM) * Math.exp(-mbSec / tauD);
      }
    }

    const segmentTimeSec = Math.max(1, Math.round(segSimSec));
    cumulativeSimSec += segmentTimeSec;
    gapEquivDistM += segGapEquivM;
    const avgSegActualMs = (currentSegKm * 1000) / segmentTimeSec;
    const avgSegGapMs = segGapMsSum / Math.max(1, segSimSec);
    const simulatedSpeedKmh = Number((avgSegActualMs * 3.6).toFixed(1));

    const endDbalPct = Math.max(0, Math.min(100, Math.round((currentDbalM / dPrimeM) * 100)));
    if (endDbalPct < minDbalPct) minDbalPct = endDbalPct;

    const actualCumulativeTimeSec = hasRealTimestamps ? Math.round(actualActiveSec) : null;
    const timeDeltaSec =
      actualCumulativeTimeSec !== null ? cumulativeSimSec - actualCumulativeTimeSec : null;

    let nutritionCue: string | null = null;
    if (cumulativeSimSec - lastNutritionMarkSec >= 1800) {
      nutritionCue = `${avgSegGapMs >= csMs * 0.92 ? 25 : 20}g Gel / KH + 150ml Wasser`;
      lastNutritionMarkSec = cumulativeSimSec;
    }

    splits.push({
      segmentIndex: splits.length + 1,
      startKm: Number(segStartKm.toFixed(1)),
      endKm: Number(cumDistKm.toFixed(1)),
      distanceKm: Number(currentSegKm.toFixed(2)),
      startEleM: Math.round(segStartEle),
      endEleM: Math.round(endEle),
      ascentM: Math.round(segAscent),
      descentM: Math.round(segDescent),
      avgGradePct,
      terrainType,
      targetGapPaceFormatted: formatPaceSeconds(1000 / Math.max(0.5, avgSegGapMs)),
      targetFlatPaceFormatted: formatPaceSeconds(1000 / Math.max(0.5, avgSegActualMs)),
      targetEffortPctCs: Math.round((avgSegGapMs / csMs) * 100),
      simulatedSpeedKmh,
      segmentTimeSec,
      cumulativeTimeSec: cumulativeSimSec,
      actualCumulativeTimeSec,
      timeDeltaSec,
      endDbalPct,
      nutritionCue,
      lat: endLat,
      lng: endLng,
    });

    segStartKm = cumDistKm;
    segStartEle = endEle;
    segAscent = 0;
    segDescent = 0;
    microBuffer = [];
  };

  let lastValidPt = points[0];
  for (let i = 1; i < points.length; i++) {
    const p1 = points[i - 1];
    const p2 = points[i];
    const dKm = calculateDistance(p1, p2);
    if (!Number.isFinite(dKm) || dKm <= 0) continue;

    if (hasRealTimestamps && p1.time && p2.time) {
      const t2 = p2.time instanceof Date ? p2.time.getTime() : new Date(p2.time).getTime();
      const t1 = p1.time instanceof Date ? p1.time.getTime() : new Date(p1.time).getTime();
      const dt = (t2 - t1) / 1000;
      if (dt > 0 && !isRecordingPauseGap(dt, dKm, medianDtSec)) {
        actualActiveSec += dt;
      }
    }

    cumDistKm += dKm;
    microDistKm += dKm;
    lastValidPt = p2;
    const ele2 = p2.ele || 0;
    const dEle = ele2 - (p1.ele || 0);
    if (dEle > 0) segAscent += dEle;
    else segDescent += Math.abs(dEle);

    if (microDistKm >= 0.25) {
      const mGrade = Math.max(-0.30, Math.min(0.30, (ele2 - microStartEle) / (microDistKm * 1000)));
      microBuffer.push({ distKm: microDistKm, grade: mGrade });
      microDistKm = 0;
      microStartEle = ele2;
    }

    if (cumDistKm - segStartKm >= segLenKm) {
      flushRunSplit(ele2, p2.lat, p2.lng);
    }
  }

  flushRunSplit(lastValidPt.ele || 0, lastValidPt.lat, lastValidPt.lng);

  const avgFlatMs = cumulativeSimSec > 0 ? (cumDistKm * 1000) / cumulativeSimSec : baseTargetGapMs;
  const avgGapMs = cumulativeSimSec > 0 ? gapEquivDistM / cumulativeSimSec : baseTargetGapMs;
  const ngpMs = cumulativeSimSec > 0 ? Math.pow(sumFourthMsSec / cumulativeSimSec, 0.25) : avgGapMs;
  const targetIf = Number((ngpMs / csMs).toFixed(2));
  const estimatedRtss = Math.round(((cumulativeSimSec * ngpMs * targetIf) / (csMs * 3600)) * 100);
  const hours = cumulativeSimSec / 3600;
  const estimatedCarbsGrams = cumulativeSimSec > 2700 ? Math.round(hours * (targetIf >= 0.9 ? 65 : 50)) : 0;

  const activeStats = hasRealTimestamps ? computeActiveTrackStats(points) : null;
  const actualTotalTimeSec =
    activeStats && activeStats.activeDurationSeconds > 0
      ? Math.round(activeStats.activeDurationSeconds)
      : hasRealTimestamps && firstTimeMs !== null && lastTimeMs !== null
      ? Math.round((lastTimeMs - firstTimeMs) / 1000)
      : track.duration && track.duration > 60
      ? Math.round(track.duration)
      : null;

  return {
    totalDistanceKm: Number(cumDistKm.toFixed(1)),
    simulatedTotalTimeSec: cumulativeSimSec,
    actualTotalTimeSec,
    totalTimeSavedSec: actualTotalTimeSec !== null ? actualTotalTimeSec - cumulativeSimSec : null,
    avgTargetPaceFormatted: formatPaceSeconds(1000 / Math.max(0.5, avgFlatMs)),
    avgGapPaceFormatted: formatPaceSeconds(1000 / Math.max(0.5, avgGapMs)),
    targetIf,
    estimatedRtss,
    estimatedCarbsGrams,
    minDbalPct,
    splits,
  };
}

