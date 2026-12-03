import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookmarkCheck,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Code2,
  Copy,
  Download,
  FileJson,
  Flame,
  Plus,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  WorkoutBuilderDraft,
  WorkoutBuilderPhase,
  WorkoutBuilderStep,
  WorkoutBuilderZone,
  ZONE_PRESETS,
  SCIENTIFIC_WORKOUT_TEMPLATES,
  compileDraftToPlannedWorkout,
  formatStepDurationLabel,
  loadSavedWorkoutTemplates,
  saveWorkoutTemplate,
  deleteWorkoutTemplate,
  formatPaceMinPerKm,
} from '../../utils/workoutBuilderEngine';
import {
  GarminExportTargetMode,
  downloadWorkoutAsFit,
  downloadWorkoutAsTcx,
  downloadWorkoutAsZwo,
} from '../../utils/garminWorkoutExporter';
import type { PlannedWorkout, WorkoutCategory } from '../../utils/trainingPlanEngine';
import {
  buildGarminConnectWorkoutPayload,
  downloadGarminConnectWorkoutJson,
  getTodayIsoDate,
} from '../../utils/garminConnectPasteKit';
import { NumericProfileInput } from '../NumericProfileInput';

export interface WorkoutBuilderPanelProps {
  draft: WorkoutBuilderDraft;
  onChangeDraft: (next: WorkoutBuilderDraft) => void;
  exportTargetMode: GarminExportTargetMode;
  athlete: {
    ftp: number;
    maxHr: number;
    rhrBaseline: number;
    estimatedVdot?: number | null;
    recentAvgRunningPaceSecKm?: number | null;
  };
  defaultScheduleDate?: string;
  onCopyGarminConnect?: (
    workout: PlannedWorkout,
    sport: 'cycling' | 'running',
    dateIso: string
  ) => void;
}

const PHASE_LABELS: Record<WorkoutBuilderPhase, string> = {
  warmup: 'Warm-up',
  work: 'Belastung',
  recovery: 'Pause',
  cooldown: 'Cool-down',
};

const CATEGORY_OPTIONS: Array<{ value: WorkoutCategory; label: string }> = [
  { value: 'endurance', label: 'Grundlage (GA1)' },
  { value: 'threshold', label: 'Schwelle (LT2)' },
  { value: 'intensity', label: 'VO2max / HIIT' },
  { value: 'climbing', label: 'Kraftausdauer / Berg' },
  { value: 'recovery', label: 'Regeneration (Z1)' },
];

const QUICK_DURATION_PRESETS = [
  { label: '20s', value: 0.33 },
  { label: '30s', value: 0.5 },
  { label: '4m', value: 4 },
  { label: '8m', value: 8 },
  { label: '20m', value: 20 },
];

const QUICK_REST_PRESETS = [
  { label: '15s', value: 0.25 },
  { label: '45s', value: 0.75 },
  { label: '90s', value: 1.5 },
  { label: '3m', value: 3 },
];

function cloneTemplate(tpl: WorkoutBuilderDraft): WorkoutBuilderDraft {
  return {
    ...tpl,
    id: `draft-${Date.now()}`,
    steps: tpl.steps.map((s, idx) => ({
      ...s,
      id: `step-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
    })),
  };
}

export const WorkoutBuilderPanel: React.FC<WorkoutBuilderPanelProps> = ({
  draft,
  onChangeDraft,
  exportTargetMode,
  athlete,
  defaultScheduleDate,
  onCopyGarminConnect,
}) => {
  const [savedTemplates, setSavedTemplates] = useState<WorkoutBuilderDraft[]>(() =>
    loadSavedWorkoutTemplates()
  );
  const [savedFeedback, setSavedFeedback] = useState(false);
  const [builderScheduleDate, setBuilderScheduleDate] = useState<string>(
    () => defaultScheduleDate || getTodayIsoDate()
  );
  const [showGarminJsonPreview, setShowGarminJsonPreview] = useState(false);

  const compiled = useMemo(
    () => compileDraftToPlannedWorkout(draft, athlete),
    [draft, athlete]
  );

  const garminJsonPreview = useMemo(() => {
    if (!showGarminJsonPreview) return '';
    return JSON.stringify(
      buildGarminConnectWorkoutPayload(compiled.workout, {
        sport: draft.sport,
        targetMode: exportTargetMode,
        ftp: athlete.ftp,
        maxHr: athlete.maxHr,
        rhr: athlete.rhrBaseline,
      }),
      null,
      2
    );
  }, [showGarminJsonPreview, compiled.workout, draft.sport, exportTargetMode, athlete.ftp, athlete.maxHr, athlete.rhrBaseline]);

  const totalVisualMinutes = useMemo(
    () => Math.max(1, compiled.visualSegments.reduce((s, seg) => s + seg.minutes, 0)),
    [compiled.visualSegments]
  );

  const updateStep = (stepId: string, patch: Partial<WorkoutBuilderStep>) => {
    onChangeDraft({
      ...draft,
      steps: draft.steps.map((st) => {
        if (st.id !== stepId) return st;
        const next = { ...st, ...patch };
        if (patch.zone !== undefined && draft.sport === 'cycling' && patch.customFtpPercent === undefined) {
          next.customFtpPercent = ZONE_PRESETS[patch.zone].ftpPct;
        }
        if (patch.reps !== undefined && patch.reps > 1 && next.restDurationMinutes <= 0) {
          next.restDurationMinutes = next.durationMinutes <= 1 ? 0.25 : 1.5;
        }
        return next;
      }),
    });
  };

  const addStep = () => {
    const newStep: WorkoutBuilderStep = {
      id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: 'Neuer Belastungsblock',
      phase: 'work',
      durationMinutes: 8,
      reps: 1,
      restDurationMinutes: 0,
      zone: 4,
      customFtpPercent: draft.sport === 'cycling' ? ZONE_PRESETS[4].ftpPct : undefined,
    };
    const nextSteps = [...draft.steps];
    const lastIdx = nextSteps.length - 1;
    if (lastIdx >= 0 && nextSteps[lastIdx].phase === 'cooldown') {
      nextSteps.splice(lastIdx, 0, newStep);
    } else {
      nextSteps.push(newStep);
    }
    onChangeDraft({ ...draft, steps: nextSteps });
  };

  const duplicateStep = (step: WorkoutBuilderStep) => {
    const idx = draft.steps.findIndex((s) => s.id === step.id);
    const copy: WorkoutBuilderStep = {
      ...step,
      id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    };
    const nextSteps = [...draft.steps];
    nextSteps.splice(idx + 1, 0, copy);
    onChangeDraft({ ...draft, steps: nextSteps });
  };

  const removeStep = (stepId: string) => {
    if (draft.steps.length <= 1) return;
    onChangeDraft({
      ...draft,
      steps: draft.steps.filter((s) => s.id !== stepId),
    });
  };

  const moveStep = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= draft.steps.length) return;
    const next = [...draft.steps];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    onChangeDraft({ ...draft, steps: next });
  };

  const handleSaveTemplate = () => {
    const targetDraft = draft.id.startsWith('custom-')
      ? draft
      : { ...draft, id: `custom-${Date.now()}` };
    const updated = saveWorkoutTemplate(targetDraft);
    if (targetDraft.id !== draft.id) {
      onChangeDraft(targetDraft);
    }
    setSavedTemplates(updated);
    setSavedFeedback(true);
    window.setTimeout(() => setSavedFeedback(false), 2200);
  };

  const handleDeleteSavedTemplate = (id: string) => {
    setSavedTemplates(deleteWorkoutTemplate(id));
  };

  const exportOpts = {
    sport: draft.sport,
    targetMode: exportTargetMode,
    ftp: athlete.ftp,
    maxHr: athlete.maxHr,
    rhr: athlete.rhrBaseline,
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
      {/* Left Column: Metadata, Live Profile, Metrics & Export */}
      <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Workout-Profil & Export
            </h2>
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800/70">
              {(['cycling', 'running'] as const).map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => onChangeDraft({ ...draft, sport: sp })}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    draft.sport === sp
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {sp === 'cycling' ? 'Radfahren' : 'Laufen'}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2.5">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Titel
              </label>
              <input
                type="text"
                value={draft.title}
                onChange={(e) => onChangeDraft({ ...draft, title: e.target.value })}
                placeholder="z. B. Rønnestad 30/15s VO2max"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Kategorie
                </label>
                <select
                  value={draft.category}
                  onChange={(e) =>
                    onChangeDraft({ ...draft, category: e.target.value as WorkoutCategory })
                  }
                  className="w-full px-2.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Referenz-Zonen
                </label>
                <div className="px-2.5 py-2 text-xs font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-700 dark:text-slate-300 truncate">
                  {draft.sport === 'cycling'
                    ? `FTP ${athlete.ftp} W · MaxHF ${athlete.maxHr}`
                    : `RHR ${athlete.rhrBaseline} · MaxHF ${athlete.maxHr}`}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Beschreibung / Hinweis
              </label>
              <textarea
                rows={2}
                value={draft.description}
                onChange={(e) => onChangeDraft({ ...draft, description: e.target.value })}
                className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
              />
            </div>
          </div>
        </div>

        {/* Live Proportional Intensity Profile */}
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
            <span className="font-medium text-slate-800 dark:text-slate-200">Intensitätsprofil</span>
            <span className="font-mono tabular-nums">
              {compiled.totalMinutes} Min · {draft.steps.length} Blöcke
            </span>
          </div>
          <div className="h-24 w-full flex items-end gap-px rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 p-2 overflow-hidden">
            {compiled.visualSegments.map((seg, idx) => (
              <div
                key={`${seg.label}-${idx}`}
                title={`${seg.label} (${formatStepDurationLabel(seg.minutes)})`}
                style={{ flexGrow: Math.max(0.1, seg.minutes), flexBasis: 0, height: `${seg.heightPct}%` }}
                className={`${seg.colorClass} rounded-t-xs transition-all duration-150`}
              />
            ))}
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            <span>Z1–Z2: {compiled.zone8020.lowPct}%</span>
            <span>Z3: {compiled.zone8020.moderatePct}%</span>
            <span>Z4–Z5: {compiled.zone8020.highPct}%</span>
          </div>
        </div>

        {/* Computed Metrics & Jeukendrup Fueling */}
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="grid grid-cols-3 gap-3 text-left">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Dauer</div>
              <div className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {compiled.totalMinutes} Min
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Gesch. TSS</div>
              <div className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {compiled.estimatedTss}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Ziel-IF</div>
              <div className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {compiled.estimatedIf.toFixed(2)}
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-2">
            <Flame className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
            <div>
              <span className="font-medium text-slate-900 dark:text-slate-100">Verpflegung: </span>
              <span className="font-mono tabular-nums">{compiled.fueling.summary}</span>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {compiled.fueling.protocolNote}
              </p>
            </div>
          </div>

          {draft.scientificBasis && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-start gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-indigo-500 shrink-0 mt-0.5" />
              <span>{draft.scientificBasis}</span>
            </p>
          )}
        </div>

        {/* Garmin Connect Paste & Direct Export Actions */}
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
          {onCopyGarminConnect && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={builderScheduleDate}
                onChange={(e) => setBuilderScheduleDate(e.target.value)}
                aria-label="Zieldatum für Garmin Connect Kalender"
                className="px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200"
              />
              <button
                type="button"
                onClick={() => onCopyGarminConnect(compiled.workout, draft.sport, builderScheduleDate)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors"
              >
                <ClipboardCopy className="w-3.5 h-3.5" />
                Für Garmin Connect kopieren
              </button>
              <button
                type="button"
                onClick={() => downloadGarminConnectWorkoutJson(compiled.workout, exportOpts)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                title="Natives Garmin Connect Workout .json herunterladen"
              >
                <FileJson className="w-3.5 h-3.5 text-indigo-500" />
                Garmin JSON
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => downloadWorkoutAsFit(compiled.workout, exportOpts)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs rounded-lg transition-colors ${
                onCopyGarminConnect
                  ? 'font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                  : 'font-semibold bg-indigo-600 hover:bg-indigo-700 text-white'
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              Garmin FIT
            </button>
            <button
              type="button"
              onClick={() => downloadWorkoutAsTcx(compiled.workout, exportOpts)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              TCX
            </button>
            {draft.sport === 'cycling' && (
              <button
                type="button"
                onClick={() => downloadWorkoutAsZwo(compiled.workout, exportOpts)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                Zwift ZWO
              </button>
            )}
            <button
              type="button"
              onClick={handleSaveTemplate}
              className="ml-auto inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              {savedFeedback ? (
                <>
                  <BookmarkCheck className="w-3.5 h-3.5 text-emerald-500" />
                  Gespeichert
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" />
                  Als Vorlage
                </>
              )}
            </button>
          </div>

          <div className="pt-1">
            <button
              type="button"
              onClick={() => setShowGarminJsonPreview((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
            >
              <Code2 className="w-3.5 h-3.5" />
              Garmin JSON Vorschau
              {showGarminJsonPreview ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
            {showGarminJsonPreview && (
              <pre className="mt-2 max-h-56 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2.5 text-[11px] font-mono text-slate-700 dark:text-slate-300 leading-relaxed">
                {garminJsonPreview}
              </pre>
            )}
          </div>
        </div>
      </div>

      {/* Right Column: Template Picker + Flat Editable Step List */}
      <div className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        {/* Top Bar: Template Selector + Add Block */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Vorlage laden:
            </label>
            <select
              defaultValue=""
              onChange={(e) => {
                const id = e.target.value;
                if (!id) return;
                const all = [...SCIENTIFIC_WORKOUT_TEMPLATES, ...savedTemplates];
                const found = all.find((t) => t.id === id);
                if (found) onChangeDraft(cloneTemplate(found));
                e.target.value = '';
              }}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 max-w-[260px]"
            >
              <option value="">Evidenzbasierte Vorlage wählen…</option>
              <optgroup label="Wissenschaftliche Vorlagen · Radfahren">
                {SCIENTIFIC_WORKOUT_TEMPLATES.filter((t) => t.sport === 'cycling').map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Wissenschaftliche Vorlagen · Laufen">
                {SCIENTIFIC_WORKOUT_TEMPLATES.filter((t) => t.sport === 'running').map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </optgroup>
              {savedTemplates.length > 0 && (
                <optgroup label="Eigene gespeicherte Vorlagen">
                  {savedTemplates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title} ({t.sport === 'cycling' ? 'Rad' : 'Lauf'})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>

          <button
            type="button"
            onClick={addStep}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-white transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Block hinzufügen
          </button>
        </div>

        {/* Optional compact list of saved custom templates for deletion/quick load */}
        {savedTemplates.length > 0 && (
          <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex items-center gap-2 flex-wrap text-xs">
            <span className="text-slate-500 dark:text-slate-400">Eigene Vorlagen:</span>
            {savedTemplates.map((tpl) => (
              <span
                key={tpl.id}
                className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300"
              >
                <button
                  type="button"
                  onClick={() => onChangeDraft(cloneTemplate(tpl))}
                  className="hover:text-indigo-600 dark:hover:text-indigo-400 underline underline-offset-2"
                >
                  {tpl.title}
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteSavedTemplate(tpl.id)}
                  title="Vorlage löschen"
                  className="text-slate-400 hover:text-rose-500"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
                <span className="text-slate-300 dark:text-slate-700 last:hidden">·</span>
              </span>
            ))}
          </div>
        )}

        {/* Flat Hairline Step Rows */}
        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {draft.steps.map((step, idx) => {
            const compiledStep = compiled.workout.steps[idx];
            const zoneMeta = ZONE_PRESETS[step.zone] || ZONE_PRESETS[2];
            const targetSummary = (() => {
              if (!compiledStep) return '';
              const parts: string[] = [];
              if (draft.sport === 'cycling' && compiledStep.targetWattsRange) {
                parts.push(`${compiledStep.targetWattsRange[0]}–${compiledStep.targetWattsRange[1]} W`);
              } else if (draft.sport === 'running' && compiledStep.targetPaceRangeSecKm) {
                parts.push(
                  `${formatPaceMinPerKm(compiledStep.targetPaceRangeSecKm[0])}–${formatPaceMinPerKm(
                    compiledStep.targetPaceRangeSecKm[1]
                  )}`
                );
              }
              if (compiledStep.targetHrBpmRange) {
                parts.push(`${compiledStep.targetHrBpmRange[0]}–${compiledStep.targetHrBpmRange[1]} bpm`);
              }
              return parts.join(' · ');
            })();

            return (
              <div key={step.id} className="px-4 py-3 space-y-2.5 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors">
                {/* Row 1: Step Index, Phase, Name, Reorder/Duplicate/Delete */}
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${zoneMeta.colorClass}`}
                    title={zoneMeta.label}
                  />
                  <span className="text-xs font-mono tabular-nums text-slate-400 w-5">
                    {idx + 1}.
                  </span>

                  <select
                    value={step.phase}
                    onChange={(e) =>
                      updateStep(step.id, { phase: e.target.value as WorkoutBuilderPhase })
                    }
                    className="px-2 py-1 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200"
                  >
                    {(Object.keys(PHASE_LABELS) as WorkoutBuilderPhase[]).map((ph) => (
                      <option key={ph} value={ph}>
                        {PHASE_LABELS[ph]}
                      </option>
                    ))}
                  </select>

                  <input
                    type="text"
                    value={step.name}
                    onChange={(e) => updateStep(step.id, { name: e.target.value })}
                    className="flex-1 min-w-[150px] px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />

                  <div className="flex items-center gap-0.5 ml-auto">
                    <button
                      type="button"
                      onClick={() => moveStep(idx, -1)}
                      disabled={idx === 0}
                      title="Nach oben"
                      className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-30"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveStep(idx, 1)}
                      disabled={idx === draft.steps.length - 1}
                      title="Nach unten"
                      className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-30"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => duplicateStep(step)}
                      title="Duplizieren"
                      className="p-1 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeStep(step.id)}
                      disabled={draft.steps.length <= 1}
                      title="Entfernen"
                      className="p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Row 2: Duration, Reps, Rest, Zone, %FTP + Live Target Preview */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pl-7 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-500 dark:text-slate-400">Dauer</span>
                    <NumericProfileInput
                      min={0.25}
                      max={240}
                      step={0.25}
                      allowDecimal
                      decimalPlaces={2}
                      value={step.durationMinutes}
                      onChange={(val) =>
                        updateStep(step.id, {
                          durationMinutes: Math.max(0.25, val),
                        })
                      }
                      className="w-16 px-2 py-1 font-mono tabular-nums rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      ariaLabel="Block-Dauer in Minuten"
                    />
                    <span className="text-slate-400">Min</span>
                    <div className="hidden sm:flex items-center gap-1">
                      {QUICK_DURATION_PRESETS.map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => updateStep(step.id, { durationMinutes: p.value })}
                          className="px-1.5 py-0.5 text-[10px] font-mono rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-500 dark:text-slate-400">Wdh.</span>
                    <NumericProfileInput
                      min={1}
                      max={40}
                      step={1}
                      value={step.reps}
                      onChange={(val) =>
                        updateStep(step.id, { reps: Math.max(1, Math.round(val)) })
                      }
                      className="w-14 px-2 py-1 font-mono tabular-nums rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      ariaLabel="Wiederholungen"
                    />
                  </div>

                  {step.reps > 1 && (
                    <div className="flex items-center gap-1.5">
                      <span className="text-slate-500 dark:text-slate-400">Pause</span>
                      <NumericProfileInput
                        min={0.25}
                        max={30}
                        step={0.25}
                        allowDecimal
                        decimalPlaces={2}
                        value={step.restDurationMinutes}
                        onChange={(val) =>
                          updateStep(step.id, {
                            restDurationMinutes: Math.max(0.25, val),
                          })
                        }
                        className="w-16 px-2 py-1 font-mono tabular-nums rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                        ariaLabel="Pausen-Dauer in Minuten"
                      />
                      <span className="text-slate-400">Min</span>
                      <div className="hidden md:flex items-center gap-1">
                        {QUICK_REST_PRESETS.map((p) => (
                          <button
                            key={p.label}
                            type="button"
                            onClick={() => updateStep(step.id, { restDurationMinutes: p.value })}
                            className="px-1.5 py-0.5 text-[10px] font-mono rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-500 dark:text-slate-400">Zone</span>
                    <select
                      value={step.zone}
                      onChange={(e) =>
                        updateStep(step.id, { zone: Number(e.target.value) as WorkoutBuilderZone })
                      }
                      className="px-2 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                    >
                      {([1, 2, 3, 4, 5] as WorkoutBuilderZone[]).map((z) => (
                        <option key={z} value={z}>
                          {ZONE_PRESETS[z].label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {draft.sport === 'cycling' && (
                    <div className="flex items-center gap-1">
                      <NumericProfileInput
                        min={40}
                        max={160}
                        step={1}
                        value={step.customFtpPercent ?? zoneMeta.ftpPct}
                        onChange={(val) =>
                          updateStep(step.id, {
                            customFtpPercent: Math.max(40, Math.min(160, Math.round(val))),
                          })
                        }
                        className="w-14 px-1.5 py-1 font-mono tabular-nums rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                        ariaLabel="Prozent der FTP"
                      />
                      <span className="text-slate-400">% FTP</span>
                    </div>
                  )}

                  <span className="ml-auto font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-400">
                    {step.reps > 1
                      ? `${step.reps}×${formatStepDurationLabel(step.durationMinutes)} / ${formatStepDurationLabel(
                          step.restDurationMinutes
                        )} · `
                      : `${formatStepDurationLabel(step.durationMinutes)} · `}
                    {targetSummary}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
