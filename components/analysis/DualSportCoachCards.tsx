import React from 'react';
import {
  Activity,
  AlertTriangle,
  Bike,
  CheckCircle2,
  ClipboardCopy,
  Compass,
  Download,
  FileJson,
  FileText,
  Gauge,
  Heart,
  Info,
  ShieldAlert,
  TrendingUp
} from 'lucide-react';
import type {
  CoachingWarningFlag,
  DualSportTrainingAdviceResult,
  SportCoachAdvice
} from '../../utils/dualSportTrainingAdvice';
import type { PlannedWorkout } from '../../utils/trainingPlanEngine';

interface DualSportCoachCardsProps {
  advice: DualSportTrainingAdviceResult;
  activeSportChoice: 'auto' | 'running' | 'cycling';
  onSelectSportWorkout: (sport: 'running' | 'cycling', workout: PlannedWorkout) => void;
  onExportFit: (workout: PlannedWorkout, sport: 'running' | 'cycling') => void;
  onExportTcx: (workout: PlannedWorkout, sport: 'running' | 'cycling') => void;
  onExportZwo: (workout: PlannedWorkout, sport: 'running' | 'cycling') => void;
  onCopyGarminConnect?: (workout: PlannedWorkout, sport: 'running' | 'cycling') => void;
  onExportGarminJson?: (workout: PlannedWorkout, sport: 'running' | 'cycling') => void;
}

function getReadinessColorClass(status: SportCoachAdvice['readinessStatus']): string {
  switch (status) {
    case 'optimal':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'moderate':
      return 'text-indigo-700 dark:text-indigo-400';
    case 'fatigued':
      return 'text-amber-700 dark:text-amber-400';
    case 'rest':
      return 'text-rose-700 dark:text-rose-400';
  }
}

function getWarningBorderClass(severity: CoachingWarningFlag['severity']): string {
  if (severity === 'critical') {
    return 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900/60 text-rose-900 dark:text-rose-200';
  }
  if (severity === 'warning') {
    return 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60 text-amber-900 dark:text-amber-200';
  }
  return 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200';
}

function getWarningSeverityLabel(severity: CoachingWarningFlag['severity']): string {
  if (severity === 'critical') return 'Kritisch';
  if (severity === 'warning') return 'Achtung';
  return 'Hinweis';
}

export const DualSportCoachCards: React.FC<DualSportCoachCardsProps> = ({
  advice,
  activeSportChoice,
  onSelectSportWorkout,
  onExportFit,
  onExportTcx,
  onExportZwo,
  onCopyGarminConnect,
  onExportGarminJson
}) => {
  const sportCards: SportCoachAdvice[] = [advice.running, advice.cycling];

  return (
    <section
      id="dual-sport-coach-section"
      aria-label="Laufen & Radsport Coaching-Vergleich"
      className="space-y-4"
    >
      {/* Cross-Training Synergy & Active Warning Flags */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span className="font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                <Compass className="w-3.5 h-3.5" />
                Cross-Training &amp; Belastungs-Balance
              </span>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
              <span className="font-semibold text-slate-700 dark:text-slate-300">
                {advice.crossTrainingSynergy.badge}
              </span>
            </div>
            <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white tracking-tight">
              {advice.crossTrainingSynergy.title}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {advice.crossTrainingSynergy.rationale}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() =>
                onSelectSportWorkout(
                  advice.crossTrainingSynergy.recommendedSport,
                  advice.crossTrainingSynergy.recommendedSport === 'running'
                    ? advice.running.nextWorkout
                    : advice.cycling.nextWorkout
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-xl text-xs font-semibold bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-100 text-white dark:text-slate-900 transition-colors cursor-pointer"
            >
              {advice.crossTrainingSynergy.recommendedSport === 'running' ? (
                <Activity className="w-3.5 h-3.5" />
              ) : (
                <Bike className="w-3.5 h-3.5" />
              )}
              <span>
                {advice.crossTrainingSynergy.recommendedSport === 'running'
                  ? 'Lauf-Empfehlung aktivieren'
                  : 'Rad-Empfehlung aktivieren'}
              </span>
            </button>
          </div>
        </div>

        {advice.warnings.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            {advice.warnings.slice(0, 4).map((flag) => (
              <div
                key={flag.id}
                className={`p-3 rounded-xl border text-xs space-y-1 ${getWarningBorderClass(flag.severity)}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="font-bold flex items-center gap-1.5 min-w-0">
                    {flag.severity === 'critical' ? (
                      <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    ) : flag.severity === 'warning' ? (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <Info className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="truncate">
                      {getWarningSeverityLabel(flag.severity)}: {flag.title}
                    </span>
                  </span>
                  <span className="font-mono tabular-nums text-[11px] font-semibold shrink-0 opacity-90">
                    {flag.metricBadge}
                  </span>
                </div>
                <p className="text-[11px] opacity-90 leading-relaxed">{flag.detail}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Side-by-Side Running & Cycling Coach Cards */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-stretch">
        {sportCards.map((card) => {
          const isRun = card.sport === 'running';
          const isActiveSelected = activeSportChoice === card.sport;
          const isRecommendedToday = advice.crossTrainingSynergy.recommendedSport === card.sport;

          return (
            <article
              key={card.sport}
              id={`sport-coach-card-${card.sport}`}
              className={`flex flex-col justify-between bg-white dark:bg-slate-900 rounded-2xl border p-4 sm:p-5 gap-4 transition-colors ${
                isActiveSelected
                  ? 'border-indigo-500 dark:border-indigo-400'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="space-y-4">
                {/* Card Header */}
                <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`p-2 rounded-xl border shrink-0 ${
                        isRun
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-400'
                          : 'bg-indigo-50 dark:bg-indigo-950/50 border-indigo-200 dark:border-indigo-800/70 text-indigo-700 dark:text-indigo-400'
                      }`}
                    >
                      {isRun ? <Activity className="w-4 h-4" /> : <Bike className="w-4 h-4" />}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white tracking-tight">
                          {isRun ? 'Lauf-Coach' : 'Radsport-Coach'}
                        </h3>
                        {isRecommendedToday && (
                          <>
                            <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              Heute favorisiert
                            </span>
                          </>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {card.sevenDayFocusTitle}
                      </p>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className={`text-lg font-bold font-mono tabular-nums leading-none ${getReadinessColorClass(card.readinessStatus)}`}>
                      {card.readinessScore}/100
                    </div>
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1">
                      {card.readinessLabel}
                    </div>
                  </div>
                </div>

                {/* 7-Day Volume & Impact / Efficiency Metrics */}
                <div className="grid grid-cols-3 gap-2.5 text-left">
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60">
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      7 Tage Ist
                    </span>
                    <span className="block text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                      {card.last7dDistanceKm.toFixed(1)} km
                    </span>
                    <span className="block text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {card.last7dDurationHrs.toFixed(1)} h · {card.last7dTss} TSS
                    </span>
                  </div>

                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60">
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      7-Tage Zielkorridor
                    </span>
                    <span className="block text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                      {card.recommendedWeeklyKmRange[0]}–{card.recommendedWeeklyKmRange[1]} km
                    </span>
                    <span className="block text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {card.recommendedWeeklyHoursRange[0]}–{card.recommendedWeeklyHoursRange[1]} h · +{card.last7dAscentM} Hm
                    </span>
                  </div>

                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60">
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      {isRun ? 'Stoßbelastung (72h)' : 'Cross-Training'}
                    </span>
                    {isRun ? (
                      <>
                        <span
                          className={`block text-sm font-bold font-mono tabular-nums mt-0.5 ${
                            (card.impactLoadScore ?? 0) >= 65
                              ? 'text-rose-700 dark:text-rose-400'
                              : (card.impactLoadScore ?? 0) >= 40
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {card.impactLoadScore ?? 0}/100
                        </span>
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          {(card.impactLoadScore ?? 0) >= 65
                            ? 'Hoch · entlasten'
                            : (card.impactLoadScore ?? 0) >= 40
                            ? 'Moderat'
                            : 'Frisch'}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="block text-sm font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                          Gelenkschonend
                        </span>
                        <span className="block text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {card.last7dSessions} {card.last7dSessions === 1 ? 'Fahrt' : 'Fahrten'} / 7d
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {/* Named Latest Activity Citation & Aerobic Efficiency */}
                <div className="space-y-2 text-xs">
                  <div className="flex items-start gap-2 text-slate-700 dark:text-slate-300">
                    <CheckCircle2 className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">
                      <strong className="text-slate-900 dark:text-white">Letzte Aktivität:</strong>{' '}
                      {card.latestNamedActivity
                        ? card.latestNamedActivity.summaryText
                        : `Keine ${isRun ? 'Lauf' : 'Rad'}-Aktivität in den letzten 28 Tagen erfasst.`}
                    </span>
                  </div>

                  <div className="flex items-start gap-2 text-slate-700 dark:text-slate-300">
                    <TrendingUp className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">
                      <strong className="text-slate-900 dark:text-white">Aerobe Effizienz &amp; Drift:</strong>{' '}
                      {card.efficiencyTrend.summary}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed pl-5.5">
                    {card.sevenDayFocusDetail}
                  </p>
                </div>

                {/* Missing 14-Day Stimuli */}
                {card.missingStimuli.length > 0 && (
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-700/60 space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Fehlende Reize (letzte 14 Tage)
                    </div>
                    <ul className="space-y-1">
                      {card.missingStimuli.slice(0, 3).map((ms) => (
                        <li key={ms.id} className="text-xs text-slate-700 dark:text-slate-300 flex items-start gap-1.5">
                          <span className="text-amber-600 dark:text-amber-400 font-bold" aria-hidden="true">·</span>
                          <span>
                            <strong className="text-slate-900 dark:text-white">{ms.label}:</strong> {ms.actionHint}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Exact Physiological Targets Strip */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-xs font-mono tabular-nums">
                  <div className="px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60">
                    <span className="font-sans text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                      Locker (Z2)
                    </span>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {card.primaryTargetsSummary.easyTarget}
                    </span>
                  </div>
                  <div className="px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60">
                    <span className="font-sans text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                      Schwelle (Z4)
                    </span>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {card.primaryTargetsSummary.thresholdTarget}
                    </span>
                  </div>
                  <div className="px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60">
                    <span className="font-sans text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Heart className="w-3 h-3 text-rose-500" /> Puls-Ziele
                    </span>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {card.primaryTargetsSummary.hrTarget}
                    </span>
                  </div>
                </div>
              </div>

              {/* Next Recommended Sport-Specific Workout & Actions */}
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/80 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                      <Gauge className="w-3 h-3" />
                      Nächste {isRun ? 'Lauf' : 'Rad'}-Einheit
                    </span>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white mt-0.5 truncate">
                      {card.nextWorkout.title}
                    </h4>
                  </div>
                  <span className="text-xs font-mono tabular-nums font-semibold text-slate-600 dark:text-slate-300 shrink-0">
                    {card.nextWorkout.estimatedDurationMin} min · {card.nextWorkout.tss} TSS
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {card.nextWorkout.description}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/60">
                  <button
                    type="button"
                    onClick={() => onSelectSportWorkout(card.sport, card.nextWorkout)}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      isActiveSelected
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-100 text-white dark:text-slate-900'
                    }`}
                  >
                    <span>{isActiveSelected ? 'Als Tages-Training aktiv' : 'Als Tages-Training wählen'}</span>
                  </button>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {onCopyGarminConnect && (
                      <button
                        type="button"
                        onClick={() => onCopyGarminConnect(card.nextWorkout, card.sport)}
                        className="inline-flex items-center gap-1 px-2.5 py-2 min-h-[38px] rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white transition-colors cursor-pointer"
                        title="Für Garmin Connect Paste-Kit kopieren"
                      >
                        <ClipboardCopy className="w-3.5 h-3.5" />
                        <span>Garmin</span>
                      </button>
                    )}
                    {onExportGarminJson && (
                      <button
                        type="button"
                        onClick={() => onExportGarminJson(card.nextWorkout, card.sport)}
                        className="inline-flex items-center gap-1 px-2.5 py-2 min-h-[38px] rounded-lg text-xs font-semibold bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
                        title="Als natives Garmin Connect .JSON Workout herunterladen"
                      >
                        <FileJson className="w-3.5 h-3.5 text-indigo-500" />
                        <span>.JSON</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onExportFit(card.nextWorkout, card.sport)}
                      className="inline-flex items-center gap-1 px-2.5 py-2 min-h-[38px] rounded-lg text-xs font-semibold bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
                      title="Als Garmin .FIT Workout exportieren"
                    >
                      <Download className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      <span>.FIT</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onExportTcx(card.nextWorkout, card.sport)}
                      className="inline-flex items-center gap-1 px-2.5 py-2 min-h-[38px] rounded-lg text-xs font-semibold bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
                      title="Als .TCX Workout exportieren"
                    >
                      <FileText className="w-3.5 h-3.5 text-slate-500" />
                      <span>.TCX</span>
                    </button>
                    {!isRun && (
                      <button
                        type="button"
                        onClick={() => onExportZwo(card.nextWorkout, card.sport)}
                        className="inline-flex items-center gap-1 px-2.5 py-2 min-h-[38px] rounded-lg text-xs font-semibold bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
                        title="Als Zwift .ZWO Workout exportieren"
                      >
                        <span>.ZWO</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
};
