import type { GPXTrack } from '../types';
import {
  calculateDistance,
  computeActiveTrackStats,
  detectTrackPauses,
  estimateMedianSamplingIntervalSec,
  formatPace,
  isRecordingPauseGap
} from './gpxUtils';
import {
  type IntensiveAnalysisResult,
  type IntensiveClimb,
  type RealTrackSplit,
  formatSecondsToDigital,
  formatSecondsToTime,
  getClimbHexColor
} from './intensiveAnalysis';
import type { RunningMetricsResult } from './runningMetricsEngine';
import type { TrackSportsMetrics } from './sportsMetricsEngine';
import { type TrackTelemetryCapabilities, isFitTrackFile, resolveTrackCapabilities } from './trackTelemetryCapabilities';
import { resolveTrackPointSpeedsKmh } from '../domain/telemetry/pointMetricsEngine';
import type { RankedClimbAttempt } from './climbHistoryMatcher';

export type TakeawayTone = 'positive' | 'neutral' | 'caution' | 'alert';

export interface CoachingTakeaway {
  id: string;
  category: string;
  tone: TakeawayTone;
  title: string;
  metricValue: string;
  detail: string;
  targetTab: 'metrics' | 'power' | 'zones' | 'climbs' | 'splits' | 'nutrition' | 'pauses' | 'tactics';
}

export interface ReportZoneItem {
  id: string;
  shortLabel: string;
  name: string;
  rangeLabel: string;
  color: string;
  seconds: number;
  timeFormatted: string;
  percent: number;
}

export interface ReportZoneSummary {
  hr: {
    available: boolean;
    avgHr: number;
    maxHr: number;
    configuredMaxHr: number;
    aerobicPct: number;
    thresholdPeakPct: number;
    zones: ReportZoneItem[];
  };
  power: {
    available: boolean;
    isNativePower: boolean;
    avgPowerW: number;
    configuredFtp: number;
    zones: ReportZoneItem[];
  };
  pace: {
    available: boolean;
    thresholdPaceLabel: string;
    zones: ReportZoneItem[];
  };
}

export interface ReportSectionToggles {
  visuals: boolean;
  takeaways: boolean;
  sportsMetrics: boolean;
  zones: boolean;
  climbs: boolean;
  climbHistory: boolean;
  splits: boolean;
  nutrition: boolean;
  notes: boolean;
}

export interface ReportExportPayload {
  track: GPXTrack;
  analysis: IntensiveAnalysisResult;
  activityType: 'cycling' | 'running';
  sportsMetrics: TrackSportsMetrics;
  runningMetrics: RunningMetricsResult | null;
  capabilities: TrackTelemetryCapabilities;
  takeaways: CoachingTakeaway[];
  zoneSummary: ReportZoneSummary;
  splits: RealTrackSplit[];
  splitIntervalKm: number;
  climbHistoryByIndex?: Record<number, RankedClimbAttempt[]>;
  climbRealTelemetry?: Record<number, { actualVam?: number | null }>;
  sections: ReportSectionToggles;
  customTitle: string;
  sessionConditions: string;
  athleteNotes: string;
  ftp: number;
  weightKg: number;
  maxHr: number;
  temperatureC: number;
}

export interface ShareCardOptions {
  aspect: 'landscape' | 'portrait';
  theme: 'dark' | 'light';
}

export function escapeHtml(raw: string | number | null | undefined): string {
  const s = raw === null || raw === undefined ? '' : String(raw);
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeCsvCell(raw: string | number | null | undefined): string {
  const s = raw === null || raw === undefined ? '' : String(raw);
  if (/^-?\d+(\.\d+)?$/.test(s.trim())) {
    return s.trim();
  }
  // Neutralize Excel/Sheets formula injection prefixes
  const neutralized = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  if (/[",\n\r;]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function toSafeExportFilename(baseName: string, extension: string): string {
  const slug = (baseName || 'gpx-report')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 64);
  const ext = extension.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'txt';
  return `${slug || 'gpx-report'}.${ext}`;
}

function formatDurationMMSS(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) return `${h}h ${m < 10 ? '0' : ''}${m}m`;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

/**
 * Deterministic, strictly sensor-gated coaching takeaways for the Executive Summary & Report.
 */
export function buildCoachingTakeaways(params: {
  track: GPXTrack;
  analysis: IntensiveAnalysisResult;
  sportsMetrics: TrackSportsMetrics;
  runningMetrics: RunningMetricsResult | null;
  pauseStats: ReturnType<typeof detectTrackPauses>;
  capabilities: TrackTelemetryCapabilities;
  activityType: 'cycling' | 'running';
}): CoachingTakeaway[] {
  const { analysis, sportsMetrics, runningMetrics, pauseStats, capabilities, activityType } = params;
  const takeaways: CoachingTakeaway[] = [];

  // 1. Aerobic Decoupling (Real HR sensor required)
  if (sportsMetrics.efficiency.decouplingPct !== null) {
    const pct = sportsMetrics.efficiency.decouplingPct;
    const sign = pct > 0 ? '+' : '';
    const label = sportsMetrics.efficiency.decouplingLabel || 'Pw:Hr';
    if (sportsMetrics.efficiency.decouplingStatus === 'stable') {
      takeaways.push({
        id: 'decoupling',
        category: 'Aerobe Effizienz',
        tone: 'positive',
        title: 'Stabile aerobe Grundlage ohne relevanten Pulsdrift',
        metricValue: `${label} ${sign}${pct}%`,
        detail: 'Herzfrequenz und Output blieben über beide Hälften stabil (<5% Drift). Gute Grundlagenausdauer für diese Distanz.',
        targetTab: 'metrics'
      });
    } else if (sportsMetrics.efficiency.decouplingStatus === 'moderate') {
      takeaways.push({
        id: 'decoupling',
        category: 'Aerobe Effizienz',
        tone: 'caution',
        title: 'Moderater kardialer Drift in der zweiten Hälfte',
        metricValue: `${label} ${sign}${pct}%`,
        detail: '5–10% Entkopplung deuten auf steigende Ermüdung, Hitze oder etwas zu hohe Anfangsintensität hin.',
        targetTab: 'metrics'
      });
    } else {
      takeaways.push({
        id: 'decoupling',
        category: 'Aerobe Effizienz',
        tone: 'alert',
        title: 'Deutliche Ermüdungs-Entkopplung (>10%)',
        metricValue: `${label} ${sign}${pct}%`,
        detail: 'Früheres Pacing zurücknehmen und Flüssigkeits-/Kohlenhydratzufuhr in langen Einheiten erhöhen.',
        targetTab: 'metrics'
      });
    }
  }

  // 2. Durability (Q4 vs Q1 retention)
  if (sportsMetrics.durability.retentionPct !== null) {
    const ret = sportsMetrics.durability.retentionPct;
    if (sportsMetrics.durability.status === 'strong') {
      takeaways.push({
        id: 'durability',
        category: 'Ermüdungsresistenz',
        tone: 'positive',
        title: 'Starkes Finale im letzten Streckenviertel',
        metricValue: `${ret}% Q4/Q1`,
        detail: `Output blieb bis ins Schlussviertel hoch${sportsMetrics.durability.workPerKg ? ` (${sportsMetrics.durability.workPerKg} kJ/kg Gesamtarbeit)` : ''}.`,
        targetTab: 'metrics'
      });
    } else if (sportsMetrics.durability.status === 'fatigued') {
      takeaways.push({
        id: 'durability',
        category: 'Ermüdungsresistenz',
        tone: 'caution',
        title: 'Leistungsabfall im letzten Viertel',
        metricValue: `${ret}% Q4/Q1`,
        detail: 'Im Schlussabschnitt sank die Leistung deutlich – gleichmäßigeres Pacing oder mehr Carbs ab Stunde 1 testen.',
        targetTab: 'tactics'
      });
    }
  }

  // 3. Pacing Split Balance
  if (sportsMetrics.climbing.splitBalancePct !== null && sportsMetrics.climbing.splitType) {
    const sb = sportsMetrics.climbing.splitBalancePct;
    const sign = sb > 0 ? '+' : '';
    if (sportsMetrics.climbing.splitType === 'negative') {
      takeaways.push({
        id: 'pacing-split',
        category: 'Pacing-Balance',
        tone: 'positive',
        title: 'Kontrollierter Negativ-Split (2. Hälfte schneller)',
        metricValue: `${sign}${sb}%`,
        detail: 'Disziplinierter Start mit Reserven für eine schnellere zweite Streckenhälfte.',
        targetTab: 'splits'
      });
    } else if (sportsMetrics.climbing.splitType === 'positive' && sb <= -6) {
      takeaways.push({
        id: 'pacing-split',
        category: 'Pacing-Balance',
        tone: 'caution',
        title: 'Positiver Split – zweite Hälfte langsamer',
        metricValue: `${sign}${sb}%`,
        detail: 'Prüfe die Etappen-Splits auf Gegenwind, späte Anstiege oder zu schnelles Anlaufen/Anfahren.',
        targetTab: 'splits'
      });
    }
  }

  // 4. Hardest Climb Bottleneck
  if (analysis.climbs.length > 0 && capabilities.hasRealElevation) {
    const hardest = [...analysis.climbs].sort(
      (a, b) => b.ascentMeters * Math.max(1, b.avgGradePercent) - a.ascentMeters * Math.max(1, a.avgGradePercent)
    )[0];
    takeaways.push({
      id: 'key-climb',
      category: 'Schlüsselstelle',
      tone: hardest.avgGradePercent >= 8 || hardest.ascentMeters >= 450 ? 'caution' : 'neutral',
      title: `Schlüsselanstieg #${hardest.index + 1} (${hardest.categoryLabel}) bei km ${hardest.startKm}`,
      metricValue: `+${Math.round(hardest.ascentMeters)} Hm · Ø ${hardest.avgGradePercent}%`,
      detail: `Länge ${hardest.distanceKm} km, Max-Rampe ${hardest.maxGradePercent}%. Nutze den Historien-Scanner im Anstiege-Tab für PR-Vergleiche.`,
      targetTab: 'climbs'
    });
  }

  // 5. Fueling & Hydration Priority
  const movingHours = analysis.estimatedMovingTimeSeconds / 3600;
  if (movingHours >= 1.25 || analysis.totalCaloriesKcal >= 900) {
    takeaways.push({
      id: 'fueling',
      category: 'Verpflegung',
      tone: movingHours >= 2.5 ? 'caution' : 'neutral',
      title: `Aktive Kohlenhydrat-Zufuhr ab Start einplanen`,
      metricValue: `${sportsMetrics.fueling.carbsPerHourG} g/h · ${sportsMetrics.fueling.fluidPerHourMl} ml/h`,
      detail: `Gesamtbedarf ca. ${sportsMetrics.fueling.totalCarbsG} g Carbs und ${(sportsMetrics.fueling.totalFluidMl / 1000).toFixed(1)} L Flüssigkeit (${sportsMetrics.fueling.sodiumPerHourMg} mg/h Natrium).`,
      targetTab: 'nutrition'
    });
  }

  // 6. Recovery & Load Signal (always available)
  const loadLabel =
    activityType === 'running' && runningMetrics && runningMetrics.rTss !== null
      ? `${runningMetrics.rTss} rTSS`
      : `${sportsMetrics.recovery.sessionTss} TSS`;
  takeaways.push({
    id: 'recovery',
    category: 'Belastung & Erholung',
    tone:
      sportsMetrics.recovery.readinessLabel === 'very_hard'
        ? 'alert'
        : sportsMetrics.recovery.readinessLabel === 'hard'
        ? 'caution'
        : 'positive',
    title: `Geschätzte Regenerationszeit: ${sportsMetrics.recovery.estimatedHours} Stunden`,
    metricValue: `${loadLabel} · ${sportsMetrics.recovery.estimatedHours}h`,
    detail:
      sportsMetrics.recovery.readinessLabel === 'very_hard'
        ? 'Sehr hoher Trainingsreiz – mindestens 1–2 lockere Regenerationstage vor dem nächsten intensiven Block einplanen.'
        : sportsMetrics.recovery.readinessLabel === 'hard'
        ? 'Fordernde Einheit – Schlaf, Proteine und Kohlenhydrat-Refill priorisieren.'
        : 'Gut verkraftbarer aerober Trainingsreiz für den laufenden Wochenaufbau.',
    targetTab: 'metrics'
  });

  // 7. Pause Share Alert (only if significant pauses exist)
  if (pauseStats.hasTimestamps && pauseStats.pauses.length > 0 && pauseStats.grossElapsedSeconds > 300) {
    const pausePct = Math.round((pauseStats.totalPauseSeconds / pauseStats.grossElapsedSeconds) * 100);
    if (pausePct >= 12) {
      takeaways.push({
        id: 'pauses',
        category: 'Standzeiten',
        tone: 'neutral',
        title: `${pauseStats.pauses.length} Stopps mit ${pausePct}% Pausenanteil`,
        metricValue: `${formatSecondsToTime(pauseStats.totalPauseSeconds)} Pause`,
        detail: `Netto-Bewegungszeit ${formatSecondsToTime(pauseStats.netMovingSeconds)} vs. Brutto ${formatSecondsToTime(pauseStats.grossElapsedSeconds)}.`,
        targetTab: 'pauses'
      });
    }
  }

  return takeaways.slice(0, 6);
}

/**
 * Shared pure Training Zones calculator (HR, Power, Pace) so Report Studio, Offline HTML,
 * and Markdown stay strictly consistent with real sensor capabilities.
 */
export function computeReportZoneSummary(
  track: GPXTrack,
  activityType: 'cycling' | 'running',
  configuredMaxHr: number,
  configuredFtp: number
): ReportZoneSummary {
  const safeMaxHr = Math.max(120, Math.min(230, Math.round(configuredMaxHr || 185)));
  const safeFtp = Math.max(100, Math.min(600, Math.round(configuredFtp || 220)));
  const caps = resolveTrackCapabilities({ ...track, activityType });
  const pts = track.points || [];
  const medianSampleSec = pts.length >= 2 ? estimateMedianSamplingIntervalSec(pts) : 1;

  // --- Heart Rate Zones ---
  const hrDefs = [
    { id: 'z1', shortLabel: 'Z1', name: 'Z1 · Regeneration', minPct: 0, maxPct: 0.6, color: '#3b82f6' },
    { id: 'z2', shortLabel: 'Z2', name: 'Z2 · Grundlage (GA1)', minPct: 0.6, maxPct: 0.7, color: '#10b981' },
    { id: 'z3', shortLabel: 'Z3', name: 'Z3 · Tempo (GA2)', minPct: 0.7, maxPct: 0.8, color: '#f59e0b' },
    { id: 'z4', shortLabel: 'Z4', name: 'Z4 · Schwelle', minPct: 0.8, maxPct: 0.9, color: '#f97316' },
    { id: 'z5', shortLabel: 'Z5', name: 'Z5 · VO2max / Peak', minPct: 0.9, maxPct: 2.0, color: '#ef4444' }
  ];
  const hrSecs = [0, 0, 0, 0, 0];
  let hrWeightedSum = 0;
  let hrTotalTime = 0;
  let hrMaxRecorded = 0;

  if (caps.hasHeartRate && pts.length >= 2) {
    for (let i = 1; i < pts.length; i++) {
      const hr = pts[i].hr ?? pts[i - 1].hr;
      if (typeof hr !== 'number' || !Number.isFinite(hr) || hr <= 35 || hr >= 245) continue;
      let dt = medianSampleSec;
      if (pts[i].time && pts[i - 1].time) {
        const t1 = pts[i].time instanceof Date ? pts[i].time.getTime() : new Date(pts[i].time as any).getTime();
        const t0 = pts[i - 1].time instanceof Date ? pts[i - 1].time.getTime() : new Date(pts[i - 1].time as any).getTime();
        const rawDt = (t1 - t0) / 1000;
        const dKm = calculateDistance(pts[i - 1], pts[i]);
        if (rawDt <= 0 || isRecordingPauseGap(rawDt, dKm, medianSampleSec)) continue;
        dt = rawDt;
      }
      const pct = hr / safeMaxHr;
      const idx = pct < 0.6 ? 0 : pct < 0.7 ? 1 : pct < 0.8 ? 2 : pct < 0.9 ? 3 : 4;
      hrSecs[idx] += dt;
      hrWeightedSum += hr * dt;
      hrTotalTime += dt;
      if (hr > hrMaxRecorded) hrMaxRecorded = hr;
    }
  }

  const hrZones: ReportZoneItem[] = hrDefs.map((d, idx) => {
    const lowBpm = idx === 0 ? 0 : Math.round(safeMaxHr * d.minPct);
    const highBpm = idx === 4 ? safeMaxHr : Math.round(safeMaxHr * d.maxPct);
    const rangeLabel = idx === 0 ? `< ${highBpm} bpm` : idx === 4 ? `> ${lowBpm} bpm` : `${lowBpm}–${highBpm} bpm`;
    const percent = hrTotalTime > 0 ? Math.round((hrSecs[idx] / hrTotalTime) * 100) : 0;
    return {
      id: d.id,
      shortLabel: d.shortLabel,
      name: d.name,
      rangeLabel,
      color: d.color,
      seconds: Math.round(hrSecs[idx]),
      timeFormatted: formatDurationMMSS(hrSecs[idx]),
      percent
    };
  });

  // --- Power Zones (Coggan 7-zone, matching ZonesTab.tsx) ---
  const pwrDefs = [
    { id: 'pz1', shortLabel: 'Z1', name: 'Z1 · Aktiv Erholung', minPct: 0, maxPct: 0.55, color: '#94a3b8' },
    { id: 'pz2', shortLabel: 'Z2', name: 'Z2 · Ausdauer', minPct: 0.55, maxPct: 0.75, color: '#3b82f6' },
    { id: 'pz3', shortLabel: 'Z3', name: 'Z3 · Tempo', minPct: 0.75, maxPct: 0.9, color: '#10b981' },
    { id: 'pz4', shortLabel: 'Z4', name: 'Z4 · Schwelle (FTP)', minPct: 0.9, maxPct: 1.05, color: '#f59e0b' },
    { id: 'pz5', shortLabel: 'Z5', name: 'Z5 · VO2max', minPct: 1.05, maxPct: 1.2, color: '#f97316' },
    { id: 'pz6', shortLabel: 'Z6', name: 'Z6 · Anaerob', minPct: 1.2, maxPct: 1.5, color: '#ef4444' },
    { id: 'pz7', shortLabel: 'Z7', name: 'Z7 · Neuromuskulär', minPct: 1.5, maxPct: 10, color: '#a855f7' }
  ];
  const pwrSecs = [0, 0, 0, 0, 0, 0, 0];
  let pwrWeightedSum = 0;
  let pwrTotalTime = 0;

  if (caps.hasNativePower && pts.length >= 2) {
    for (let i = 1; i < pts.length; i++) {
      const pwr = pts[i].power ?? pts[i - 1].power;
      if (typeof pwr !== 'number' || !Number.isFinite(pwr) || pwr < 0) continue;
      let dt = medianSampleSec;
      if (pts[i].time && pts[i - 1].time) {
        const t1 = pts[i].time instanceof Date ? pts[i].time.getTime() : new Date(pts[i].time as any).getTime();
        const t0 = pts[i - 1].time instanceof Date ? pts[i - 1].time.getTime() : new Date(pts[i - 1].time as any).getTime();
        const rawDt = (t1 - t0) / 1000;
        const dKm = calculateDistance(pts[i - 1], pts[i]);
        if (rawDt <= 0 || isRecordingPauseGap(rawDt, dKm, medianSampleSec)) continue;
        dt = rawDt;
      }
      const pct = pwr / safeFtp;
      const idx = pct < 0.55 ? 0 : pct < 0.75 ? 1 : pct < 0.9 ? 2 : pct < 1.05 ? 3 : pct < 1.2 ? 4 : pct < 1.5 ? 5 : 6;
      pwrSecs[idx] += dt;
      pwrWeightedSum += pwr * dt;
      pwrTotalTime += dt;
    }
  }

  const powerZones: ReportZoneItem[] = pwrDefs.map((d, idx) => {
    const lowW = Math.round(safeFtp * d.minPct);
    const highW = Math.round(safeFtp * d.maxPct);
    const rangeLabel = idx === 0 ? `< ${highW} W` : idx === 6 ? `> ${lowW} W` : `${lowW}–${highW} W`;
    const percent = pwrTotalTime > 0 ? Math.round((pwrSecs[idx] / pwrTotalTime) * 100) : 0;
    return {
      id: d.id,
      shortLabel: d.shortLabel,
      name: d.name,
      rangeLabel,
      color: d.color,
      seconds: Math.round(pwrSecs[idx]),
      timeFormatted: formatDurationMMSS(pwrSecs[idx]),
      percent
    };
  });

  // --- Running Pace Zones ---
  const paceSecs = [0, 0, 0, 0, 0];
  let paceTotalTime = 0;
  let thresholdPaceSec = 300;
  if (activityType === 'running' && caps.hasPaceOrSpeed && pts.length >= 2) {
    const active = caps.hasTimestamps ? computeActiveTrackStats(pts) : null;
    const avgPace =
      active && active.activeDurationSeconds > 0 && active.activeDistanceKm > 0.2
        ? active.activeDurationSeconds / active.activeDistanceKm
        : track.duration && track.distance > 0.2
        ? track.duration / track.distance
        : 330;
    thresholdPaceSec = Math.max(170, Math.min(600, Math.round(avgPace * 0.94)));

    const speeds = resolveTrackPointSpeedsKmh(pts, {
      isFitFile: isFitTrackFile(track),
      activityType: 'running',
      trackDistanceKm: track.distance,
      trackDurationSec: track.duration
    });

    for (let i = 1; i < pts.length; i++) {
      const spd = speeds[i];
      if (typeof spd !== 'number' || !Number.isFinite(spd) || spd < 2 || spd > 28) continue;
      let dt = medianSampleSec;
      if (pts[i].time && pts[i - 1].time) {
        const t1 = pts[i].time instanceof Date ? pts[i].time.getTime() : new Date(pts[i].time as any).getTime();
        const t0 = pts[i - 1].time instanceof Date ? pts[i - 1].time.getTime() : new Date(pts[i - 1].time as any).getTime();
        const rawDt = (t1 - t0) / 1000;
        const dKm = calculateDistance(pts[i - 1], pts[i]);
        if (rawDt <= 0 || isRecordingPauseGap(rawDt, dKm, medianSampleSec)) continue;
        dt = rawDt;
      }
      const paceSec = 3600 / spd;
      const idx =
        paceSec > thresholdPaceSec * 1.25
          ? 0
          : paceSec > thresholdPaceSec * 1.15
          ? 1
          : paceSec > thresholdPaceSec * 1.05
          ? 2
          : paceSec > thresholdPaceSec * 0.95
          ? 3
          : 4;
      paceSecs[idx] += dt;
      paceTotalTime += dt;
    }
  }

  const fmtPace = (sec: number) => {
    const total = Math.max(0, Math.round(sec));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const paceDefs = [
    { id: 'rp1', shortLabel: 'Z1', name: 'Z1 · Regeneration', rangeLabel: `> ${fmtPace(thresholdPaceSec * 1.25)} /km`, color: '#3b82f6' },
    { id: 'rp2', shortLabel: 'Z2', name: 'Z2 · Locker (GA1)', rangeLabel: `${fmtPace(thresholdPaceSec * 1.15)}–${fmtPace(thresholdPaceSec * 1.25)}`, color: '#10b981' },
    { id: 'rp3', shortLabel: 'Z3', name: 'Z3 · Marathon / Tempo', rangeLabel: `${fmtPace(thresholdPaceSec * 1.05)}–${fmtPace(thresholdPaceSec * 1.15)}`, color: '#f59e0b' },
    { id: 'rp4', shortLabel: 'Z4', name: 'Z4 · Schwelle', rangeLabel: `${fmtPace(thresholdPaceSec * 0.95)}–${fmtPace(thresholdPaceSec * 1.05)}`, color: '#f97316' },
    { id: 'rp5', shortLabel: 'Z5', name: 'Z5 · Intervall / VO2max', rangeLabel: `< ${fmtPace(thresholdPaceSec * 0.95)} /km`, color: '#ef4444' }
  ];

  const paceZones: ReportZoneItem[] = paceDefs.map((d, idx) => ({
    ...d,
    seconds: Math.round(paceSecs[idx]),
    timeFormatted: formatDurationMMSS(paceSecs[idx]),
    percent: paceTotalTime > 0 ? Math.round((paceSecs[idx] / paceTotalTime) * 100) : 0
  }));

  return {
    hr: {
      available: hrTotalTime > 10,
      avgHr: hrTotalTime > 0 ? Math.round(hrWeightedSum / hrTotalTime) : 0,
      maxHr: Math.round(hrMaxRecorded),
      configuredMaxHr: safeMaxHr,
      aerobicPct: hrZones[0].percent + hrZones[1].percent + hrZones[2].percent,
      thresholdPeakPct: hrZones[3].percent + hrZones[4].percent,
      zones: hrZones
    },
    power: {
      available: pwrTotalTime > 10,
      isNativePower: caps.hasNativePower,
      avgPowerW: pwrTotalTime > 0 ? Math.round(pwrWeightedSum / pwrTotalTime) : 0,
      configuredFtp: safeFtp,
      zones: powerZones
    },
    pace: {
      available: activityType === 'running' && paceTotalTime > 10,
      thresholdPaceLabel: `${fmtPace(thresholdPaceSec)} /km`,
      zones: paceZones
    }
  };
}

/**
 * Pure vector SVG Route Map generator (aspect-preserving Mercator-corrected polyline
 * with climb highlights, start/finish markers, north arrow, and dynamic scale bar).
 */
export function buildRouteMapSvgMarkup(
  track: GPXTrack,
  climbs: IntensiveClimb[],
  options: { width?: number; height?: number; dark?: boolean } = {}
): string {
  const width = options.width ?? 420;
  const height = options.height ?? 240;
  const dark = Boolean(options.dark);
  const pts = track.points || [];

  const bg = dark ? '#0f172a' : '#f8fafc';
  const gridColor = dark ? '#1e293b' : '#e2e8f0';
  const routeStroke = dark ? '#818cf8' : '#4f46e5';
  const textColor = dark ? '#94a3b8' : '#64748b';

  if (pts.length < 2) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="100%" role="img" aria-label="Streckenkarte"><rect width="${width}" height="${height}" rx="10" fill="${bg}"/><text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="${textColor}" font-family="sans-serif" font-size="12">Keine GPS-Koordinaten verfügbar</text></svg>`;
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }

  if (!Number.isFinite(minLat) || !Number.isFinite(maxLat) || !Number.isFinite(minLng) || !Number.isFinite(maxLng)) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="100%" role="img" aria-label="Streckenkarte"><rect width="${width}" height="${height}" rx="10" fill="${bg}"/><text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="${textColor}" font-family="sans-serif" font-size="12">Keine gültigen GPS-Koordinaten</text></svg>`;
  }

  const midLatRad = (((minLat + maxLat) * 0.5) * Math.PI) / 180;
  const cosLat = Math.max(0.2, Math.cos(midLatRad));
  const spanLng = Math.max(0.0005, (maxLng - minLng) * cosLat);
  const spanLat = Math.max(0.0005, maxLat - minLat);

  const pad = 26;
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const scale = Math.min(innerW / spanLng, innerH / spanLat);
  const offsetX = pad + (innerW - spanLng * scale) * 0.5;
  const offsetY = pad + (innerH - spanLat * scale) * 0.5;

  const project = (lat: number, lng: number): [number, number] => {
    const x = offsetX + (lng - minLng) * cosLat * scale;
    const y = offsetY + (maxLat - lat) * scale;
    return [Number(x.toFixed(1)), Number(y.toFixed(1))];
  };

  // Downsample polyline for crisp lightweight SVG
  const finitePts = pts.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  const step = Math.max(1, Math.floor(finitePts.length / 320));
  const routeCoords: string[] = [];
  for (let i = 0; i < finitePts.length; i += step) {
    const [x, y] = project(finitePts[i].lat, finitePts[i].lng);
    routeCoords.push(`${x},${y}`);
  }
  const lastPt = finitePts[finitePts.length - 1];
  const [endX, endY] = project(lastPt.lat, lastPt.lng);
  routeCoords.push(`${endX},${endY}`);

  const [startX, startY] = project(finitePts[0].lat, finitePts[0].lng);

  // Climb overlays
  const climbPaths = climbs
    .map((c) => {
      const s = Math.max(0, c.startIndex);
      const e = Math.min(pts.length - 1, c.endIndex);
      if (e <= s) return '';
      const cStep = Math.max(1, Math.floor((e - s) / 60));
      const coords: string[] = [];
      for (let i = s; i <= e; i += cStep) {
        const [x, y] = project(pts[i].lat, pts[i].lng);
        coords.push(`${x},${y}`);
      }
      const [px, py] = project(pts[e].lat, pts[e].lng);
      coords.push(`${px},${py}`);
      const color = c.hexColor || getClimbHexColor(c.categoryLabel);
      return `<polyline points="${coords.join(' ')}" fill="none" stroke="${color}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" opacity="0.95"/>`;
    })
    .join('');

  // Scale bar calculation (~22% of width)
  const kmPerPx = (111.32 / scale);
  const targetBarKm = kmPerPx * (width * 0.22);
  const niceSteps = [0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];
  const scaleKm = niceSteps.find((v) => v >= targetBarKm) || Math.round(targetBarKm);
  const scaleBarPx = Math.max(24, Math.min(110, Math.round(scaleKm / Math.max(0.0001, kmPerPx))));
  const scaleLabel = scaleKm < 1 ? `${Math.round(scaleKm * 1000)} m` : `${scaleKm} km`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="100%" role="img" aria-label="Streckenverlauf">
  <rect width="${width}" height="${height}" rx="10" fill="${bg}"/>
  <g stroke="${gridColor}" stroke-width="1" stroke-dasharray="3 3">
    <line x1="${Math.round(width * 0.25)}" y1="12" x2="${Math.round(width * 0.25)}" y2="${height - 12}"/>
    <line x1="${Math.round(width * 0.5)}" y1="12" x2="${Math.round(width * 0.5)}" y2="${height - 12}"/>
    <line x1="${Math.round(width * 0.75)}" y1="12" x2="${Math.round(width * 0.75)}" y2="${height - 12}"/>
    <line x1="12" y1="${Math.round(height * 0.33)}" x2="${width - 12}" y2="${Math.round(height * 0.33)}"/>
    <line x1="12" y1="${Math.round(height * 0.66)}" x2="${width - 12}" y2="${Math.round(height * 0.66)}"/>
  </g>
  <polyline points="${routeCoords.join(' ')}" fill="none" stroke="${routeStroke}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
  ${climbPaths}
  <circle cx="${startX}" cy="${startY}" r="5" fill="#10b981" stroke="#ffffff" stroke-width="1.8"/>
  <circle cx="${endX}" cy="${endY}" r="5" fill="#e11d48" stroke="#ffffff" stroke-width="1.8"/>
  <g transform="translate(${width - 28}, 18)">
    <polygon points="0,-8 4,4 0,1 -4,4" fill="${textColor}"/>
    <text x="0" y="14" text-anchor="middle" font-family="sans-serif" font-size="8" font-weight="700" fill="${textColor}">N</text>
  </g>
  <g transform="translate(14, ${height - 16})">
    <line x1="0" y1="0" x2="${scaleBarPx}" y2="0" stroke="${textColor}" stroke-width="2"/>
    <line x1="0" y1="-3" x2="0" y2="3" stroke="${textColor}" stroke-width="1.5"/>
    <line x1="${scaleBarPx}" y1="-3" x2="${scaleBarPx}" y2="3" stroke="${textColor}" stroke-width="1.5"/>
    <text x="${scaleBarPx + 6}" y="3" font-family="monospace" font-size="9" font-weight="600" fill="${textColor}">${escapeHtml(scaleLabel)}</text>
  </g>
  <g transform="translate(${width - 122}, ${height - 13})" font-family="sans-serif" font-size="9" fill="${textColor}">
    <circle cx="4" cy="-3" r="3" fill="#10b981"/><text x="11" y="0">Start</text>
    <circle cx="54" cy="-3" r="3" fill="#e11d48"/><text x="61" y="0">Ziel</text>
  </g>
</svg>`;
}

/**
 * Pure vector SVG Elevation Profile generator with climb highlights and altitude axis.
 */
export function buildElevationProfileSvgMarkup(
  track: GPXTrack,
  analysis: IntensiveAnalysisResult,
  options: { width?: number; height?: number; dark?: boolean } = {}
): string {
  const width = options.width ?? 520;
  const height = options.height ?? 240;
  const dark = Boolean(options.dark);
  const pts = track.points || [];

  const bg = dark ? '#0f172a' : '#f8fafc';
  const gridColor = dark ? '#1e293b' : '#e2e8f0';
  const strokeColor = dark ? '#818cf8' : '#4f46e5';
  const fillStart = dark ? 'rgba(129,140,248,0.34)' : 'rgba(79,70,229,0.22)';
  const textColor = dark ? '#94a3b8' : '#64748b';

  const validElePts = pts.filter((p) => typeof p.ele === 'number' && Number.isFinite(p.ele));
  if (validElePts.length < 2) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="100%" role="img" aria-label="Höhenprofil"><rect width="${width}" height="${height}" rx="10" fill="${bg}"/><text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="${textColor}" font-family="sans-serif" font-size="12">Keine Höhendaten im Track enthalten</text></svg>`;
  }

  const cumDists: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    const d = calculateDistance(pts[i - 1], pts[i]);
    cumDists.push(cumDists[i - 1] + (Number.isFinite(d) && d > 0 ? d : 0));
  }
  const totalKm = Math.max(0.1, cumDists[cumDists.length - 1]);

  let minEle = Infinity;
  let maxEle = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const e = pts[i].ele;
    if (typeof e === 'number' && Number.isFinite(e)) {
      if (e < minEle) minEle = e;
      if (e > maxEle) maxEle = e;
    }
  }
  if (!Number.isFinite(minEle) || !Number.isFinite(maxEle)) {
    minEle = 0;
    maxEle = 100;
  }
  const eleSpan = Math.max(20, maxEle - minEle);
  const padL = 44;
  const padR = 16;
  const padT = 22;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const toX = (km: number) => Number((padL + (km / totalKm) * plotW).toFixed(1));
  const toY = (ele: number) => Number((padT + plotH - ((ele - minEle) / eleSpan) * plotH).toFixed(1));

  const step = Math.max(1, Math.floor(pts.length / 260));
  const linePts: string[] = [];
  for (let i = 0; i < pts.length; i += step) {
    const e = typeof pts[i].ele === 'number' && Number.isFinite(pts[i].ele) ? pts[i].ele! : minEle;
    linePts.push(`${toX(cumDists[i])},${toY(e)}`);
  }
  const lastEle = typeof pts[pts.length - 1].ele === 'number' ? pts[pts.length - 1].ele! : minEle;
  linePts.push(`${toX(totalKm)},${toY(lastEle)}`);

  const areaPath = `M ${toX(0)},${padT + plotH} L ${linePts.join(' L ')} L ${toX(totalKm)},${padT + plotH} Z`;
  const linePath = `M ${linePts.join(' L ')}`;

  // Horizontal grid lines (4 ticks)
  const yTicks = [0, 0.33, 0.67, 1].map((frac) => {
    const val = Math.round(minEle + eleSpan * frac);
    const y = toY(val);
    return `<line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="${gridColor}" stroke-width="1" stroke-dasharray="3 3"/><text x="${padL - 6}" y="${y + 3}" text-anchor="end" font-family="monospace" font-size="9" fill="${textColor}">${val}m</text>`;
  });

  // X ticks (5 ticks)
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
    const km = totalKm * frac;
    const x = toX(km);
    const label = totalKm >= 10 ? `${Math.round(km)} km` : `${km.toFixed(1)} km`;
    return `<text x="${x}" y="${height - 10}" text-anchor="middle" font-family="monospace" font-size="9" fill="${textColor}">${label}</text>`;
  });

  // Climb shaded bands
  const climbBands = analysis.climbs
    .map((c) => {
      const x1 = toX(Math.min(totalKm, c.startKm));
      const x2 = toX(Math.min(totalKm, c.endKm));
      const w = Math.max(2, x2 - x1);
      const color = c.hexColor || getClimbHexColor(c.categoryLabel);
      const midX = Number(((x1 + x2) * 0.5).toFixed(1));
      return `<rect x="${x1}" y="${padT}" width="${w}" height="${plotH}" fill="${color}" opacity="0.22"/><line x1="${x2}" y1="${padT}" x2="${x2}" y2="${padT + plotH}" stroke="${color}" stroke-width="1.2" stroke-dasharray="2 2"/><text x="${midX}" y="${padT - 6}" text-anchor="middle" font-family="sans-serif" font-size="9" font-weight="700" fill="${color}">#${c.index + 1}</text>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="100%" role="img" aria-label="Höhenprofil">
  <rect width="${width}" height="${height}" rx="10" fill="${bg}"/>
  ${yTicks.join('')}
  ${climbBands}
  <path d="${areaPath}" fill="${fillStart}"/>
  <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="2.2" stroke-linejoin="round"/>
  ${xTicks.join('')}
</svg>`;
}

/**
 * Pure vector SVG horizontal bar distribution for HR / Power / Pace zones.
 */
export function buildZoneBarsSvgMarkup(
  zones: ReportZoneItem[],
  options: { width?: number; dark?: boolean } = {}
): string {
  const width = options.width ?? 480;
  const dark = Boolean(options.dark);
  const rowH = 26;
  const padY = 8;
  const height = padY * 2 + zones.length * rowH;
  const labelW = 148;
  const rightW = 92;
  const barW = Math.max(80, width - labelW - rightW - 12);
  const trackFill = dark ? '#1e293b' : '#e2e8f0';
  const textMain = dark ? '#e2e8f0' : '#0f172a';
  const textSub = dark ? '#94a3b8' : '#64748b';

  const rows = zones
    .map((z, idx) => {
      const y = padY + idx * rowH;
      const fillW = Math.max(z.percent > 0 ? 4 : 0, Math.round((Math.min(100, z.percent) / 100) * barW));
      return `<g transform="translate(0, ${y})">
  <text x="0" y="13" font-family="sans-serif" font-size="10.5" font-weight="600" fill="${textMain}">${escapeHtml(z.name)}</text>
  <rect x="${labelW}" y="4" width="${barW}" height="12" rx="4" fill="${trackFill}"/>
  <rect x="${labelW}" y="4" width="${fillW}" height="12" rx="4" fill="${z.color}"/>
  <text x="${labelW + barW + 8}" y="13" font-family="monospace" font-size="10" font-weight="700" fill="${textMain}">${z.percent}%</text>
  <text x="${width}" y="13" text-anchor="end" font-family="monospace" font-size="9.5" fill="${textSub}">${escapeHtml(z.timeFormatted)}</text>
</g>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Trainingszonen">${rows}</svg>`;
}

/**
 * Generates a self-contained, offline-ready HTML report with inline CSS, embedded vector SVGs,
 * and strict HTML escaping on all user-defined content.
 */
export function buildStandaloneHtmlReport(payload: ReportExportPayload): string {
  const {
    track,
    analysis,
    activityType,
    sportsMetrics,
    runningMetrics,
    capabilities,
    takeaways,
    zoneSummary,
    splits,
    climbHistoryByIndex,
    sections,
    customTitle,
    sessionConditions,
    athleteNotes
  } = payload;

  const isRun = activityType === 'running';
  const title = customTitle.trim() || analysis.trackName;
  const generatedDate = new Date().toLocaleDateString('de-DE', {
    day: '2-digit',
    month: 'long',
    year: 'numeric'
  });

  const routeSvg = sections.visuals ? buildRouteMapSvgMarkup(track, analysis.climbs, { width: 420, height: 220, dark: false }) : '';
  const eleSvg = sections.visuals ? buildElevationProfileSvgMarkup(track, analysis, { width: 520, height: 220, dark: false }) : '';

  const avgPaceOrSpeed = isRun
    ? runningMetrics?.avgPaceFormatted
      ? `${runningMetrics.avgPaceFormatted} /km`
      : formatPace(analysis.estimatedMovingTimeSeconds, track.distance > 0 ? track.distance : analysis.totalDistanceKm)
    : `${analysis.estimatedAverageSpeedKmh} km/h`;

  const takeawaysHtml =
    sections.takeaways && takeaways.length > 0
      ? `<section class="section avoid-break">
  <h2>Coaching-Takeaways</h2>
  <div class="grid-2">
    ${takeaways
      .map(
        (t) => `<div class="card">
      <div class="meta-line"><span>${escapeHtml(t.category)}</span><strong>${escapeHtml(t.metricValue)}</strong></div>
      <div class="card-title">${escapeHtml(t.title)}</div>
      <p class="muted">${escapeHtml(t.detail)}</p>
    </div>`
      )
      .join('')}
  </div>
</section>`
      : '';

  const sportsHtml = sections.sportsMetrics
    ? `<section class="section avoid-break">
  <h2>Sport- &amp; Leistungsmetriken</h2>
  <div class="kpi-grid-4">
    <div class="kpi"><span class="label">Effizienz-Faktor (EF)</span><strong>${sportsMetrics.efficiency.ef !== null ? `${sportsMetrics.efficiency.ef.toFixed(2)} ${escapeHtml(sportsMetrics.efficiency.unit)}` : '–'}</strong></div>
    <div class="kpi"><span class="label">Entkopplung (${escapeHtml(sportsMetrics.efficiency.decouplingLabel || 'Pw:Hr')})</span><strong>${sportsMetrics.efficiency.decouplingPct !== null ? `${sportsMetrics.efficiency.decouplingPct > 0 ? '+' : ''}${sportsMetrics.efficiency.decouplingPct}%` : '–'}</strong></div>
    <div class="kpi"><span class="label">Haltbarkeit (Q4/Q1)</span><strong>${sportsMetrics.durability.retentionPct !== null ? `${sportsMetrics.durability.retentionPct}%` : '–'}</strong></div>
    <div class="kpi"><span class="label">Belastung &amp; Erholung</span><strong>${isRun && runningMetrics?.rTss !== null && runningMetrics?.rTss !== undefined ? `${runningMetrics.rTss} rTSS` : `${sportsMetrics.recovery.sessionTss} TSS`} · ${sportsMetrics.recovery.estimatedHours} h</strong></div>
    ${sportsMetrics.climbing.avgVam !== null ? `<div class="kpi"><span class="label">Ø Kletter-VAM</span><strong>${sportsMetrics.climbing.avgVam} m/h</strong></div>` : ''}
    ${sportsMetrics.climbing.climbingWkg !== null ? `<div class="kpi"><span class="label">Kletter-W/kg</span><strong>${sportsMetrics.climbing.climbingWkg.toFixed(2)} W/kg</strong></div>` : ''}
    ${sportsMetrics.performance.estimatedVo2Max !== null ? `<div class="kpi"><span class="label">Geschätzte VO2max</span><strong>${sportsMetrics.performance.estimatedVo2Max.toFixed(1)} ml/kg/min</strong></div>` : ''}
    ${isRun && runningMetrics?.avgGapPaceFormatted ? `<div class="kpi"><span class="label">GAP (Minetti)</span><strong>${escapeHtml(runningMetrics.avgGapPaceFormatted)} /km</strong></div>` : ''}
    ${!isRun && sportsMetrics.efficiency.normalizedPower ? `<div class="kpi"><span class="label">Normalized Power</span><strong>${sportsMetrics.efficiency.normalizedPower} W</strong></div>` : ''}
    ${sportsMetrics.efficiency.avgHr ? `<div class="kpi"><span class="label">Ø Herzfrequenz</span><strong>${sportsMetrics.efficiency.avgHr} bpm</strong></div>` : ''}
  </div>
</section>`
    : '';

  const zoneBlocks: string[] = [];
  if (sections.zones) {
    if (zoneSummary.hr.available) {
      zoneBlocks.push(`<div class="card avoid-break"><div class="meta-line"><span>Herzfrequenz-Zonen (HFmax ${zoneSummary.hr.configuredMaxHr} bpm)</span><strong>Ø ${zoneSummary.hr.avgHr} bpm · Max ${zoneSummary.hr.maxHr} bpm</strong></div>${buildZoneBarsSvgMarkup(zoneSummary.hr.zones, { width: 460 })}</div>`);
    }
    if (zoneSummary.power.available) {
      zoneBlocks.push(`<div class="card avoid-break"><div class="meta-line"><span>Leistungszonen (FTP ${zoneSummary.power.configuredFtp} W)</span><strong>Ø ${zoneSummary.power.avgPowerW} W</strong></div>${buildZoneBarsSvgMarkup(zoneSummary.power.zones, { width: 460 })}</div>`);
    }
    if (zoneSummary.pace.available) {
      zoneBlocks.push(`<div class="card avoid-break"><div class="meta-line"><span>Lauf-Pace-Zonen</span><strong>Schwelle ${escapeHtml(zoneSummary.pace.thresholdPaceLabel)}</strong></div>${buildZoneBarsSvgMarkup(zoneSummary.pace.zones, { width: 460 })}</div>`);
    }
  }
  const zonesHtml = zoneBlocks.length > 0 ? `<section class="section"><h2>Trainingszonen</h2><div class="stack">${zoneBlocks.join('')}</div></section>` : '';

  const climbsHtml =
    sections.climbs && analysis.climbs.length > 0
      ? `<section class="section avoid-break">
  <h2>Identifizierte Anstiege (${analysis.climbs.length})</h2>
  <table>
    <thead><tr><th>#</th><th>Kategorie</th><th>Abschnitt</th><th class="num">Länge</th><th class="num">Hm</th><th class="num">Ø %</th><th class="num">Max %</th><th class="num">VAM</th></tr></thead>
    <tbody>
      ${analysis.climbs
        .map(
          (c) => `<tr>
        <td>#${c.index + 1}</td>
        <td><span class="cat" style="background:${escapeHtml(c.hexColor)}">${escapeHtml(c.categoryLabel)}</span></td>
        <td>km ${c.startKm} – ${c.endKm}</td>
        <td class="num">${c.distanceKm} km</td>
        <td class="num">+${Math.round(c.ascentMeters)} m</td>
        <td class="num">${c.avgGradePercent}%</td>
        <td class="num">${c.maxGradePercent}%</td>
        <td class="num">${payload.climbRealTelemetry?.[c.index]?.actualVam ?? c.vam} m/h</td>
      </tr>`
        )
        .join('')}
    </tbody>
  </table>
</section>`
      : '';

  // Historical Climb PR Comparison table if scanned
  const historyRows: string[] = [];
  if (sections.climbHistory && climbHistoryByIndex) {
    Object.entries(climbHistoryByIndex).forEach(([idxStr, attempts]) => {
      const climbIdx = Number(idxStr);
      if (!attempts || attempts.length < 2) return;
      const pr = attempts.find((a) => a.isPr);
      const cur = attempts.find((a) => a.isCurrent);
      if (!pr || !cur) return;
      const prTime = pr.movingSec ?? pr.elapsedSec;
      const curTime = cur.movingSec ?? cur.elapsedSec;
      const diffSec = prTime && curTime ? curTime - prTime : null;
      historyRows.push(`<tr>
        <td>Anstieg #${climbIdx + 1}</td>
        <td>${escapeHtml(pr.activityName)} (${escapeHtml(pr.activityDate || '–')})</td>
        <td class="num">${prTime ? formatSecondsToDigital(prTime) : '–'}</td>
        <td class="num">${curTime ? formatSecondsToDigital(curTime) : '–'}</td>
        <td class="num">${diffSec === null ? '–' : diffSec === 0 ? 'PR' : `+${formatSecondsToDigital(diffSec)}`}</td>
        <td class="num">${attempts.length}</td>
      </tr>`);
    });
  }
  const climbHistoryHtml =
    historyRows.length > 0
      ? `<section class="section avoid-break">
  <h2>Historischer Anstiegs- &amp; PR-Vergleich</h2>
  <table>
    <thead><tr><th>Anstieg</th><th>Bestzeit (PR-Aktivität)</th><th class="num">PR-Zeit</th><th class="num">Aktuell</th><th class="num">Delta</th><th class="num">Versuche</th></tr></thead>
    <tbody>${historyRows.join('')}</tbody>
  </table>
</section>`
      : '';

  const splitsHtml =
    sections.splits && splits.length > 0
      ? `<section class="section page-break">
  <h2>Etappen-Splits (${payload.splitIntervalKm} km Intervalle)</h2>
  <table>
    <thead><tr><th>#</th><th>Abschnitt</th><th class="num">${isRun ? 'Pace' : 'Tempo'}</th><th class="num">±Hm</th><th class="num">Ø %</th><th class="num">Ø Puls</th><th class="num">Dauer</th><th class="num">Kumuliert</th></tr></thead>
    <tbody>
      ${splits
        .map(
          (s) => `<tr>
        <td>#${s.splitIndex}</td>
        <td>km ${s.startKm.toFixed(1)}–${s.endKm.toFixed(1)}</td>
        <td class="num">${isRun ? `${escapeHtml(s.paceFormatted)} /km` : `${s.avgSpeedKmh.toFixed(1)} km/h`}</td>
        <td class="num">+${s.ascentMeters} / -${s.descentMeters} m</td>
        <td class="num">${s.avgGradePercent >= 0 ? '+' : ''}${s.avgGradePercent}%</td>
        <td class="num">${s.avgHr ? `${s.avgHr} bpm` : '–'}</td>
        <td class="num">${formatSecondsToDigital(s.durationSeconds)}</td>
        <td class="num">${formatSecondsToTime(s.cumulativeSeconds)}</td>
      </tr>`
        )
        .join('')}
    </tbody>
  </table>
</section>`
      : '';

  const nutritionHtml = sections.nutrition
    ? `<section class="section avoid-break">
  <h2>Energie, Verpflegung &amp; Hydration</h2>
  <div class="grid-2">
    <div class="card">
      <div class="card-title">Energie &amp; Kohlenhydrate</div>
      <div class="meta-line"><span>Gesamtumsatz</span><strong>${sportsMetrics.fueling.totalKcal} kcal</strong></div>
      <div class="meta-line"><span>Kohlenhydrat-Zufuhr</span><strong>${sportsMetrics.fueling.carbsPerHourG} g/h (${sportsMetrics.fueling.totalCarbsG} g gesamt)</strong></div>
    </div>
    <div class="card">
      <div class="card-title">Flüssigkeit &amp; Elektrolyte</div>
      <div class="meta-line"><span>Flüssigkeitsbedarf</span><strong>${sportsMetrics.fueling.fluidPerHourMl} ml/h (${(sportsMetrics.fueling.totalFluidMl / 1000).toFixed(2)} L)</strong></div>
      <div class="meta-line"><span>Natrium-Richtwert</span><strong>${sportsMetrics.fueling.sodiumPerHourMg} mg/h</strong></div>
    </div>
  </div>
</section>`
    : '';

  const notesHtml =
    sections.notes && athleteNotes.trim().length > 0
      ? `<section class="section avoid-break">
  <h2>Athleten- &amp; Coach-Notizen</h2>
  <div class="card notes">${escapeHtml(athleteNotes).replace(/\n/g, '<br/>')}</div>
</section>`
      : '';

  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(title)} – Aktivitätsbericht</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: #f8fafc; line-height: 1.45; }
  .sheet { max-width: 920px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 32px; }
  header { border-bottom: 1px solid #e2e8f0; padding-bottom: 16px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
  h1 { margin: 4px 0 4px; font-size: 24px; letter-spacing: -0.02em; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; color: #475569; margin: 0 0 10px; }
  .kicker { font-size: 12px; font-weight: 700; color: #4f46e5; }
  .sub { font-size: 12px; color: #64748b; }
  .kpi-grid-6 { display: grid; grid-template-columns: repeat(auto-fit, minmax(125px, 1fr)); gap: 10px; margin-bottom: 20px; }
  .kpi-grid-4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
  .kpi { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 10px 12px; }
  .kpi .label { display: block; font-size: 11px; color: #64748b; margin-bottom: 2px; }
  .kpi strong { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; font-size: 15px; }
  .visuals { display: grid; grid-template-columns: 1fr 1.25fr; gap: 14px; margin-bottom: 20px; }
  .svg-box { border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; background: #f8fafc; }
  .section { margin-top: 22px; }
  .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .stack { display: flex; flex-direction: column; gap: 12px; }
  .card { border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 14px; background: #ffffff; }
  .card-title { font-weight: 700; font-size: 13px; margin: 4px 0; }
  .meta-line { display: flex; justify-content: space-between; gap: 8px; font-size: 11.5px; color: #475569; margin-bottom: 4px; }
  .meta-line strong { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #0f172a; }
  .muted { margin: 0; font-size: 11.5px; color: #64748b; }
  .notes { font-size: 12.5px; color: #1e293b; white-space: normal; }
  table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
  th, td { padding: 7px 8px; border-bottom: 1px solid #e2e8f0; text-align: left; }
  th { background: #f8fafc; color: #475569; font-weight: 700; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.04em; }
  td.num, th.num { text-align: right; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; }
  .cat { display: inline-block; padding: 2px 6px; border-radius: 4px; color: #ffffff; font-size: 10px; font-weight: 700; }
  footer { margin-top: 24px; padding-top: 12px; border-top: 1px solid #e2e8f0; display: flex; justify-content: space-between; font-size: 11px; color: #64748b; }
  .avoid-break { break-inside: avoid; page-break-inside: avoid; }
  .page-break { break-before: auto; }
  @media print {
    body { background: #ffffff; padding: 0; }
    .sheet { border: none; padding: 0; max-width: none; }
    .page-break { break-before: page; page-break-before: always; }
  }
  @media (max-width: 680px) {
    .visuals, .grid-2 { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<article class="sheet">
  <header>
    <div>
      <div class="kicker">${isRun ? 'Laufsport & Trail' : 'Radsport'} · Aktivitätsbericht${sessionConditions.trim() ? ` · ${escapeHtml(sessionConditions.trim())}` : ''}</div>
      <h1>${escapeHtml(title)}</h1>
      <div class="sub">Erstellt am ${escapeHtml(generatedDate)} · Profil: ${escapeHtml(sportsMetrics.performance.phenotype.primaryLabel)}</div>
    </div>
    <div class="sub" style="text-align:right;font-family:monospace;">Schwierigkeit ${analysis.difficultyScore}/10</div>
  </header>

  <div class="kpi-grid-6 avoid-break">
    <div class="kpi"><span class="label">Distanz</span><strong>${analysis.totalDistanceKm} km</strong></div>
    ${capabilities.hasRealElevation ? `<div class="kpi"><span class="label">Höhenmeter</span><strong>+${Math.round(analysis.totalAscentMeters)} m</strong></div>` : ''}
    ${capabilities.hasRealElevation ? `<div class="kpi"><span class="label">Abstieg</span><strong>-${Math.round(analysis.totalDescentMeters)} m</strong></div>` : ''}
    <div class="kpi"><span class="label">Netto-Zeit</span><strong>${escapeHtml(formatSecondsToTime(analysis.estimatedMovingTimeSeconds))}</strong></div>
    <div class="kpi"><span class="label">${isRun ? 'Ø Pace' : 'Ø Tempo'}</span><strong>${escapeHtml(avgPaceOrSpeed)}</strong></div>
    ${capabilities.hasRealElevation ? `<div class="kpi"><span class="label">Max. Höhe</span><strong>${Math.round(analysis.maxElevation)} m</strong></div>` : ''}
  </div>

  ${sections.visuals ? `<div class="visuals avoid-break"><div class="svg-box">${routeSvg}</div><div class="svg-box">${eleSvg}</div></div>` : ''}
  ${takeawaysHtml}
  ${sportsHtml}
  ${zonesHtml}
  ${climbsHtml}
  ${climbHistoryHtml}
  ${splitsHtml}
  ${nutritionHtml}
  ${notesHtml}

  <footer>
    <span>GPX Route Master · Offline-Aktivitätsbericht</span>
    <span>${escapeHtml(generatedDate)}</span>
  </footer>
</article>
</body>
</html>`;
}

/**
 * Generates a structured Markdown summary report (.md).
 */
export function buildMarkdownReport(payload: ReportExportPayload): string {
  const {
    analysis,
    activityType,
    sportsMetrics,
    runningMetrics,
    takeaways,
    zoneSummary,
    splits,
    climbHistoryByIndex,
    sections,
    customTitle,
    sessionConditions,
    athleteNotes
  } = payload;

  const isRun = activityType === 'running';
  const title = customTitle.trim() || analysis.trackName;
  const lines: string[] = [];

  lines.push(`# ${title}`);
  lines.push('');
  lines.push(
    `**Sportart:** ${isRun ? 'Laufsport / Trail' : 'Radsport'} | **Schwierigkeit:** ${analysis.difficultyScore}/10${sessionConditions.trim() ? ` | **Bedingungen:** ${sessionConditions.trim()}` : ''}`
  );
  lines.push('');
  lines.push('## Kennzahlen');
  lines.push('');
  lines.push('| Kennzahl | Wert |');
  lines.push('| :--- | ---: |');
  lines.push(`| Distanz | ${analysis.totalDistanceKm} km |`);
  lines.push(`| Höhenmeter | +${Math.round(analysis.totalAscentMeters)} m / -${Math.round(analysis.totalDescentMeters)} m |`);
  lines.push(`| Netto-Zeit | ${formatSecondsToTime(analysis.estimatedMovingTimeSeconds)} |`);
  lines.push(`| ${isRun ? 'Ø Pace' : 'Ø Tempo'} | ${isRun && runningMetrics?.avgPaceFormatted ? `${runningMetrics.avgPaceFormatted} /km` : `${analysis.estimatedAverageSpeedKmh} km/h`} |`);
  lines.push(`| Belastung / Erholung | ${isRun && runningMetrics?.rTss !== null && runningMetrics?.rTss !== undefined ? `${runningMetrics.rTss} rTSS` : `${sportsMetrics.recovery.sessionTss} TSS`} (${sportsMetrics.recovery.estimatedHours} h) |`);
  lines.push('');

  if (sections.takeaways && takeaways.length > 0) {
    lines.push('## Coaching-Takeaways');
    lines.push('');
    for (const t of takeaways) {
      lines.push(`- **${t.category} (${t.metricValue}):** ${t.title} — ${t.detail}`);
    }
    lines.push('');
  }

  if (sections.sportsMetrics) {
    lines.push('## Sport- & Leistungsmetriken');
    lines.push('');
    if (sportsMetrics.efficiency.ef !== null) {
      lines.push(`- **Effizienz-Faktor (EF):** ${sportsMetrics.efficiency.ef.toFixed(2)} ${sportsMetrics.efficiency.unit}`);
    }
    if (sportsMetrics.efficiency.decouplingPct !== null) {
      lines.push(`- **Aerobe Entkopplung (${sportsMetrics.efficiency.decouplingLabel}):** ${sportsMetrics.efficiency.decouplingPct > 0 ? '+' : ''}${sportsMetrics.efficiency.decouplingPct}%`);
    }
    if (sportsMetrics.durability.retentionPct !== null) {
      lines.push(`- **Haltbarkeit (Q4 vs. Q1):** ${sportsMetrics.durability.retentionPct}%`);
    }
    if (sportsMetrics.climbing.avgVam !== null) {
      lines.push(`- **Ø Kletter-VAM:** ${sportsMetrics.climbing.avgVam} m/h`);
    }
    if (sportsMetrics.climbing.climbingWkg !== null) {
      lines.push(`- **Kletter-W/kg:** ${sportsMetrics.climbing.climbingWkg.toFixed(2)} W/kg`);
    }
    if (sportsMetrics.performance.estimatedVo2Max !== null) {
      lines.push(`- **Geschätzte VO2max:** ${sportsMetrics.performance.estimatedVo2Max.toFixed(1)} ml/kg/min`);
    }
    lines.push(`- **Athleten-Phänotyp:** ${sportsMetrics.performance.phenotype.primaryLabel}`);
    lines.push('');
  }

  if (sections.zones && (zoneSummary.hr.available || zoneSummary.power.available || zoneSummary.pace.available)) {
    lines.push('## Trainingszonen');
    lines.push('');
    const writeZoneTable = (heading: string, zones: ReportZoneItem[]) => {
      lines.push(`### ${heading}`);
      lines.push('| Zone | Bereich | Zeit | Anteil |');
      lines.push('| :--- | :--- | ---: | ---: |');
      for (const z of zones) {
        lines.push(`| ${z.name} | ${z.rangeLabel} | ${z.timeFormatted} | ${z.percent}% |`);
      }
      lines.push('');
    };
    if (zoneSummary.hr.available) writeZoneTable(`Herzfrequenz (HFmax ${zoneSummary.hr.configuredMaxHr} bpm)`, zoneSummary.hr.zones);
    if (zoneSummary.power.available) writeZoneTable(`Leistung (FTP ${zoneSummary.power.configuredFtp} W)`, zoneSummary.power.zones);
    if (zoneSummary.pace.available) writeZoneTable(`Lauf-Pace (Schwelle ${zoneSummary.pace.thresholdPaceLabel})`, zoneSummary.pace.zones);
  }

  if (sections.climbs && analysis.climbs.length > 0) {
    lines.push(`## Anstiege (${analysis.climbs.length})`);
    lines.push('');
    lines.push('| # | Kategorie | Abschnitt | Länge | Höhenmeter | Ø % | Max % | VAM |');
    lines.push('| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |');
    for (const c of analysis.climbs) {
      const displayVam = payload.climbRealTelemetry?.[c.index]?.actualVam ?? c.vam;
      lines.push(`| #${c.index + 1} | ${c.categoryLabel} | km ${c.startKm}–${c.endKm} | ${c.distanceKm} km | +${Math.round(c.ascentMeters)} m | ${c.avgGradePercent}% | ${c.maxGradePercent}% | ${displayVam} m/h |`);
    }
    lines.push('');
  }

  if (sections.climbHistory && climbHistoryByIndex) {
    const entries = Object.entries(climbHistoryByIndex).filter(([, list]) => list && list.length >= 2);
    if (entries.length > 0) {
      lines.push('## Historischer Anstiegs- & PR-Vergleich');
      lines.push('');
      lines.push('| Anstieg | PR-Aktivität | PR-Zeit | Aktuelle Zeit | Versuche |');
      lines.push('| :--- | :--- | ---: | ---: | ---: |');
      for (const [idxStr, list] of entries) {
        const pr = list.find((a) => a.isPr);
        const cur = list.find((a) => a.isCurrent);
        if (!pr || !cur) continue;
        const prT = pr.movingSec ?? pr.elapsedSec;
        const curT = cur.movingSec ?? cur.elapsedSec;
        lines.push(`| Anstieg #${Number(idxStr) + 1} | ${pr.activityName} (${pr.activityDate || '–'}) | ${prT ? formatSecondsToDigital(prT) : '–'} | ${curT ? formatSecondsToDigital(curT) : '–'} | ${list.length} |`);
      }
      lines.push('');
    }
  }

  if (sections.splits && splits.length > 0) {
    lines.push(`## Etappen-Splits (${payload.splitIntervalKm} km)`);
    lines.push('');
    lines.push('| # | Abschnitt | Tempo/Pace | ±Hm | Ø % | Ø Puls | Dauer | Kumuliert |');
    lines.push('| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const s of splits) {
      lines.push(`| #${s.splitIndex} | km ${s.startKm.toFixed(1)}–${s.endKm.toFixed(1)} | ${isRun ? `${s.paceFormatted} /km` : `${s.avgSpeedKmh.toFixed(1)} km/h`} | +${s.ascentMeters}/-${s.descentMeters}m | ${s.avgGradePercent}% | ${s.avgHr ? `${s.avgHr} bpm` : '–'} | ${formatSecondsToDigital(s.durationSeconds)} | ${formatSecondsToTime(s.cumulativeSeconds)} |`);
    }
    lines.push('');
  }

  if (sections.nutrition) {
    lines.push('## Verpflegung & Hydration');
    lines.push('');
    lines.push(`- **Energieumsatz:** ${sportsMetrics.fueling.totalKcal} kcal`);
    lines.push(`- **Kohlenhydrate:** ${sportsMetrics.fueling.carbsPerHourG} g/h (${sportsMetrics.fueling.totalCarbsG} g gesamt)`);
    lines.push(`- **Flüssigkeit:** ${sportsMetrics.fueling.fluidPerHourMl} ml/h (${(sportsMetrics.fueling.totalFluidMl / 1000).toFixed(2)} L gesamt)`);
    lines.push(`- **Natrium:** ${sportsMetrics.fueling.sodiumPerHourMg} mg/h`);
    lines.push('');
  }

  if (sections.notes && athleteNotes.trim()) {
    lines.push('## Athleten- & Coach-Notizen');
    lines.push('');
    lines.push(athleteNotes.trim());
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Generates a formula-safe UTF-8 CSV report with summary metadata + kilometer splits.
 */
export function buildCsvReport(payload: ReportExportPayload): string {
  const { analysis, activityType, sportsMetrics, splits, customTitle, sessionConditions, athleteNotes } = payload;
  const rows: string[][] = [
    ['Section', 'Metric', 'Value', 'Unit'],
    ['Summary', 'Title', customTitle.trim() || analysis.trackName, ''],
    ['Summary', 'Sport', activityType, ''],
    ['Summary', 'Conditions', sessionConditions.trim(), ''],
    ['Summary', 'Distance', String(analysis.totalDistanceKm), 'km'],
    ['Summary', 'Ascent', String(Math.round(analysis.totalAscentMeters)), 'm'],
    ['Summary', 'Descent', String(Math.round(analysis.totalDescentMeters)), 'm'],
    ['Summary', 'MovingTime', formatSecondsToDigital(analysis.estimatedMovingTimeSeconds), 'hh:mm:ss'],
    ['Summary', 'AvgSpeed', String(analysis.estimatedAverageSpeedKmh), 'km/h'],
    ['Summary', 'SessionTSS', String(sportsMetrics.recovery.sessionTss), 'TSS'],
    ['Summary', 'EfficiencyFactor', sportsMetrics.efficiency.ef !== null ? sportsMetrics.efficiency.ef.toFixed(2) : '', sportsMetrics.efficiency.unit],
    ['Summary', 'AerobicDecoupling', sportsMetrics.efficiency.decouplingPct !== null ? String(sportsMetrics.efficiency.decouplingPct) : '', '%'],
    ['Summary', 'DurabilityQ4Q1', sportsMetrics.durability.retentionPct !== null ? String(sportsMetrics.durability.retentionPct) : '', '%'],
    ['Summary', 'RecoveryEstimate', String(sportsMetrics.recovery.estimatedHours), 'h'],
    ['Summary', 'Notes', athleteNotes.trim().replace(/\r?\n/g, ' '), ''],
    [],
    ['SplitIndex', 'StartKm', 'EndKm', 'DistanceKm', 'DurationSec', 'CumulativeSec', 'AvgSpeedKmh', 'PacePerKm', 'AscentM', 'DescentM', 'AvgGradePct', 'AvgHrBpm', 'AvgPowerW', 'AvgCadence']
  ];

  for (const s of splits) {
    rows.push([
      String(s.splitIndex),
      s.startKm.toFixed(2),
      s.endKm.toFixed(2),
      s.distanceKm.toFixed(2),
      String(Math.round(s.durationSeconds)),
      String(Math.round(s.cumulativeSeconds)),
      s.avgSpeedKmh.toFixed(1),
      s.paceFormatted,
      String(s.ascentMeters),
      String(s.descentMeters),
      String(s.avgGradePercent),
      s.avgHr ? String(s.avgHr) : '',
      s.avgPower ? String(s.avgPower) : '',
      s.avgCadence ? String(s.avgCadence) : ''
    ]);
  }

  return '\uFEFF' + rows.map((r) => r.map((cell) => sanitizeCsvCell(cell)).join(',')).join('\r\n');
}

/**
 * Renders a high-resolution social/Strava PNG Share Card onto an HTMLCanvasElement.
 * Supports Landscape (1200x630) and Portrait Story (1080x1350) in Dark or Light themes.
 */
export function renderShareCardToCanvas(
  canvas: HTMLCanvasElement,
  payload: ReportExportPayload,
  options: ShareCardOptions
): void {
  const { track, analysis, activityType, sportsMetrics, runningMetrics, customTitle, sessionConditions } = payload;
  const isPortrait = options.aspect === 'portrait';
  const isDark = options.theme === 'dark';
  const W = isPortrait ? 1080 : 1200;
  const H = isPortrait ? 1350 : 630;
  const dpr = 2;

  canvas.width = W * dpr;
  canvas.height = H * dpr;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);

  const bg = isDark ? '#0b1120' : '#f8fafc';
  const surface = isDark ? '#111c33' : '#ffffff';
  const border = isDark ? '#1e293b' : '#e2e8f0';
  const textMain = isDark ? '#f8fafc' : '#0f172a';
  const textMuted = isDark ? '#94a3b8' : '#64748b';
  const accent = isDark ? '#818cf8' : '#4f46e5';

  // Background
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle top accent hairline
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, W, 6);

  const pad = isPortrait ? 64 : 52;
  const isRun = activityType === 'running';
  const title = (customTitle.trim() || analysis.trackName).slice(0, 56);

  // Header
  ctx.fillStyle = accent;
  ctx.font = '700 18px "Plus Jakarta Sans", -apple-system, sans-serif';
  const kicker = `${isRun ? 'LAUFSPORT · TRAIL' : 'RADSPORT'}${sessionConditions.trim() ? ` · ${sessionConditions.trim().toUpperCase()}` : ''}`;
  ctx.fillText(kicker, pad, pad + 18);

  ctx.fillStyle = textMain;
  ctx.font = `800 ${isPortrait ? 44 : 36}px "Plus Jakarta Sans", -apple-system, sans-serif`;
  ctx.fillText(title, pad, pad + (isPortrait ? 72 : 62), W - pad * 2);

  ctx.fillStyle = textMuted;
  ctx.font = '500 17px "Plus Jakarta Sans", -apple-system, sans-serif';
  ctx.fillText(
    `GPX Route Master · ${sportsMetrics.performance.phenotype.primaryLabel} · Schwierigkeit ${analysis.difficultyScore}/10`,
    pad,
    pad + (isPortrait ? 106 : 92)
  );

  // Visual panels layout
  const mapBox = isPortrait
    ? { x: pad, y: pad + 138, w: W - pad * 2, h: 480 }
    : { x: pad, y: pad + 118, w: 510, h: 310 };

  const eleBox = isPortrait
    ? { x: pad, y: mapBox.y + mapBox.h + 24, w: W - pad * 2, h: 220 }
    : { x: mapBox.x + mapBox.w + 24, y: mapBox.y, w: W - pad * 2 - mapBox.w - 24, h: 145 };

  const kpiBox = isPortrait
    ? { x: pad, y: eleBox.y + eleBox.h + 28, w: W - pad * 2, h: 300 }
    : { x: eleBox.x, y: eleBox.y + eleBox.h + 20, w: eleBox.w, h: 145 };

  const drawRoundedRect = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fillStyle = surface;
    ctx.fill();
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  };

  // --- Draw Route Map Box ---
  drawRoundedRect(mapBox.x, mapBox.y, mapBox.w, mapBox.h, 16);
  const pts = (track.points || []).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (pts.length >= 2) {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      if (pts[i].lat < minLat) minLat = pts[i].lat;
      if (pts[i].lat > maxLat) maxLat = pts[i].lat;
      if (pts[i].lng < minLng) minLng = pts[i].lng;
      if (pts[i].lng > maxLng) maxLng = pts[i].lng;
    }
    if (Number.isFinite(minLat) && Number.isFinite(maxLat) && Number.isFinite(minLng) && Number.isFinite(maxLng)) {
    const cosLat = Math.max(0.2, Math.cos((((minLat + maxLat) * 0.5) * Math.PI) / 180));
    const spanLng = Math.max(0.0005, (maxLng - minLng) * cosLat);
    const spanLat = Math.max(0.0005, maxLat - minLat);
    const mPad = 30;
    const scale = Math.min((mapBox.w - mPad * 2) / spanLng, (mapBox.h - mPad * 2) / spanLat);
    const ox = mapBox.x + mPad + (mapBox.w - mPad * 2 - spanLng * scale) * 0.5;
    const oy = mapBox.y + mPad + (mapBox.h - mPad * 2 - spanLat * scale) * 0.5;

    const proj = (lat: number, lng: number): [number, number] => [
      ox + (lng - minLng) * cosLat * scale,
      oy + (maxLat - lat) * scale
    ];

    const step = Math.max(1, Math.floor(pts.length / 400));
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += step) {
      const [x, y] = proj(pts[i].lat, pts[i].lng);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    const [ex, ey] = proj(pts[pts.length - 1].lat, pts[pts.length - 1].lng);
    ctx.lineTo(ex, ey);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Climb highlights on route map
    for (const c of analysis.climbs) {
      const s = Math.max(0, c.startIndex);
      const e = Math.min(pts.length - 1, c.endIndex);
      if (e <= s) continue;
      ctx.beginPath();
      const cStep = Math.max(1, Math.floor((e - s) / 80));
      for (let i = s; i <= e; i += cStep) {
        const [x, y] = proj(pts[i].lat, pts[i].lng);
        if (i === s) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = c.hexColor || getClimbHexColor(c.categoryLabel);
      ctx.lineWidth = 5.5;
      ctx.stroke();
    }

    // Start & Finish dots
    const [sx, sy] = proj(pts[0].lat, pts[0].lng);
    ctx.beginPath();
    ctx.arc(sx, sy, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#10b981';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(ex, ey, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#e11d48';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    }
  }

  // --- Draw Elevation Sparkline Box ---
  drawRoundedRect(eleBox.x, eleBox.y, eleBox.w, eleBox.h, 16);
  if (pts.length >= 2) {
    const cumD: number[] = [0];
    let minE = Infinity;
    let maxE = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const e = pts[i].ele ?? 0;
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
      if (i > 0) {
        const d = calculateDistance(pts[i - 1], pts[i]);
        cumD.push(cumD[i - 1] + (Number.isFinite(d) && d > 0 ? d : 0));
      }
    }
    const totD = Math.max(0.1, cumD[cumD.length - 1]);
    const spanE = Math.max(20, maxE - minE);
    const epL = 20;
    const epR = 20;
    const epT = 32;
    const epB = 22;
    const pw = eleBox.w - epL - epR;
    const ph = eleBox.h - epT - epB;

    ctx.fillStyle = textMuted;
    ctx.font = '600 13px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(`HÖHENPROFIL · ${Math.round(minE)}–${Math.round(maxE)} m ü.NN`, eleBox.x + epL, eleBox.y + 22);

    const step = Math.max(1, Math.floor(pts.length / 240));
    ctx.beginPath();
    ctx.moveTo(eleBox.x + epL, eleBox.y + epT + ph);
    for (let i = 0; i < pts.length; i += step) {
      const x = eleBox.x + epL + (cumD[i] / totD) * pw;
      const y = eleBox.y + epT + ph - (((pts[i].ele ?? minE) - minE) / spanE) * ph;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(eleBox.x + epL + pw, eleBox.y + epT + ph);
    ctx.closePath();
    ctx.fillStyle = isDark ? 'rgba(129,140,248,0.24)' : 'rgba(79,70,229,0.16)';
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < pts.length; i += step) {
      const x = eleBox.x + epL + (cumD[i] / totD) * pw;
      const y = eleBox.y + epT + ph - (((pts[i].ele ?? minE) - minE) / spanE) * ph;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.8;
    ctx.stroke();
  }

  // --- Draw KPI Grid ---
  const kpis: Array<{ label: string; value: string; accentColor?: string }> = [
    { label: 'DISTANZ', value: `${analysis.totalDistanceKm} km` },
    { label: 'HÖHENMETER', value: `+${Math.round(analysis.totalAscentMeters)} m`, accentColor: '#10b981' },
    { label: 'NETTO-ZEIT', value: formatSecondsToTime(analysis.estimatedMovingTimeSeconds) },
    {
      label: isRun ? 'Ø PACE' : 'Ø TEMPO',
      value: isRun
        ? runningMetrics?.avgPaceFormatted
          ? `${runningMetrics.avgPaceFormatted} /km`
          : formatPace(analysis.estimatedMovingTimeSeconds, track.distance > 0 ? track.distance : analysis.totalDistanceKm).replace(' min/km', ' /km')
        : `${analysis.estimatedAverageSpeedKmh} km/h`,
      accentColor: accent
    },
    {
      label: isRun ? 'BELASTUNG' : 'TSS / KLETTER-W/KG',
      value: isRun
        ? `${runningMetrics?.rTss ?? sportsMetrics.recovery.sessionTss} rTSS`
        : sportsMetrics.climbing.climbingWkg
        ? `${sportsMetrics.recovery.sessionTss} TSS · ${sportsMetrics.climbing.climbingWkg.toFixed(1)} W/kg`
        : `${sportsMetrics.recovery.sessionTss} TSS`
    },
    {
      label: 'ANSTIEGE',
      value: `${analysis.climbs.length}${sportsMetrics.climbing.avgVam ? ` · ${sportsMetrics.climbing.avgVam} VAM` : ''}`
    }
  ];

  const cols = 3;
  const rows = 2;
  const gap = 14;
  const cellW = (kpiBox.w - gap * (cols - 1)) / cols;
  const cellH = (kpiBox.h - gap * (rows - 1)) / rows;

  kpis.forEach((k, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = kpiBox.x + col * (cellW + gap);
    const y = kpiBox.y + row * (cellH + gap);
    drawRoundedRect(x, y, cellW, cellH, 12);

    ctx.fillStyle = textMuted;
    ctx.font = '700 11px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(k.label, x + 16, y + (isPortrait ? 38 : 26));

    ctx.fillStyle = k.accentColor || textMain;
    ctx.font = `800 ${isPortrait ? 30 : 21}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.fillText(k.value, x + 16, y + (isPortrait ? 86 : 54), cellW - 28);
  });

  // Footer
  ctx.fillStyle = textMuted;
  ctx.font = '500 14px "Plus Jakarta Sans", sans-serif';
  const dateStr = new Date().toLocaleDateString('de-DE', { day: '2-digit', month: 'short', year: 'numeric' });
  ctx.fillText(`GPX Route Master · ${dateStr}`, pad, H - (isPortrait ? 38 : 26));

  ctx.restore();
}
