import React, { useMemo, useState } from 'react';
import {
  History,
  RefreshCw,
  Trophy,
  TrendingUp,
  Activity,
  Zap,
  Heart,
  Clock,
  AlertCircle,
  CheckCircle2
} from 'lucide-react';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine
} from 'recharts';
import {
  type RankedClimbAttempt,
  buildClimbComparisonSeries
} from '../../utils/climbHistoryMatcher';
import { formatSecondsToDigital } from '../../utils/intensiveAnalysis';
import { triggerHaptic } from '../../utils/haptics';

export interface ClimbHistoryScanState {
  status: 'idle' | 'loading' | 'done' | 'error';
  toleranceMeters: 50 | 85 | 150;
  scannedCount: number;
  attempts: RankedClimbAttempt[];
  errorMessage?: string;
}

interface ClimbHistoryComparisonPanelProps {
  climbIndex: number;
  climbLabel: string;
  activityType: 'cycling' | 'running';
  scanState: ClimbHistoryScanState;
  onScan: (toleranceMeters: 50 | 85 | 150) => void;
}

type OverlayMetric = 'delta' | 'speed' | 'power' | 'hr';

function formatSignedDeltaSec(deltaSec: number | null): string {
  if (deltaSec === null || !Number.isFinite(deltaSec)) return '–';
  if (deltaSec === 0) return '±0:00';
  const sign = deltaSec > 0 ? '+' : '-';
  return `${sign}${formatSecondsToDigital(Math.abs(deltaSec))}`;
}

export const ClimbHistoryComparisonPanel: React.FC<ClimbHistoryComparisonPanelProps> = ({
  climbIndex,
  climbLabel,
  activityType,
  scanState,
  onScan
}) => {
  const isRun = activityType === 'running';
  const [selectedAttemptKey, setSelectedAttemptKey] = useState<string | null>(null);
  const [overlayMetric, setOverlayMetric] = useState<OverlayMetric>('delta');

  const currentAttempt = useMemo(
    () => scanState.attempts.find((a) => a.isCurrent) || null,
    [scanState.attempts]
  );

  const historicalOnly = useMemo(
    () => scanState.attempts.filter((a) => !a.isCurrent),
    [scanState.attempts]
  );

  // Default comparison partner: fastest historical PR (or first historical attempt)
  const comparedAttempt = useMemo(() => {
    if (historicalOnly.length === 0) return null;
    if (selectedAttemptKey) {
      const found = historicalOnly.find((a) => a.attemptKey === selectedAttemptKey);
      if (found) return found;
    }
    return historicalOnly[0];
  }, [historicalOnly, selectedAttemptKey]);

  const comparisonSeries = useMemo(() => {
    if (!currentAttempt || !comparedAttempt) return [];
    return buildClimbComparisonSeries(currentAttempt, comparedAttempt);
  }, [currentAttempt, comparedAttempt]);

  const hasTimeDelta = comparisonSeries.some((p) => p.timeDeltaSec !== null);
  const hasPowerOverlay = comparisonSeries.some(
    (p) => p.currentPowerW !== null || p.historyPowerW !== null
  );
  const hasHrOverlay = comparisonSeries.some((p) => p.currentHr !== null || p.historyHr !== null);

  const effectiveMetric: OverlayMetric = useMemo(() => {
    if (overlayMetric === 'delta' && !hasTimeDelta) return 'speed';
    if (overlayMetric === 'power' && !hasPowerOverlay) return hasTimeDelta ? 'delta' : 'speed';
    if (overlayMetric === 'hr' && !hasHrOverlay) return hasTimeDelta ? 'delta' : 'speed';
    return overlayMetric;
  }, [overlayMetric, hasTimeDelta, hasPowerOverlay, hasHrOverlay]);

  // Chronological progression data (when >= 3 timed attempts exist)
  const progressionSeries = useMemo(() => {
    const timed = scanState.attempts
      .filter((a) => (a.movingSec ?? a.elapsedSec) && a.activityDate)
      .map((a) => ({
        date: a.activityDate.slice(0, 10),
        name: a.activityName,
        timeSec: a.movingSec ?? a.elapsedSec ?? 0,
        vam: a.vam ?? 0,
        isCurrent: a.isCurrent
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
    return timed.length >= 3 ? timed : [];
  }, [scanState.attempts]);

  const sourceLabel = (src: RankedClimbAttempt['source']) => {
    if (src === 'current') return 'Aktuell';
    if (src === 'garmin') return 'Garmin';
    if (src === 'library') return 'Bibliothek';
    return 'Workspace';
  };

  return (
    <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-4">
      {/* Control Strip */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div>
          <h6 className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-indigo-500" />
            <span>Historischer Anstiegs-Vergleich · Anstieg #{climbIndex + 1} ({climbLabel})</span>
          </h6>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {scanState.status === 'done'
              ? `${historicalOnly.length} frühere ${historicalOnly.length === 1 ? 'Befahrung/Begehung' : 'Befahrungen/Begehungen'} aus ${scanState.scannedCount} geprüften Aktivitäten gefunden (Richtungs- & Korridorprüfung)`
              : 'Durchsucht Garmin-Aktivitäten, GPX-Bibliothek und geladene Tracks nach demselben Anstieg in gleicher Fahrtrichtung.'}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          {/* GPS Corridor Tolerance Selector */}
          <div
            className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
            role="group"
            aria-label="GPS-Suchkorridor"
          >
            {([50, 85, 150] as const).map((tol) => (
              <button
                key={tol}
                type="button"
                disabled={scanState.status === 'loading'}
                onClick={() => {
                  triggerHaptic('light');
                  onScan(tol);
                }}
                className={`px-2 py-1 text-[11px] font-mono font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  scanState.toleranceMeters === tol
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
                title={`GPS-Korridor ±${tol}m`}
              >
                ±{tol}m
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={scanState.status === 'loading'}
            onClick={() => {
              triggerHaptic('light');
              onScan(scanState.toleranceMeters);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanState.status === 'loading' ? 'animate-spin' : ''}`} />
            <span>{scanState.status === 'loading' ? 'Scanne Historie...' : 'Erneut scannen'}</span>
          </button>
        </div>
      </div>

      {/* Loading State */}
      {scanState.status === 'loading' && (
        <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-2 animate-pulse">
          <div className="h-3 w-48 rounded bg-slate-200 dark:bg-slate-700" />
          <div className="h-8 w-full rounded bg-slate-200/70 dark:bg-slate-700/60" />
          <div className="h-8 w-full rounded bg-slate-200/60 dark:bg-slate-700/50" />
        </div>
      )}

      {/* Error State */}
      {scanState.status === 'error' && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/70 flex items-center justify-between gap-3 text-xs text-rose-700 dark:text-rose-300">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{scanState.errorMessage || 'Fehler beim Scannen der Aktivitätshistorie.'}</span>
          </div>
          <button
            type="button"
            onClick={() => onScan(scanState.toleranceMeters)}
            className="px-2.5 py-1 rounded-md bg-rose-600 text-white font-semibold hover:bg-rose-700 cursor-pointer shrink-0"
          >
            Wiederholen
          </button>
        </div>
      )}

      {/* Empty Match State */}
      {scanState.status === 'done' && historicalOnly.length === 0 && (
        <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="text-slate-600 dark:text-slate-300">
            <span className="font-semibold text-slate-800 dark:text-slate-100 block">
              Keine früheren Aktivitäten für diesen Anstieg gefunden
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {scanState.scannedCount > 0
                ? `${scanState.scannedCount} nahegelegene Aktivitäten geprüft – keine fuhr diesen Abschnitt bergauf innerhalb ±${scanState.toleranceMeters}m.`
                : 'In der Datenbank und im Workspace liegen derzeit keine weiteren Aktivitäten in diesem Gebiet.'}
            </span>
          </div>
          {scanState.toleranceMeters < 150 && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onScan(150);
              }}
              className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-indigo-600 dark:text-indigo-400 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
            >
              Mit ±150m Korridor suchen
            </button>
          )}
        </div>
      )}

      {/* Ranked Leaderboard & Head-to-Head Comparison */}
      {scanState.status === 'done' && historicalOnly.length > 0 && (
        <div className="space-y-4">
          {/* PR Leaderboard Table */}
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-xs font-mono tabular-nums">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 font-sans font-semibold border-b border-slate-200 dark:border-slate-800 text-[11px]">
                <tr>
                  <th className="py-2 px-3">Rang</th>
                  <th className="py-2 px-3">Aktivität &amp; Datum</th>
                  <th className="py-2 px-3 text-right">Zeit</th>
                  <th className="py-2 px-3 text-right">Delta vs. Aktuell</th>
                  <th className="py-2 px-3 text-right">{isRun ? 'Pace' : 'Tempo'}</th>
                  <th className="py-2 px-3 text-right">VAM</th>
                  <th className="py-2 px-3 text-right">Leistung / W/kg</th>
                  <th className="py-2 px-3 text-right">Ø Puls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {scanState.attempts.map((attempt) => {
                  const attemptTime = attempt.movingSec ?? attempt.elapsedSec;
                  const isCompared = comparedAttempt?.attemptKey === attempt.attemptKey;

                  return (
                    <tr
                      key={attempt.attemptKey}
                      onClick={() => {
                        if (!attempt.isCurrent) {
                          triggerHaptic('light');
                          setSelectedAttemptKey(attempt.attemptKey);
                        }
                      }}
                      className={`transition-colors ${
                        attempt.isCurrent
                          ? 'bg-indigo-50/70 dark:bg-indigo-950/35'
                          : isCompared
                          ? 'bg-emerald-50/60 dark:bg-emerald-950/25 cursor-pointer'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer'
                      }`}
                    >
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className="font-bold text-slate-800 dark:text-slate-100">
                          {attempt.rank !== null ? `#${attempt.rank}` : '–'}
                        </span>
                        {attempt.isPr && (
                          <span className="ml-1.5 font-sans text-[10px] font-bold text-amber-600 dark:text-amber-400 inline-flex items-center gap-0.5">
                            <Trophy className="w-3 h-3" />
                            PR
                          </span>
                        )}
                      </td>

                      <td className="py-2 px-3 font-sans max-w-[240px]">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {attempt.activityName}
                            {attempt.repCountInActivity > 1 ? ` (Rep ${attempt.repIndex})` : ''}
                          </span>
                          {attempt.isCurrent && (
                            <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 shrink-0">
                              · Aktuell
                            </span>
                          )}
                          {!attempt.isCurrent && isCompared && (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          )}
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          {attempt.activityDate ? attempt.activityDate.slice(0, 10) : 'Ohne Datum'}
                          <span aria-hidden="true"> · </span>
                          {sourceLabel(attempt.source)}
                          <span aria-hidden="true"> · </span>
                          {attempt.overlapPct}% Match
                        </div>
                      </td>

                      <td className="py-2 px-3 text-right font-bold text-slate-900 dark:text-white whitespace-nowrap">
                        {attemptTime !== null ? formatSecondsToDigital(attemptTime) : '–'}
                      </td>

                      <td className="py-2 px-3 text-right whitespace-nowrap">
                        {attempt.isCurrent ? (
                          <span className="font-sans text-[11px] text-slate-400">Referenz</span>
                        ) : attempt.deltaTimeSec !== null ? (
                          <span
                            className={`font-bold ${
                              attempt.deltaTimeSec < 0
                                ? 'text-amber-600 dark:text-amber-400'
                                : attempt.deltaTimeSec > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-slate-500'
                            }`}
                            title={
                              attempt.deltaTimeSec < 0
                                ? 'Historischer Versuch war schneller'
                                : 'Aktuelle Fahrt war schneller'
                            }
                          >
                            {formatSignedDeltaSec(attempt.deltaTimeSec)}
                          </span>
                        ) : (
                          <span className="text-slate-400">–</span>
                        )}
                      </td>

                      <td className="py-2 px-3 text-right text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {isRun
                          ? attempt.paceFormatted
                            ? `${attempt.paceFormatted} /km`
                            : '–'
                          : attempt.avgSpeedKmh !== null
                          ? `${attempt.avgSpeedKmh} km/h`
                          : '–'}
                      </td>

                      <td className="py-2 px-3 text-right text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {attempt.vam !== null ? `${attempt.vam} m/h` : '–'}
                      </td>

                      <td className="py-2 px-3 text-right text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {attempt.avgPowerW !== null
                          ? `${attempt.avgPowerW} W${attempt.wkg ? ` (${attempt.wkg})` : ''}`
                          : attempt.wkg !== null
                          ? `${attempt.wkg} W/kg`
                          : '–'}
                      </td>

                      <td className="py-2 px-3 text-right whitespace-nowrap">
                        {attempt.avgHr !== null ? (
                          <span className="text-rose-600 dark:text-rose-400 font-semibold">
                            {attempt.avgHr} bpm
                            {attempt.deltaHr !== null && !attempt.isCurrent ? (
                              <span className="text-[10px] text-slate-400 ml-1">
                                ({attempt.deltaHr > 0 ? '+' : ''}
                                {attempt.deltaHr})
                              </span>
                            ) : null}
                          </span>
                        ) : (
                          <span className="text-slate-400">–</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Head-to-Head Ghost & Telemetry Overlay Chart */}
          {comparedAttempt && comparisonSeries.length >= 2 && (
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    Direktvergleich (0–100% Anstieg): Aktuell vs. {comparedAttempt.activityName}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {comparedAttempt.activityDate ? comparedAttempt.activityDate.slice(0, 10) : 'Historisch'}
                    {effectiveMetric === 'delta'
                      ? ' · Negative Werte = Aktuell schneller als historischer Ghost'
                      : ' · Synchronisiert über Anstiegs-Fortschritt'}
                  </div>
                </div>

                <div className="inline-flex items-center p-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 self-start sm:self-auto shrink-0">
                  {hasTimeDelta && (
                    <button
                      type="button"
                      onClick={() => setOverlayMetric('delta')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                        effectiveMetric === 'delta'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Clock className="w-3 h-3" />
                      <span>Ghost-Delta</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setOverlayMetric('speed')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                      effectiveMetric === 'speed'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <Activity className="w-3 h-3" />
                    <span>Tempo</span>
                  </button>
                  {hasPowerOverlay && (
                    <button
                      type="button"
                      onClick={() => setOverlayMetric('power')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                        effectiveMetric === 'power'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Zap className="w-3 h-3" />
                      <span>Leistung</span>
                    </button>
                  )}
                  {hasHrOverlay && (
                    <button
                      type="button"
                      onClick={() => setOverlayMetric('hr')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                        effectiveMetric === 'hr'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Heart className="w-3 h-3" />
                      <span>Puls</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="h-48 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <ComposedChart data={comparisonSeries} margin={{ top: 8, right: 12, left: -10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#94a3b8" strokeOpacity={0.2} />
                    <XAxis dataKey="progressPct" unit="%" tick={{ fontSize: 10 }} />
                    <YAxis yAxisId="ele" orientation="right" unit="m" tick={{ fontSize: 10 }} domain={['auto', 'auto']} />
                    <YAxis
                      yAxisId="metric"
                      unit={
                        effectiveMetric === 'delta'
                          ? 's'
                          : effectiveMetric === 'speed'
                          ? ' km/h'
                          : effectiveMetric === 'power'
                          ? 'W'
                          : ' bpm'
                      }
                      tick={{ fontSize: 10 }}
                    />
                    <Tooltip
                      contentStyle={{
                        borderRadius: '0.75rem',
                        border: '1px solid #334155',
                        backgroundColor: '#0f172a',
                        color: '#f8fafc',
                        fontSize: '11px'
                      }}
                      formatter={(val: any, name: any) => {
                        if (val === null || val === undefined) return ['–', name];
                        if (effectiveMetric === 'delta' && name === 'Zeit-Delta') {
                          const n = Number(val);
                          return [`${n > 0 ? '+' : ''}${n}s (${n <= 0 ? 'Aktuell vorn' : 'Historisch vorn'})`, name];
                        }
                        return [val, name];
                      }}
                    />
                    <Area
                      yAxisId="ele"
                      type="monotone"
                      dataKey="ele"
                      name="Höhe (m)"
                      fill="#94a3b8"
                      fillOpacity={0.14}
                      stroke="#94a3b8"
                      strokeWidth={1}
                      isAnimationActive={false}
                    />
                    {effectiveMetric === 'delta' && (
                      <>
                        <ReferenceLine yAxisId="metric" y={0} stroke="#64748b" strokeDasharray="4 4" />
                        <Line
                          yAxisId="metric"
                          type="monotone"
                          dataKey="timeDeltaSec"
                          name="Zeit-Delta"
                          stroke="#4f46e5"
                          strokeWidth={2.5}
                          dot={{ r: 2.5 }}
                          connectNulls
                          isAnimationActive={false}
                        />
                      </>
                    )}
                    {effectiveMetric === 'speed' && (
                      <>
                        <Line
                          yAxisId="metric"
                          type="monotone"
                          dataKey="currentSpeedKmh"
                          name="Aktuell (km/h)"
                          stroke="#4f46e5"
                          strokeWidth={2.4}
                          dot={false}
                          connectNulls
                          isAnimationActive={false}
                        />
                        <Line
                          yAxisId="metric"
                          type="monotone"
                          dataKey="historySpeedKmh"
                          name="Historisch (km/h)"
                          stroke="#10b981"
                          strokeWidth={2}
                          strokeDasharray="4 3"
                          dot={false}
                          connectNulls
                          isAnimationActive={false}
                        />
                      </>
                    )}
                    {effectiveMetric === 'power' && (
                      <>
                        <Line
                          yAxisId="metric"
                          type="monotone"
                          dataKey="currentPowerW"
                          name="Aktuell (W)"
                          stroke="#f59e0b"
                          strokeWidth={2.4}
                          dot={false}
                          connectNulls
                          isAnimationActive={false}
                        />
                        <Line
                          yAxisId="metric"
                          type="monotone"
                          dataKey="historyPowerW"
                          name="Historisch (W)"
                          stroke="#10b981"
                          strokeWidth={2}
                          strokeDasharray="4 3"
                          dot={false}
                          connectNulls
                          isAnimationActive={false}
                        />
                      </>
                    )}
                    {effectiveMetric === 'hr' && (
                      <>
                        <Line
                          yAxisId="metric"
                          type="monotone"
                          dataKey="currentHr"
                          name="Aktuell (bpm)"
                          stroke="#e11d48"
                          strokeWidth={2.4}
                          dot={false}
                          connectNulls
                          isAnimationActive={false}
                        />
                        <Line
                          yAxisId="metric"
                          type="monotone"
                          dataKey="historyHr"
                          name="Historisch (bpm)"
                          stroke="#6366f1"
                          strokeWidth={2}
                          strokeDasharray="4 3"
                          dot={false}
                          connectNulls
                          isAnimationActive={false}
                        />
                      </>
                    )}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {/* Chronological Progression Sparkline (>= 3 timed attempts) */}
          {progressionSeries.length >= 3 && (
            <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                  <TrendingUp className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Zeitliche Entwicklung an diesem Anstieg ({progressionSeries.length} Versuche)</span>
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                  VAM &amp; Anstiegszeit
                </span>
              </div>
              <div className="h-32 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <ComposedChart data={progressionSeries} margin={{ top: 6, right: 10, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#94a3b8" strokeOpacity={0.2} />
                    <XAxis dataKey="date" tick={{ fontSize: 10 }} />
                    <YAxis yAxisId="vam" unit=" m/h" tick={{ fontSize: 10 }} />
                    <Tooltip
                      contentStyle={{
                        borderRadius: '0.75rem',
                        border: '1px solid #334155',
                        backgroundColor: '#0f172a',
                        color: '#f8fafc',
                        fontSize: '11px'
                      }}
                      formatter={(val: any, name: any) =>
                        name === 'Zeit' ? [formatSecondsToDigital(Number(val)), name] : [`${val} m/h`, name]
                      }
                    />
                    <Line
                      yAxisId="vam"
                      type="monotone"
                      dataKey="vam"
                      name="VAM"
                      stroke="#10b981"
                      strokeWidth={2.2}
                      dot={{ r: 3.5 }}
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
