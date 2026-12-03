import type { GPXTrack } from '../types';
import {
  calculateDistance,
  estimateMedianSamplingIntervalSec,
  isRecordingPauseGap
} from './gpxUtils';
import { resolveTrackPointSpeedsKmh } from '../domain/telemetry/pointMetricsEngine';
import { isFitTrackFile, resolveTrackCapabilities } from './trackTelemetryCapabilities';

export interface CyclingQuarterMetrics {
  quarter: 1 | 2 | 3 | 4;
  label: string; // Q1, Q2, Q3, Q4
  distanceKm: number;
  durationSec: number;
  avgSpeedKmh: number;
  avgPowerW: number | null;
  normalizedPowerW: number | null;
  variabilityIndex: number | null;
  workKj: number | null;
  avgWkg: number | null;
  avgHr: number | null;
  avgCadenceRpm: number | null;
  efficiencyFactor: number | null; // NP/HR (or AvgPower/HR, fallback Speed/HR)
  coastingSharePct: number;
  elevationGainM: number;
  elevationLossM: number;
}

export interface CyclingTerrainBand {
  id: 'flat' | 'rolling' | 'climb' | 'descent';
  label: string;
  distanceKm: number;
  timeSharePct: number;
  avgSpeedKmh: number;
  avgPowerW: number | null;
  avgWkg: number | null;
  avgCadenceRpm: number | null;
  avgHr: number | null;
}

export interface CyclingCadenceProfile {
  coastingPct: number; // moving > 5 km/h with cad < 20 rpm or power < 15 W
  grindingPct: number; // active pedaling < 70 rpm
  optimalPct: number; // active pedaling 70 - 95 rpm
  spinningPct: number; // active pedaling > 95 rpm
  avgActiveCadenceRpm: number | null;
}

export interface CyclingDeepMechanicsResult {
  hasData: boolean;
  hasPower: boolean;
  hasCadence: boolean;
  hasHr: boolean;
  hasRealElevation: boolean;
  avgSpeedKmh: number;
  avgPowerW: number | null;
  normalizedPowerW: number | null;
  variabilityIndex: number | null;
  intensityFactor: number | null;
  totalWorkKj: number | null;
  avgCadenceRpm: number | null;
  avgHr: number | null;
  efficiencyFactor: number | null;
  cadenceProfile: CyclingCadenceProfile;
  quarters: CyclingQuarterMetrics[];
  terrainBands: CyclingTerrainBand[];
  drift: {
    speedDriftPct: number | null; // Q4 vs Q1 speed %
    powerDriftPct: number | null; // Q4 vs Q1 power %
    npDriftPct: number | null; // Q4 vs Q1 NP %
    efDriftPct: number | null; // Q4 vs Q1 Efficiency Factor %
    cadenceDriftRpm: number | null; // Q4 - Q1 rpm
    coastingDeltaPct: number | null; // Q4 - Q1 coasting share %
  };
  diagnosisTitle: string;
  diagnosisDetail: string;
  diagnosisTone: 'emerald' | 'indigo' | 'amber' | 'rose';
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

/**
 * Computes 30-second rolling Normalized Power (Coggan 4th-power algorithm) on a list of segments.
 */
function computeSegmentNormalizedPower(
  segs: Array<{ dtSec: number; powerW: number | null }>
): number | null {
  const valid = segs.filter((s) => s.powerW !== null && Number.isFinite(s.powerW) && s.dtSec > 0);
  if (valid.length === 0) return null;

  let totalTime = 0;
  let weightedPowerSum = 0;
  for (const s of valid) {
    totalTime += s.dtSec;
    weightedPowerSum += (s.powerW as number) * s.dtSec;
  }
  if (totalTime <= 0) return null;
  const meanPower = weightedPowerSum / totalTime;
  if (totalTime < 30) return Math.round(meanPower);

  // Rolling 30s window average raised to 4th power
  let rollingTime = 0;
  let rollingWork = 0;
  const queue: Array<{ dt: number; p: number }> = [];
  let fourthPowerTimeSum = 0;
  let fourthPowerWeight = 0;

  for (const s of valid) {
    const p = Math.max(0, s.powerW as number);
    queue.push({ dt: s.dtSec, p });
    rollingTime += s.dtSec;
    rollingWork += p * s.dtSec;

    while (rollingTime > 30 && queue.length > 1) {
      const oldest = queue[0];
      if (rollingTime - oldest.dt >= 30) {
        rollingTime -= oldest.dt;
        rollingWork -= oldest.p * oldest.dt;
        queue.shift();
      } else {
        const excess = rollingTime - 30;
        oldest.dt -= excess;
        rollingTime -= excess;
        rollingWork -= oldest.p * excess;
        break;
      }
    }

    const rollingAvg = rollingTime > 0 ? rollingWork / rollingTime : p;
    fourthPowerTimeSum += Math.pow(rollingAvg, 4) * s.dtSec;
    fourthPowerWeight += s.dtSec;
  }

  if (fourthPowerWeight <= 0) return Math.round(meanPower);
  const np = Math.pow(fourthPowerTimeSum / fourthPowerWeight, 0.25);
  return Number.isFinite(np) && np > 0 ? Math.round(np) : Math.round(meanPower);
}

/**
 * Deep quarter-by-quarter cycling telemetry, Normalized Power / Variability Index progression,
 * Cadence & Coasting profile, and terrain-band performance breakdown.
 * Strictly sensor-gated: never fabricates power, cadence, or heart rate when sensors are absent.
 */
export function computeCyclingDeepMechanics(
  track: GPXTrack,
  options?: { riderWeightKg?: number; ftpWatts?: number }
): CyclingDeepMechanicsResult {
  const caps = resolveTrackCapabilities(track);
  const points = track.points || [];
  const riderWeightKg =
    options?.riderWeightKg && Number.isFinite(options.riderWeightKg) && options.riderWeightKg > 30
      ? options.riderWeightKg
      : 75;
  const ftpWatts =
    options?.ftpWatts && Number.isFinite(options.ftpWatts) && options.ftpWatts > 60
      ? options.ftpWatts
      : 250;

  const emptyResult: CyclingDeepMechanicsResult = {
    hasData: false,
    hasPower: false,
    hasCadence: false,
    hasHr: false,
    hasRealElevation: caps.hasRealElevation,
    avgSpeedKmh: 0,
    avgPowerW: null,
    normalizedPowerW: null,
    variabilityIndex: null,
    intensityFactor: null,
    totalWorkKj: null,
    avgCadenceRpm: null,
    avgHr: null,
    efficiencyFactor: null,
    cadenceProfile: {
      coastingPct: 0,
      grindingPct: 0,
      optimalPct: 0,
      spinningPct: 0,
      avgActiveCadenceRpm: null
    },
    quarters: [],
    terrainBands: [],
    drift: {
      speedDriftPct: null,
      powerDriftPct: null,
      npDriftPct: null,
      efDriftPct: null,
      cadenceDriftRpm: null,
      coastingDeltaPct: null
    },
    diagnosisTitle: 'Keine Radsport-Tiefendaten',
    diagnosisDetail: 'Für die Quartals- und Ermüdungsdrift-Analyse werden mindestens 2,0 km Fahrstrecke benötigt.',
    diagnosisTone: 'indigo'
  };

  if (points.length < 8) return emptyResult;

  const resolvedSpeedsKmh = resolveTrackPointSpeedsKmh(points, {
    isFitFile: isFitTrackFile(track),
    activityType: 'cycling',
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

  interface Segment {
    cumDistM: number;
    stepDistM: number;
    dtSec: number;
    speedKmh: number;
    gradePct: number;
    eleDiff: number;
    hr: number | null;
    cadRpm: number | null;
    powerW: number | null;
  }

  const segments: Segment[] = [];
  let cumDistM = 0;
  const fallbackSpeedKmh =
    track.distance > 0 && track.duration > 0
      ? track.distance / (track.duration / 3600)
      : 25;

  const pointCumDistsM = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    const pA = points[i - 1];
    const pB = points[i];
    const d =
      Number.isFinite(pA.lat) && Number.isFinite(pA.lng) && Number.isFinite(pB.lat) && Number.isFinite(pB.lng)
        ? calculateDistance(pA, pB) * 1000
        : 0;
    pointCumDistsM[i] = pointCumDistsM[i - 1] + (Number.isFinite(d) && d >= 0 ? d : 0);
  }

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    if (
      !Number.isFinite(prev.lat) ||
      !Number.isFinite(prev.lng) ||
      !Number.isFinite(curr.lat) ||
      !Number.isFinite(curr.lng)
    ) {
      continue;
    }

    const stepDistM = pointCumDistsM[i] - pointCumDistsM[i - 1];
    let dtSec = 0;
    if (hasTimestamps && times[i] !== null && times[i - 1] !== null) {
      dtSec = Math.max(0, (times[i]! - times[i - 1]!) / 1000);
      if (isRecordingPauseGap(dtSec, stepDistM / 1000, medianDt)) continue;
      if (dtSec > 60) dtSec = medianDt;
    } else {
      const spKmh = resolvedSpeedsKmh[i] || fallbackSpeedKmh;
      dtSec = stepDistM > 0 && spKmh > 1.8 ? (stepDistM / 1000 / spKmh) * 3600 : medianDt;
    }

    if (dtSec <= 0 || (stepDistM < 0.3 && dtSec > 1) || (stepDistM > 500 && dtSec < 3)) continue;

    const rawSpeedKmh = (stepDistM / 1000 / dtSec) * 3600;
    if (rawSpeedKmh < 2.2) continue; // exclude stationary / walk pauses

    cumDistM += stepDistM;
    const speedKmh = Math.max(
      2.5,
      Math.min(95, resolvedSpeedsKmh[i] && resolvedSpeedsKmh[i]! > 2 ? resolvedSpeedsKmh[i]! : rawSpeedKmh)
    );

    const eleDiff = caps.hasRealElevation ? eles[i] - eles[i - 1] : 0;
    let gradeDecimal = 0;
    if (caps.hasRealElevation && stepDistM >= 1.5) {
      let lo = i - 1;
      let hi = i;
      while (lo > 0 && pointCumDistsM[hi] - pointCumDistsM[lo] < 20) lo--;
      while (hi < points.length - 1 && pointCumDistsM[hi] - pointCumDistsM[lo] < 20) hi++;
      const spanM = pointCumDistsM[hi] - pointCumDistsM[lo];
      if (spanM >= 10) {
        gradeDecimal = Math.max(-0.35, Math.min(0.35, (eles[hi] - eles[lo]) / spanM));
      }
    }
    const gradePct = Math.max(-30, Math.min(30, gradeDecimal * 100));

    const hrRaw = caps.hasHeartRate ? Number(curr.hr ?? prev.hr) : NaN;
    const hr = Number.isFinite(hrRaw) && hrRaw >= 40 && hrRaw <= 230 ? hrRaw : null;

    const cadRaw = caps.hasCadence ? Number(curr.cadence ?? prev.cadence) : NaN;
    const cadRpm = Number.isFinite(cadRaw) && cadRaw >= 0 && cadRaw <= 210 ? cadRaw : null;

    const pwrRaw = caps.hasNativePower ? Number(curr.power ?? prev.power) : NaN;
    const powerW = Number.isFinite(pwrRaw) && pwrRaw >= 0 && pwrRaw <= 2500 ? pwrRaw : null;

    segments.push({
      cumDistM,
      stepDistM,
      dtSec,
      speedKmh,
      gradePct,
      eleDiff,
      hr,
      cadRpm,
      powerW
    });
  }

  if (segments.length < 8 || cumDistM < 1500) {
    return emptyResult;
  }

  const computeCadenceBreakdown = (segs: Segment[]): CyclingCadenceProfile => {
    let totalTrackedSec = 0;
    let coastingSec = 0;
    let grindingSec = 0;
    let optimalSec = 0;
    let spinningSec = 0;
    let activeCadSum = 0;
    let activeCadWeight = 0;

    for (const s of segs) {
      const hasCad = s.cadRpm !== null;
      const hasPwr = s.powerW !== null;
      if (!hasCad && !hasPwr) continue;

      totalTrackedSec += s.dtSec;
      const isCoasting =
        s.speedKmh >= 5 &&
        ((hasCad && (s.cadRpm as number) < 25) ||
          (!hasCad && hasPwr && (s.powerW as number) < 15));

      if (isCoasting) {
        coastingSec += s.dtSec;
      } else if (hasCad && (s.cadRpm as number) >= 25) {
        const rpm = s.cadRpm as number;
        activeCadSum += rpm * s.dtSec;
        activeCadWeight += s.dtSec;
        if (rpm < 70) grindingSec += s.dtSec;
        else if (rpm <= 95) optimalSec += s.dtSec;
        else spinningSec += s.dtSec;
      }
    }

    if (totalTrackedSec <= 0) {
      return {
        coastingPct: 0,
        grindingPct: 0,
        optimalPct: 0,
        spinningPct: 0,
        avgActiveCadenceRpm: null
      };
    }

    return {
      coastingPct: Number(((coastingSec / totalTrackedSec) * 100).toFixed(1)),
      grindingPct: Number(((grindingSec / totalTrackedSec) * 100).toFixed(1)),
      optimalPct: Number(((optimalSec / totalTrackedSec) * 100).toFixed(1)),
      spinningPct: Number(((spinningSec / totalTrackedSec) * 100).toFixed(1)),
      avgActiveCadenceRpm: activeCadWeight > 0 ? Math.round(activeCadSum / activeCadWeight) : null
    };
  };

  const aggregateBucket = (segs: Segment[]) => {
    let distM = 0;
    let timeSec = 0;
    let hrSum = 0;
    let hrWeight = 0;
    let cadSum = 0;
    let cadWeight = 0;
    let pwrSum = 0;
    let pwrWeight = 0;
    let gainM = 0;
    let lossM = 0;

    for (const s of segs) {
      distM += s.stepDistM;
      timeSec += s.dtSec;
      if (s.eleDiff > 0) gainM += s.eleDiff;
      else lossM += Math.abs(s.eleDiff);

      if (s.hr !== null) {
        hrSum += s.hr * s.dtSec;
        hrWeight += s.dtSec;
      }
      if (s.cadRpm !== null && s.cadRpm >= 25) {
        cadSum += s.cadRpm * s.dtSec;
        cadWeight += s.dtSec;
      }
      if (s.powerW !== null) {
        pwrSum += s.powerW * s.dtSec;
        pwrWeight += s.dtSec;
      }
    }

    const avgSpeedKmh = timeSec > 0 ? Number(((distM / 1000) / (timeSec / 3600)).toFixed(1)) : 0;
    const avgHr = hrWeight > 0 ? Math.round(hrSum / hrWeight) : null;
    const avgCadenceRpm = cadWeight > 0 ? Math.round(cadSum / cadWeight) : null;
    const avgPowerW = pwrWeight > 0 ? Math.round(pwrSum / pwrWeight) : null;
    const normalizedPowerW = pwrWeight > 0 ? computeSegmentNormalizedPower(segs) : null;
    const variabilityIndex =
      normalizedPowerW !== null && avgPowerW !== null && avgPowerW > 0
        ? Number((normalizedPowerW / avgPowerW).toFixed(2))
        : null;
    const workKj = pwrWeight > 0 ? Math.round(pwrSum / 1000) : null;
    const avgWkg =
      avgPowerW !== null && riderWeightKg > 0
        ? Number((avgPowerW / riderWeightKg).toFixed(2))
        : null;

    // Efficiency factor: prefer NP / HR (or AvgPower / HR), fallback to (SpeedKmh / HR) * 10
    let efficiencyFactor: number | null = null;
    if (avgHr !== null && avgHr > 50) {
      if (normalizedPowerW !== null && normalizedPowerW > 0) {
        efficiencyFactor = Number((normalizedPowerW / avgHr).toFixed(2));
      } else if (avgPowerW !== null && avgPowerW > 0) {
        efficiencyFactor = Number((avgPowerW / avgHr).toFixed(2));
      } else if (avgSpeedKmh > 0) {
        efficiencyFactor = Number(((avgSpeedKmh / avgHr) * 10).toFixed(2));
      }
    }

    const cadBreakdown = computeCadenceBreakdown(segs);

    return {
      distM,
      timeSec,
      avgSpeedKmh,
      avgHr,
      avgCadenceRpm,
      avgPowerW,
      normalizedPowerW,
      variabilityIndex,
      workKj,
      avgWkg,
      efficiencyFactor,
      coastingSharePct: cadBreakdown.coastingPct,
      cadBreakdown,
      gainM: Math.round(gainM),
      lossM: Math.round(lossM)
    };
  };

  const overall = aggregateBucket(segments);
  const qSizeM = cumDistM / 4;

  const quarters: CyclingQuarterMetrics[] = ([1, 2, 3, 4] as const).map((q) => {
    const startM = (q - 1) * qSizeM;
    const endM = q * qSizeM;
    const qSegs = segments.filter((s) => s.cumDistM > startM && s.cumDistM <= endM + (q === 4 ? 1 : 0));
    const agg = aggregateBucket(qSegs);
    return {
      quarter: q,
      label: `Q${q}`,
      distanceKm: Number((agg.distM / 1000).toFixed(2)),
      durationSec: Math.round(agg.timeSec),
      avgSpeedKmh: agg.avgSpeedKmh,
      avgPowerW: agg.avgPowerW,
      normalizedPowerW: agg.normalizedPowerW,
      variabilityIndex: agg.variabilityIndex,
      workKj: agg.workKj,
      avgWkg: agg.avgWkg,
      avgHr: agg.avgHr,
      avgCadenceRpm: agg.avgCadenceRpm,
      efficiencyFactor: agg.efficiencyFactor,
      coastingSharePct: agg.coastingSharePct,
      elevationGainM: agg.gainM,
      elevationLossM: agg.lossM
    };
  });

  // Terrain bands
  const flatSegs = segments.filter((s) => s.gradePct >= -2 && s.gradePct <= 2);
  const rollingSegs = segments.filter((s) => s.gradePct > 2 && s.gradePct <= 5);
  const climbSegs = segments.filter((s) => s.gradePct > 5);
  const descentSegs = segments.filter((s) => s.gradePct < -2);

  const terrainDefs: Array<{ id: CyclingTerrainBand['id']; label: string; segs: Segment[] }> = [
    { id: 'flat', label: 'Flach (-2% bis +2%)', segs: flatSegs },
    { id: 'rolling', label: 'Wellig / Roller (+2% bis +5%)', segs: rollingSegs },
    { id: 'climb', label: 'Anstieg (> +5%)', segs: climbSegs },
    { id: 'descent', label: 'Abfahrt (< -2%)', segs: descentSegs }
  ];

  const terrainBands: CyclingTerrainBand[] = terrainDefs
    .map((td) => {
      const agg = aggregateBucket(td.segs);
      return {
        id: td.id,
        label: td.label,
        distanceKm: Number((agg.distM / 1000).toFixed(2)),
        timeSharePct: overall.timeSec > 0 ? Math.round((agg.timeSec / overall.timeSec) * 100) : 0,
        avgSpeedKmh: agg.avgSpeedKmh,
        avgPowerW: agg.avgPowerW,
        avgWkg: agg.avgWkg,
        avgCadenceRpm: agg.avgCadenceRpm,
        avgHr: agg.avgHr
      };
    })
    .filter((b) => b.distanceKm >= 0.1);

  const q1 = quarters[0];
  const q4 = quarters[3];

  const speedDriftPct =
    q1.avgSpeedKmh > 0 && q4.avgSpeedKmh > 0
      ? Number((((q4.avgSpeedKmh - q1.avgSpeedKmh) / q1.avgSpeedKmh) * 100).toFixed(1))
      : null;

  const powerDriftPct =
    q1.avgPowerW && q4.avgPowerW
      ? Number((((q4.avgPowerW - q1.avgPowerW) / q1.avgPowerW) * 100).toFixed(1))
      : null;

  const npDriftPct =
    q1.normalizedPowerW && q4.normalizedPowerW
      ? Number((((q4.normalizedPowerW - q1.normalizedPowerW) / q1.normalizedPowerW) * 100).toFixed(1))
      : null;

  const efDriftPct =
    q1.efficiencyFactor && q4.efficiencyFactor
      ? Number((((q4.efficiencyFactor - q1.efficiencyFactor) / q1.efficiencyFactor) * 100).toFixed(1))
      : null;

  const cadenceDriftRpm =
    q1.avgCadenceRpm !== null && q4.avgCadenceRpm !== null
      ? q4.avgCadenceRpm - q1.avgCadenceRpm
      : null;

  const coastingDeltaPct =
    overall.avgCadenceRpm !== null || overall.avgPowerW !== null
      ? Number((q4.coastingSharePct - q1.coastingSharePct).toFixed(1))
      : null;

  const intensityFactor =
    overall.normalizedPowerW !== null && ftpWatts > 0
      ? Number((overall.normalizedPowerW / ftpWatts).toFixed(2))
      : null;

  // Diagnostic synthesis
  let diagnosisTitle = 'Konstante Radsport-Effizienz über alle 4 Viertel';
  let diagnosisDetail =
    'Leistungsabgabe, Trittfrequenz und aerobe Ökonomie bleiben vom ersten bis zum letzten Streckenviertel stabil.';
  let diagnosisTone: 'emerald' | 'indigo' | 'amber' | 'rose' = 'emerald';

  if (powerDriftPct !== null && powerDriftPct <= -10) {
    diagnosisTitle = 'Spürbarer Leistungsabfall im Schlussviertel (Q4)';
    diagnosisDetail = `Deine Durchschnittsleistung sinkt von Q1 (${q1.avgPowerW} W) auf Q4 (${q4.avgPowerW} W) um ${Math.abs(powerDriftPct)}% ab. Kontrolliere das Anfangs-Pacing in Q1 auf maximal ${Math.round((q1.avgPowerW || 200) * 0.94)} W und erhöhe die Kohlenhydratzufuhr ab Stunde 1.`;
    diagnosisTone = powerDriftPct <= -15 ? 'rose' : 'amber';
  } else if (efDriftPct !== null && efDriftPct <= -7) {
    diagnosisTitle = 'Aerobe Entkopplung in Q4 (Efficiency Factor Drift)';
    diagnosisDetail = `Der Efficiency Factor fällt von Q1 (${q1.efficiencyFactor}) auf Q4 (${q4.efficiencyFactor}) um ${Math.abs(efDriftPct)}% ab — für dieselbe Leistung bzw. Geschwindigkeit steigt die Herzfrequenz im Finale deutlich an.`;
    diagnosisTone = efDriftPct <= -11 ? 'rose' : 'amber';
  } else if (overall.variabilityIndex !== null && overall.variabilityIndex >= 1.12) {
    diagnosisTitle = `Ungleichmäßige Leistungsverteilung (VI ${overall.variabilityIndex.toFixed(2)})`;
    diagnosisDetail = `Normalized Power (${overall.normalizedPowerW} W) liegt ${Math.round((overall.variabilityIndex - 1) * 100)}% über der Durchschnittsleistung (${overall.avgPowerW} W). Häufige Antritte und Rollphasen (${overall.cadBreakdown.coastingPct}% Coasting) kosten überproportional viel Glykogen.`;
    diagnosisTone = 'amber';
  } else if (overall.cadBreakdown.grindingPct >= 35 && overall.avgCadenceRpm !== null) {
    diagnosisTitle = `Hoher Krafteinsatz / Niedrige Kadenz (${overall.cadBreakdown.grindingPct}% < 70 rpm)`;
    diagnosisDetail = `Über ein Drittel der Tretzeit fand unter 70 rpm statt (Ø ${overall.avgCadenceRpm} rpm). Ein leichterer Gang am Berg schont die schnelle Muskulatur (Typ-II-Fasern) für das Finale.`;
    diagnosisTone = 'indigo';
  } else if (powerDriftPct !== null && powerDriftPct >= 3) {
    diagnosisTitle = 'Starkes Finale (Negativer Power-Split in Q4)';
    diagnosisDetail = `Im letzten Viertel konntest du die Leistung gegenüber Q1 um +${powerDriftPct}% steigern (${q1.avgPowerW} W → ${q4.avgPowerW} W) — exzellente Dauerleistungsfähigkeit (Durability).`;
    diagnosisTone = 'emerald';
  }

  return {
    hasData: true,
    hasPower: overall.avgPowerW !== null,
    hasCadence: overall.avgCadenceRpm !== null,
    hasHr: overall.avgHr !== null,
    hasRealElevation: caps.hasRealElevation,
    avgSpeedKmh: overall.avgSpeedKmh,
    avgPowerW: overall.avgPowerW,
    normalizedPowerW: overall.normalizedPowerW,
    variabilityIndex: overall.variabilityIndex,
    intensityFactor,
    totalWorkKj: overall.workKj,
    avgCadenceRpm: overall.avgCadenceRpm,
    avgHr: overall.avgHr,
    efficiencyFactor: overall.efficiencyFactor,
    cadenceProfile: overall.cadBreakdown,
    quarters,
    terrainBands,
    drift: {
      speedDriftPct,
      powerDriftPct,
      npDriftPct,
      efDriftPct,
      cadenceDriftRpm,
      coastingDeltaPct
    },
    diagnosisTitle,
    diagnosisDetail,
    diagnosisTone
  };
}
