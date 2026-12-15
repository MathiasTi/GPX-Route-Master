import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart2,
  Calendar,
  CheckCircle2,
  Scale,
  TrendingUp
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import {
  computePolarizedDistribution,
  computeSeasonComparison,
  type PolarizationStatus,
  type SeasonActivityInput,
  type SeasonMetricKey
} from '../../utils/seasonAndPolarizationEngine';
import { triggerHaptic } from '../../utils/haptics';

export interface SeasonPolarizationTabProps {
  activities: SeasonActivityInput[];
  ftp: number;
  maxHr: number;
  rhr: number;
}

const METRIC_META: Record<SeasonMetricKey, { label: string; unit: string; short: string }> = {
  distanceKm: { label: 'Distanz', unit: 'km', short: 'km' },
  ascentM: { label: 'Höhenmeter', unit: 'hm', short: 'hm' },
  durationHours: { label: 'Trainingszeit', unit: 'h', short: 'h' },
  tss: { label: 'Belastung (TSS)', unit: 'TSS', short: 'TSS' }
};

const YEAR_LINE_COLORS = ['#4f46e5', '#0ea5e9', '#94a3b8', '#cbd5e1'];

function formatMetricVal(val: number, metric: SeasonMetricKey): string {
  if (metric === 'ascentM' || metric === 'tss') {
    return `${Math.round(val).toLocaleString('de-DE')} ${METRIC_META[metric].short}`;
  }
  return `${val.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${METRIC_META[metric].short}`;
}

function formatYtdCutoffDate(dayOfYear: number, year: number | null): string {
  const safeYear = year || new Date().getUTCFullYear();
  const isLeap = (safeYear % 4 === 0 && safeYear % 100 !== 0) || safeYear % 400 === 0;
  const maxDay = isLeap ? 366 : 365;
  const d = new Date(Date.UTC(safeYear, 0, Math.max(1, Math.min(maxDay, dayOfYear))));
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
}

function getPolarizationTone(status: PolarizationStatus): {
  textClass: string;
  Icon: React.ComponentType<{ className?: string }>;
} {
  switch (status) {
    case 'polarized':
      return { textClass: 'text-emerald-600 dark:text-emerald-400', Icon: CheckCircle2 };
    case 'pyramidal':
      return { textClass: 'text-indigo-600 dark:text-indigo-400', Icon: Scale };
    case 'base_only':
      return { textClass: 'text-sky-600 dark:text-sky-400', Icon: Activity };
    case 'grey_zone_trap':
      return { textClass: 'text-amber-600 dark:text-amber-400', Icon: AlertTriangle };
    case 'high_intensity_heavy':
      return { textClass: 'text-rose-600 dark:text-rose-400', Icon: AlertTriangle };
    default:
      return { textClass: 'text-slate-500 dark:text-slate-400', Icon: Activity };
  }
}

export const SeasonPolarizationTab: React.FC<SeasonPolarizationTabProps> = ({
  activities,
  ftp,
  maxHr,
  rhr
}) => {
  const [sportFilter, setSportFilter] = useState<'all' | 'running' | 'cycling'>('all');
  const [metric, setMetric] = useState<SeasonMetricKey>('distanceKm');
  const [selectedPrimaryYear, setSelectedPrimaryYear] = useState<number | null>(null);
  const [selectedCompareYear, setSelectedCompareYear] = useState<number | null>(null);
  const [polarScope, setPolarScope] = useState<'recent16' | 'primaryYear'>('recent16');

  const seasonData = useMemo(
    () =>
      computeSeasonComparison(activities, {
        sportFilter,
        metric,
        primaryYear: selectedPrimaryYear,
        compareYear: selectedCompareYear
      }),
    [activities, sportFilter, metric, selectedPrimaryYear, selectedCompareYear]
  );

  const polarized = useMemo(
    () =>
      computePolarizedDistribution(activities, {
        sportFilter,
        ftp,
        maxHr,
        rhr,
        maxWeeks: polarScope === 'primaryYear' ? 53 : 16,
        yearFilter: polarScope === 'primaryYear' ? seasonData.primaryYear : null
      }),
    [activities, sportFilter, ftp, maxHr, rhr, polarScope, seasonData.primaryYear]
  );

  const plottedYears = useMemo(() => {
    const yrs = seasonData.availableYears.slice(0, 3);
    if (seasonData.primaryYear && !yrs.includes(seasonData.primaryYear)) {
      yrs.unshift(seasonData.primaryYear);
    }
    if (seasonData.compareYear && !yrs.includes(seasonData.compareYear)) {
      yrs.push(seasonData.compareYear);
    }
    // Keep primaryYear first, then compareYear, then rest descending
    const ordered: number[] = [];
    if (seasonData.primaryYear) ordered.push(seasonData.primaryYear);
    if (seasonData.compareYear && !ordered.includes(seasonData.compareYear)) {
      ordered.push(seasonData.compareYear);
    }
    for (const y of yrs) {
      if (!ordered.includes(y) && ordered.length < 4) ordered.push(y);
    }
    return ordered;
  }, [seasonData.availableYears, seasonData.primaryYear, seasonData.compareYear]);

  const cumulativeChartRows = useMemo(() => {
    return seasonData.cumulativeSeries.map((pt) => {
      const row: Record<string, string | number | undefined> = {
        label: pt.label,
        dayOfYear: pt.dayOfYear
      };
      for (const yr of plottedYears) {
        if (pt.valuesByYear[yr] !== undefined) {
          row[`y_${yr}`] = pt.valuesByYear[yr];
        }
      }
      return row;
    });
  }, [seasonData.cumulativeSeries, plottedYears]);

  const monthlyChartRows = useMemo(() => {
    return seasonData.monthlySeries.map((pt) => {
      const row: Record<string, string | number> = {
        monthLabel: pt.monthLabel
      };
      if (seasonData.primaryYear) {
        row[`y_${seasonData.primaryYear}`] = pt.valuesByYear[seasonData.primaryYear] ?? 0;
      }
      if (seasonData.compareYear) {
        row[`y_${seasonData.compareYear}`] = pt.valuesByYear[seasonData.compareYear] ?? 0;
      }
      return row;
    });
  }, [seasonData.monthlySeries, seasonData.primaryYear, seasonData.compareYear]);

  const polarTone = getPolarizationTone(polarized.status);
  const PolarIcon = polarTone.Icon;
  const deltaPositive = seasonData.ytdDeltaValue >= 0;

  return (
    <div id="fitness-season-polarization-tab" className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
            Saison- &amp; Jahresvergleich · 80/20 Polarisation
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Kumulierter Jahresfortschritt (YTD bis {formatYtdCutoffDate(seasonData.ytdCutoffDay, seasonData.primaryYear)})
            <span aria-hidden="true"> · </span>
            Seiler 3-Zonen-Intensitätsverteilung für Laufen &amp; Radfahren
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Sport Filter */}
          <div
            className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700"
            role="group"
            aria-label="Sportart-Filter"
          >
            {(
              [
                { id: 'all', label: 'Alle' },
                { id: 'running', label: 'Laufen' },
                { id: 'cycling', label: 'Radfahren' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setSportFilter(opt.id);
                }}
                className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  sportFilter === opt.id
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Metric Selector */}
          <div
            className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700"
            role="group"
            aria-label="Vergleichsmetrik"
          >
            {(Object.keys(METRIC_META) as SeasonMetricKey[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setMetric(key);
                }}
                className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  metric === key
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {METRIC_META[key].label}
              </button>
            ))}
          </div>

          {/* Year selectors when >= 2 years exist */}
          {seasonData.availableYears.length >= 2 && (
            <div className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
              <select
                aria-label="Primärjahr"
                value={seasonData.primaryYear ?? ''}
                onChange={(e) => setSelectedPrimaryYear(Number(e.target.value) || null)}
                className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono tabular-nums font-semibold text-xs text-slate-900 dark:text-slate-100"
              >
                {seasonData.availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                ))}
              </select>
              <span className="text-slate-400">vs.</span>
              <select
                aria-label="Vergleichsjahr"
                value={seasonData.compareYear ?? ''}
                onChange={(e) => setSelectedCompareYear(Number(e.target.value) || null)}
                className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono tabular-nums font-semibold text-xs text-slate-900 dark:text-slate-100"
              >
                {seasonData.availableYears
                  .filter((yr) => yr !== seasonData.primaryYear)
                  .map((yr) => (
                    <option key={yr} value={yr}>
                      {yr}
                    </option>
                  ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {seasonData.availableYears.length === 0 ? (
        <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-center space-y-1.5">
          <Calendar className="w-6 h-6 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            Keine Aktivitäten für diesen Sport-Filter vorhanden
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Synchronisiere Garmin-Aktivitäten oder wähle oben „Alle“, um den Saison- und 80/20-Verlauf auszuwerten.
          </p>
        </div>
      ) : (
        <>
          {/* KPI Strip (4 single-elevation hairline cards) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                YTD {seasonData.primaryYear} ({METRIC_META[metric].label})
              </div>
              <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100">
                {formatMetricVal(seasonData.ytdPrimaryValue, metric)}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                Stichtag {formatYtdCutoffDate(seasonData.ytdCutoffDay, seasonData.primaryYear)} · Tag {seasonData.ytdCutoffDay}
              </div>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {seasonData.compareYear ? `YTD Delta vs. ${seasonData.compareYear}` : 'Vorjahres-Vergleich'}
              </div>
              {seasonData.compareYear ? (
                <>
                  <div
                    className={`font-mono tabular-nums text-2xl font-bold flex items-center gap-1 ${
                      deltaPositive
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {deltaPositive ? (
                      <ArrowUpRight className="w-5 h-5 shrink-0" />
                    ) : (
                      <ArrowDownRight className="w-5 h-5 shrink-0" />
                    )}
                    <span>
                      {deltaPositive ? '+' : ''}
                      {formatMetricVal(seasonData.ytdDeltaValue, metric)}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {seasonData.compareYear}: {formatMetricVal(seasonData.ytdCompareValue, metric)}
                    {seasonData.ytdDeltaPct !== null && (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span
                          className={
                            deltaPositive
                              ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                              : 'text-rose-600 dark:text-rose-400 font-semibold'
                          }
                        >
                          {deltaPositive ? '+' : ''}
                          {seasonData.ytdDeltaPct}%
                        </span>
                      </>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="font-mono tabular-nums text-2xl font-bold text-slate-400">–</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Mindestens 2 Trainingsjahre erforderlich
                  </div>
                </>
              )}
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                80/20 Intensitäts-Split (Z1–2 / Z3 / Z4–5)
              </div>
              {polarized.status !== 'insufficient_data' ? (
                <>
                  <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100">
                    <span className="text-emerald-600 dark:text-emerald-400">{polarized.lowPct}</span>
                    <span className="text-slate-400 text-base"> / </span>
                    <span className="text-amber-600 dark:text-amber-400">{polarized.moderatePct}</span>
                    <span className="text-slate-400 text-base"> / </span>
                    <span className="text-rose-600 dark:text-rose-400">{polarized.highPct}</span>
                    <span className="text-xs text-slate-400 ml-0.5">%</span>
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {polarized.totalSessions} Einheiten · {(polarized.totalMinutes / 60).toFixed(1)} h
                    {polarized.estimatedSessions > 0 && (
                      <span className="text-amber-600 dark:text-amber-400">
                        {' '}
                        · {polarized.sensorSessions} Sensor / {polarized.estimatedSessions} geschätzt ({polarized.estimatedSharePct}%)
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="font-mono tabular-nums text-2xl font-bold text-slate-400">–</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Zu wenige Einheiten im Zeitraum
                  </div>
                </>
              )}
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">Polarisations-Index (Treff)</div>
              <div className={`font-mono tabular-nums text-2xl font-bold ${polarTone.textClass}`}>
                {polarized.polarizationIndex !== null ? polarized.polarizationIndex.toFixed(2) : '–'}
              </div>
              <div className={`text-[11px] font-semibold flex items-center gap-1 ${polarTone.textClass}`}>
                <PolarIcon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{polarized.statusLabel}</span>
              </div>
            </div>
          </div>

          {/* Section 1: Cumulative Season Line Chart + Monthly Comparison */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Cumulative YoY Curve */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                    <TrendingUp className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Kumulierter Saisonverlauf ({METRIC_META[metric].label})</span>
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Direkter Jahresvergleich von Tag 1 bis 365/366
                  </p>
                </div>
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {METRIC_META[metric].unit}
                </span>
              </div>

              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <LineChart data={cumulativeChartRows} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      interval={2}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={false}
                      tickLine={false}
                      width={52}
                    />
                    <Tooltip
                      formatter={(val: any, name: any) => [
                        formatMetricVal(Number(val) || 0, metric),
                        String(name).replace('y_', 'Jahr ')
                      ]}
                      contentStyle={{
                        borderRadius: '0.75rem',
                        border: '1px solid #334155',
                        backgroundColor: '#0f172a',
                        color: '#f8fafc',
                        fontSize: '12px'
                      }}
                    />
                    <Legend
                      formatter={(v) => String(v).replace('y_', '')}
                      wrapperStyle={{ fontSize: '11px' }}
                    />
                    {plottedYears.map((yr, idx) => (
                      <Line
                        key={yr}
                        type="monotone"
                        dataKey={`y_${yr}`}
                        name={`y_${yr}`}
                        stroke={YEAR_LINE_COLORS[idx % YEAR_LINE_COLORS.length]}
                        strokeWidth={idx === 0 ? 2.5 : 1.75}
                        strokeDasharray={idx === 0 ? undefined : idx === 1 ? '5 3' : '2 3'}
                        dot={false}
                        connectNulls={false}
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Monthly Side-by-Side BarChart */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                    <BarChart2 className="w-3.5 h-3.5 text-sky-500" />
                    <span>Monatsvergleich ({seasonData.primaryYear}{seasonData.compareYear ? ` vs. ${seasonData.compareYear}` : ''})</span>
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Saisonale Verteilung von Januar bis Dezember
                  </p>
                </div>
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {METRIC_META[metric].unit}
                </span>
              </div>

              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <BarChart data={monthlyChartRows} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} vertical={false} />
                    <XAxis
                      dataKey="monthLabel"
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={false}
                      tickLine={false}
                      width={48}
                    />
                    <Tooltip
                      formatter={(val: any, name: any) => [
                        formatMetricVal(Number(val) || 0, metric),
                        String(name).replace('y_', 'Jahr ')
                      ]}
                      contentStyle={{
                        borderRadius: '0.75rem',
                        border: '1px solid #334155',
                        backgroundColor: '#0f172a',
                        color: '#f8fafc',
                        fontSize: '12px'
                      }}
                    />
                    <Legend
                      formatter={(v) => String(v).replace('y_', '')}
                      wrapperStyle={{ fontSize: '11px' }}
                    />
                    {seasonData.compareYear && (
                      <Bar
                        dataKey={`y_${seasonData.compareYear}`}
                        name={`y_${seasonData.compareYear}`}
                        fill="#94a3b8"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={18}
                      />
                    )}
                    {seasonData.primaryYear && (
                      <Bar
                        dataKey={`y_${seasonData.primaryYear}`}
                        name={`y_${seasonData.primaryYear}`}
                        fill="#4f46e5"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={18}
                      />
                    )}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Section 2: Weekly 80/20 Polarized Intensity Distribution */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Scale className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Wöchentliche 80/20 Intensitätsverteilung (Seiler-Modell)</span>
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Locker Z1–Z2 (&lt;75% FTP / &lt;72% HRR) · Grauzone Z3 (Tempo) · Hoch Z4–Z5 (Schwelle/VO2max)
                </p>
              </div>

              <div
                className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 self-start sm:self-auto"
                role="group"
                aria-label="Zeitraum 80/20 Auswertung"
              >
                <button
                  type="button"
                  onClick={() => setPolarScope('recent16')}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                    polarScope === 'recent16'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  Letzte 16 Wochen
                </button>
                {seasonData.primaryYear && (
                  <button
                    type="button"
                    onClick={() => setPolarScope('primaryYear')}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                      polarScope === 'primaryYear'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    Jahr {seasonData.primaryYear}
                  </button>
                )}
              </div>
            </div>

            {/* Coaching insight line (clean hairline divider, zero heavy banner) */}
            <div className="flex items-start gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
              <PolarIcon className={`w-4 h-4 shrink-0 mt-0.5 ${polarTone.textClass}`} />
              <div className="space-y-0.5">
                <div className={`font-semibold ${polarTone.textClass}`}>
                  {polarized.statusLabel}
                  {polarized.polarizationIndex !== null && (
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 font-normal">
                      {' '}
                      · PI {polarized.polarizationIndex.toFixed(2)} (Ziel &gt; 2,00)
                    </span>
                  )}
                </div>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  {polarized.coachingNote}
                </p>
              </div>
            </div>

            {polarized.weeks.length > 0 ? (
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <BarChart data={polarized.weeks} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} vertical={false} />
                    <XAxis
                      dataKey="weekLabel"
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      axisLine={false}
                      tickLine={false}
                      width={44}
                      unit="m"
                    />
                    <Tooltip
                      formatter={(val: any, name: any) => [`${val} Min.`, String(name)]}
                      contentStyle={{
                        borderRadius: '0.75rem',
                        border: '1px solid #334155',
                        backgroundColor: '#0f172a',
                        color: '#f8fafc',
                        fontSize: '12px'
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar
                      dataKey="lowMinutes"
                      name="Locker (Z1–Z2)"
                      stackId="polar"
                      fill="#10b981"
                      maxBarSize={28}
                    />
                    <Bar
                      dataKey="moderateMinutes"
                      name="Grauzone / Tempo (Z3)"
                      stackId="polar"
                      fill="#f59e0b"
                      maxBarSize={28}
                    />
                    <Bar
                      dataKey="highMinutes"
                      name="Hochintensiv (Z4–Z5)"
                      stackId="polar"
                      fill="#f43f5e"
                      radius={[4, 4, 0, 0]}
                      maxBarSize={28}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Keine wöchentlichen Trainingsdaten im gewählten Zeitraum vorhanden.
              </p>
            )}
          </div>

          {/* Section 3: Compact Annual Totals Table */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5">
            <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              Jahres-Übersicht ({sportFilter === 'all' ? 'Alle Sportarten' : sportFilter === 'running' ? 'Laufen' : 'Radfahren'})
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-2 text-left font-medium">Jahr</th>
                    <th className="py-2 text-right font-medium">Einheiten</th>
                    <th className="py-2 text-right font-medium">Distanz</th>
                    <th className="py-2 text-right font-medium">Höhenmeter</th>
                    <th className="py-2 text-right font-medium">Stunden</th>
                    <th className="py-2 text-right font-medium">Gesamt-TSS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {seasonData.totalsByYear.map((row) => (
                    <tr
                      key={row.year}
                      className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                        row.year === seasonData.primaryYear ? 'font-semibold' : ''
                      }`}
                    >
                      <td className="py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {row.year}
                        {row.year === seasonData.primaryYear && (
                          <span className="ml-2 text-[10px] font-sans text-indigo-600 dark:text-indigo-400">
                            Aktiv
                          </span>
                        )}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {row.sessions}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {row.distanceKm.toLocaleString('de-DE', { minimumFractionDigits: 1 })} km
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        +{row.ascentM.toLocaleString('de-DE')} hm
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {row.durationHours.toLocaleString('de-DE', { minimumFractionDigits: 1 })} h
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {row.tss.toLocaleString('de-DE')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
