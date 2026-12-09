import React from 'react';
import { Check, Crosshair, Download, Loader2, Map as MapIcon, Save } from 'lucide-react';
import { formatStageDuration, type CutterStageSegment } from '../../utils/routeCutter';

export interface StagesOverviewSummary {
  longest: CutterStageSegment;
  hardestAscent: CutterStageSegment;
}

export interface CutterStagesPanelProps {
  language: 'de' | 'en';
  stageSegments: readonly CutterStageSegment[];
  stagesOverview: StagesOverviewSummary | null;
  hasSplitCuts: boolean;
  isBatchSaving: boolean;
  focusedStageIdx: number | null;
  stageSaveStatus: Record<string, 'saving' | 'saved'>;
  onClearCuts: () => void;
  onSaveAllStages: () => void;
  onDownloadAllStages: () => void;
  onStageTitleChange: (stageIndex: number, stageId: string, nextTitle: string) => void;
  onToggleFocusStage: (stage: CutterStageSegment, isCurrentlyFocused: boolean) => void;
  onSaveSingleStage: (stage: CutterStageSegment) => void;
  onLoadSingleStageToMap: (stage: CutterStageSegment) => void;
  onDownloadSingleStageGpx: (stage: CutterStageSegment) => void;
}

export const CutterStagesPanel: React.FC<CutterStagesPanelProps> = React.memo(
  ({
    language,
    stageSegments,
    stagesOverview,
    hasSplitCuts,
    isBatchSaving,
    focusedStageIdx,
    stageSaveStatus,
    onClearCuts,
    onSaveAllStages,
    onDownloadAllStages,
    onStageTitleChange,
    onToggleFocusStage,
    onSaveSingleStage,
    onLoadSingleStageToMap,
    onDownloadSingleStageGpx
  }) => {
    const t = (de: string, en: string) => (language === 'en' ? en : de);

    return (
      <section className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
              {t('Teilstücke & Statistiken', 'Stages & Statistics')} ({stageSegments.length})
            </h3>
            {stagesOverview && stageSegments.length > 1 && (
              <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                {t('Längstes', 'Longest')}: {stagesOverview.longest.distanceKm.toFixed(1)} km ·{' '}
                {t('Max. Hm', 'Most climb')}: +{Math.round(stagesOverview.hardestAscent.ascentM)} m
              </p>
            )}
          </div>

          {hasSplitCuts && (
            <button
              type="button"
              onClick={onClearCuts}
              className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
            >
              {t('Schnitte löschen', 'Clear Cuts')}
            </button>
          )}
        </div>

        {/* Batch Save / Export Row when >= 2 stages */}
        {stageSegments.length > 1 && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              id="btn-cutter-save-all-stages"
              disabled={isBatchSaving}
              onClick={onSaveAllStages}
              className="min-h-[38px] px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isBatchSaving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span className="truncate">{t('Alle als Touren', 'Save All Tours')}</span>
            </button>
            <button
              type="button"
              id="btn-cutter-download-all-stages"
              onClick={onDownloadAllStages}
              className="min-h-[38px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-indigo-500" />
              <span className="truncate">{t('Alle GPX laden', 'Download All GPX')}</span>
            </button>
          </div>
        )}

        {/* Per-Stage Detailed Cards */}
        <div className="space-y-3">
          {stageSegments.map((stage) => {
            const saveState = stageSaveStatus[stage.stageId];
            const isFocused = focusedStageIdx === stage.stageIndex;
            return (
              <div
                key={stage.stageId}
                data-stage-index={stage.stageIndex}
                className={`rounded-2xl border p-3 space-y-2.5 transition-colors ${
                  isFocused
                    ? 'border-indigo-500 bg-indigo-50/40 dark:bg-indigo-950/25'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60'
                }`}
              >
                {/* Editable Stage Title & km Span */}
                <div className="flex items-start gap-2">
                  <span
                    aria-hidden="true"
                    className="w-2.5 h-2.5 rounded-full mt-2 shrink-0"
                    style={{ backgroundColor: stage.color }}
                  />
                  <div className="min-w-0 flex-1">
                    <input
                      type="text"
                      aria-label={t(
                        `Name für Teilstück ${stage.stageIndex + 1}`,
                        `Title for stage ${stage.stageIndex + 1}`
                      )}
                      value={stage.title}
                      onChange={(e) =>
                        onStageTitleChange(stage.stageIndex, stage.stageId, e.target.value)
                      }
                      className="w-full bg-transparent border-b border-transparent hover:border-slate-300 dark:hover:border-slate-700 focus:border-indigo-500 focus:outline-none text-xs font-bold text-slate-900 dark:text-slate-100 py-0.5"
                    />
                    <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      km {stage.startKm.toFixed(1)} – {stage.endKm.toFixed(1)} ·{' '}
                      {stage.startLabel} → {stage.endLabel}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onToggleFocusStage(stage, isFocused)}
                    title={t('Teilstück auf Karte fokussieren', 'Focus stage on map')}
                    aria-label={t('Auf Karte fokussieren', 'Focus on map')}
                    className={`min-h-[32px] min-w-[32px] rounded-lg border flex items-center justify-center cursor-pointer shrink-0 ${
                      isFocused
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Complete Per-Stage Tabular Statistics Grid */}
                <div className="grid grid-cols-3 gap-x-2 gap-y-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-800 text-[11px]">
                  <div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      {t('Distanz', 'Distance')}
                    </div>
                    <div className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                      {stage.distanceKm.toFixed(1)} km
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      {t('Auf / Ab', 'Asc / Desc')}
                    </div>
                    <div className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                      <span className="text-emerald-600 dark:text-emerald-400">
                        +{Math.round(stage.ascentM)}
                      </span>{' '}
                      / −{Math.round(stage.descentM)} m
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      {t('Dauer (ca.)', 'Est. Time')}
                    </div>
                    <div className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                      {formatStageDuration(stage.estimatedDurationSec)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      {t('Höhe Min–Max', 'Elev. Range')}
                    </div>
                    <div className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-200">
                      {stage.minEleM !== null && stage.maxEleM !== null
                        ? `${stage.minEleM}–${stage.maxEleM} m`
                        : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      {t('Max % · Anstiege', 'Max % · Climbs')}
                    </div>
                    <div className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-200">
                      {stage.maxSlopePct.toFixed(1)}% · {stage.climbCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      {t('Wegpunkte', 'Waypoints')}
                    </div>
                    <div className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-200">
                      {stage.waypoints.length}
                    </div>
                  </div>
                </div>

                {/* Individual Separate Save / Load / Export Buttons for THIS Stage */}
                <div className="grid grid-cols-3 gap-1.5 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                  <button
                    type="button"
                    id={`btn-cutter-save-stage-${stage.stageIndex}`}
                    disabled={saveState === 'saving'}
                    onClick={() => onSaveSingleStage(stage)}
                    className={`min-h-[34px] px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors whitespace-nowrap ${
                      saveState === 'saved'
                        ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700'
                        : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                    }`}
                  >
                    {saveState === 'saving' ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : saveState === 'saved' ? (
                      <Check className="w-3 h-3" />
                    ) : (
                      <Save className="w-3 h-3" />
                    )}
                    <span>
                      {saveState === 'saved'
                        ? t('Gespeichert', 'Saved')
                        : t('Als Tour', 'Save Tour')}
                    </span>
                  </button>

                  <button
                    type="button"
                    id={`btn-cutter-map-stage-${stage.stageIndex}`}
                    onClick={() => onLoadSingleStageToMap(stage)}
                    className="min-h-[34px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <MapIcon className="w-3 h-3 text-indigo-500" />
                    <span>{t('Auf Karte', 'To Map')}</span>
                  </button>

                  <button
                    type="button"
                    id={`btn-cutter-gpx-stage-${stage.stageIndex}`}
                    onClick={() => onDownloadSingleStageGpx(stage)}
                    className="min-h-[34px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                    <span>GPX</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  }
);

CutterStagesPanel.displayName = 'CutterStagesPanel';
