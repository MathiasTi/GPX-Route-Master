import React, { useMemo } from 'react';
import {
  Activity,
  Award,
  Crosshair,
  Heart,
  Info,
  Timer,
  TrendingDown,
  TrendingUp
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import type { GPXTrack } from '../../types';
import {
  computeTrackBestEfforts,
  detectTrackIntervals,
  formatDurationCompact
} from '../../utils/intervalAndPrEngine';
import { formatPaceSeconds } from '../../utils/runningMetricsEngine';
import { triggerHaptic } from '../../utils/haptics';

export interface IntervalsAndBestEffortsTabProps {
  track: GPXTrack;
  activityType: 'cycling' | 'running';
  ftp: number;
  weightKg: number;
  onSelectTrackPoint?: (lat: number, lng: number) => void;
}

export const IntervalsAndBestEffortsTab: React.FC<IntervalsAndBestEffortsTabProps> = ({
  track,
  activityType,
  ftp,
  weightKg,
  onSelectTrackPoint
}) => {
  const intervalResult = useMemo(
    () => detectTrackIntervals(track, { sportOverride: activityType, ftp }),
    [track, activityType, ftp]
  );

  const bestEfforts = useMemo(
    () => computeTrackBestEfforts(track, { sportOverride: activityType, weightKg }),
    [track, activityType, weightKg]
  );

  const isRunningPaceChart = activityType === 'running' && intervalResult.signalUsed !== 'power';

  const repChartData = useMemo(() => {
    return intervalResult.intervals.map((rep) => ({
      name: `#${rep.repNumber}`,
      repNumber: rep.repNumber,
      value:
        intervalResult.signalUsed === 'power'
          ? rep.avgPowerW ?? 0
          : isRunningPaceChart
          ? Math.round(rep.avgGapPaceSecKm ?? rep.avgPaceSecKm ?? (rep.avgSpeedKmh > 0 ? 3600 / rep.avgSpeedKmh : 0))
          : rep.avgSpeedKmh,
      avgHr: rep.avgHr,
      deltaFromMeanPct: rep.deltaFromMeanPct,
      displayMetric:
        intervalResult.signalUsed === 'power'
          ? `${rep.avgPowerW ?? 0} W`
          : activityType === 'running'
          ? `${formatPaceSeconds(rep.avgGapPaceSecKm ?? rep.avgPaceSecKm)} /km`
          : `${rep.avgSpeedKmh.toFixed(1)} km/h`
    }));
  }, [intervalResult, activityType, isRunningPaceChart]);

  const meanBarVal = useMemo(() => {
    if (repChartData.length === 0) return 0;
    return repChartData.reduce((s, r) => s + r.value, 0) / repChartData.length;
  }, [repChartData]);

  const signalLabel =
    intervalResult.signalUsed === 'power'
      ? 'Leistung (Watt)'
      : intervalResult.signalUsed === 'gap_speed'
      ? 'GAP-Geschwindigkeit'
      : 'Geschwindigkeit';

  const powerEfforts = bestEfforts.filter((e) => e.kind === 'power');
  const distanceEfforts = bestEfforts.filter((e) => e.kind === 'distance');

  return (
    <div id="cockpit-intervals-prs-tab" className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
            Intervall-Erkennung &amp; Best-Efforts
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {intervalResult.summaryLabel}
            <span aria-hidden="true"> · </span>
            Signal: {signalLabel} ({intervalResult.thresholdLabel})
          </p>
        </div>
        {onSelectTrackPoint && intervalResult.intervals.length > 0 && (
          <span className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
            <Crosshair className="w-3.5 h-3.5 text-indigo-500" />
            <span>Zeile anklicken springt zum Intervall auf der Karte</span>
          </span>
        )}
      </div>

      {/* Section A: Structured Interval Detection */}
      <section className="space-y-3">
        <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
          <Timer className="w-3.5 h-3.5 text-indigo-500" />
          <span>Automatische Intervall-Analyse</span>
        </h4>

        {intervalResult.intervals.length === 0 ? (
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-start gap-2.5 text-xs">
            <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-slate-800 dark:text-slate-200">
                {intervalResult.summaryLabel}
              </div>
              <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                {intervalResult.reasonIfNone ||
                  'Keine strukturierten Belastungs-/Erholungs-Blöcke erkannt.'}
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* 4 Single-Elevation KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                <div className="text-xs text-slate-500 dark:text-slate-400">Erkannte Blöcke</div>
                <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100">
                  {intervalResult.intervals.length}×
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  Schwelle {intervalResult.thresholdLabel}
                </div>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                <div className="text-xs text-slate-500 dark:text-slate-400">Gesamt-Belastungszeit</div>
                <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100">
                  {formatDurationCompact(intervalResult.totalWorkSec)}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  Ø {formatDurationCompact(intervalResult.totalWorkSec / intervalResult.intervals.length)} / Rep
                  {(() => {
                    const totalRecSec = intervalResult.intervals.reduce(
                      (sum, r) => sum + (r.recoveryDurationSec || 0),
                      0
                    );
                    if (totalRecSec > 0 && intervalResult.totalWorkSec > 0) {
                      const ratio = (intervalResult.totalWorkSec / totalRecSec).toFixed(1);
                      return ` · Ratio ${ratio}:1`;
                    }
                    return '';
                  })()}
                </div>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                <div className="text-xs text-slate-500 dark:text-slate-400">Konstanz &amp; Fade</div>
                <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100">
                  {intervalResult.consistencyScore !== null ? `${intervalResult.consistencyScore}/100` : '–'}
                </div>
                <div className="text-[11px] font-mono tabular-nums flex items-center gap-1">
                  {intervalResult.fadePct !== null ? (
                    <>
                      {intervalResult.fadePct > 3 ? (
                        <TrendingDown className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      ) : (
                        <TrendingUp className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      )}
                      <span
                        className={
                          intervalResult.fadePct > 5
                            ? 'text-rose-600 dark:text-rose-400 font-semibold'
                            : intervalResult.fadePct > 2
                            ? 'text-amber-600 dark:text-amber-400 font-semibold'
                            : 'text-emerald-600 dark:text-emerald-400 font-semibold'
                        }
                      >
                        Fade {intervalResult.fadePct > 0 ? `+${intervalResult.fadePct}%` : `${intervalResult.fadePct}%`}
                      </span>
                    </>
                  ) : (
                    <span className="text-slate-400">–</span>
                  )}
                </div>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
                  <span>Ø 60s HF-Erholung</span>
                  <Heart className="w-3.5 h-3.5 text-rose-500" />
                </div>
                <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100">
                  {intervalResult.avgHrRecovery60s !== null ? `-${intervalResult.avgHrRecovery60s}` : '–'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {intervalResult.avgHrRecovery60s !== null
                    ? 'bpm Abfall in 60s Pause'
                    : 'Keine HF-Daten in Pausen'}
                </div>
              </div>
            </div>

            {/* Per-Rep Bar Chart */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Wiederholungs-Konstanz ({signalLabel})
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Gestrichelte Linie = Serien-Durchschnitt
                </span>
              </div>
              <div className="h-44 w-full">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  {isRunningPaceChart ? (
                    <LineChart data={repChartData} margin={{ top: 8, right: 12, left: 0, bottom: 2 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} vertical={false} />
                      <XAxis
                        dataKey="name"
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        reversed
                        domain={['dataMin - 8', 'dataMax + 8']}
                        tickFormatter={(v) => formatPaceSeconds(Number(v))}
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        axisLine={false}
                        tickLine={false}
                        width={46}
                      />
                      <Tooltip
                        formatter={(_v: any, _n: any, item: any) => [
                          `${item?.payload?.displayMetric || ''}${item?.payload?.avgHr ? ` · Ø ${item.payload.avgHr} bpm` : ''}`,
                          `Intervall ${item?.payload?.name || ''}`
                        ]}
                        contentStyle={{
                          borderRadius: '0.75rem',
                          border: '1px solid #334155',
                          backgroundColor: '#0f172a',
                          color: '#f8fafc',
                          fontSize: '12px'
                        }}
                      />
                      {meanBarVal > 0 && (
                        <ReferenceLine y={meanBarVal} stroke="#64748b" strokeDasharray="4 4" />
                      )}
                      <Line
                        type="monotone"
                        dataKey="value"
                        stroke="#4f46e5"
                        strokeWidth={2.25}
                        dot={{ r: 4, fill: '#4f46e5' }}
                      />
                    </LineChart>
                  ) : (
                    <BarChart data={repChartData} margin={{ top: 8, right: 12, left: 0, bottom: 2 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} vertical={false} />
                      <XAxis
                        dataKey="name"
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        axisLine={false}
                        tickLine={false}
                        width={44}
                      />
                      <Tooltip
                        formatter={(_v: any, _n: any, item: any) => [
                          `${item?.payload?.displayMetric || ''}${item?.payload?.avgHr ? ` · Ø ${item.payload.avgHr} bpm` : ''}`,
                          `Intervall ${item?.payload?.name || ''}`
                        ]}
                        contentStyle={{
                          borderRadius: '0.75rem',
                          border: '1px solid #334155',
                          backgroundColor: '#0f172a',
                          color: '#f8fafc',
                          fontSize: '12px'
                        }}
                      />
                      {meanBarVal > 0 && (
                        <ReferenceLine y={meanBarVal} stroke="#64748b" strokeDasharray="4 4" />
                      )}
                      <Bar dataKey="value" radius={[5, 5, 0, 0]} maxBarSize={36}>
                        {repChartData.map((entry) => (
                          <Cell
                            key={entry.name}
                            fill={
                              entry.deltaFromMeanPct < -4
                                ? '#f59e0b'
                                : entry.deltaFromMeanPct > 2
                                ? '#10b981'
                                : '#4f46e5'
                            }
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  )}
                </ResponsiveContainer>
              </div>
            </div>

            {/* Intervals Detail Table */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-1.5 text-left font-medium">Rep</th>
                    <th className="py-1.5 text-right font-medium">Dauer</th>
                    <th className="py-1.5 text-right font-medium">Distanz</th>
                    {activityType === 'running' ? (
                      <>
                        <th className="py-1.5 text-right font-medium">Pace</th>
                        <th className="py-1.5 text-right font-medium">GAP</th>
                      </>
                    ) : (
                      <>
                        <th className="py-1.5 text-right font-medium">Ø Watt</th>
                        <th className="py-1.5 text-right font-medium">Ø Tempo</th>
                      </>
                    )}
                    <th className="py-1.5 text-right font-medium">Ø / Max HF</th>
                    <th className="py-1.5 text-right font-medium">Pause</th>
                    <th className="py-1.5 text-right font-medium">60s HRR</th>
                    <th className="py-1.5 text-right font-medium">vs. Ø</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                  {intervalResult.intervals.map((rep) => (
                    <tr
                      key={rep.repNumber}
                      onClick={() => {
                        if (onSelectTrackPoint) {
                          const pt = track.points[rep.startIndex];
                          if (pt && Number.isFinite(pt.lat) && Number.isFinite(pt.lng)) {
                            triggerHaptic('light');
                            onSelectTrackPoint(pt.lat, pt.lng);
                          }
                        }
                      }}
                      className={
                        onSelectTrackPoint
                          ? 'hover:bg-indigo-50/60 dark:hover:bg-indigo-950/30 cursor-pointer transition-colors'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }
                    >
                      <td className="py-2 font-bold text-slate-900 dark:text-slate-100">
                        #{rep.repNumber}
                        <span className="ml-1.5 text-[10px] font-normal text-slate-400">
                          km {rep.startKm.toFixed(1)}
                        </span>
                      </td>
                      <td className="py-2 text-right text-slate-900 dark:text-slate-100">
                        {formatDurationCompact(rep.durationSec)}
                      </td>
                      <td className="py-2 text-right text-slate-600 dark:text-slate-300">
                        {rep.distanceM >= 1000
                          ? `${(rep.distanceM / 1000).toFixed(2)} km`
                          : `${rep.distanceM} m`}
                      </td>
                      {activityType === 'running' ? (
                        <>
                          <td className="py-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                            {formatPaceSeconds(rep.avgPaceSecKm)} /km
                          </td>
                          <td className="py-2 text-right font-semibold text-indigo-600 dark:text-indigo-400">
                            {formatPaceSeconds(rep.avgGapPaceSecKm)} /km
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="py-2 text-right font-semibold text-indigo-600 dark:text-indigo-400">
                            {rep.avgPowerW !== null ? `${rep.avgPowerW} W` : '–'}
                          </td>
                          <td className="py-2 text-right text-slate-700 dark:text-slate-300">
                            {rep.avgSpeedKmh.toFixed(1)} km/h
                          </td>
                        </>
                      )}
                      <td className="py-2 text-right text-slate-600 dark:text-slate-300">
                        {rep.avgHr !== null ? `${rep.avgHr}${rep.maxHr ? ` / ${rep.maxHr}` : ''}` : '–'}
                      </td>
                      <td className="py-2 text-right text-slate-500 dark:text-slate-400">
                        {rep.recoveryDurationSec !== null ? formatDurationCompact(rep.recoveryDurationSec) : '–'}
                      </td>
                      <td className="py-2 text-right text-emerald-600 dark:text-emerald-400">
                        {rep.hrRecovery60s !== null ? `-${rep.hrRecovery60s} bpm` : '–'}
                      </td>
                      <td
                        className={`py-2 text-right font-semibold ${
                          rep.deltaFromMeanPct < -3
                            ? 'text-amber-600 dark:text-amber-400'
                            : rep.deltaFromMeanPct > 2
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {rep.deltaFromMeanPct > 0 ? '+' : ''}
                        {rep.deltaFromMeanPct}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Section B: Best Efforts of This Track */}
      <section className="space-y-3">
        <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
          <Award className="w-3.5 h-3.5 text-emerald-500" />
          <span>Best-Efforts dieser Aktivität (Gleitendes Bestzeit-Fenster)</span>
        </h4>

        {bestEfforts.length === 0 ? (
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-500 dark:text-slate-400">
            Diese Aktivität ist kürzer als die kleinste Best-Effort-Distanz ({activityType === 'running' ? '400 m' : '5 km bzw. 1 Min. Leistung'}).
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Cycling Peak Power Table (if available) */}
            {powerEfforts.length > 0 && (
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2 overflow-x-auto">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between gap-1.5">
                  <span className="flex items-center gap-1.5">
                    <Activity className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Spitzenleistungen (Power)</span>
                  </span>
                  {ftp > 0 && (
                    <span className="text-[11px] font-mono tabular-nums text-slate-400">
                      Referenz: {ftp} W FTP
                    </span>
                  )}
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                      <th className="py-1.5 text-left font-medium">Fenster</th>
                      <th className="py-1.5 text-right font-medium">Watt</th>
                      <th className="py-1.5 text-right font-medium">% FTP</th>
                      <th className="py-1.5 text-right font-medium">W/kg</th>
                      <th className="py-1.5 text-right font-medium">Ø HF</th>
                      <th className="py-1.5 text-right font-medium">Abschnitt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                    {powerEfforts.map((eff) => {
                      const pctFtp = eff.watts !== null && ftp > 0 ? Math.round((eff.watts / ftp) * 100) : null;
                      return (
                        <tr
                          key={eff.id}
                          onClick={() => {
                            if (onSelectTrackPoint && eff.startKm !== null && track.points.length > 0) {
                              const ratio = track.distance > 0 ? Math.min(1, Math.max(0, eff.startKm / track.distance)) : 0;
                              const idx = Math.min(track.points.length - 1, Math.floor(ratio * track.points.length));
                              const pt = track.points[idx];
                              if (pt && Number.isFinite(pt.lat) && Number.isFinite(pt.lng)) {
                                triggerHaptic('light');
                                onSelectTrackPoint(pt.lat, pt.lng);
                              }
                            }
                          }}
                          className={
                            onSelectTrackPoint
                              ? 'hover:bg-indigo-50/60 dark:hover:bg-indigo-950/30 cursor-pointer transition-colors'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }
                        >
                          <td className="py-2 font-sans font-medium text-slate-800 dark:text-slate-200">
                            {eff.label}
                          </td>
                          <td className="py-2 text-right font-bold text-indigo-600 dark:text-indigo-400">
                            {eff.watts !== null ? `${eff.watts} W` : '–'}
                          </td>
                          <td
                            className={`py-2 text-right font-semibold ${
                              pctFtp !== null && pctFtp >= 105
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {pctFtp !== null ? `${pctFtp}%` : '–'}
                          </td>
                          <td className="py-2 text-right text-slate-700 dark:text-slate-300">
                            {eff.wkg !== null ? eff.wkg.toFixed(2) : '–'}
                          </td>
                          <td className="py-2 text-right text-slate-600 dark:text-slate-300">
                            {eff.avgHr !== null ? `${eff.avgHr}` : '–'}
                          </td>
                          <td className="py-2 text-right text-slate-500 dark:text-slate-400">
                            {eff.startKm !== null && eff.endKm !== null
                              ? `km ${eff.startKm.toFixed(1)}–${eff.endKm.toFixed(1)}`
                              : '–'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Fastest Distance Segments Table */}
            {distanceEfforts.length > 0 && (
              <div
                className={`p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2 overflow-x-auto ${
                  powerEfforts.length === 0 ? 'lg:col-span-2' : ''
                }`}
              >
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Schnellste zusammenhängende Streckenabschnitte
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                      <th className="py-1.5 text-left font-medium">Distanz</th>
                      <th className="py-1.5 text-right font-medium">Bestzeit</th>
                      <th className="py-1.5 text-right font-medium">
                        {activityType === 'running' ? 'Pace' : 'Ø Tempo'}
                      </th>
                      {activityType === 'running' && (
                        <th className="py-1.5 text-right font-medium">GAP</th>
                      )}
                      <th className="py-1.5 text-right font-medium">Ø HF</th>
                      <th className="py-1.5 text-right font-medium">Abschnitt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                    {distanceEfforts.map((eff) => (
                      <tr
                        key={eff.id}
                        onClick={() => {
                          if (onSelectTrackPoint && eff.startKm !== null && track.points.length > 0) {
                            const ratio = track.distance > 0 ? Math.min(1, Math.max(0, eff.startKm / track.distance)) : 0;
                            const idx = Math.min(track.points.length - 1, Math.floor(ratio * track.points.length));
                            const pt = track.points[idx];
                            if (pt && Number.isFinite(pt.lat) && Number.isFinite(pt.lng)) {
                              triggerHaptic('light');
                              onSelectTrackPoint(pt.lat, pt.lng);
                            }
                          }
                        }}
                        className={
                          onSelectTrackPoint
                            ? 'hover:bg-indigo-50/60 dark:hover:bg-indigo-950/30 cursor-pointer transition-colors'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }
                      >
                        <td className="py-2 font-sans font-medium text-slate-800 dark:text-slate-200">
                          {eff.label}
                        </td>
                        <td className="py-2 text-right font-bold text-indigo-600 dark:text-indigo-400">
                          {formatDurationCompact(eff.timeSec)}
                        </td>
                        <td className="py-2 text-right text-slate-800 dark:text-slate-200">
                          {activityType === 'running' && eff.paceSecKm
                            ? `${formatPaceSeconds(eff.paceSecKm)} /km`
                            : `${eff.speedKmh?.toFixed(1) ?? '–'} km/h`}
                        </td>
                        {activityType === 'running' && (
                          <td className="py-2 text-right text-emerald-600 dark:text-emerald-400">
                            {eff.gapPaceSecKm ? `${formatPaceSeconds(eff.gapPaceSecKm)} /km` : '–'}
                          </td>
                        )}
                        <td className="py-2 text-right text-slate-600 dark:text-slate-300">
                          {eff.avgHr !== null ? `${eff.avgHr} bpm` : '–'}
                        </td>
                        <td className="py-2 text-right text-slate-500 dark:text-slate-400">
                          {eff.startKm !== null && eff.endKm !== null
                            ? `km ${eff.startKm.toFixed(1)}–${eff.endKm.toFixed(1)}`
                            : '–'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
