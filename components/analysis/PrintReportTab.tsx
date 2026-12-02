import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Printer,
  Mountain,
  Flame,
  Droplets,
  Download,
  FileCode2,
  FileText,
  Image as ImageIcon,
  Table2,
  SlidersHorizontal,
  RotateCcw,
  Check,
  Activity,
  Heart,
  Trophy,
  NotebookPen
} from 'lucide-react';
import type { GPXTrack } from '../../types';
import {
  type IntensiveAnalysisResult,
  type RealTrackSplit,
  computeRealTrackSplits,
  formatSecondsToDigital,
  formatSecondsToTime,
  getClimbHexColor
} from '../../utils/intensiveAnalysis';
import { calculateDistance, detectTrackPauses, formatPace } from '../../utils/gpxUtils';
import { triggerHaptic } from '../../utils/haptics';
import { resolveTrackCapabilities } from '../../utils/trackTelemetryCapabilities';
import { computePauseAwareRunningMetrics } from '../../utils/runningMetricsEngine';
import { computeTrackSportsMetrics, type ClimateCondition } from '../../utils/sportsMetricsEngine';
import { computeRealClimbTelemetry, type RankedClimbAttempt } from '../../utils/climbHistoryMatcher';
import {
  type ReportExportPayload,
  type ReportSectionToggles,
  type ReportZoneItem,
  type ShareCardOptions,
  buildCoachingTakeaways,
  buildCsvReport,
  buildMarkdownReport,
  buildStandaloneHtmlReport,
  computeReportZoneSummary,
  renderShareCardToCanvas,
  toSafeExportFilename
} from '../../utils/analysisInsightsAndReport';

export interface PrintReportTabProps {
  track: GPXTrack;
  analysis: IntensiveAnalysisResult;
  activityType?: 'cycling' | 'running';
  ftp?: number;
  weightKg?: number;
  maxHr?: number;
  temperatureC?: number;
  estimatedSpeedKmh?: number;
  climbHistoryByIndex?: Record<number, RankedClimbAttempt[]>;
}

interface PersistedReportDraft {
  customTitle: string;
  sessionConditions: string;
  athleteNotes: string;
  sections: ReportSectionToggles;
}

const DEFAULT_SECTIONS: ReportSectionToggles = {
  visuals: true,
  takeaways: true,
  sportsMetrics: true,
  zones: true,
  climbs: true,
  climbHistory: true,
  splits: true,
  nutrition: true,
  notes: true
};

function getDraftStorageKey(trackId: string): string {
  return `gpx-report-draft-v1:${trackId}`;
}

function loadPersistedDraft(trackId: string): Partial<PersistedReportDraft> | null {
  try {
    const raw = window.localStorage.getItem(getDraftStorageKey(trackId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as Partial<PersistedReportDraft>;
  } catch {
    return null;
  }
}

function savePersistedDraft(trackId: string, draft: PersistedReportDraft): void {
  try {
    window.localStorage.setItem(getDraftStorageKey(trackId), JSON.stringify(draft));
  } catch {
    // Ignore private mode / quota errors gracefully
  }
}

function triggerBlobDownload(content: string, mimeType: string, filename: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function climateFromTemp(tempC: number): ClimateCondition {
  if (tempC < 14) return 'cool';
  if (tempC > 24) return 'warm';
  return 'moderate';
}

function autoSplitStepKm(totalDistanceKm: number): 1 | 5 | 10 {
  if (totalDistanceKm <= 25) return 1;
  if (totalDistanceKm <= 120) return 5;
  return 10;
}

/** Pure React JSX SVG Route Map (no dangerouslySetInnerHTML) */
const RouteMapVectorSvg: React.FC<{ track: GPXTrack; climbs: IntensiveAnalysisResult['climbs'] }> = ({
  track,
  climbs
}) => {
  const width = 420;
  const height = 220;
  const pts = track.points || [];

  const geometry = useMemo(() => {
    if (pts.length < 2) return null;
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
    if (!Number.isFinite(minLat) || !Number.isFinite(minLng)) return null;

    const midLatRad = (((minLat + maxLat) * 0.5) * Math.PI) / 180;
    const cosLat = Math.max(0.2, Math.cos(midLatRad));
    const spanLng = Math.max(0.0005, (maxLng - minLng) * cosLat);
    const spanLat = Math.max(0.0005, maxLat - minLat);
    const pad = 26;
    const innerW = width - pad * 2;
    const innerH = height - pad * 2;
    const scale = Math.min(innerW / spanLng, innerH / spanLat);
    const ox = pad + (innerW - spanLng * scale) * 0.5;
    const oy = pad + (innerH - spanLat * scale) * 0.5;

    const project = (lat: number, lng: number): [number, number] => [
      Number((ox + (lng - minLng) * cosLat * scale).toFixed(1)),
      Number((oy + (maxLat - lat) * scale).toFixed(1))
    ];

    const step = Math.max(1, Math.floor(pts.length / 320));
    const routePts: string[] = [];
    for (let i = 0; i < pts.length; i += step) {
      const [x, y] = project(pts[i].lat, pts[i].lng);
      routePts.push(`${x},${y}`);
    }
    const [endX, endY] = project(pts[pts.length - 1].lat, pts[pts.length - 1].lng);
    routePts.push(`${endX},${endY}`);
    const [startX, startY] = project(pts[0].lat, pts[0].lng);

    const climbOverlays = climbs
      .map((c) => {
        const s = Math.max(0, c.startIndex);
        const e = Math.min(pts.length - 1, c.endIndex);
        if (e <= s) return null;
        const cStep = Math.max(1, Math.floor((e - s) / 60));
        const coords: string[] = [];
        for (let i = s; i <= e; i += cStep) {
          const [x, y] = project(pts[i].lat, pts[i].lng);
          coords.push(`${x},${y}`);
        }
        const [px, py] = project(pts[e].lat, pts[e].lng);
        coords.push(`${px},${py}`);
        return {
          key: c.index,
          points: coords.join(' '),
          color: c.hexColor || getClimbHexColor(c.categoryLabel)
        };
      })
      .filter((x): x is { key: number; points: string; color: string } => x !== null);

    const kmPerPx = 111.32 / scale;
    const targetBarKm = kmPerPx * (width * 0.22);
    const niceSteps = [0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];
    const scaleKm = niceSteps.find((v) => v >= targetBarKm) || Math.round(targetBarKm);
    const scaleBarPx = Math.max(24, Math.min(110, Math.round(scaleKm / Math.max(0.0001, kmPerPx))));
    const scaleLabel = scaleKm < 1 ? `${Math.round(scaleKm * 1000)} m` : `${scaleKm} km`;

    return {
      routePolyline: routePts.join(' '),
      startX,
      startY,
      endX,
      endY,
      climbOverlays,
      scaleBarPx,
      scaleLabel
    };
  }, [pts, climbs]);

  if (!geometry) {
    return (
      <div className="h-[200px] flex items-center justify-center rounded-xl bg-slate-50 dark:bg-slate-800/40 text-xs text-slate-400">
        Keine GPS-Koordinaten verfügbar
      </div>
    );
  }

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-auto block rounded-xl bg-slate-50 dark:bg-slate-950/60 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200"
      role="img"
      aria-label="Streckenverlauf SVG"
    >
      <g className="stroke-slate-200 dark:stroke-slate-800 print:stroke-slate-200" strokeWidth="1" strokeDasharray="3 3">
        <line x1={width * 0.25} y1="12" x2={width * 0.25} y2={height - 12} />
        <line x1={width * 0.5} y1="12" x2={width * 0.5} y2={height - 12} />
        <line x1={width * 0.75} y1="12" x2={width * 0.75} y2={height - 12} />
        <line x1="12" y1={height * 0.33} x2={width - 12} y2={height * 0.33} />
        <line x1="12" y1={height * 0.66} x2={width - 12} y2={height * 0.66} />
      </g>
      <polyline
        points={geometry.routePolyline}
        fill="none"
        stroke="#4f46e5"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {geometry.climbOverlays.map((ov) => (
        <polyline
          key={ov.key}
          points={ov.points}
          fill="none"
          stroke={ov.color}
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.95"
        />
      ))}
      <circle cx={geometry.startX} cy={geometry.startY} r="5" fill="#10b981" stroke="#ffffff" strokeWidth="1.8" />
      <circle cx={geometry.endX} cy={geometry.endY} r="5" fill="#e11d48" stroke="#ffffff" strokeWidth="1.8" />
      <g transform={`translate(${width - 26}, 18)`} className="fill-slate-400">
        <polygon points="0,-7 4,4 0,1 -4,4" />
        <text x="0" y="13" textAnchor="middle" fontSize="8" fontWeight="700">
          N
        </text>
      </g>
      <g transform={`translate(14, ${height - 15})`} className="stroke-slate-500 fill-slate-500">
        <line x1="0" y1="0" x2={geometry.scaleBarPx} y2="0" strokeWidth="2" />
        <line x1="0" y1="-3" x2="0" y2="3" strokeWidth="1.5" />
        <line x1={geometry.scaleBarPx} y1="-3" x2={geometry.scaleBarPx} y2="3" strokeWidth="1.5" />
        <text x={geometry.scaleBarPx + 6} y="3" fontSize="9" fontFamily="monospace" stroke="none">
          {geometry.scaleLabel}
        </text>
      </g>
      <g transform={`translate(${width - 116}, ${height - 12})`} fontSize="9" className="fill-slate-500">
        <circle cx="4" cy="-3" r="3" fill="#10b981" />
        <text x="11" y="0">Start</text>
        <circle cx="52" cy="-3" r="3" fill="#e11d48" />
        <text x="59" y="0">Ziel</text>
      </g>
    </svg>
  );
};

/** Pure React JSX SVG Elevation Profile (no dangerouslySetInnerHTML) */
const ElevationProfileVectorSvg: React.FC<{
  track: GPXTrack;
  analysis: IntensiveAnalysisResult;
}> = ({ track, analysis }) => {
  const width = 520;
  const height = 220;
  const pts = track.points || [];

  const geometry = useMemo(() => {
    const validEle = pts.filter((p) => typeof p.ele === 'number' && Number.isFinite(p.ele));
    if (validEle.length < 2) return null;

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
    const eleSpan = Math.max(20, maxEle - minEle);
    const padL = 44;
    const padR = 16;
    const padT = 22;
    const padB = 26;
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

    const yTicks = [0, 0.33, 0.67, 1].map((f) => {
      const val = Math.round(minEle + eleSpan * f);
      return { val, y: toY(val) };
    });

    const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const km = totalKm * f;
      return {
        x: toX(km),
        label: totalKm >= 10 ? `${Math.round(km)} km` : `${km.toFixed(1)} km`
      };
    });

    const climbBands = analysis.climbs.map((c) => {
      const x1 = toX(Math.min(totalKm, c.startKm));
      const x2 = toX(Math.min(totalKm, c.endKm));
      return {
        index: c.index,
        x1,
        x2,
        w: Math.max(2, x2 - x1),
        midX: Number(((x1 + x2) * 0.5).toFixed(1)),
        color: c.hexColor || getClimbHexColor(c.categoryLabel)
      };
    });

    return { areaPath, linePath, yTicks, xTicks, climbBands, padL, padR, padT, plotH };
  }, [pts, analysis.climbs]);

  if (!geometry) {
    return (
      <div className="h-[200px] flex items-center justify-center rounded-xl bg-slate-50 dark:bg-slate-800/40 text-xs text-slate-400">
        Keine Höhendaten verfügbar
      </div>
    );
  }

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-auto block rounded-xl bg-slate-50 dark:bg-slate-950/60 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200"
      role="img"
      aria-label="Höhenprofil SVG"
    >
      {geometry.yTicks.map((t, i) => (
        <g key={i}>
          <line
            x1={geometry.padL}
            y1={t.y}
            x2={width - geometry.padR}
            y2={t.y}
            className="stroke-slate-200 dark:stroke-slate-800 print:stroke-slate-200"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
          <text x={geometry.padL - 6} y={t.y + 3} textAnchor="end" fontSize="9" fontFamily="monospace" className="fill-slate-500">
            {t.val}m
          </text>
        </g>
      ))}
      {geometry.climbBands.map((cb) => (
        <g key={cb.index}>
          <rect x={cb.x1} y={geometry.padT} width={cb.w} height={geometry.plotH} fill={cb.color} opacity="0.22" />
          <line
            x1={cb.x2}
            y1={geometry.padT}
            x2={cb.x2}
            y2={geometry.padT + geometry.plotH}
            stroke={cb.color}
            strokeWidth="1.2"
            strokeDasharray="2 2"
          />
          <text x={cb.midX} y={geometry.padT - 6} textAnchor="middle" fontSize="9" fontWeight="700" fill={cb.color}>
            #{cb.index + 1}
          </text>
        </g>
      ))}
      <path d={geometry.areaPath} fill="#4f46e5" fillOpacity="0.18" />
      <path d={geometry.linePath} fill="none" stroke="#4f46e5" strokeWidth="2.2" strokeLinejoin="round" />
      {geometry.xTicks.map((t, i) => (
        <text key={i} x={t.x} y={height - 8} textAnchor="middle" fontSize="9" fontFamily="monospace" className="fill-slate-500">
          {t.label}
        </text>
      ))}
    </svg>
  );
};

/** Pure React JSX Zone Bar Distribution */
const ZoneBarsBlock: React.FC<{
  title: string;
  subtitle: string;
  zones: ReportZoneItem[];
}> = ({ title, subtitle, zones }) => (
  <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200 space-y-2.5 print-avoid-break">
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="font-bold text-slate-800 dark:text-slate-100 print:text-slate-900">{title}</span>
      <span className="font-mono tabular-nums text-[11px] text-slate-500 print:text-slate-600">{subtitle}</span>
    </div>
    <div className="space-y-1.5">
      {zones.map((z) => (
        <div key={z.id} className="grid grid-cols-12 items-center gap-2 text-[11px]">
          <div className="col-span-4 sm:col-span-4 truncate">
            <span className="font-semibold text-slate-800 dark:text-slate-200 print:text-slate-900">{z.name}</span>
            <span className="hidden sm:inline text-[10px] font-mono text-slate-400 ml-1.5">({z.rangeLabel})</span>
          </div>
          <div className="col-span-5 sm:col-span-5 h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 print:bg-slate-200 overflow-hidden">
            <div
              className="h-full rounded-full"
              style={{ width: `${Math.max(z.percent > 0 ? 3 : 0, Math.min(100, z.percent))}%`, backgroundColor: z.color }}
            />
          </div>
          <div className="col-span-3 sm:col-span-3 text-right font-mono tabular-nums whitespace-nowrap">
            <span className="font-bold text-slate-900 dark:text-white print:text-slate-900">{z.percent}%</span>
            <span className="text-slate-400 ml-1.5">{z.timeFormatted}</span>
          </div>
        </div>
      ))}
    </div>
  </div>
);

export const PrintReportTab: React.FC<PrintReportTabProps> = ({
  track,
  analysis,
  activityType,
  ftp = 220,
  weightKg = 75,
  maxHr = 185,
  temperatureC = 20,
  estimatedSpeedKmh = 24,
  climbHistoryByIndex
}) => {
  const effectiveActivity: 'cycling' | 'running' =
    activityType || (analysis.activityType === 'running' || track.activityType === 'running' ? 'running' : 'cycling');
  const isRun = effectiveActivity === 'running';

  const capabilities = useMemo(
    () => resolveTrackCapabilities({ ...track, activityType: effectiveActivity }),
    [track, effectiveActivity]
  );

  const runningMetrics = useMemo(() => {
    if (!isRun || !capabilities.hasPowerPhysicsTabData) return null;
    return computePauseAwareRunningMetrics(track);
  }, [isRun, capabilities.hasPowerPhysicsTabData, track]);

  const sportsMetrics = useMemo(
    () =>
      computeTrackSportsMetrics(track, {
        ftp,
        weightKg,
        maxHr,
        estimatedSpeedKmh,
        climate: climateFromTemp(temperatureC),
        activityTypeOverride: effectiveActivity
      }),
    [track, ftp, weightKg, maxHr, estimatedSpeedKmh, temperatureC, effectiveActivity]
  );

  const pauseStats = useMemo(() => detectTrackPauses(track), [track]);

  const takeaways = useMemo(
    () =>
      buildCoachingTakeaways({
        track,
        analysis,
        sportsMetrics,
        runningMetrics,
        pauseStats,
        capabilities,
        activityType: effectiveActivity
      }),
    [track, analysis, sportsMetrics, runningMetrics, pauseStats, capabilities, effectiveActivity]
  );

  const zoneSummary = useMemo(
    () => computeReportZoneSummary(track, effectiveActivity, maxHr, ftp),
    [track, effectiveActivity, maxHr, ftp]
  );

  // Split interval choice for report (Auto adapts to route length for clean A4 print)
  const [splitStepMode, setSplitStepMode] = useState<'auto' | 1 | 5 | 10>('auto');
  const effectiveSplitKm = useMemo(() => {
    if (splitStepMode === 'auto') return autoSplitStepKm(analysis.totalDistanceKm);
    return splitStepMode;
  }, [splitStepMode, analysis.totalDistanceKm]);

  const reportSplits = useMemo<RealTrackSplit[]>(
    () =>
      computeRealTrackSplits(
        { ...track, activityType: effectiveActivity },
        effectiveSplitKm,
        analysis.estimatedAverageSpeedKmh || estimatedSpeedKmh
      ),
    [track, effectiveSplitKm, effectiveActivity, analysis.estimatedAverageSpeedKmh, estimatedSpeedKmh]
  );

  // Persisted editable metadata & section toggles per track
  const [sections, setSections] = useState<ReportSectionToggles>(DEFAULT_SECTIONS);
  const [customTitle, setCustomTitle] = useState<string>('');
  const [sessionConditions, setSessionConditions] = useState<string>('');
  const [athleteNotes, setAthleteNotes] = useState<string>('');
  const [showConfigDrawer, setShowConfigDrawer] = useState<boolean>(false);
  const [showShareCardDrawer, setShowShareCardDrawer] = useState<boolean>(false);
  const [shareCardOptions, setShareCardOptions] = useState<ShareCardOptions>({
    aspect: 'landscape',
    theme: 'dark'
  });
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);
  const shareCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hydratedTrackIdRef = useRef<string | null>(null);

  useEffect(() => {
    hydratedTrackIdRef.current = null;
    const saved = loadPersistedDraft(track.id);
    if (saved) {
      setCustomTitle(typeof saved.customTitle === 'string' ? saved.customTitle : '');
      setSessionConditions(typeof saved.sessionConditions === 'string' ? saved.sessionConditions : '');
      setAthleteNotes(typeof saved.athleteNotes === 'string' ? saved.athleteNotes : '');
      setSections({ ...DEFAULT_SECTIONS, ...(saved.sections || {}) });
    } else {
      setCustomTitle('');
      setSessionConditions('');
      setAthleteNotes('');
      setSections(DEFAULT_SECTIONS);
    }
    hydratedTrackIdRef.current = track.id;
  }, [track.id]);

  useEffect(() => {
    if (hydratedTrackIdRef.current !== track.id) return;
    savePersistedDraft(track.id, {
      customTitle,
      sessionConditions,
      athleteNotes,
      sections
    });
  }, [track.id, customTitle, sessionConditions, athleteNotes, sections]);

  const climbRealTelemetry = useMemo(() => {
    const map: Record<number, { actualVam?: number | null }> = {};
    for (const climb of analysis.climbs) {
      const tel = computeRealClimbTelemetry(climb, track.points, {
        activityType: effectiveActivity,
        weightKg
      });
      map[climb.index] = { actualVam: tel.actualVam };
    }
    return map;
  }, [analysis.climbs, track.points, effectiveActivity, weightKg]);

  const exportPayload = useMemo<ReportExportPayload>(
    () => ({
      track,
      analysis,
      activityType: effectiveActivity,
      sportsMetrics,
      runningMetrics,
      capabilities,
      takeaways,
      zoneSummary,
      splits: reportSplits,
      splitIntervalKm: effectiveSplitKm,
      climbRealTelemetry,
      climbHistoryByIndex,
      sections,
      customTitle,
      sessionConditions,
      athleteNotes,
      ftp,
      weightKg,
      maxHr,
      temperatureC
    }),
    [
      track,
      analysis,
      effectiveActivity,
      sportsMetrics,
      runningMetrics,
      capabilities,
      takeaways,
      zoneSummary,
      reportSplits,
      effectiveSplitKm,
      climbRealTelemetry,
      climbHistoryByIndex,
      sections,
      customTitle,
      sessionConditions,
      athleteNotes,
      ftp,
      weightKg,
      maxHr,
      temperatureC
    ]
  );

  // Live render PNG Share Card canvas whenever drawer is open or options/payload change
  useEffect(() => {
    if (!showShareCardDrawer || !shareCanvasRef.current) return;
    renderShareCardToCanvas(shareCanvasRef.current, exportPayload, shareCardOptions);
  }, [showShareCardDrawer, exportPayload, shareCardOptions]);

  const flashFeedback = (msg: string) => {
    setExportFeedback(msg);
    window.setTimeout(() => setExportFeedback(null), 2400);
  };

  const handlePrint = () => {
    triggerHaptic('medium');
    window.print();
  };

  const handleDownloadHtml = () => {
    triggerHaptic('light');
    const html = buildStandaloneHtmlReport(exportPayload);
    triggerBlobDownload(html, 'text/html;charset=utf-8', toSafeExportFilename(customTitle || analysis.trackName, 'html'));
    flashFeedback('Offline-HTML gespeichert');
  };

  const handleDownloadMarkdown = () => {
    triggerHaptic('light');
    const md = buildMarkdownReport(exportPayload);
    triggerBlobDownload(md, 'text/markdown;charset=utf-8', toSafeExportFilename(customTitle || analysis.trackName, 'md'));
    flashFeedback('Markdown (.md) gespeichert');
  };

  const handleDownloadCsv = () => {
    triggerHaptic('light');
    const csv = buildCsvReport(exportPayload);
    triggerBlobDownload(csv, 'text/csv;charset=utf-8', toSafeExportFilename(customTitle || analysis.trackName, 'csv'));
    flashFeedback('CSV-Daten gespeichert');
  };

  const handleDownloadPng = () => {
    triggerHaptic('medium');
    const canvas = shareCanvasRef.current || document.createElement('canvas');
    renderShareCardToCanvas(canvas, exportPayload, shareCardOptions);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = toSafeExportFilename(
        `${customTitle || analysis.trackName}-${shareCardOptions.aspect}`,
        'png'
      );
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      flashFeedback('PNG Share Card gespeichert');
    }, 'image/png');
  };

  const hasAnyZones = zoneSummary.hr.available || zoneSummary.power.available || zoneSummary.pace.available;
  const scannedHistoryEntries = useMemo(() => {
    if (!climbHistoryByIndex) return [];
    return Object.entries(climbHistoryByIndex)
      .map(([idx, list]) => ({ climbIndex: Number(idx), list }))
      .filter((entry) => entry.list && entry.list.length >= 2);
  }, [climbHistoryByIndex]);

  const effectiveTitle = customTitle.trim() || analysis.trackName;
  const generatedDate = new Date().toLocaleDateString('de-DE', {
    day: '2-digit',
    month: 'long',
    year: 'numeric'
  });

  const sectionToggleList: Array<{ key: keyof ReportSectionToggles; label: string }> = [
    { key: 'visuals', label: 'Karte & Höhenprofil' },
    { key: 'takeaways', label: 'Coaching-Takeaways' },
    { key: 'sportsMetrics', label: 'Sport-Metriken' },
    { key: 'zones', label: 'Trainingszonen' },
    { key: 'climbs', label: 'Anstiege' },
    { key: 'climbHistory', label: 'Historie / PRs' },
    { key: 'splits', label: 'Etappen-Splits' },
    { key: 'nutrition', label: 'Verpflegung' },
    { key: 'notes', label: 'Notizen' }
  ];

  return (
    <div className="space-y-5">
      {/* Studio Action Toolbar (hidden in print) */}
      <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-3 print:hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Report &amp; Export Studio
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Mehrseitiger A4-PDF-Bericht, PNG Share Card, Offline-HTML, Markdown und CSV
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Drucken / PDF</span>
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setShowShareCardDrawer((prev) => !prev);
              }}
              className={`px-3 py-2 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                showShareCardDrawer
                  ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>PNG Share Card</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadHtml}
              className="px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              <span>HTML</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadMarkdown}
              className="px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Markdown</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadCsv}
              className="px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Table2 className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setShowConfigDrawer((prev) => !prev);
              }}
              className={`px-3 py-2 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                showConfigDrawer
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Anpassen &amp; Notizen</span>
            </button>
          </div>
        </div>

        {exportFeedback && (
          <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
            <Check className="w-3.5 h-3.5" />
            <span>{exportFeedback}</span>
          </div>
        )}

        {/* Section Toggles + Editable Notes Drawer */}
        {showConfigDrawer && (
          <div className="pt-3 border-t border-slate-200 dark:border-slate-700/80 space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Sichtbare Report-Abschnitte
                </span>
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="text-slate-500">Split-Raster:</span>
                  {(['auto', 1, 5, 10] as const).map((step) => (
                    <button
                      key={String(step)}
                      type="button"
                      onClick={() => setSplitStepMode(step)}
                      className={`px-2 py-0.5 rounded font-mono font-semibold cursor-pointer ${
                        splitStepMode === step
                          ? 'bg-indigo-600 text-white'
                          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {step === 'auto' ? `Auto (${effectiveSplitKm}km)` : `${step}km`}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {sectionToggleList.map((item) => {
                  const active = sections[item.key];
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        setSections((prev) => ({ ...prev, [item.key]: !prev[item.key] }));
                      }}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-400 line-through'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-300">Report-Titel (optional)</span>
                <input
                  type="text"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  placeholder={analysis.trackName}
                  maxLength={120}
                  className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  Bedingungen / Kontext (z. B. 18°C, Gegenwind, Wettkampf)
                </span>
                <input
                  type="text"
                  value={sessionConditions}
                  onChange={(e) => setSessionConditions(e.target.value)}
                  placeholder="Sonnig, 18°C · Trainingsblock Woche 4"
                  maxLength={120}
                  className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <NotebookPen className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Athleten- &amp; Coach-Notizen (automatisch für diesen Track gespeichert)</span>
                </span>
                {(customTitle || sessionConditions || athleteNotes) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomTitle('');
                      setSessionConditions('');
                      setAthleteNotes('');
                      setSections(DEFAULT_SECTIONS);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-rose-600 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Zurücksetzen</span>
                  </button>
                )}
              </div>
              <textarea
                rows={3}
                value={athleteNotes}
                onChange={(e) => setAthleteNotes(e.target.value)}
                placeholder="Pacing-Gefühl, Beine am Hauptanstieg, Verpflegungs-Feedback oder Trainingsnotizen..."
                maxLength={2000}
                className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
            </label>
          </div>
        )}

        {/* PNG Share Card Live Preview Drawer */}
        {showShareCardDrawer && (
          <div className="pt-3 border-t border-slate-200 dark:border-slate-700/80 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex p-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                  {(['landscape', 'portrait'] as const).map((aspect) => (
                    <button
                      key={aspect}
                      type="button"
                      onClick={() => setShareCardOptions((p) => ({ ...p, aspect }))}
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap ${
                        shareCardOptions.aspect === aspect
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {aspect === 'landscape' ? 'Landscape (1200×630)' : 'Story (1080×1350)'}
                    </button>
                  ))}
                </div>

                <div className="inline-flex p-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                  {(['dark', 'light'] as const).map((theme) => (
                    <button
                      key={theme}
                      type="button"
                      onClick={() => setShareCardOptions((p) => ({ ...p, theme }))}
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap ${
                        shareCardOptions.theme === theme
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {theme === 'dark' ? 'Dunkel' : 'Hell'}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={handleDownloadPng}
                className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>High-Res PNG herunterladen</span>
              </button>
            </div>

            <div className="flex justify-center bg-slate-200/60 dark:bg-slate-950/60 p-3 rounded-xl border border-slate-200 dark:border-slate-800">
              <canvas
                ref={shareCanvasRef}
                className={`rounded-lg shadow-md border border-slate-300 dark:border-slate-700 ${
                  shareCardOptions.aspect === 'portrait' ? 'max-h-[420px] w-auto' : 'w-full max-w-[680px] h-auto'
                }`}
              />
            </div>
          </div>
        )}
      </div>

      {/* Live Multi-Page A4 Printable Sheet */}
      <article
        id="printable-activity-report"
        className="p-6 sm:p-8 rounded-2xl bg-white dark:bg-slate-900 print:bg-white border border-slate-200 dark:border-slate-800 print:border-none shadow-sm print:shadow-none space-y-6"
      >
        {/* Document Header */}
        <header className="border-b border-slate-200 dark:border-slate-800 print:border-slate-200 pb-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 print:text-indigo-700">
              <span>{isRun ? 'Laufsport & Trail' : 'Radsport'}</span>
              <span aria-hidden="true"> · </span>
              <span>Aktivitätsbericht</span>
              {sessionConditions.trim() && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>{sessionConditions.trim()}</span>
                </>
              )}
            </div>
            <h1 className="text-2xl font-black text-slate-900 dark:text-white print:text-slate-900 tracking-tight mt-1">
              {effectiveTitle}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 print:text-slate-600 mt-1">
              Erstellt am {generatedDate}
              <span aria-hidden="true"> · </span>
              Profil: {sportsMetrics.performance.phenotype.primaryLabel}
            </p>
          </div>

          <div className="text-left sm:text-right font-mono tabular-nums text-xs text-slate-600 dark:text-slate-300 print:text-slate-700 shrink-0">
            <div className="font-bold text-slate-900 dark:text-white print:text-slate-900">
              Schwierigkeit {analysis.difficultyScore}/10
            </div>
            <div className="text-[11px] text-slate-500">
              {isRun ? `HFmax ${maxHr} bpm` : `FTP ${ftp} W · ${weightKg} kg`}
            </div>
          </div>
        </header>

        {/* Core 6 KPIs */}
        <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 print-avoid-break">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
            <span className="text-[11px] text-slate-500 block">Distanz</span>
            <span className="text-base font-black text-slate-900 dark:text-white print:text-slate-900 font-mono tabular-nums">
              {analysis.totalDistanceKm} km
            </span>
          </div>
          {capabilities.hasRealElevation && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
              <span className="text-[11px] text-slate-500 block">Höhenmeter</span>
              <span className="text-base font-black text-emerald-600 dark:text-emerald-400 print:text-emerald-700 font-mono tabular-nums">
                +{Math.round(analysis.totalAscentMeters)} m
              </span>
            </div>
          )}
          {capabilities.hasRealElevation && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
              <span className="text-[11px] text-slate-500 block">Abstieg</span>
              <span className="text-base font-black text-rose-600 dark:text-rose-400 print:text-rose-700 font-mono tabular-nums">
                -{Math.round(analysis.totalDescentMeters)} m
              </span>
            </div>
          )}
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
            <span className="text-[11px] text-slate-500 block">
              {isRun ? 'Laufzeit (Netto)' : 'Fahrzeit (Netto)'}
            </span>
            <span className="text-base font-black text-slate-900 dark:text-white print:text-slate-900 font-mono tabular-nums">
              {formatSecondsToTime(analysis.estimatedMovingTimeSeconds)}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
            <span className="text-[11px] text-slate-500 block">{isRun ? 'Ø Pace' : 'Ø Tempo'}</span>
            <span className="text-base font-black text-indigo-600 dark:text-indigo-400 print:text-indigo-700 font-mono tabular-nums">
              {isRun
                ? runningMetrics?.avgPaceFormatted
                  ? `${runningMetrics.avgPaceFormatted} /km`
                  : formatPace(analysis.estimatedMovingTimeSeconds, track.distance > 0 ? track.distance : analysis.totalDistanceKm)
                : `${analysis.estimatedAverageSpeedKmh} km/h`}
            </span>
          </div>
          {capabilities.hasRealElevation && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
              <span className="text-[11px] text-slate-500 block">Höchster Punkt</span>
              <span className="text-base font-black text-slate-900 dark:text-white print:text-slate-900 font-mono tabular-nums">
                {Math.round(analysis.maxElevation)} m
              </span>
            </div>
          )}
        </section>

        {/* Embedded Vector Route Map & Elevation Profile */}
        {sections.visuals && (
          <section className="grid grid-cols-1 md:grid-cols-12 gap-4 print-avoid-break">
            <div className="md:col-span-5 space-y-1.5">
              <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 print:text-slate-700">
                Streckenverlauf &amp; markierte Anstiege
              </div>
              <RouteMapVectorSvg track={track} climbs={analysis.climbs} />
            </div>
            <div className="md:col-span-7 space-y-1.5">
              <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 print:text-slate-700">
                Höhenprofil ({Math.round(analysis.minElevation)}m – {Math.round(analysis.maxElevation)}m ü.NN)
              </div>
              <ElevationProfileVectorSvg track={track} analysis={analysis} />
            </div>
          </section>
        )}

        {/* Executive Coaching Takeaways */}
        {sections.takeaways && takeaways.length > 0 && (
          <section className="space-y-2.5 print-avoid-break">
            <h2 className="text-xs font-bold text-slate-600 dark:text-slate-300 print:text-slate-700 flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-indigo-500" />
              <span>Coaching-Takeaways &amp; Kernbefunde</span>
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {takeaways.map((t) => (
                <div
                  key={t.id}
                  className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-slate-500 dark:text-slate-400 print:text-slate-600">
                      {t.category}
                    </span>
                    <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white print:text-slate-900">
                      {t.metricValue}
                    </span>
                  </div>
                  <div className="text-xs font-bold text-slate-900 dark:text-slate-100 print:text-slate-900">
                    {t.title}
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 print:text-slate-600 leading-relaxed">
                    {t.detail}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Sports & Fitness Telemetry (Full Cycling + Running Parity, Strictly Gated) */}
        {sections.sportsMetrics && (
          <section className="space-y-2.5 print-avoid-break">
            <h2 className="text-xs font-bold text-slate-600 dark:text-slate-300 print:text-slate-700">
              Sport- &amp; Leistungsmetriken
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
                <span className="font-sans text-[11px] text-slate-500 block">Effizienz-Faktor (EF)</span>
                <span className="text-sm font-black text-slate-900 dark:text-white print:text-slate-900">
                  {sportsMetrics.efficiency.ef !== null
                    ? `${sportsMetrics.efficiency.ef.toFixed(2)} ${sportsMetrics.efficiency.unit}`
                    : '–'}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
                <span className="font-sans text-[11px] text-slate-500 block">
                  Entkopplung ({sportsMetrics.efficiency.decouplingLabel || 'Pw:Hr'})
                </span>
                <span className="text-sm font-black text-slate-900 dark:text-white print:text-slate-900">
                  {sportsMetrics.efficiency.decouplingPct !== null
                    ? `${sportsMetrics.efficiency.decouplingPct > 0 ? '+' : ''}${sportsMetrics.efficiency.decouplingPct}%`
                    : '–'}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
                <span className="font-sans text-[11px] text-slate-500 block">Haltbarkeit (Q4/Q1)</span>
                <span className="text-sm font-black text-slate-900 dark:text-white print:text-slate-900">
                  {sportsMetrics.durability.retentionPct !== null ? `${sportsMetrics.durability.retentionPct}%` : '–'}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
                <span className="font-sans text-[11px] text-slate-500 block">Belastung &amp; Erholung</span>
                <span className="text-sm font-black text-slate-900 dark:text-white print:text-slate-900">
                  {isRun && runningMetrics?.rTss !== null && runningMetrics?.rTss !== undefined
                    ? `${runningMetrics.rTss} rTSS`
                    : `${sportsMetrics.recovery.sessionTss} TSS`}{' '}
                  · {sportsMetrics.recovery.estimatedHours} h
                </span>
              </div>

              {sportsMetrics.climbing.avgVam !== null && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
                  <span className="font-sans text-[11px] text-slate-500 block">Ø Kletter-VAM</span>
                  <span className="text-sm font-black text-slate-900 dark:text-white print:text-slate-900">
                    {sportsMetrics.climbing.avgVam} m/h
                  </span>
                </div>
              )}

              {sportsMetrics.climbing.climbingWkg !== null && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
                  <span className="font-sans text-[11px] text-slate-500 block">Kletter-W/kg</span>
                  <span className="text-sm font-black text-slate-900 dark:text-white print:text-slate-900">
                    {sportsMetrics.climbing.climbingWkg.toFixed(2)} W/kg
                  </span>
                </div>
              )}

              {!isRun && sportsMetrics.efficiency.normalizedPower !== null && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
                  <span className="font-sans text-[11px] text-slate-500 block">Normalized Power</span>
                  <span className="text-sm font-black text-slate-900 dark:text-white print:text-slate-900">
                    {sportsMetrics.efficiency.normalizedPower} W
                  </span>
                </div>
              )}

              {isRun && runningMetrics?.avgGapPaceFormatted && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
                  <span className="font-sans text-[11px] text-slate-500 block">GAP (Minetti)</span>
                  <span className="text-sm font-black text-emerald-700 dark:text-emerald-400 print:text-emerald-700">
                    {runningMetrics.avgGapPaceFormatted} /km
                  </span>
                </div>
              )}

              {sportsMetrics.performance.estimatedVo2Max !== null && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
                  <span className="font-sans text-[11px] text-slate-500 block">VO2max (geschätzt)</span>
                  <span className="text-sm font-black text-indigo-600 dark:text-indigo-400 print:text-indigo-700">
                    {sportsMetrics.performance.estimatedVo2Max.toFixed(1)} ml/kg/min
                  </span>
                </div>
              )}

              {sportsMetrics.efficiency.avgHr !== null && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200">
                  <span className="font-sans text-[11px] text-slate-500 block">Ø Herzfrequenz</span>
                  <span className="text-sm font-black text-rose-600 dark:text-rose-400 print:text-rose-700">
                    {sportsMetrics.efficiency.avgHr} bpm
                  </span>
                </div>
              )}
            </div>
          </section>
        )}

        {/* Training Zones Visual Breakdown */}
        {sections.zones && hasAnyZones && (
          <section className="space-y-3">
            <h2 className="text-xs font-bold text-slate-600 dark:text-slate-300 print:text-slate-700 flex items-center gap-1.5">
              <Heart className="w-3.5 h-3.5 text-rose-500" />
              <span>Trainingszonen-Verteilung</span>
            </h2>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {zoneSummary.hr.available && (
                <ZoneBarsBlock
                  title={`Herzfrequenz-Zonen (HFmax ${zoneSummary.hr.configuredMaxHr} bpm)`}
                  subtitle={`Ø ${zoneSummary.hr.avgHr} · Max ${zoneSummary.hr.maxHr} bpm`}
                  zones={zoneSummary.hr.zones}
                />
              )}
              {zoneSummary.power.available && (
                <ZoneBarsBlock
                  title={`Leistungszonen (FTP ${zoneSummary.power.configuredFtp} W)`}
                  subtitle={`Ø ${zoneSummary.power.avgPowerW} W`}
                  zones={zoneSummary.power.zones}
                />
              )}
              {zoneSummary.pace.available && (
                <ZoneBarsBlock
                  title="Lauf-Pace-Zonen"
                  subtitle={`Schwelle ${zoneSummary.pace.thresholdPaceLabel}`}
                  zones={zoneSummary.pace.zones}
                />
              )}
            </div>
          </section>
        )}

        {/* Climbs Breakdown Table */}
        {sections.climbs && (
          <section className="space-y-2 print-avoid-break">
            <h2 className="text-xs font-bold text-slate-600 dark:text-slate-300 print:text-slate-700 flex items-center gap-1.5">
              <Mountain className="w-3.5 h-3.5 text-amber-500" />
              <span>
                {isRun
                  ? `Identifizierte Trail- & Steigungsabschnitte (${analysis.climbs.length})`
                  : `Identifizierte Bergwertungen & Pässe (${analysis.climbs.length})`}
              </span>
            </h2>

            {analysis.climbs.length === 0 ? (
              <p className="text-xs text-slate-500 italic py-1">
                Keine nennenswerten kategorisierten Anstiege auf dieser Strecke identifiziert.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 print:border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 print:bg-slate-50 text-slate-500 font-semibold text-[11px]">
                    <tr>
                      <th className="py-2 px-3">#</th>
                      <th className="py-2 px-3">Kategorie</th>
                      <th className="py-2 px-3">Abschnitt</th>
                      <th className="py-2 px-3 text-right">Länge</th>
                      <th className="py-2 px-3 text-right">Höhengewinn</th>
                      <th className="py-2 px-3 text-right">Ø %</th>
                      <th className="py-2 px-3 text-right">Max %</th>
                      <th className="py-2 px-3 text-right">VAM</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 print:divide-slate-200 font-mono tabular-nums text-[11px]">
                    {analysis.climbs.map((climb) => (
                      <tr key={climb.index}>
                        <td className="py-2 px-3 font-sans font-bold text-slate-800 dark:text-slate-200 print:text-slate-900">
                          #{climb.index + 1}
                        </td>
                        <td className="py-2 px-3 font-sans">
                          <span
                            className="px-2 py-0.5 rounded text-[10px] font-bold text-white"
                            style={{ backgroundColor: climb.hexColor }}
                          >
                            {climb.categoryLabel}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-slate-700 dark:text-slate-300 print:text-slate-800">
                          km {climb.startKm} → {climb.endKm}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-700 dark:text-slate-300 print:text-slate-800">
                          {climb.distanceKm} km
                        </td>
                        <td className="py-2 px-3 text-right text-emerald-600 dark:text-emerald-400 print:text-emerald-700 font-bold">
                          +{Math.round(climb.ascentMeters)} m
                        </td>
                        <td className="py-2 px-3 text-right text-amber-600 dark:text-amber-400 print:text-amber-700 font-bold">
                          {climb.avgGradePercent}%
                        </td>
                        <td className="py-2 px-3 text-right text-rose-600 dark:text-rose-400 print:text-rose-700 font-bold">
                          {climb.maxGradePercent}%
                        </td>
                        <td className="py-2 px-3 text-right text-indigo-600 dark:text-indigo-400 print:text-indigo-700 font-bold">
                          {climbRealTelemetry[climb.index]?.actualVam ?? climb.vam} m/h
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* Historical Climb PR Comparison (shown when user scanned climb history) */}
        {sections.climbHistory && scannedHistoryEntries.length > 0 && (
          <section className="space-y-2 print-avoid-break">
            <h2 className="text-xs font-bold text-slate-600 dark:text-slate-300 print:text-slate-700 flex items-center gap-1.5">
              <Trophy className="w-3.5 h-3.5 text-amber-500" />
              <span>Historischer Anstiegs- &amp; PR-Vergleich</span>
            </h2>
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 print:border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 print:bg-slate-50 text-slate-500 font-semibold text-[11px]">
                  <tr>
                    <th className="py-2 px-3">Anstieg</th>
                    <th className="py-2 px-3">Bestzeit (PR-Aktivität)</th>
                    <th className="py-2 px-3 text-right">PR-Zeit</th>
                    <th className="py-2 px-3 text-right">Aktuelle Zeit</th>
                    <th className="py-2 px-3 text-right">Delta</th>
                    <th className="py-2 px-3 text-right">Versuche</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 print:divide-slate-200 font-mono tabular-nums text-[11px]">
                  {scannedHistoryEntries.map(({ climbIndex, list }) => {
                    const pr = list.find((a) => a.isPr);
                    const cur = list.find((a) => a.isCurrent);
                    if (!pr || !cur) return null;
                    const prT = pr.movingSec ?? pr.elapsedSec;
                    const curT = cur.movingSec ?? cur.elapsedSec;
                    const diff = prT && curT ? curT - prT : null;
                    return (
                      <tr key={climbIndex}>
                        <td className="py-2 px-3 font-sans font-bold text-slate-800 dark:text-slate-200 print:text-slate-900">
                          Anstieg #{climbIndex + 1}
                        </td>
                        <td className="py-2 px-3 font-sans text-slate-700 dark:text-slate-300 print:text-slate-800">
                          {pr.activityName} ({pr.activityDate ? pr.activityDate.slice(0, 10) : '–'})
                        </td>
                        <td className="py-2 px-3 text-right font-bold text-amber-600 dark:text-amber-400 print:text-amber-700">
                          {prT ? formatSecondsToDigital(prT) : '–'}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-900 dark:text-white print:text-slate-900">
                          {curT ? formatSecondsToDigital(curT) : '–'}
                        </td>
                        <td className="py-2 px-3 text-right font-bold">
                          {diff === null ? '–' : diff === 0 ? 'Neuer PR' : `+${formatSecondsToDigital(diff)}`}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-500">{list.length}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Kilometer Splits Table (Clean Multi-Page Break on A4) */}
        {sections.splits && reportSplits.length > 0 && (
          <section className={`space-y-2 ${reportSplits.length > 8 ? 'print-page-break' : 'print-avoid-break'}`}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-bold text-slate-600 dark:text-slate-300 print:text-slate-700">
                Etappen-Splits ({effectiveSplitKm} km Raster · {reportSplits.length} Abschnitte)
              </h2>
            </div>
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 print:border-slate-200">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="bg-slate-50 dark:bg-slate-800/60 print:bg-slate-50 text-slate-500 font-sans font-semibold text-[11px]">
                  <tr>
                    <th className="py-2 px-3">#</th>
                    <th className="py-2 px-3">Abschnitt</th>
                    <th className="py-2 px-3 text-right">{isRun ? 'Pace' : 'Tempo'}</th>
                    <th className="py-2 px-3 text-right">±Hm</th>
                    <th className="py-2 px-3 text-right">Ø %</th>
                    <th className="py-2 px-3 text-right">Ø Puls</th>
                    <th className="py-2 px-3 text-right">Dauer</th>
                    <th className="py-2 px-3 text-right">Kumuliert</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 print:divide-slate-200 text-[11px]">
                  {reportSplits.map((s) => (
                    <tr key={s.splitIndex}>
                      <td className="py-1.5 px-3 font-bold text-indigo-600 dark:text-indigo-400 print:text-indigo-700">
                        #{s.splitIndex}
                      </td>
                      <td className="py-1.5 px-3 text-slate-600 dark:text-slate-300 print:text-slate-700">
                        {s.startKm.toFixed(1)}–{s.endKm.toFixed(1)} km
                      </td>
                      <td className="py-1.5 px-3 text-right font-bold text-slate-900 dark:text-white print:text-slate-900">
                        {isRun ? `${s.paceFormatted} /km` : `${s.avgSpeedKmh.toFixed(1)} km/h`}
                      </td>
                      <td className="py-1.5 px-3 text-right text-slate-700 dark:text-slate-300 print:text-slate-800">
                        +{s.ascentMeters}/-{s.descentMeters}m
                      </td>
                      <td className="py-1.5 px-3 text-right text-slate-700 dark:text-slate-300 print:text-slate-800">
                        {s.avgGradePercent >= 0 ? '+' : ''}
                        {s.avgGradePercent}%
                      </td>
                      <td className="py-1.5 px-3 text-right text-slate-700 dark:text-slate-300 print:text-slate-800">
                        {s.avgHr ? `${s.avgHr} bpm` : '–'}
                      </td>
                      <td className="py-1.5 px-3 text-right text-slate-700 dark:text-slate-300 print:text-slate-800">
                        {formatSecondsToDigital(s.durationSeconds)}
                      </td>
                      <td className="py-1.5 px-3 text-right font-semibold text-slate-900 dark:text-white print:text-slate-900">
                        {formatSecondsToTime(s.cumulativeSeconds)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Nutrition & Hydration Plan */}
        {sections.nutrition && (
          <section className="grid grid-cols-1 sm:grid-cols-2 gap-4 print-avoid-break">
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200 space-y-2">
              <h3 className="text-xs font-bold text-slate-600 dark:text-slate-300 print:text-slate-700 flex items-center gap-1.5">
                <Flame className="w-3.5 h-3.5 text-orange-500" />
                <span>Energie- &amp; Verpflegungsbedarf</span>
              </h3>
              <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums pt-1">
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">Kalorien</span>
                  <span className="font-bold text-slate-900 dark:text-white print:text-slate-900">
                    {sportsMetrics.fueling.totalKcal} kcal
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">Carbs / Std</span>
                  <span className="font-bold text-rose-600 dark:text-rose-400 print:text-rose-700">
                    {sportsMetrics.fueling.carbsPerHourG} g/h
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">Carbs Gesamt</span>
                  <span className="font-bold text-amber-600 dark:text-amber-400 print:text-amber-700">
                    {sportsMetrics.fueling.totalCarbsG} g
                  </span>
                </div>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200 space-y-2">
              <h3 className="text-xs font-bold text-slate-600 dark:text-slate-300 print:text-slate-700 flex items-center gap-1.5">
                <Droplets className="w-3.5 h-3.5 text-sky-500" />
                <span>Hydratation &amp; Elektrolyte ({temperatureC}°C)</span>
              </h3>
              <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums pt-1">
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">Pro Stunde</span>
                  <span className="font-bold text-sky-600 dark:text-sky-400 print:text-sky-700">
                    {sportsMetrics.fueling.fluidPerHourMl} ml/h
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">Gesamt</span>
                  <span className="font-bold text-slate-900 dark:text-white print:text-slate-900">
                    {(sportsMetrics.fueling.totalFluidMl / 1000).toFixed(2)} L
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block font-sans">Natrium</span>
                  <span className="font-bold text-slate-900 dark:text-white print:text-slate-900">
                    {sportsMetrics.fueling.sodiumPerHourMg} mg/h
                  </span>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Athlete & Coach Notes */}
        {sections.notes && athleteNotes.trim().length > 0 && (
          <section className="space-y-2 print-avoid-break">
            <h2 className="text-xs font-bold text-slate-600 dark:text-slate-300 print:text-slate-700 flex items-center gap-1.5">
              <NotebookPen className="w-3.5 h-3.5 text-indigo-500" />
              <span>Athleten- &amp; Coach-Notizen</span>
            </h2>
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-850 print:bg-slate-50 border border-slate-200/80 dark:border-slate-800 print:border-slate-200 text-xs text-slate-700 dark:text-slate-200 print:text-slate-800 whitespace-pre-wrap leading-relaxed">
              {athleteNotes}
            </div>
          </section>
        )}

        {/* Editorial Footer */}
        <footer className="border-t border-slate-200 dark:border-slate-800 print:border-slate-200 pt-3 flex items-center justify-between text-[11px] text-slate-400 print:text-slate-500">
          <span>GPX Route Master · {isRun ? 'Laufsport & Trail Analyse' : 'Radsport & Alpentour Analyse'}</span>
          <span>{generatedDate}</span>
        </footer>
      </article>
    </div>
  );
};
