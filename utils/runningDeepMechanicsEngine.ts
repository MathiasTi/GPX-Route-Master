import type { GPXTrack } from '../types';
import {
  calculateDistance,
  estimateMedianSamplingIntervalSec,
  isRecordingPauseGap
} from './gpxUtils';
import { resolveTrackPointSpeedsKmh } from '../domain/telemetry/pointMetricsEngine';
import { formatPaceSeconds, minettiGapFactor } from './runningMetricsEngine';
import { isFitTrackFile, resolveTrackCapabilities } from './trackTelemetryCapabilities';

export interface RunningQuarterMetrics {
  quarter: 1 | 2 | 3 | 4;
  label: string; // Q1, Q2, Q3, Q4
  distanceKm: number;
  durationSec: number;
  avgPaceSecKm: number | null;
  avgPaceFormatted: string;
  avgGapPaceSecKm: number | null;
  avgGapPaceFormatted: string;
  avgHr: number | null;
  avgCadenceSpm: number | null;
  avgStrideLengthM: number | null;
  cardiacCostBeatsPerKm: number | null; // avgHr * (paceSecKm / 60)
  elevationGainM: number;
  elevationLossM: number;
}

export interface RunningTerrainBand {
  id: 'uphill' | 'flat' | 'downhill';
  label: string;
  distanceKm: number;
  sharePct: number;
  avgPaceFormatted: string;
  avgGapPaceFormatted: string;
  avgCadenceSpm: number | null;
  avgStrideLengthM: number | null;
  avgHr: number | null;
}

export interface RunningDeepMechanicsResult {
  hasData: boolean;
  hasCadence: boolean;
  hasHr: boolean;
  hasRealElevation: boolean;
  avgPaceFormatted: string;
  avgGapPaceFormatted: string;
  gapSavingsSecPerKm: number | null; // negative means terrain made run harder than flat
  avgCadenceSpm: number | null;
  avgStrideLengthM: number | null;
  avgCardiacCostBeatsPerKm: number | null;
  quarters: RunningQuarterMetrics[];
  terrainBands: RunningTerrainBand[];
  drift: {
    paceDriftPct: number | null; // positive = Q4 slower than Q1
    gapDriftPct: number | null; // positive = Q4 GAP slower than Q1 GAP
    cadenceDriftSpm: number | null; // Q4 - Q1
    cadenceDriftPct: number | null;
    strideLengthDriftCm: number | null; // (Q4 - Q1) * 100
    strideLengthDriftPct: number | null;
    cardiacCostDriftPct: number | null; // positive = more heartbeats per km in Q4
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
 * Deep quarter-by-quarter running mechanics, Minetti GAP terrain breakdown,
 * cadence & stride-length fatigue drift, and cardiac cost (beats/km) analysis.
 */
export function computeRunningDeepMechanics(track: GPXTrack): RunningDeepMechanicsResult {
  const caps = resolveTrackCapabilities(track);
  const points = track.points || [];

  const emptyResult: RunningDeepMechanicsResult = {
    hasData: false,
    hasCadence: false,
    hasHr: false,
    hasRealElevation: caps.hasRealElevation,
    avgPaceFormatted: '--:--',
    avgGapPaceFormatted: '--:--',
    gapSavingsSecPerKm: null,
    avgCadenceSpm: null,
    avgStrideLengthM: null,
    avgCardiacCostBeatsPerKm: null,
    quarters: [],
    terrainBands: [],
    drift: {
      paceDriftPct: null,
      gapDriftPct: null,
      cadenceDriftSpm: null,
      cadenceDriftPct: null,
      strideLengthDriftCm: null,
      strideLengthDriftPct: null,
      cardiacCostDriftPct: null
    },
    diagnosisTitle: 'Keine Laufmechanik-Daten',
    diagnosisDetail: 'Für die Quartals- und Ermüdungsdrift-Analyse werden mindestens 800 m Laufstrecke benötigt.',
    diagnosisTone: 'indigo'
  };

  if (points.length < 8) return emptyResult;

  const resolvedSpeedsKmh = resolveTrackPointSpeedsKmh(points, {
    isFitFile: isFitTrackFile(track),
    activityType: 'running',
    trackDistanceKm: track.distance,
    trackDurationSec: track.duration
  });

  const medianDt = estimateMedianSamplingIntervalSec(points);
  const times = points.map((p) => parseTimeMs(p.time));
  const hasTimestamps = times.filter((t) => t !== null).length >= Math.max(4, points.length * 0.6);

  // Smooth elevation (±3)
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

  // Detect whether cadence is stored as full cycles (e.g. 85 rpm) vs total steps/min (170 spm)
  const rawCads = points
    .map((p) => Number(p.cadence))
    .filter((c) => Number.isFinite(c) && c >= 40 && c <= 240);
  const medianRawCad =
    rawCads.length > 0 ? [...rawCads].sort((a, b) => a - b)[Math.floor(rawCads.length / 2)] : 0;
  const cadMultiplier = medianRawCad > 0 && medianRawCad < 120 ? 2 : 1;

  interface Segment {
    cumDistM: number;
    stepDistM: number;
    dtSec: number;
    speedMs: number;
    gapSpeedMs: number;
    gradePct: number;
    eleDiff: number;
    hr: number | null;
    cadSpm: number | null;
  }

  const segments: Segment[] = [];
  let cumDistM = 0;
  const fallbackSpeedMs =
    track.distance > 0 && track.duration > 0
      ? (track.distance * 1000) / track.duration
      : 3.1;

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
      const spMs = resolvedSpeedsKmh[i] ? resolvedSpeedsKmh[i]! / 3.6 : fallbackSpeedMs;
      dtSec = stepDistM > 0 && spMs > 0.5 ? stepDistM / spMs : medianDt;
    }

    if (dtSec <= 0 || (stepDistM < 0.25 && dtSec > 1) || (stepDistM > 250 && dtSec < 3)) continue;

    cumDistM += stepDistM;
    const rawStepSpeedMs = stepDistM / dtSec;
    const haversineSpeedMs = Math.max(0.5, Math.min(8.0, rawStepSpeedMs));
    const speedMs = Math.max(
      0.5,
      Math.min(
        8.0,
        resolvedSpeedsKmh[i] ? resolvedSpeedsKmh[i]! / 3.6 : rawStepSpeedMs
      )
    );
    const eleDiff = caps.hasRealElevation ? eles[i] - eles[i - 1] : 0;
    let gradeDecimal = 0;
    if (caps.hasRealElevation && stepDistM >= 1.5) {
      let lo = i - 1;
      let hi = i;
      while (lo > 0 && pointCumDistsM[hi] - pointCumDistsM[lo] < 15) lo--;
      while (hi < points.length - 1 && pointCumDistsM[hi] - pointCumDistsM[lo] < 15) hi++;
      const spanM = pointCumDistsM[hi] - pointCumDistsM[lo];
      if (spanM >= 8) {
        gradeDecimal = Math.max(-0.35, Math.min(0.35, (eles[hi] - eles[lo]) / spanM));
      }
    }
    const gradePct = Math.max(-30, Math.min(30, gradeDecimal * 100));
    const gapSpeedMs = Math.min(8.5, haversineSpeedMs * (caps.hasRealElevation ? minettiGapFactor(gradeDecimal) : 1.0));

    const hrRaw = Number(curr.hr);
    const hr = Number.isFinite(hrRaw) && hrRaw >= 45 && hrRaw <= 230 ? hrRaw : null;
    const cadRaw = Number(curr.cadence);
    const cadSpm =
      Number.isFinite(cadRaw) && cadRaw >= 40 && cadRaw <= 240
        ? Math.min(240, cadRaw * cadMultiplier)
        : null;

    segments.push({
      cumDistM,
      stepDistM,
      dtSec,
      speedMs,
      gapSpeedMs,
      gradePct,
      eleDiff,
      hr,
      cadSpm
    });
  }

  if (segments.length < 8 || cumDistM < 800) {
    return emptyResult;
  }

  const aggregateBucket = (segs: Segment[]) => {
    let distM = 0;
    let timeSec = 0;
    let gapDistEquivM = 0;
    let hrSum = 0;
    let hrWeight = 0;
    let cadSum = 0;
    let cadWeight = 0;
    let strideSum = 0;
    let strideWeight = 0;
    let gainM = 0;
    let lossM = 0;

    for (const s of segs) {
      distM += s.stepDistM;
      timeSec += s.dtSec;
      gapDistEquivM += s.gapSpeedMs * s.dtSec;
      if (s.eleDiff > 0) gainM += s.eleDiff;
      else lossM += Math.abs(s.eleDiff);

      if (s.hr !== null) {
        hrSum += s.hr * s.dtSec;
        hrWeight += s.dtSec;
      }
      if (s.cadSpm !== null && s.cadSpm >= 110) {
        cadSum += s.cadSpm * s.dtSec;
        cadWeight += s.dtSec;
        const strideM = s.speedMs / (s.cadSpm / 60);
        if (strideM >= 0.45 && strideM <= 2.4) {
          strideSum += strideM * s.dtSec;
          strideWeight += s.dtSec;
        }
      }
    }

    const avgPaceSecKm = distM >= 50 && timeSec > 0 ? Math.round((timeSec / distM) * 1000) : null;
    const avgGapPaceSecKm =
      gapDistEquivM >= 50 && timeSec > 0 ? Math.round((timeSec / gapDistEquivM) * 1000) : null;
    const avgHr = hrWeight > 0 ? Math.round(hrSum / hrWeight) : null;
    const avgCadenceSpm = cadWeight > 0 ? Math.round(cadSum / cadWeight) : null;
    const avgStrideLengthM =
      strideWeight > 0 ? Number((strideSum / strideWeight).toFixed(2)) : null;
    const cardiacCostBeatsPerKm =
      avgHr !== null && avgPaceSecKm !== null
        ? Math.round((avgHr * avgPaceSecKm) / 60)
        : null;

    return {
      distM,
      timeSec,
      avgPaceSecKm,
      avgGapPaceSecKm,
      avgHr,
      avgCadenceSpm,
      avgStrideLengthM,
      cardiacCostBeatsPerKm,
      gainM: Math.round(gainM),
      lossM: Math.round(lossM)
    };
  };

  const overall = aggregateBucket(segments);
  const qSizeM = cumDistM / 4;

  const quarters: RunningQuarterMetrics[] = ([1, 2, 3, 4] as const).map((q) => {
    const startM = (q - 1) * qSizeM;
    const endM = q * qSizeM;
    const qSegs = segments.filter((s) => s.cumDistM > startM && s.cumDistM <= endM + (q === 4 ? 1 : 0));
    const agg = aggregateBucket(qSegs);
    return {
      quarter: q,
      label: `Q${q}`,
      distanceKm: Number((agg.distM / 1000).toFixed(2)),
      durationSec: Math.round(agg.timeSec),
      avgPaceSecKm: agg.avgPaceSecKm,
      avgPaceFormatted: formatPaceSeconds(agg.avgPaceSecKm),
      avgGapPaceSecKm: agg.avgGapPaceSecKm,
      avgGapPaceFormatted: formatPaceSeconds(agg.avgGapPaceSecKm),
      avgHr: agg.avgHr,
      avgCadenceSpm: agg.avgCadenceSpm,
      avgStrideLengthM: agg.avgStrideLengthM,
      cardiacCostBeatsPerKm: agg.cardiacCostBeatsPerKm,
      elevationGainM: agg.gainM,
      elevationLossM: agg.lossM
    };
  });

  // Terrain breakdown
  const uphillSegs = segments.filter((s) => s.gradePct > 3);
  const flatSegs = segments.filter((s) => s.gradePct >= -3 && s.gradePct <= 3);
  const downhillSegs = segments.filter((s) => s.gradePct < -3);

  const terrainDefs: Array<{ id: 'uphill' | 'flat' | 'downhill'; label: string; segs: Segment[] }> = [
    { id: 'uphill', label: 'Bergauf (> +3%)', segs: uphillSegs },
    { id: 'flat', label: 'Flach (-3% bis +3%)', segs: flatSegs },
    { id: 'downhill', label: 'Bergab (< -3%)', segs: downhillSegs }
  ];

  const terrainBands: RunningTerrainBand[] = terrainDefs
    .map((td) => {
      const agg = aggregateBucket(td.segs);
      return {
        id: td.id,
        label: td.label,
        distanceKm: Number((agg.distM / 1000).toFixed(2)),
        sharePct: cumDistM > 0 ? Math.round((agg.distM / cumDistM) * 100) : 0,
        avgPaceFormatted: formatPaceSeconds(agg.avgPaceSecKm),
        avgGapPaceFormatted: formatPaceSeconds(agg.avgGapPaceSecKm),
        avgCadenceSpm: agg.avgCadenceSpm,
        avgStrideLengthM: agg.avgStrideLengthM,
        avgHr: agg.avgHr
      };
    })
    .filter((b) => b.distanceKm >= 0.05);

  const q1 = quarters[0];
  const q4 = quarters[3];

  const paceDriftPct =
    q1.avgPaceSecKm && q4.avgPaceSecKm
      ? Number((((q4.avgPaceSecKm - q1.avgPaceSecKm) / q1.avgPaceSecKm) * 100).toFixed(1))
      : null;
  const gapDriftPct =
    q1.avgGapPaceSecKm && q4.avgGapPaceSecKm
      ? Number((((q4.avgGapPaceSecKm - q1.avgGapPaceSecKm) / q1.avgGapPaceSecKm) * 100).toFixed(1))
      : null;
  const cadenceDriftSpm =
    q1.avgCadenceSpm !== null && q4.avgCadenceSpm !== null ? q4.avgCadenceSpm - q1.avgCadenceSpm : null;
  const cadenceDriftPct =
    q1.avgCadenceSpm && cadenceDriftSpm !== null
      ? Number(((cadenceDriftSpm / q1.avgCadenceSpm) * 100).toFixed(1))
      : null;
  const strideLengthDriftCm =
    q1.avgStrideLengthM !== null && q4.avgStrideLengthM !== null
      ? Math.round((q4.avgStrideLengthM - q1.avgStrideLengthM) * 100)
      : null;
  const strideLengthDriftPct =
    q1.avgStrideLengthM && q4.avgStrideLengthM
      ? Number((((q4.avgStrideLengthM - q1.avgStrideLengthM) / q1.avgStrideLengthM) * 100).toFixed(1))
      : null;
  const cardiacCostDriftPct =
    q1.cardiacCostBeatsPerKm && q4.cardiacCostBeatsPerKm
      ? Number(
          (((q4.cardiacCostBeatsPerKm - q1.cardiacCostBeatsPerKm) / q1.cardiacCostBeatsPerKm) * 100).toFixed(1)
        )
      : null;

  // Diagnostic synthesis
  let diagnosisTitle = 'Ausgewogene Laufmechanik';
  let diagnosisDetail =
    'Pace, steigungsbereinigte GAP und Laufrhythmus bleiben über alle vier Viertel kontrolliert.';
  let diagnosisTone: 'emerald' | 'indigo' | 'amber' | 'rose' = 'emerald';

  if (strideLengthDriftPct !== null && strideLengthDriftPct <= -5 && (cadenceDriftPct === null || Math.abs(cadenceDriftPct) <= 3)) {
    diagnosisTitle = 'Neuromuskulärer Schrittlängen-Abbau in Q4';
    diagnosisDetail = `Die Schrittlänge verkürzt sich im Schlussviertel um ${Math.abs(strideLengthDriftPct)}% (${strideLengthDriftCm} cm) bei stabiler Kadenz — ein klassisches Zeichen für muskuläre Lauf-Ermüdung. Lauf-ABC und kurze Steigerungsläufe nach lockeren Einheiten stabilisieren den Abdruck.`;
    diagnosisTone = 'amber';
  } else if (cadenceDriftSpm !== null && cadenceDriftSpm <= -6) {
    diagnosisTitle = 'Kadenz-Abfall im Rennverlauf';
    diagnosisDetail = `Die Schrittfrequenz fällt von Q1 (${q1.avgCadenceSpm} spm) auf Q4 (${q4.avgCadenceSpm} spm) um ${Math.abs(cadenceDriftSpm)} spm ab. Höhere Bodenkontaktzeit erhöht die Gelenkbelastung am Laufende.`;
    diagnosisTone = 'amber';
  } else if (cardiacCostDriftPct !== null && cardiacCostDriftPct >= 8) {
    diagnosisTitle = 'Spürbarer kardialer Drift (Schläge/km)';
    diagnosisDetail = `Im Schlussviertel benötigst du +${cardiacCostDriftPct}% mehr Herzschläge pro Kilometer (Q1: ${q1.cardiacCostBeatsPerKm} → Q4: ${q4.cardiacCostBeatsPerKm} bpm·min/km). Typisch für unzureichende Flüssigkeitszufuhr, Wärme oder eine noch ausbaufähige aerobe Basis.`;
    diagnosisTone = cardiacCostDriftPct >= 12 ? 'rose' : 'amber';
  } else if (gapDriftPct !== null && gapDriftPct <= -2.5) {
    diagnosisTitle = 'Starker negativer GAP-Split';
    diagnosisDetail = `Steigungsbereinigt warst du in Q4 (${q4.avgGapPaceFormatted}/km) um ${Math.abs(gapDriftPct)}% schneller als in Q1 (${q1.avgGapPaceFormatted}/km) — sehr starkes Pacing und hohe Ermüdungsresistenz.`;
    diagnosisTone = 'emerald';
  } else if (gapDriftPct !== null && gapDriftPct >= 6) {
    diagnosisTitle = 'Positiver Split (Ermüdung in Q4)';
    diagnosisDetail = `Auch nach Höhenmeter-Korrektur (GAP) verlierst du im Schlussviertel +${gapDriftPct}% Tempo (Q1 ${q1.avgGapPaceFormatted} → Q4 ${q4.avgGapPaceFormatted}/km). Etwas kontrollierteres Anlaufen spart im letzten Drittel überproportional viel Zeit.`;
    diagnosisTone = 'rose';
  }

  const gapSavingsSecPerKm =
    overall.avgPaceSecKm !== null && overall.avgGapPaceSecKm !== null
      ? overall.avgGapPaceSecKm - overall.avgPaceSecKm
      : null;

  return {
    hasData: true,
    hasCadence: overall.avgCadenceSpm !== null,
    hasHr: overall.avgHr !== null,
    hasRealElevation: caps.hasRealElevation,
    avgPaceFormatted: formatPaceSeconds(overall.avgPaceSecKm),
    avgGapPaceFormatted: formatPaceSeconds(overall.avgGapPaceSecKm),
    gapSavingsSecPerKm,
    avgCadenceSpm: overall.avgCadenceSpm,
    avgStrideLengthM: overall.avgStrideLengthM,
    avgCardiacCostBeatsPerKm: overall.cardiacCostBeatsPerKm,
    quarters,
    terrainBands,
    drift: {
      paceDriftPct,
      gapDriftPct,
      cadenceDriftSpm,
      cadenceDriftPct,
      strideLengthDriftCm,
      strideLengthDriftPct,
      cardiacCostDriftPct
    },
    diagnosisTitle,
    diagnosisDetail,
    diagnosisTone
  };
}
