import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  CheckCircle2,
  Droplets,
  Flame,
  Footprints,
  Info,
  Mountain,
  ShieldCheck,
  Timer,
  TrendingUp
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import type { GPXTrack } from '../../types';
import {
  type ClimateCondition,
  computeTrackSportsMetrics,
  formatPaceMinPerKm,
  formatRaceTime
} from '../../utils/sportsMetricsEngine';
import { computeRunningDeepMechanics } from '../../utils/runningDeepMechanicsEngine';
import { computeCyclingDeepMechanics } from '../../utils/cyclingDeepMechanicsEngine';
import { triggerHaptic } from '../../utils/haptics';

export interface SportsMetricsTabProps {
  track: GPXTrack;
  activityType: 'cycling' | 'running';
  ftp: number;
  weightKg: number;
  maxHr: number;
  estimatedSpeedKmh: number;
  initialTempC?: number;
  onOpenGlossary?: (metricId?: string) => void;
}

function initialClimateFromTemp(tempC?: number): ClimateCondition {
  if (typeof tempC !== 'number' || !Number.isFinite(tempC)) return 'moderate';
  if (tempC < 14) return 'cool';
  if (tempC > 24) return 'warm';
  return 'moderate';
}

export const SportsMetricsTab: React.FC<SportsMetricsTabProps> = ({
  track,
  activityType,
  ftp,
  weightKg,
  maxHr,
  estimatedSpeedKmh,
  initialTempC,
  onOpenGlossary
}) => {
  const [climate, setClimate] = useState<ClimateCondition>(() => initialClimateFromTemp(initialTempC));
  const [hasManualClimate, setHasManualClimate] = useState(false);

  useEffect(() => {
    setHasManualClimate(false);
    setClimate(initialClimateFromTemp(initialTempC));
  }, [track.id]);

  useEffect(() => {
    if (!hasManualClimate) {
      setClimate(initialClimateFromTemp(initialTempC));
    }
  }, [initialTempC, hasManualClimate]);

  const metrics = useMemo(
    () =>
      computeTrackSportsMetrics(track, {
        ftp,
        weightKg,
        maxHr,
        estimatedSpeedKmh,
        climate,
        activityTypeOverride: activityType
      }),
    [track, ftp, weightKg, maxHr, estimatedSpeedKmh, climate, activityType]
  );

  const runningDeep = useMemo(
    () => (metrics.sport === 'running' ? computeRunningDeepMechanics(track) : null),
    [track, metrics.sport]
  );

  const cyclingDeep = useMemo(
    () =>
      metrics.sport === 'cycling'
        ? computeCyclingDeepMechanics(track, { riderWeightKg: weightKg, ftpWatts: ftp })
        : null,
    [track, metrics.sport, weightKg, ftp]
  );

  const decouplingTone =
    metrics.efficiency.decouplingStatus === 'stable'
      ? { color: 'text-emerald-600 dark:text-emerald-400', label: 'Stabil (<5%)' }
      : metrics.efficiency.decouplingStatus === 'moderate'
      ? { color: 'text-amber-600 dark:text-amber-400', label: 'Leichter Drift (5–10%)' }
      : metrics.efficiency.decouplingStatus === 'high'
      ? { color: 'text-rose-600 dark:text-rose-400', label: 'Ermüdungs-Drift (>10%)' }
      : { color: 'text-slate-500 dark:text-slate-400', label: 'Nicht verfügbar' };

  const durabilityTone =
    metrics.durability.status === 'strong'
      ? { color: 'text-emerald-600 dark:text-emerald-400', label: 'Hohe Haltbarkeit' }
      : metrics.durability.status === 'moderate'
      ? { color: 'text-amber-600 dark:text-amber-400', label: 'Solide Konstanz' }
      : metrics.durability.status === 'fatigued'
      ? { color: 'text-rose-600 dark:text-rose-400', label: 'Später Leistungsabfall' }
      : { color: 'text-slate-500 dark:text-slate-400', label: 'Nicht verfügbar' };

  const splitTone =
    metrics.climbing.splitType === 'negative'
      ? { color: 'text-emerald-600 dark:text-emerald-400', label: 'Negativer Split (2. Hälfte schneller)' }
      : metrics.climbing.splitType === 'even'
      ? { color: 'text-indigo-600 dark:text-indigo-400', label: 'Gleichmäßiges Pacing' }
      : metrics.climbing.splitType === 'positive'
      ? { color: 'text-amber-600 dark:text-amber-400', label: 'Positiver Split (1. Hälfte schneller)' }
      : { color: 'text-slate-500 dark:text-slate-400', label: 'Nicht verfügbar' };

  const readinessText: Record<typeof metrics.recovery.readinessLabel, { label: string; color: string }> = {
    light: { label: 'Leichte Einheit', color: 'text-emerald-600 dark:text-emerald-400' },
    moderate: { label: 'Moderater Reiz', color: 'text-indigo-600 dark:text-indigo-400' },
    hard: { label: 'Hohe Belastung', color: 'text-amber-600 dark:text-amber-400' },
    very_hard: { label: 'Sehr hohe Belastung', color: 'text-rose-600 dark:text-rose-400' }
  };

  const axisBarColors = ['#6366f1', '#0ea5e9', '#16a34a', '#d97706', '#8b5cf6'];

  return (
    <div id="cockpit-sports-metrics-tab" className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
            Sport- &amp; Fitness-Metriken
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {metrics.sport === 'running' ? 'Lauf-Analyse (GAP & VDOT)' : 'Radsport-Analyse (Leistung & VAM)'}
            <span aria-hidden="true"> · </span>
            Profil: <span className="font-semibold text-slate-700 dark:text-slate-200">{metrics.performance.phenotype.primaryLabel}</span>
            <span aria-hidden="true"> · </span>
            <span className="font-mono tabular-nums">
              {metrics.distanceKm.toFixed(1)} km · +{Math.round(metrics.ascentM)} hm
            </span>
          </p>
        </div>

        {onOpenGlossary && (
          <button
            type="button"
            onClick={() => onOpenGlossary('efficiency')}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer self-start sm:self-auto whitespace-nowrap shrink-0"
          >
            <Info className="w-3.5 h-3.5" />
            <span>Metriken-Glossar</span>
          </button>
        )}
      </div>

      {/* Section 1: Aerobic Efficiency, Decoupling, Durability & Recovery */}
      <section className="space-y-2.5">
        <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
          <Activity className="w-3.5 h-3.5 text-indigo-500" />
          <span>Aerobe Effizienz, Entkopplung &amp; Ermüdungsresistenz</span>
        </h4>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Efficiency Factor */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
            <div className="text-xs text-slate-500 dark:text-slate-400">Effizienz-Faktor (EF)</div>
            <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100">
              {metrics.efficiency.ef !== null ? metrics.efficiency.ef.toFixed(2) : '–'}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {metrics.efficiency.ef !== null ? (
                <>
                  <span className="font-mono">{metrics.efficiency.unit}</span>
                  {metrics.efficiency.avgHr !== null && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono tabular-nums">Ø {metrics.efficiency.avgHr} bpm</span>
                    </>
                  )}
                </>
              ) : (
                metrics.efficiency.reasonUnavailable || 'Herzfrequenzdaten benötigt'
              )}
            </div>
          </div>

          {/* Aerobic Decoupling */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Aerobe Entkopplung ({metrics.efficiency.decouplingLabel || 'Pw:Hr / Pa:Hr'})
            </div>
            <div className={`font-mono tabular-nums text-2xl font-bold ${decouplingTone.color}`}>
              {metrics.efficiency.decouplingPct !== null
                ? `${metrics.efficiency.decouplingPct > 0 ? '+' : ''}${metrics.efficiency.decouplingPct}%`
                : '–'}
            </div>
            <div className={`text-[11px] font-medium ${decouplingTone.color}`}>
              {metrics.efficiency.decouplingPct !== null ? (
                <>
                  <span>{decouplingTone.label}</span>
                  {metrics.efficiency.firstHalfEf !== null && metrics.efficiency.secondHalfEf !== null && (
                    <span className="block font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                      H1 {metrics.efficiency.firstHalfEf.toFixed(2)} → H2 {metrics.efficiency.secondHalfEf.toFixed(2)}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-slate-500 dark:text-slate-400 font-normal">
                  {metrics.efficiency.reasonUnavailable || 'Mind. 10 Min. mit HF benötigt'}
                </span>
              )}
            </div>
          </div>

          {/* Durability / Fatigue Resistance */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
            <div className="text-xs text-slate-500 dark:text-slate-400">Haltbarkeit (Q4 vs. Q1)</div>
            <div className={`font-mono tabular-nums text-2xl font-bold ${durabilityTone.color}`}>
              {metrics.durability.retentionPct !== null ? `${metrics.durability.retentionPct}%` : '–'}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {metrics.durability.retentionPct !== null ? (
                <>
                  <span className={`font-medium ${durabilityTone.color}`}>{durabilityTone.label}</span>
                  {metrics.durability.workPerKg !== null && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono tabular-nums">{metrics.durability.workPerKg} kJ/kg</span>
                    </>
                  )}
                </>
              ) : (
                metrics.durability.reasonUnavailable || 'Mind. 20 Min. Bewegungszeit nötig'
              )}
            </div>
          </div>

          {/* Recovery Time */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
            <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
              <span>Geschätzte Erholung</span>
              <Timer className="w-3.5 h-3.5 text-slate-400" />
            </div>
            <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-slate-100">
              {metrics.recovery.estimatedHours} h
            </div>
            <div className="text-[11px]">
              <span className={`font-medium ${readinessText[metrics.recovery.readinessLabel].color}`}>
                {readinessText[metrics.recovery.readinessLabel].label}
              </span>
              <span aria-hidden="true" className="text-slate-400"> · </span>
              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                TSS {metrics.recovery.sessionTss}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: Climbing Intelligence & Climate-Aware Fueling Calculator */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Climbing VAM, W/kg & Pacing Split */}
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Mountain className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Kletter-Leistung (VAM &amp; W/kg) &amp; Pacing-Split</span>
            </h4>
            <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {metrics.climbing.climbCount} Anstiege
            </span>
          </div>

          <div className="grid grid-cols-3 gap-3 pt-1 border-t border-slate-100 dark:border-slate-800">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Ø VAM Steigrate</div>
              <div className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                {metrics.climbing.avgVam !== null ? `${metrics.climbing.avgVam}` : '–'}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                {metrics.climbing.avgVam !== null ? 'm/h (≥3% Steigung)' : 'Flachprofil'}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Peak Berg-VAM</div>
              <div className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                {metrics.climbing.peakClimbVam !== null ? `${metrics.climbing.peakClimbVam}` : '–'}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                {metrics.climbing.peakClimbVam !== null ? 'm/h Best-Anstieg' : 'Keine Zeitstempel'}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Kletter-W/kg</div>
              <div className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                {metrics.climbing.climbingWkg !== null ? `${metrics.climbing.climbingWkg.toFixed(2)}` : '–'}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                {metrics.climbing.climbingWkgSource === 'power'
                  ? 'W/kg (Powermeter)'
                  : metrics.climbing.climbingWkgSource === 'vam_model'
                  ? 'W/kg (Ferrari-VAM)'
                  : metrics.sport === 'running'
                  ? 'Nur Radsport'
                  : 'Keine Anstiege'}
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-500 dark:text-slate-400">Split-Balance (2. vs. 1. Hälfte)</span>
            <span className={`font-semibold ${splitTone.color}`}>
              {metrics.climbing.splitBalancePct !== null ? (
                <>
                  <span className="font-mono tabular-nums">
                    {metrics.climbing.splitBalancePct > 0 ? '+' : ''}
                    {metrics.climbing.splitBalancePct}%
                  </span>
                  <span aria-hidden="true"> · </span>
                  <span>{splitTone.label}</span>
                </>
              ) : (
                splitTone.label
              )}
            </span>
          </div>
        </div>

        {/* Climate-Aware Fueling & Hydration Calculator */}
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Flame className="w-3.5 h-3.5 text-amber-500" />
              <span>Verpflegungs- &amp; Hydrationsrechner</span>
            </h4>

            {/* Interactive Climate Selector */}
            <div
              className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700"
              role="group"
              aria-label="Temperaturbedingung für Hydrationsrechner"
            >
              {(
                [
                  { id: 'cool', label: 'Kühl (<14°C)' },
                  { id: 'moderate', label: 'Normal' },
                  { id: 'warm', label: 'Warm (>24°C)' }
                ] as Array<{ id: ClimateCondition; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setHasManualClimate(true);
                    setClimate(opt.id);
                  }}
                  className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    climate === opt.id
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 pt-1 border-t border-slate-100 dark:border-slate-800">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Kohlenhydrate</div>
              <div className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                {metrics.fueling.carbsPerHourG} g/h
              </div>
              <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Gesamt {metrics.fueling.totalCarbsG} g
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <Droplets className="w-3 h-3 text-sky-500" />
                <span>Flüssigkeit</span>
              </div>
              <div className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                {metrics.fueling.fluidPerHourMl} ml/h
              </div>
              <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Gesamt {(metrics.fueling.totalFluidMl / 1000).toFixed(2)} L
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Energieumsatz</div>
              <div className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                {metrics.fueling.totalKcal.toLocaleString('de-DE')}
              </div>
              <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                kcal{metrics.fueling.totalKj ? ` · ${metrics.fueling.totalKj} kJ` : ''}
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>Natrium-Richtwert: <strong className="font-mono tabular-nums text-slate-700 dark:text-slate-200">{metrics.fueling.sodiumPerHourMg} mg/h</strong></span>
            {metrics.fueling.intensityFactor !== null && (
              <span className="font-mono tabular-nums">IF {metrics.fueling.intensityFactor.toFixed(2)}</span>
            )}
          </div>
        </div>
      </section>

      {/* Section 3: VO2max, Race Time Predictor / Benchmarks & 5-Axis Athlete Phenotype */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* VO2max + Race Predictor / Cycling Benchmarks */}
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Award className="w-3.5 h-3.5 text-indigo-500" />
                <span>
                  {metrics.sport === 'running'
                    ? 'VO2max (VDOT) & Wettkampf-Prognose'
                    : 'VO2max-Schätzung & Leistungs-Benchmarks'}
                </span>
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {metrics.performance.vo2Method || 'Benötigt aussagekräftige Strecken- oder Leistungsdaten'}
              </p>
            </div>
            <div className="text-right shrink-0">
              <div className="font-mono tabular-nums text-2xl font-bold text-indigo-600 dark:text-indigo-400">
                {metrics.performance.estimatedVo2Max !== null
                  ? metrics.performance.estimatedVo2Max.toFixed(1)
                  : '–'}
              </div>
              <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400">ml/kg/min</div>
              {metrics.performance.vdotIsSubmaximal && (
                <span
                  className="inline-block mt-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                  title="Lauf unterhalb Maximalbelastung — VDOT-Wert ist als konservativer Mindestwert zu verstehen"
                >
                  Submaximal
                </span>
              )}
            </div>
          </div>

          {metrics.sport === 'running' ? (
            metrics.performance.racePredictions.length > 0 ? (
              <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800 pt-2">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                      <th className="py-1.5 text-left font-medium">Distanz</th>
                      <th className="py-1.5 text-right font-medium">Prognose-Zeit</th>
                      <th className="py-1.5 text-right font-medium">Ziel-Pace</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {metrics.performance.racePredictions.map((pred) => (
                      <tr key={pred.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2 font-medium text-slate-800 dark:text-slate-200">
                          {pred.label}
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                          {formatRaceTime(pred.timeSec)}
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {formatPaceMinPerKm(pred.pacePerKmSec)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                Mindestens 1,5 km und 4 Min. Laufzeit erforderlich, um VDOT-Wettkampfzeiten abzuleiten.
              </p>
            )
          ) : (
            <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800 pt-2">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                    <th className="py-1.5 text-left font-medium">Intervall</th>
                    <th className="py-1.5 text-right font-medium">Leistung</th>
                    <th className="py-1.5 text-right font-medium">W/kg</th>
                    <th className="py-1.5 text-right font-medium">Stufe</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {metrics.performance.cyclingBenchmarks.map((row) => (
                    <tr key={row.durationSec} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2 font-medium text-slate-800 dark:text-slate-200">
                        {row.durationLabel}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {row.watts !== null ? `${row.watts} W` : '–'}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums font-semibold text-indigo-600 dark:text-indigo-400">
                        {row.wkg !== null ? row.wkg.toFixed(2) : '–'}
                      </td>
                      <td className="py-2 text-right text-slate-600 dark:text-slate-300">
                        {row.tierLabel}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* 5-Axis Athlete Phenotype */}
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Athleten-Phänotyp</span>
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {metrics.performance.phenotype.summary}
              </p>
            </div>
            <span className="text-xs font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
              {metrics.performance.phenotype.primaryLabel}
            </span>
          </div>

          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <BarChart
                data={metrics.performance.phenotype.axes}
                layout="vertical"
                margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#94a3b8" strokeOpacity={0.2} />
                <XAxis type="number" domain={[0, 100]} hide />
                <YAxis
                  type="category"
                  dataKey="label"
                  width={124}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(148,163,184,0.12)' }}
                  formatter={(value: any, _name: any, item: any) => [
                    `${value}/100 (${item?.payload?.detail || ''})`,
                    'Score'
                  ]}
                  contentStyle={{
                    borderRadius: '0.75rem',
                    border: '1px solid #334155',
                    backgroundColor: '#0f172a',
                    color: '#f8fafc',
                    fontSize: '12px'
                  }}
                />
                <Bar dataKey="score" radius={[0, 6, 6, 0]} barSize={16}>
                  {metrics.performance.phenotype.axes.map((axis, idx) => (
                    <Cell key={axis.id} fill={axisBarColors[idx % axisBarColors.length]} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px]">
            {metrics.performance.phenotype.axes.map((axis) => (
              <div key={axis.id} className="truncate">
                <span className="text-slate-500 dark:text-slate-400">{axis.label.split(' ')[0]}: </span>
                <span className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                  {axis.detail}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Section 4: Running Deep Mechanics, Minetti GAP, Cadence/Stride & Q1-Q4 Fatigue Drift */}
      {metrics.sport === 'running' && runningDeep && (
        <section id="cockpit-running-deep-mechanics" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Footprints className="w-3.5 h-3.5 text-indigo-500" />
              <span>Lauf-Tiefenanalyse: GAP, Kadenz, Schrittlänge &amp; Ermüdungsdrift (Q1–Q4)</span>
            </h4>
            {runningDeep.hasData && (
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Ø Pace {runningDeep.avgPaceFormatted}/km · GAP {runningDeep.avgGapPaceFormatted}/km
              </span>
            )}
          </div>

          {!runningDeep.hasData ? (
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-500 dark:text-slate-400">
              {runningDeep.diagnosisDetail}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Diagnostic synthesis row + 4 Key KPIs */}
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4">
                <div className="flex items-start gap-2.5 text-xs">
                  {runningDeep.diagnosisTone === 'emerald' || runningDeep.diagnosisTone === 'indigo' ? (
                    <CheckCircle2
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        runningDeep.diagnosisTone === 'emerald'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-indigo-600 dark:text-indigo-400'
                      }`}
                    />
                  ) : (
                    <AlertTriangle
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        runningDeep.diagnosisTone === 'rose'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    />
                  )}
                  <div className="space-y-0.5">
                    <div
                      className={`font-semibold ${
                        runningDeep.diagnosisTone === 'emerald'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : runningDeep.diagnosisTone === 'indigo'
                          ? 'text-indigo-600 dark:text-indigo-400'
                          : runningDeep.diagnosisTone === 'rose'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {runningDeep.diagnosisTitle}
                    </div>
                    <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                      {runningDeep.diagnosisDetail}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Steigungsbereinigte GAP</div>
                    <div className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                      {runningDeep.avgGapPaceFormatted} /km
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      Ist {runningDeep.avgPaceFormatted}/km
                      {runningDeep.gapSavingsSecPerKm !== null && runningDeep.gapSavingsSecPerKm !== 0
                        ? ` (${runningDeep.gapSavingsSecPerKm > 0 ? '+' : ''}${runningDeep.gapSavingsSecPerKm} s)`
                        : ''}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Ø Kadenz &amp; Schrittlänge</div>
                    <div className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                      {runningDeep.avgCadenceSpm !== null ? `${runningDeep.avgCadenceSpm} spm` : '–'}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {runningDeep.avgStrideLengthM !== null
                        ? `Schritt ${runningDeep.avgStrideLengthM.toFixed(2)} m`
                        : 'Kein Kadenz-Sensor'}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Q4 vs. Q1 Laufmechanik</div>
                    <div className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                      {runningDeep.drift.strideLengthDriftCm !== null
                        ? `${runningDeep.drift.strideLengthDriftCm > 0 ? '+' : ''}${runningDeep.drift.strideLengthDriftCm} cm`
                        : runningDeep.drift.gapDriftPct !== null
                        ? `${runningDeep.drift.gapDriftPct > 0 ? '+' : ''}${runningDeep.drift.gapDriftPct}% GAP`
                        : '–'}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {runningDeep.drift.cadenceDriftSpm !== null
                        ? `Kadenz ${runningDeep.drift.cadenceDriftSpm > 0 ? '+' : ''}${runningDeep.drift.cadenceDriftSpm} spm`
                        : 'GAP-Tempo-Drift Q4/Q1'}
                    </div>
                  </div>

                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Kardiale Kosten (Schläge/km)</div>
                    <div className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                      {runningDeep.avgCardiacCostBeatsPerKm !== null
                        ? `${runningDeep.avgCardiacCostBeatsPerKm}`
                        : '–'}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {runningDeep.drift.cardiacCostDriftPct !== null
                        ? `Q4-Drift ${runningDeep.drift.cardiacCostDriftPct > 0 ? '+' : ''}${runningDeep.drift.cardiacCostDriftPct}%`
                        : 'Keine Herzfrequenz'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Quarter Matrix + Chart */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Q1-Q4 Table */}
                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2 overflow-x-auto">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Quartals-Verlauf (Q1 → Q4 Ermüdungsmatrix)
                  </div>
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                        <th className="py-1.5 text-left font-medium">Viertel</th>
                        <th className="py-1.5 text-right font-medium">Pace</th>
                        <th className="py-1.5 text-right font-medium">GAP</th>
                        <th className="py-1.5 text-right font-medium">Ø HF</th>
                        <th className="py-1.5 text-right font-medium">Kadenz</th>
                        <th className="py-1.5 text-right font-medium">Schritt</th>
                        <th className="py-1.5 text-right font-medium">Schl./km</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                      {runningDeep.quarters.map((q) => (
                        <tr key={q.quarter} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-2 font-sans font-semibold text-slate-900 dark:text-slate-100">
                            {q.label}
                            <span className="ml-1 text-[10px] font-mono font-normal text-slate-400">
                              {q.distanceKm} km
                            </span>
                          </td>
                          <td className="py-2 text-right text-slate-800 dark:text-slate-200">
                            {q.avgPaceFormatted}
                          </td>
                          <td className="py-2 text-right font-semibold text-indigo-600 dark:text-indigo-400">
                            {q.avgGapPaceFormatted}
                          </td>
                          <td className="py-2 text-right text-slate-700 dark:text-slate-300">
                            {q.avgHr !== null ? q.avgHr : '–'}
                          </td>
                          <td className="py-2 text-right text-slate-700 dark:text-slate-300">
                            {q.avgCadenceSpm !== null ? q.avgCadenceSpm : '–'}
                          </td>
                          <td className="py-2 text-right text-slate-700 dark:text-slate-300">
                            {q.avgStrideLengthM !== null ? `${q.avgStrideLengthM.toFixed(2)}m` : '–'}
                          </td>
                          <td className="py-2 text-right text-slate-600 dark:text-slate-300">
                            {q.cardiacCostBeatsPerKm !== null ? q.cardiacCostBeatsPerKm : '–'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Q1-Q4 Trend Chart + Terrain Breakdown */}
                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Q1 → Q4 Verlauf ({runningDeep.hasHr ? 'Kardiale Kosten & GAP-Pace' : 'GAP vs. Ist-Pace'})
                  </div>
                  <div className="h-40 w-full">
                    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                      <LineChart
                        data={runningDeep.quarters.map((q) => ({
                          label: q.label,
                          gapPaceSec: q.avgGapPaceSecKm,
                          paceSec: q.avgPaceSecKm,
                          cardiacCost: q.cardiacCostBeatsPerKm,
                          strideCm: q.avgStrideLengthM ? Math.round(q.avgStrideLengthM * 100) : null
                        }))}
                        margin={{ top: 6, right: 10, left: 0, bottom: 2 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                        <XAxis
                          dataKey="label"
                          tick={{ fontSize: 11, fill: '#64748b' }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          yAxisId="pace"
                          reversed
                          tick={{ fontSize: 10, fill: '#64748b' }}
                          tickFormatter={(v) => formatPaceMinPerKm(v).replace(' /km', '')}
                          axisLine={false}
                          tickLine={false}
                          width={42}
                        />
                        {runningDeep.hasHr && (
                          <YAxis
                            yAxisId="hrCost"
                            orientation="right"
                            tick={{ fontSize: 10, fill: '#e11d48' }}
                            axisLine={false}
                            tickLine={false}
                            width={40}
                          />
                        )}
                        <Tooltip
                          formatter={(val: any, name: any) => {
                            if (String(name).includes('Pace') || String(name).includes('GAP')) {
                              return [formatPaceMinPerKm(Number(val)), String(name)];
                            }
                            return [`${val} Schläge/km`, String(name)];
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
                        <Line
                          yAxisId="pace"
                          type="monotone"
                          dataKey="gapPaceSec"
                          name="GAP-Pace"
                          stroke="#4f46e5"
                          strokeWidth={2}
                          dot={{ r: 3.5 }}
                          connectNulls
                        />
                        {runningDeep.hasHr ? (
                          <Line
                            yAxisId="hrCost"
                            type="monotone"
                            dataKey="cardiacCost"
                            name="Schläge/km"
                            stroke="#e11d48"
                            strokeWidth={2}
                            dot={{ r: 3.5 }}
                            connectNulls
                          />
                        ) : (
                          <Line
                            yAxisId="pace"
                            type="monotone"
                            dataKey="paceSec"
                            name="Ist-Pace"
                            stroke="#0ea5e9"
                            strokeWidth={2}
                            strokeDasharray="4 3"
                            dot={{ r: 3 }}
                            connectNulls
                          />
                        )}
                      </LineChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Terrain Band Summary */}
                  {runningDeep.terrainBands.length > 0 && (
                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800 overflow-x-auto">
                      <table className="w-full text-[11px]">
                        <thead>
                          <tr className="text-slate-500 dark:text-slate-400">
                            <th className="py-1 text-left font-medium">Gelände</th>
                            <th className="py-1 text-right font-medium">Anteil</th>
                            <th className="py-1 text-right font-medium">Pace</th>
                            <th className="py-1 text-right font-medium">GAP</th>
                            <th className="py-1 text-right font-medium">Kadenz</th>
                            <th className="py-1 text-right font-medium">Ø HF</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                          {runningDeep.terrainBands.map((band) => (
                            <tr key={band.id}>
                              <td className="py-1 font-sans text-slate-700 dark:text-slate-300">
                                {band.label}
                              </td>
                              <td className="py-1 text-right text-slate-500 dark:text-slate-400">
                                {band.sharePct}% ({band.distanceKm} km)
                              </td>
                              <td className="py-1 text-right text-slate-800 dark:text-slate-200">
                                {band.avgPaceFormatted}
                              </td>
                              <td className="py-1 text-right font-semibold text-indigo-600 dark:text-indigo-400">
                                {band.avgGapPaceFormatted}
                              </td>
                              <td className="py-1 text-right text-slate-700 dark:text-slate-300">
                                {band.avgCadenceSpm !== null ? `${band.avgCadenceSpm}` : '–'}
                              </td>
                              <td className="py-1 text-right text-slate-700 dark:text-slate-300">
                                {band.avgHr !== null ? `${band.avgHr}` : '–'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Section 4B: Cycling Deep Mechanics (Q1-Q4 Power/Speed/EF Matrix, Cadence Profile & Terrain Bands) */}
      {metrics.sport === 'cycling' && cyclingDeep && (
        <section id="cockpit-cycling-deep-mechanics" className="space-y-3 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-indigo-500" />
              <span>Radsport-Tiefenanalyse: Quartals-Ermüdung (Q1–Q4), Trittökonomie &amp; Gelände-Matrix</span>
            </h4>
            <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {cyclingDeep.hasPower
                ? `NP ${cyclingDeep.normalizedPowerW ?? '–'} W · VI ${cyclingDeep.variabilityIndex?.toFixed(2) ?? '–'} · ${cyclingDeep.totalWorkKj ?? 0} kJ`
                : `Ø ${cyclingDeep.avgSpeedKmh} km/h${cyclingDeep.avgHr ? ` · Ø ${cyclingDeep.avgHr} bpm` : ''}`}
            </span>
          </div>

          {!cyclingDeep.hasData ? (
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-500 dark:text-slate-400">
              {cyclingDeep.diagnosisDetail}
            </div>
          ) : (
            <div className="space-y-3">
              {/* Automated Cycling Mechanics Diagnosis Banner */}
              <div
                className={`p-3.5 rounded-xl border flex items-start gap-3 ${
                  cyclingDeep.diagnosisTone === 'emerald'
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/25'
                    : cyclingDeep.diagnosisTone === 'amber'
                    ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/25'
                    : cyclingDeep.diagnosisTone === 'rose'
                    ? 'border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/25'
                    : 'border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/60 dark:bg-indigo-950/25'
                }`}
              >
                <Activity
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    cyclingDeep.diagnosisTone === 'emerald'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : cyclingDeep.diagnosisTone === 'amber'
                      ? 'text-amber-600 dark:text-amber-400'
                      : cyclingDeep.diagnosisTone === 'rose'
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-indigo-600 dark:text-indigo-400'
                  }`}
                />
                <div className="space-y-0.5 text-xs">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    {cyclingDeep.diagnosisTitle}
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                    {cyclingDeep.diagnosisDetail}
                  </p>
                </div>
              </div>

              {/* 4 KPI Summary Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {cyclingDeep.hasPower ? 'Normalized Power & VI' : 'Ø Fahrgeschwindigkeit'}
                  </span>
                  <div className="text-xl font-bold font-mono tabular-nums text-indigo-600 dark:text-indigo-400">
                    {cyclingDeep.hasPower && cyclingDeep.normalizedPowerW !== null
                      ? `${cyclingDeep.normalizedPowerW} W`
                      : `${cyclingDeep.avgSpeedKmh} km/h`}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {cyclingDeep.hasPower
                      ? `Ø ${cyclingDeep.avgPowerW ?? '–'} W · VI ${cyclingDeep.variabilityIndex?.toFixed(2) ?? '1.00'}${cyclingDeep.intensityFactor ? ` · IF ${cyclingDeep.intensityFactor}` : ''}`
                      : 'Kein nativer Watt-Sensor'}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Trittfrequenz &amp; Rollanteil
                  </span>
                  <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {cyclingDeep.avgCadenceRpm !== null ? `${cyclingDeep.avgCadenceRpm} rpm` : 'Kein Sensor'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {cyclingDeep.hasCadence || cyclingDeep.hasPower
                      ? `Coasting: ${cyclingDeep.cadenceProfile.coastingPct}% · Optimal: ${cyclingDeep.cadenceProfile.optimalPct}%`
                      : 'Kadenzsensor nicht vorhanden'}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Physiologische Arbeit &amp; EF
                  </span>
                  <div className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {cyclingDeep.totalWorkKj !== null
                      ? `${cyclingDeep.totalWorkKj} kJ`
                      : cyclingDeep.efficiencyFactor !== null
                      ? `EF ${cyclingDeep.efficiencyFactor}`
                      : '–'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {cyclingDeep.efficiencyFactor !== null
                      ? `EF ${cyclingDeep.efficiencyFactor} (${cyclingDeep.hasPower ? 'NP/HF' : 'Tempo/HF'})`
                      : 'HF-Sensor für EF benötigt'}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Q4 vs. Q1 Ermüdungs-Drift
                  </span>
                  <div
                    className={`text-xl font-bold font-mono tabular-nums ${
                      (cyclingDeep.drift.powerDriftPct ?? cyclingDeep.drift.speedDriftPct ?? 0) < -6
                        ? 'text-rose-600 dark:text-rose-400'
                        : (cyclingDeep.drift.powerDriftPct ?? cyclingDeep.drift.speedDriftPct ?? 0) >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {cyclingDeep.drift.powerDriftPct !== null
                      ? `${cyclingDeep.drift.powerDriftPct > 0 ? '+' : ''}${cyclingDeep.drift.powerDriftPct}% W`
                      : cyclingDeep.drift.speedDriftPct !== null
                      ? `${cyclingDeep.drift.speedDriftPct > 0 ? '+' : ''}${cyclingDeep.drift.speedDriftPct}% km/h`
                      : '–'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {cyclingDeep.drift.efDriftPct !== null
                      ? `EF-Drift: ${cyclingDeep.drift.efDriftPct > 0 ? '+' : ''}${cyclingDeep.drift.efDriftPct}%`
                      : cyclingDeep.drift.cadenceDriftRpm !== null
                      ? `Kadenz-Drift: ${cyclingDeep.drift.cadenceDriftRpm > 0 ? '+' : ''}${cyclingDeep.drift.cadenceDriftRpm} rpm`
                      : 'Viertel-Vergleich Q4 zu Q1'}
                  </div>
                </div>
              </div>

              {/* Cadence & Pedaling Style Breakdown Bar (when cadence or power sensor is present) */}
              {(cyclingDeep.hasCadence || cyclingDeep.hasPower) && (
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Trittstil- &amp; Kadenz-Verteilung (Zeitanteile in Bewegung)
                    </span>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums">
                      <span className="text-slate-500">
                        Rollphase (Coasting): <strong className="text-slate-800 dark:text-slate-200">{cyclingDeep.cadenceProfile.coastingPct}%</strong>
                      </span>
                      {cyclingDeep.hasCadence && (
                        <>
                          <span className="text-amber-600 dark:text-amber-400">
                            Kraft (&lt;70 rpm): <strong>{cyclingDeep.cadenceProfile.grindingPct}%</strong>
                          </span>
                          <span className="text-emerald-600 dark:text-emerald-400">
                            Optimal (70–95 rpm): <strong>{cyclingDeep.cadenceProfile.optimalPct}%</strong>
                          </span>
                          <span className="text-indigo-600 dark:text-indigo-400">
                            Frequenz (&gt;95 rpm): <strong>{cyclingDeep.cadenceProfile.spinningPct}%</strong>
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="h-2.5 w-full rounded-full overflow-hidden bg-slate-100 dark:bg-slate-800 flex">
                    {cyclingDeep.cadenceProfile.coastingPct > 0 && (
                      <div
                        className="bg-slate-400 dark:bg-slate-600 h-full"
                        style={{ width: `${cyclingDeep.cadenceProfile.coastingPct}%` }}
                        title={`Coasting / Freilauf: ${cyclingDeep.cadenceProfile.coastingPct}%`}
                      />
                    )}
                    {cyclingDeep.cadenceProfile.grindingPct > 0 && (
                      <div
                        className="bg-amber-500 h-full"
                        style={{ width: `${cyclingDeep.cadenceProfile.grindingPct}%` }}
                        title={`Kraftbetont (<70 rpm): ${cyclingDeep.cadenceProfile.grindingPct}%`}
                      />
                    )}
                    {cyclingDeep.cadenceProfile.optimalPct > 0 && (
                      <div
                        className="bg-emerald-500 h-full"
                        style={{ width: `${cyclingDeep.cadenceProfile.optimalPct}%` }}
                        title={`Optimal (70–95 rpm): ${cyclingDeep.cadenceProfile.optimalPct}%`}
                      />
                    )}
                    {cyclingDeep.cadenceProfile.spinningPct > 0 && (
                      <div
                        className="bg-indigo-500 h-full"
                        style={{ width: `${cyclingDeep.cadenceProfile.spinningPct}%` }}
                        title={`Hohe Kadenz (>95 rpm): ${cyclingDeep.cadenceProfile.spinningPct}%`}
                      />
                    )}
                  </div>
                </div>
              )}

              {/* Q1-Q4 Quarter Matrix Table + Progression Chart */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5 overflow-x-auto">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Quartals-Progression (Q1 → Q4 Ermüdungs-Matrix)
                  </div>
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                        <th className="py-1.5 text-left font-medium">Viertel</th>
                        <th className="py-1.5 text-right font-medium">Ø Tempo</th>
                        {cyclingDeep.hasPower && (
                          <>
                            <th className="py-1.5 text-right font-medium">Ø / NP W</th>
                            <th className="py-1.5 text-right font-medium">kJ</th>
                          </>
                        )}
                        <th className="py-1.5 text-right font-medium">Ø HF</th>
                        <th className="py-1.5 text-right font-medium">Kadenz</th>
                        <th className="py-1.5 text-right font-medium">EF</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                      {cyclingDeep.quarters.map((q) => (
                        <tr key={q.quarter} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-2 font-sans font-semibold text-slate-900 dark:text-slate-100">
                            {q.label}
                            <span className="ml-1 text-[10px] font-mono font-normal text-slate-400">
                              {q.distanceKm} km (+{q.elevationGainM}m)
                            </span>
                          </td>
                          <td className="py-2 text-right text-slate-800 dark:text-slate-200">
                            {q.avgSpeedKmh} km/h
                          </td>
                          {cyclingDeep.hasPower && (
                            <>
                              <td className="py-2 text-right font-semibold text-indigo-600 dark:text-indigo-400">
                                {q.avgPowerW ?? '–'} / {q.normalizedPowerW ?? '–'} W
                              </td>
                              <td className="py-2 text-right text-slate-600 dark:text-slate-300">
                                {q.workKj ?? '–'}
                              </td>
                            </>
                          )}
                          <td className="py-2 text-right text-slate-700 dark:text-slate-300">
                            {q.avgHr !== null ? q.avgHr : '–'}
                          </td>
                          <td className="py-2 text-right text-slate-700 dark:text-slate-300">
                            {q.avgCadenceRpm !== null ? `${q.avgCadenceRpm}` : '–'}
                          </td>
                          <td className="py-2 text-right font-semibold text-emerald-600 dark:text-emerald-400">
                            {q.efficiencyFactor !== null ? q.efficiencyFactor.toFixed(2) : '–'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Q1-Q4 Chart + Terrain Band Breakdown */}
                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Q1 → Q4 Verlauf ({cyclingDeep.hasPower ? 'Normalized Power & Herzfrequenz' : 'Geschwindigkeit & Herzfrequenz'})
                  </div>
                  <div className="h-40 w-full">
                    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                      <LineChart
                        data={cyclingDeep.quarters.map((q) => ({
                          label: q.label,
                          primaryVal: cyclingDeep.hasPower ? q.normalizedPowerW : q.avgSpeedKmh,
                          avgPowerW: q.avgPowerW,
                          hr: q.avgHr,
                          ef: q.efficiencyFactor
                        }))}
                        margin={{ top: 6, right: 10, left: 0, bottom: 2 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                        <XAxis
                          dataKey="label"
                          tick={{ fontSize: 11, fill: '#64748b' }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          yAxisId="left"
                          tick={{ fontSize: 10, fill: '#4f46e5' }}
                          axisLine={false}
                          tickLine={false}
                          width={42}
                        />
                        {cyclingDeep.hasHr && (
                          <YAxis
                            yAxisId="right"
                            orientation="right"
                            tick={{ fontSize: 10, fill: '#e11d48' }}
                            axisLine={false}
                            tickLine={false}
                            width={40}
                          />
                        )}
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
                          yAxisId="left"
                          type="monotone"
                          dataKey="primaryVal"
                          name={cyclingDeep.hasPower ? 'NP (W)' : 'Ø Tempo (km/h)'}
                          stroke="#4f46e5"
                          strokeWidth={2}
                          dot={{ r: 3.5 }}
                          connectNulls
                        />
                        {cyclingDeep.hasHr && (
                          <Line
                            yAxisId="right"
                            type="monotone"
                            dataKey="hr"
                            name="Ø Puls (bpm)"
                            stroke="#e11d48"
                            strokeWidth={2}
                            dot={{ r: 3.5 }}
                            connectNulls
                          />
                        )}
                      </LineChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Cycling Terrain Band Breakdown Table */}
                  {cyclingDeep.terrainBands.length > 0 && (
                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800 overflow-x-auto">
                      <table className="w-full text-[11px]">
                        <thead>
                          <tr className="text-slate-500 dark:text-slate-400">
                            <th className="py-1 text-left font-medium">Gelände</th>
                            <th className="py-1 text-right font-medium">Zeit / Dist</th>
                            <th className="py-1 text-right font-medium">Ø Tempo</th>
                            {cyclingDeep.hasPower && (
                              <th className="py-1 text-right font-medium">Ø Watt (W/kg)</th>
                            )}
                            <th className="py-1 text-right font-medium">Kadenz</th>
                            <th className="py-1 text-right font-medium">Ø HF</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                          {cyclingDeep.terrainBands.map((band) => (
                            <tr key={band.id}>
                              <td className="py-1 font-sans text-slate-700 dark:text-slate-300">
                                {band.label}
                              </td>
                              <td className="py-1 text-right text-slate-500 dark:text-slate-400">
                                {band.timeSharePct}% ({band.distanceKm} km)
                              </td>
                              <td className="py-1 text-right text-slate-800 dark:text-slate-200">
                                {band.avgSpeedKmh} km/h
                              </td>
                              {cyclingDeep.hasPower && (
                                <td className="py-1 text-right font-semibold text-indigo-600 dark:text-indigo-400">
                                  {band.avgPowerW !== null
                                    ? `${band.avgPowerW} W${band.avgWkg ? ` (${band.avgWkg})` : ''}`
                                    : '–'}
                                </td>
                              )}
                              <td className="py-1 text-right text-slate-700 dark:text-slate-300">
                                {band.avgCadenceRpm !== null ? `${band.avgCadenceRpm}` : '–'}
                              </td>
                              <td className="py-1 text-right text-slate-700 dark:text-slate-300">
                                {band.avgHr !== null ? `${band.avgHr}` : '–'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
