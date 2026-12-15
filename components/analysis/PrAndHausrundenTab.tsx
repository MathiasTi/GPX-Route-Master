import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Award,
  GitCompare,
  Loader2,
  MapPin,
  Minus,
  Repeat,
  TrendingDown,
  TrendingUp
} from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import {
  computeAllTimePersonalRecords,
  formatDurationCompact,
  type AllTimePrBenchmark
} from '../../utils/intervalAndPrEngine';
import {
  clusterRepeatedRoutes,
  compareTwoActivities,
  type RouteClusterActivityInput
} from '../../utils/routeRepeatAndComparisonEngine';
import { formatPaceSeconds } from '../../utils/runningMetricsEngine';
import { apiFetch, getApiUrl } from '../../utils/api';
import { triggerHaptic } from '../../utils/haptics';

export interface PrAndHausrundenActivity extends RouteClusterActivityInput {
  peaks?: Record<number, number> | null;
}

export interface PrAndHausrundenTabProps {
  activities: PrAndHausrundenActivity[];
  weightKg: number;
}

function formatShortDate(iso: string): string {
  if (!iso) return '–';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

function formatSignedSec(sec: number): string {
  const abs = Math.abs(Math.round(sec));
  const prefix = sec > 0 ? '+' : sec < 0 ? '-' : '';
  if (abs >= 60) {
    return `${prefix}${formatDurationCompact(abs)}`;
  }
  return `${prefix}${abs} s`;
}

export const PrAndHausrundenTab: React.FC<PrAndHausrundenTabProps> = ({
  activities,
  weightKg
}) => {
  const [sportFilter, setSportFilter] = useState<'all' | 'running' | 'cycling'>('all');
  const [selectedPrId, setSelectedPrId] = useState<string | null>(null);
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  const [compareIdA, setCompareIdA] = useState<string>('');
  const [compareIdB, setCompareIdB] = useState<string>('');
  const [compareChartMode, setCompareChartMode] = useState<'timeDelta' | 'speed' | 'hrPower' | 'power'>('timeDelta');
  const [fetchedPointsById, setFetchedPointsById] = useState<Record<string, any[]>>({});
  const [loadingPointsIds, setLoadingPointsIds] = useState<Record<string, boolean>>({});
  const comparisonSectionRef = useRef<HTMLDivElement | null>(null);
  const fetchedPointsRef = useRef<Record<string, any[]>>({});
  const inFlightPointsRef = useRef<Set<string>>(new Set());

  // Merge inline points with lazily-fetched track points
  const enrichedActivities = useMemo(() => {
    return activities.map((act) => {
      if (Array.isArray(act.points) && act.points.length >= 6) return act;
      const fetched = fetchedPointsById[act.id];
      if (fetched && fetched.length >= 6) {
        return { ...act, points: fetched };
      }
      return act;
    });
  }, [activities, fetchedPointsById]);

  const prBoard = useMemo(
    () =>
      computeAllTimePersonalRecords(
        enrichedActivities.map((a) => ({
          id: a.id,
          name: a.name,
          date: a.date,
          sport: a.sport,
          distanceKm: a.distanceKm,
          durationSec: a.durationSec,
          avgHr: a.avgHr,
          peaks: a.peaks,
          points: a.points
        })),
        weightKg
      ),
    [enrichedActivities, weightKg]
  );

  const visibleBenchmarks = useMemo<AllTimePrBenchmark[]>(() => {
    const list: AllTimePrBenchmark[] = [];
    if (sportFilter === 'all' || sportFilter === 'running') {
      list.push(...prBoard.runningBenchmarks);
    }
    if (sportFilter === 'all' || sportFilter === 'cycling') {
      list.push(...prBoard.cyclingPowerBenchmarks, ...prBoard.cyclingDistanceBenchmarks);
    }
    return list;
  }, [prBoard, sportFilter]);

  const activePrBenchmark = useMemo(() => {
    const found = visibleBenchmarks.find((b) => b.id === selectedPrId && b.best);
    if (found) return found;
    return visibleBenchmarks.find((b) => b.best) || null;
  }, [visibleBenchmarks, selectedPrId]);

  const clusters = useMemo(
    () => clusterRepeatedRoutes(enrichedActivities, { sportFilter }),
    [enrichedActivities, sportFilter]
  );

  const activeCluster = useMemo(() => {
    if (clusters.length === 0) return null;
    return clusters.find((c) => c.clusterId === selectedClusterId) || clusters[0];
  }, [clusters, selectedClusterId]);

  // Activities available for direct A vs B comparison
  const comparableActivities = useMemo(() => {
    return enrichedActivities
      .filter((a) => (sportFilter === 'all' ? true : a.sport === sportFilter))
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [enrichedActivities, sportFilter]);

  // Auto-initialize A & B to two recent same-sport activities
  useEffect(() => {
    if (comparableActivities.length < 2) return;
    const existsA = comparableActivities.some((a) => a.id === compareIdA);
    const existsB = comparableActivities.some((a) => a.id === compareIdB);
    if (!existsA || !existsB || compareIdA === compareIdB) {
      const first = comparableActivities[0];
      const sameSportSecond =
        comparableActivities.find((a) => a.id !== first.id && a.sport === first.sport) ||
        comparableActivities[1];
      setCompareIdA(first.id);
      setCompareIdB(sameSportSecond.id);
    }
  }, [comparableActivities, compareIdA, compareIdB]);

  const actA = useMemo(
    () => comparableActivities.find((a) => a.id === compareIdA) || null,
    [comparableActivities, compareIdA]
  );
  const actB = useMemo(
    () => comparableActivities.find((a) => a.id === compareIdB) || null,
    [comparableActivities, compareIdB]
  );

  // Lazy-fetch full GPS track points when selected A or B lacks inline points
  useEffect(() => {
    const targets = [actA, actB].filter(
      (a): a is PrAndHausrundenActivity =>
        Boolean(a) &&
        (!Array.isArray(a.points) || a.points.length < 6) &&
        !fetchedPointsRef.current[a.id] &&
        !inFlightPointsRef.current.has(a.id)
    );
    if (targets.length === 0) return;

    for (const target of targets) {
      inFlightPointsRef.current.add(target.id);
      setLoadingPointsIds((prev) => ({ ...prev, [target.id]: true }));
      apiFetch(getApiUrl(`/api/activity-track-full?id=${encodeURIComponent(target.id)}`))
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!data) return;
          let pts: any[] = [];
          if (Array.isArray(data.points)) pts = data.points;
          else if (typeof data.points_json === 'string') {
            try {
              const parsed = JSON.parse(data.points_json);
              if (Array.isArray(parsed)) pts = parsed;
            } catch {}
          }
          if (pts.length >= 6) {
            fetchedPointsRef.current[target.id] = pts;
            setFetchedPointsById((prev) => ({ ...prev, [target.id]: pts }));
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlightPointsRef.current.delete(target.id);
          setLoadingPointsIds((prev) => ({ ...prev, [target.id]: false }));
        });
    }
  }, [actA, actB]);

  const comparison = useMemo(() => {
    if (!actA || !actB || actA.id === actB.id) return null;
    return compareTwoActivities(actA, actB);
  }, [actA, actB]);

  const hasComparisonPower = useMemo(() => {
    if (!comparison?.series) return false;
    return comparison.series.some((pt) => (pt.powerA !== null && pt.powerA > 0) || (pt.powerB !== null && pt.powerB > 0));
  }, [comparison]);

  const isLoadingComparePoints = Boolean(
    (actA && loadingPointsIds[actA.id]) || (actB && loadingPointsIds[actB.id])
  );

  const handleJumpToCompare = (idA: string, idB: string) => {
    triggerHaptic('light');
    setCompareIdA(idA);
    setCompareIdB(idB);
    setTimeout(() => {
      comparisonSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  };

  const clusterChartData = useMemo(() => {
    if (!activeCluster) return [];
    return activeCluster.attempts.map((att) => ({
      date: formatShortDate(att.date),
      name: att.name,
      speedKmh: att.avgSpeedKmh,
      ef: att.efficiencyFactor,
      avgHr: att.avgHr
    }));
  }, [activeCluster]);

  return (
    <div id="fitness-prs-hausrunden-tab" className="space-y-6">
      {/* Header & Sport Filter */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
            All-Time PRs, Hausrunden &amp; Direktvergleich
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Best-Efforts über alle Aktivitäten · Automatische Hausrunden-Erkennung · Aktivität A vs. B
          </p>
        </div>

        <div
          className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 self-start sm:self-auto"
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
      </div>

      {/* SECTION A: All-Time PR Board & PR Progression */}
      <section className="space-y-3">
        <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
          <Award className="w-3.5 h-3.5 text-indigo-500" />
          <span>All-Time Personal Records (Best-Efforts)</span>
        </h4>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          {/* PR Benchmark Table */}
          <div className="xl:col-span-7 p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <th className="py-1.5 text-left font-medium">Benchmark</th>
                  <th className="py-1.5 text-right font-medium">All-Time PR</th>
                  <th className="py-1.5 text-right font-medium">Pace / W/kg</th>
                  <th className="py-1.5 text-right font-medium">Datum</th>
                  <th className="py-1.5 text-left pl-3 font-medium hidden sm:table-cell">Aktivität</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {visibleBenchmarks.map((bm) => {
                  const isSelected = activePrBenchmark?.id === bm.id;
                  return (
                    <tr
                      key={bm.id}
                      onClick={() => bm.best && setSelectedPrId(bm.id)}
                      className={`transition-colors ${
                        bm.best ? 'cursor-pointer' : 'opacity-60'
                      } ${
                        isSelected
                          ? 'bg-indigo-50/70 dark:bg-indigo-950/40'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-2 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {bm.label}
                        <span className="ml-1.5 text-[10px] text-slate-400">
                          {bm.sport === 'running' ? 'Lauf' : 'Rad'}
                        </span>
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums font-bold text-indigo-600 dark:text-indigo-400 whitespace-nowrap">
                        {bm.best ? bm.best.valueDisplay : '–'}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {bm.best ? bm.best.secondaryDisplay : '–'}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {bm.best ? formatShortDate(bm.best.date) : '–'}
                      </td>
                      <td className="py-2 pl-3 text-slate-600 dark:text-slate-300 truncate max-w-[180px] hidden sm:table-cell">
                        {bm.best ? bm.best.activityName : 'Keine passende Aktivität'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Selected PR Top-3 & Progression Chart */}
          <div className="xl:col-span-5 p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
            {activePrBenchmark && activePrBenchmark.best ? (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Top 3 &amp; PR-Entwicklung: {activePrBenchmark.label}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Klicke links eine Distanz oder Leistung an
                    </div>
                  </div>
                  <div className="font-mono tabular-nums text-lg font-bold text-indigo-600 dark:text-indigo-400">
                    {activePrBenchmark.best.valueDisplay}
                  </div>
                </div>

                {/* Top 3 attempts */}
                <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-b border-slate-100 dark:border-slate-800 text-xs">
                  {activePrBenchmark.topAttempts.map((att) => (
                    <div key={`${att.activityId}-${att.rank}`} className="py-1.5 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex items-center gap-2">
                        <span className="font-mono tabular-nums font-bold text-slate-400 w-4">
                          #{att.rank}
                        </span>
                        <span className="truncate text-slate-800 dark:text-slate-200">
                          {att.activityName}
                        </span>
                      </div>
                      <div className="shrink-0 font-mono tabular-nums text-right">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {att.valueDisplay}
                        </span>
                        <span className="text-slate-400"> · {formatShortDate(att.date)}</span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Progression Chart */}
                {activePrBenchmark.progression.length >= 2 ? (
                  <div className="h-40 w-full">
                    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                      <LineChart
                        data={activePrBenchmark.progression}
                        margin={{ top: 6, right: 10, left: 0, bottom: 2 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                        <XAxis
                          dataKey="date"
                          tick={{ fontSize: 10, fill: '#64748b' }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          tick={{ fontSize: 10, fill: '#64748b' }}
                          axisLine={false}
                          tickLine={false}
                          width={46}
                          reversed={activePrBenchmark.kind === 'distance'}
                          tickFormatter={(v) =>
                            activePrBenchmark.kind === 'power' ? `${v}W` : formatDurationCompact(v)
                          }
                        />
                        <Tooltip
                          formatter={(_v: any, _n: any, item: any) => [
                            item?.payload?.valueDisplay || '',
                            item?.payload?.activityName || 'PR'
                          ]}
                          contentStyle={{
                            borderRadius: '0.75rem',
                            border: '1px solid #334155',
                            backgroundColor: '#0f172a',
                            color: '#f8fafc',
                            fontSize: '12px'
                          }}
                        />
                        <Line
                          type="stepAfter"
                          dataKey="value"
                          stroke="#4f46e5"
                          strokeWidth={2}
                          dot={{ r: 3.5, fill: '#4f46e5' }}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Bisher 1 Bestmarke für {activePrBenchmark.label} erfasst. Weitere Versuche bauen automatisch die PR-Verlaufskurve auf.
                  </p>
                )}
              </>
            ) : (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                Keine Best-Efforts für den aktuellen Filter gefunden.
              </div>
            )}
          </div>
        </div>
      </section>

      {/* SECTION B: Hausrunden-Fortschritt (Repeated Route Clustering) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
            <Repeat className="w-3.5 h-3.5 text-emerald-500" />
            <span>Hausrunden-Fortschritt (Automatische Strecken-Erkennung)</span>
          </h4>
          <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {clusters.length} erkannte Hausrunden
          </span>
        </div>

        {clusters.length === 0 ? (
          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-500 dark:text-slate-400 flex items-start gap-2.5">
            <MapPin className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
            <div>
              Noch keine wiederholte Hausrunde (≥ 2 Aktivitäten mit GPS-Punkten auf derselben Strecke) erkannt.
              Sobald mindestens zwei Läufe oder Fahrten denselben Start/Ziel-Korridor und Streckenverlauf teilen, werden Tempo- und Effizienz-Trends hier automatisch gebündelt.
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Cluster List */}
            <div className="xl:col-span-4 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 max-h-[380px] overflow-y-auto">
              {clusters.map((cluster) => {
                const isSelected = activeCluster?.clusterId === cluster.clusterId;
                const TrendIcon =
                  cluster.trendLabel === 'improving'
                    ? TrendingUp
                    : cluster.trendLabel === 'declining'
                    ? TrendingDown
                    : Minus;
                const trendClass =
                  cluster.trendLabel === 'improving'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : cluster.trendLabel === 'declining'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-slate-500 dark:text-slate-400';

                return (
                  <button
                    key={cluster.clusterId}
                    type="button"
                    onClick={() => setSelectedClusterId(cluster.clusterId)}
                    className={`w-full text-left px-2.5 py-2.5 transition-colors cursor-pointer rounded-lg ${
                      isSelected
                        ? 'bg-indigo-50/80 dark:bg-indigo-950/40'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {cluster.label}
                      </span>
                      <span className={`inline-flex items-center gap-0.5 text-[11px] font-semibold shrink-0 ${trendClass}`}>
                        <TrendIcon className="w-3 h-3" />
                        <span>
                          {cluster.trendLabel === 'improving'
                            ? 'Form steigt'
                            : cluster.trendLabel === 'declining'
                            ? 'Rückläufig'
                            : 'Stabil'}
                        </span>
                      </span>
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                      {cluster.sport === 'running' ? 'Laufen' : 'Rad'} · {cluster.avgDistanceKm} km · +{cluster.avgAscentM} hm · {cluster.attemptCount}× absolviert
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Active Cluster Detail */}
            {activeCluster && (
              <div className="xl:col-span-8 p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      {activeCluster.label}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      Ø {activeCluster.avgDistanceKm} km · +{activeCluster.avgAscentM} hm · {activeCluster.attemptCount} Durchgänge
                      {activeCluster.efTrendPct !== null && (
                        <>
                          <span aria-hidden="true"> · </span>
                          EF-Trend {activeCluster.efTrendPct > 0 ? '+' : ''}
                          {activeCluster.efTrendPct}%
                        </>
                      )}
                    </div>
                  </div>

                  {/* Quick 1-click compare buttons */}
                  <div className="flex flex-wrap items-center gap-2">
                    {activeCluster.attempts.length >= 2 && (
                      <button
                        type="button"
                        onClick={() => {
                          const latest = activeCluster.attempts[activeCluster.attempts.length - 1];
                          const target =
                            latest.activityId !== activeCluster.prAttempt.activityId
                              ? activeCluster.prAttempt
                              : activeCluster.attempts[activeCluster.attempts.length - 2];
                          handleJumpToCompare(latest.activityId, target.activityId);
                        }}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
                      >
                        <GitCompare className="w-3.5 h-3.5" />
                        <span>Letzten mit PR vergleichen</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Trend Chart */}
                <div className="h-44 w-full">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <LineChart data={clusterChartData} margin={{ top: 6, right: 12, left: 0, bottom: 2 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                      <XAxis
                        dataKey="date"
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        yAxisId="speed"
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        axisLine={false}
                        tickLine={false}
                        width={42}
                      />
                      <YAxis
                        yAxisId="ef"
                        orientation="right"
                        tick={{ fontSize: 11, fill: '#10b981' }}
                        axisLine={false}
                        tickLine={false}
                        width={40}
                      />
                      <Tooltip
                        contentStyle={{
                          borderRadius: '0.75rem',
                          border: '1px solid #334155',
                          backgroundColor: '#0f172a',
                          color: '#f8fafc',
                          fontSize: '12px'
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <Line
                        yAxisId="speed"
                        type="monotone"
                        dataKey="speedKmh"
                        name="Tempo (km/h)"
                        stroke="#4f46e5"
                        strokeWidth={2}
                        dot={{ r: 3.5 }}
                      />
                      <Line
                        yAxisId="ef"
                        type="monotone"
                        dataKey="ef"
                        name="Effizienz (EF)"
                        stroke="#10b981"
                        strokeWidth={2}
                        dot={{ r: 3.5 }}
                        connectNulls
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>

                {/* Attempts Table */}
                <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800 pt-2">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                        <th className="py-1.5 text-left font-medium">Datum</th>
                        <th className="py-1.5 text-right font-medium">Zeit</th>
                        <th className="py-1.5 text-right font-medium">
                          {activeCluster.sport === 'running' ? 'Pace' : 'Ø Tempo'}
                        </th>
                        <th className="py-1.5 text-right font-medium">Ø HF</th>
                        <th className="py-1.5 text-right font-medium">Effizienz (EF)</th>
                        <th className="py-1.5 text-right font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {[...activeCluster.attempts].reverse().map((att) => (
                        <tr key={att.activityId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-1.5 font-mono tabular-nums text-slate-800 dark:text-slate-200">
                            {formatShortDate(att.date)}
                          </td>
                          <td className="py-1.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 font-semibold">
                            {formatDurationCompact(att.durationSec)}
                          </td>
                          <td className="py-1.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {activeCluster.sport === 'running' && att.paceSecKm
                              ? `${formatPaceSeconds(att.paceSecKm)} /km`
                              : `${att.avgSpeedKmh.toFixed(1)} km/h`}
                          </td>
                          <td className="py-1.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {att.avgHr ? `${att.avgHr} bpm` : '–'}
                          </td>
                          <td className="py-1.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {att.efficiencyFactor !== null ? att.efficiencyFactor.toFixed(2) : '–'}
                          </td>
                          <td className="py-1.5 text-right text-[11px] font-semibold whitespace-nowrap">
                            {att.isPr && (
                              <span className="text-indigo-600 dark:text-indigo-400">Strecken-PR</span>
                            )}
                            {att.isPr && att.isBestEf && <span className="text-slate-400"> · </span>}
                            {att.isBestEf && (
                              <span className="text-emerald-600 dark:text-emerald-400">Beste EF</span>
                            )}
                            {!att.isPr && !att.isBestEf && <span className="text-slate-400">–</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* SECTION C: Direct Side-by-Side Activity Comparison (A vs. B) */}
      <section ref={comparisonSectionRef} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
            <GitCompare className="w-3.5 h-3.5 text-indigo-500" />
            <span>Direktvergleich zweier Aktivitäten (A vs. B)</span>
          </h4>
          {isLoadingComparePoints && (
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Lade GPS-Verlaufsdaten…</span>
            </span>
          )}
        </div>

        {comparableActivities.length < 2 ? (
          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-500 dark:text-slate-400">
            Mindestens 2 Aktivitäten im aktuellen Filter erforderlich, um einen Direktvergleich zu starten.
          </div>
        ) : (
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
            {/* Selector Row */}
            <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] items-end gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="compare-select-a"
                  className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 block"
                >
                  Aktivität A (Referenz)
                </label>
                <select
                  id="compare-select-a"
                  value={compareIdA}
                  onChange={(e) => setCompareIdA(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
                >
                  {comparableActivities.map((a) => (
                    <option key={a.id} value={a.id}>
                      {formatShortDate(a.date)} · {a.name} ({a.distanceKm.toFixed(1)} km)
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  const oldA = compareIdA;
                  setCompareIdA(compareIdB);
                  setCompareIdB(oldA);
                }}
                aria-label="Aktivität A und B tauschen"
                className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 inline-flex items-center justify-center gap-1.5 text-xs font-semibold cursor-pointer"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                <span className="md:hidden">Tauschen</span>
              </button>

              <div className="space-y-1">
                <label
                  htmlFor="compare-select-b"
                  className="text-[11px] font-semibold text-sky-600 dark:text-sky-400 block"
                >
                  Aktivität B (Vergleich)
                </label>
                <select
                  id="compare-select-b"
                  value={compareIdB}
                  onChange={(e) => setCompareIdB(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
                >
                  {comparableActivities.map((a) => (
                    <option key={a.id} value={a.id}>
                      {formatShortDate(a.date)} · {a.name} ({a.distanceKm.toFixed(1)} km)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {comparison && (
              <>
                <div className="text-xs font-medium text-slate-700 dark:text-slate-300 pt-2 border-t border-slate-100 dark:border-slate-800">
                  {comparison.headline}
                </div>

                {/* Metric Delta Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                        <th className="py-1.5 text-left font-medium">Kennzahl</th>
                        <th className="py-1.5 text-right font-medium text-indigo-600 dark:text-indigo-400">
                          A ({formatShortDate(comparison.activityA.date)})
                        </th>
                        <th className="py-1.5 text-right font-medium text-sky-600 dark:text-sky-400">
                          B ({formatShortDate(comparison.activityB.date)})
                        </th>
                        <th className="py-1.5 text-right font-medium">Delta (A − B)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                      <tr>
                        <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Distanz</td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          {comparison.activityA.distanceKm.toFixed(2)} km
                        </td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          {comparison.activityB.distanceKm.toFixed(2)} km
                        </td>
                        <td className="py-1.5 text-right text-slate-600 dark:text-slate-300">
                          {comparison.deltas.distanceKm > 0 ? '+' : ''}
                          {comparison.deltas.distanceKm.toFixed(2)} km
                        </td>
                      </tr>
                      <tr>
                        <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Dauer</td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          {formatDurationCompact(comparison.activityA.durationSec)}
                        </td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          {formatDurationCompact(comparison.activityB.durationSec)}
                        </td>
                        <td
                          className={`py-1.5 text-right font-semibold ${
                            comparison.deltas.durationSec < 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : comparison.deltas.durationSec > 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-500'
                          }`}
                        >
                          {formatSignedSec(comparison.deltas.durationSec)}
                        </td>
                      </tr>
                      <tr>
                        <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Höhenmeter</td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          +{comparison.activityA.ascentM} hm
                        </td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          +{comparison.activityB.ascentM} hm
                        </td>
                        <td className="py-1.5 text-right text-slate-600 dark:text-slate-300">
                          {comparison.deltas.ascentM > 0 ? '+' : ''}
                          {comparison.deltas.ascentM} hm
                        </td>
                      </tr>
                      <tr>
                        <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">
                          {comparison.activityA.sport === 'running' ? 'Ø Pace / Tempo' : 'Ø Geschwindigkeit'}
                        </td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          {comparison.activityA.avgPaceSecKm
                            ? `${formatPaceSeconds(comparison.activityA.avgPaceSecKm)} /km`
                            : `${comparison.activityA.avgSpeedKmh.toFixed(1)} km/h`}
                        </td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          {comparison.activityB.avgPaceSecKm
                            ? `${formatPaceSeconds(comparison.activityB.avgPaceSecKm)} /km`
                            : `${comparison.activityB.avgSpeedKmh.toFixed(1)} km/h`}
                        </td>
                        <td
                          className={`py-1.5 text-right font-semibold ${
                            comparison.deltas.avgSpeedKmh > 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : comparison.deltas.avgSpeedKmh < 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-500'
                          }`}
                        >
                          {comparison.deltas.paceSecKm !== null
                            ? `${comparison.deltas.paceSecKm > 0 ? '+' : ''}${comparison.deltas.paceSecKm} s/km`
                            : `${comparison.deltas.avgSpeedKmh > 0 ? '+' : ''}${comparison.deltas.avgSpeedKmh.toFixed(1)} km/h`}
                        </td>
                      </tr>
                      <tr>
                        <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Ø Herzfrequenz</td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          {comparison.activityA.avgHr ? `${comparison.activityA.avgHr} bpm` : '–'}
                        </td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          {comparison.activityB.avgHr ? `${comparison.activityB.avgHr} bpm` : '–'}
                        </td>
                        <td className="py-1.5 text-right text-slate-600 dark:text-slate-300">
                          {comparison.deltas.avgHr !== null
                            ? `${comparison.deltas.avgHr > 0 ? '+' : ''}${comparison.deltas.avgHr} bpm`
                            : '–'}
                        </td>
                      </tr>
                      {(comparison.activityA.avgPowerW || comparison.activityB.avgPowerW) && (
                        <tr>
                          <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Ø Leistung</td>
                          <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                            {comparison.activityA.avgPowerW ? `${comparison.activityA.avgPowerW} W` : '–'}
                          </td>
                          <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                            {comparison.activityB.avgPowerW ? `${comparison.activityB.avgPowerW} W` : '–'}
                          </td>
                          <td className="py-1.5 text-right text-slate-600 dark:text-slate-300">
                            {comparison.deltas.avgPowerW !== null
                              ? `${comparison.deltas.avgPowerW > 0 ? '+' : ''}${comparison.deltas.avgPowerW} W`
                              : '–'}
                          </td>
                        </tr>
                      )}
                      <tr>
                        <td className="py-1.5 font-sans text-slate-700 dark:text-slate-300">Effizienz-Faktor (EF)</td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          {comparison.activityA.efficiencyFactor !== null
                            ? `${comparison.activityA.efficiencyFactor.toFixed(2)} ${comparison.activityA.efUnit || ''}`
                            : '–'}
                        </td>
                        <td className="py-1.5 text-right text-slate-900 dark:text-slate-100">
                          {comparison.activityB.efficiencyFactor !== null
                            ? `${comparison.activityB.efficiencyFactor.toFixed(2)} ${comparison.activityB.efUnit || ''}`
                            : '–'}
                        </td>
                        <td
                          className={`py-1.5 text-right font-semibold ${
                            comparison.deltas.efficiencyFactor !== null && comparison.deltas.efficiencyFactor > 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : comparison.deltas.efficiencyFactor !== null && comparison.deltas.efficiencyFactor < 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-500'
                          }`}
                        >
                          {comparison.deltas.efficiencyFactor !== null
                            ? `${comparison.deltas.efficiencyFactor > 0 ? '+' : ''}${comparison.deltas.efficiencyFactor.toFixed(2)}`
                            : '–'}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* 0% -> 100% Progress Comparison Chart */}
                {comparison.hasPointSeries ? (
                  <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Streckenverlauf im Vergleich (0 % → 100 % Distanz)
                      </span>
                      <div
                        className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700"
                        role="group"
                        aria-label="Vergleichsdiagramm-Modus"
                      >
                        {(
                          [
                            { id: 'timeDelta', label: 'Zeit-Delta (s)' },
                            { id: 'speed', label: 'Tempo (km/h)' },
                            { id: 'hrPower', label: 'Herzfrequenz' },
                            ...(hasComparisonPower ? [{ id: 'power' as const, label: 'Leistung (W)' }] : [])
                          ] as Array<{ id: 'timeDelta' | 'speed' | 'hrPower' | 'power'; label: string }>
                        ).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setCompareChartMode(m.id)}
                            className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer ${
                              compareChartMode === m.id
                                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                                : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                            }`}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                        <LineChart data={comparison.series} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                          <XAxis
                            dataKey="progressPct"
                            tick={{ fontSize: 11, fill: '#64748b' }}
                            tickFormatter={(v) => `${v}%`}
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
                            labelFormatter={(v) => `Fortschritt ${v}%`}
                            formatter={(val: any, name: any) => {
                              if (compareChartMode === 'timeDelta') {
                                return [formatSignedSec(Number(val) || 0), 'Zeit-Delta (A − B, negativ = A voraus)'];
                              }
                              return [val, String(name)];
                            }}
                            contentStyle={{
                              borderRadius: '0.75rem',
                              border: '1px solid #334155',
                              backgroundColor: '#0f172a',
                              color: '#f8fafc',
                              fontSize: '12px'
                            }}
                          />
                          <Legend wrapperStyle={{ fontSize: '11px' }} />
                          {compareChartMode === 'timeDelta' ? (
                            <>
                              <ReferenceLine y={0} stroke="#64748b" strokeDasharray="4 4" />
                              <Line
                                type="monotone"
                                dataKey="timeDeltaSec"
                                name="Zeit-Delta A vs. B (s)"
                                stroke="#4f46e5"
                                strokeWidth={2.25}
                                dot={false}
                              />
                            </>
                          ) : compareChartMode === 'speed' ? (
                            <>
                              <Line
                                type="monotone"
                                dataKey="speedKmhA"
                                name="Tempo A (km/h)"
                                stroke="#4f46e5"
                                strokeWidth={2}
                                dot={false}
                                connectNulls
                              />
                              <Line
                                type="monotone"
                                dataKey="speedKmhB"
                                name="Tempo B (km/h)"
                                stroke="#0ea5e9"
                                strokeWidth={2}
                                strokeDasharray="5 3"
                                dot={false}
                                connectNulls
                              />
                            </>
                          ) : compareChartMode === 'power' ? (
                            <>
                              <Line
                                type="monotone"
                                dataKey="powerA"
                                name="Leistung A (W)"
                                stroke="#d97706"
                                strokeWidth={2}
                                dot={false}
                                connectNulls
                              />
                              <Line
                                type="monotone"
                                dataKey="powerB"
                                name="Leistung B (W)"
                                stroke="#fbbf24"
                                strokeWidth={2}
                                strokeDasharray="5 3"
                                dot={false}
                                connectNulls
                              />
                            </>
                          ) : (
                            <>
                              <Line
                                type="monotone"
                                dataKey="hrA"
                                name="HF A (bpm)"
                                stroke="#e11d48"
                                strokeWidth={2}
                                dot={false}
                                connectNulls
                              />
                              <Line
                                type="monotone"
                                dataKey="hrB"
                                name="HF B (bpm)"
                                stroke="#fb7185"
                                strokeWidth={2}
                                strokeDasharray="5 3"
                                dot={false}
                                connectNulls
                              />
                            </>
                          )}
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                    {isLoadingComparePoints
                      ? 'GPS-Zeitreihen werden nachgeladen…'
                      : 'Für mindestens eine der gewählten Aktivitäten liegen keine detaillierten GPS-Punkte für das 0–100%-Diagramm vor.'}
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
