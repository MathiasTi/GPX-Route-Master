import React from 'react';
import {
  BedDouble,
  Building2,
  Check,
  Loader2,
  Navigation,
  Route,
  Scissors,
  Trash2,
  TrendingUp,
  X
} from 'lucide-react';
import type { GPXPoint } from '../../types';
import type { RouteCorridorStop, StopRouteMode } from '../../utils/routeCutter';
import type { ValhallaRouteProfile } from '../../utils/valhallaRouting';
import {
  CutterProfileCompareStrip,
  type ProfileCompareMap
} from './CutterProfileCompareStrip';

export interface StopRoutePreviewData {
  stop: RouteCorridorStop;
  mode: StopRouteMode;
  profile: ValhallaRouteProfile;
  outboundPoints: GPXPoint[];
  returnPoints: GPXPoint[];
  previewPoints: GPXPoint[];
  distanceKm: number;
  ascentM: number;
  departIndex?: number;
  rejoinIndex?: number;
}

export interface CutterStopRoutePreviewCardProps {
  language: 'de' | 'en';
  targetStop: RouteCorridorStop;
  routeMode: StopRouteMode;
  profile: ValhallaRouteProfile;
  preview: StopRoutePreviewData | null;
  isCalculating: boolean;
  error: string | null;
  departKm?: number;
  rejoinKm?: number;
  smartRejoinSplit?: boolean;
  viaPointCount?: number;
  profileComparisons?: ProfileCompareMap;
  hoveredCompareProfile?: ValhallaRouteProfile | null;
  isComparingProfiles?: boolean;
  replacedCorridorKm?: number;
  onChangeMode: (nextMode: StopRouteMode) => void;
  onChangeProfile: (nextProfile: ValhallaRouteProfile) => void;
  onToggleSmartRejoinSplit?: (next: boolean) => void;
  onClearViaPoints?: () => void;
  onCompareAllProfiles?: () => void;
  onHoverCompareProfile?: (prof: ValhallaRouteProfile | null) => void;
  onApply: (useDirectFallback?: boolean) => void;
  onClose: () => void;
}

export const CutterStopRoutePreviewCard: React.FC<CutterStopRoutePreviewCardProps> = React.memo(
  ({
    language,
    targetStop,
    routeMode,
    profile,
    preview,
    isCalculating,
    error,
    departKm,
    rejoinKm,
    smartRejoinSplit = true,
    viaPointCount = 0,
    profileComparisons = {},
    hoveredCompareProfile = null,
    isComparingProfiles = false,
    replacedCorridorKm,
    onChangeMode,
    onChangeProfile,
    onToggleSmartRejoinSplit,
    onClearViaPoints,
    onCompareAllProfiles,
    onHoverCompareProfile,
    onApply,
    onClose
  }) => {
    const t = (de: string, en: string) => (language === 'en' ? en : de);

    const modeOptions: Array<{ id: StopRouteMode; label: string; hint: string }> = [
      {
        id: 'smart-rejoin',
        label: t('Smart-Umleitung', 'Smart Rejoin'),
        hint: t(
          'Zweigt vor dem Ort ab und fädelt weiter vorne sauber wieder ein. Ziehe Exit/Rejoin-Pins auf der Karte.',
          'Exits ahead of the stop and rejoins cleanly further down the track. Drag Exit/Rejoin pins on the map.'
        )
      },
      {
        id: 'detour-split',
        label: t('Hin/Zurück + Schnitt', 'Out & Back + Split'),
        hint: t(
          'Routet zum Ort/Hotel & zurück zum selben Punkt und teilt die Etappe direkt dort.',
          'Routes out-and-back to the same anchor and splits the stage right at the stop.'
        )
      },
      {
        id: 'detour-only',
        label: t('Nur Abstecher', 'Detour Only'),
        hint: t(
          'Bindet Hin- & Rückweg in die Strecke ein (ohne Schnittpunkt).',
          'Adds out-and-back road/trail detour without splitting stages.'
        )
      },
      {
        id: 'extend-end',
        label: t('Verlängern', 'Extend End'),
        hint: t(
          'Routet vom aktuellen Streckenende direkt bis zu diesem Ort/Hotel.',
          'Routes from the end of the current track directly to this stop.'
        )
      }
    ];

    const activeModeMeta = modeOptions.find((m) => m.id === routeMode) ?? modeOptions[0];

    const profileOptions: Array<{ id: ValhallaRouteProfile; label: string }> = [
      { id: 'road', label: t('Rennrad', 'Road') },
      { id: 'gravel', label: 'Gravel' },
      { id: 'mtb', label: 'MTB' },
      { id: 'running', label: t('Laufen', 'Run') }
    ];

    return (
      <div
        id="cutter-stop-route-card"
        className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/25 p-3 space-y-3"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-emerald-800 dark:text-emerald-300 text-[11px] font-semibold">
              <Navigation className="w-3.5 h-3.5 shrink-0" />
              <span>{t('Routing zum Ziel', 'Route to Destination')}</span>
            </div>
            <div className="flex items-center gap-1.5 mt-0.5">
              {targetStop.kind === 'hotel' ? (
                <BedDouble className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              ) : (
                <Building2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
              )}
              <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                {targetStop.name}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('Routing-Vorschau schließen', 'Close routing preview')}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-white/70 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 4-Mode Selector (2x2 clean segmented grid) */}
        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-emerald-200/80 dark:border-emerald-900">
          {modeOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              id={`btn-cutter-stop-route-mode-${opt.id}`}
              onClick={() => onChangeMode(opt.id)}
              className={`px-2 py-1.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer truncate whitespace-nowrap ${
                routeMode === opt.id
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">
          {activeModeMeta.hint}
        </p>

        {/* Smart Rejoin Anchor Summary & Split Toggle */}
        {routeMode === 'smart-rejoin' && (
          <div className="space-y-1.5 pt-2 border-t border-emerald-200/70 dark:border-emerald-900/70">
            {typeof departKm === 'number' && typeof rejoinKm === 'number' && (
              <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-700 dark:text-slate-300">
                <span>
                  {t('Abzweig', 'Exit')}: km {departKm.toFixed(1)}
                </span>
                <span aria-hidden="true">→</span>
                <span>
                  {t('Einfädeln', 'Rejoin')}: km {rejoinKm.toFixed(1)}
                </span>
              </div>
            )}
            {onToggleSmartRejoinSplit && (
              <label className="inline-flex items-center gap-2 text-[11px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  id="chk-cutter-smart-rejoin-split"
                  checked={smartRejoinSplit}
                  onChange={(e) => onToggleSmartRejoinSplit(e.target.checked)}
                  className="accent-emerald-600"
                />
                <span>
                  {t('Etappen-Schnittpunkt direkt am Ziel setzen', 'Split stage right at destination')}
                </span>
              </label>
            )}
          </div>
        )}

        {/* Active Detour Via-Points Info */}
        {viaPointCount > 0 && onClearViaPoints && (
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-700 dark:text-slate-300 pt-2 border-t border-emerald-200/70 dark:border-emerald-900/70">
            <span className="font-mono tabular-nums">
              {viaPointCount}{' '}
              {viaPointCount === 1
                ? t('Zwischenpunkt aktiv', 'via-point active')
                : t('Zwischenpunkte aktiv', 'via-points active')}
            </span>
            <button
              type="button"
              onClick={onClearViaPoints}
              className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 hover:underline font-semibold cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>{t('Entfernen', 'Clear')}</span>
            </button>
          </div>
        )}

        {/* Sport Profile Selector */}
        <div className="grid grid-cols-4 gap-1">
          {profileOptions.map((prof) => (
            <button
              key={prof.id}
              type="button"
              onClick={() => onChangeProfile(prof.id)}
              className={`py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                profile === prof.id
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {prof.label}
            </button>
          ))}
        </div>

        {/* Side-by-Side 4-Profile Comparison Strip */}
        {onCompareAllProfiles && onHoverCompareProfile && (
          <CutterProfileCompareStrip
            language={language}
            activeProfile={profile}
            comparisons={profileComparisons}
            hoveredProfile={hoveredCompareProfile}
            isComparing={isComparingProfiles}
            baselineKm={routeMode === 'smart-rejoin' ? replacedCorridorKm : 0}
            disabled={isCalculating}
            buttonId="btn-cutter-compare-stop-profiles"
            onTriggerCompare={onCompareAllProfiles}
            onSelectProfile={onChangeProfile}
            onHoverProfile={onHoverCompareProfile}
          />
        )}

        {/* Live Status / Metrics / Error */}
        {isCalculating ? (
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 py-1">
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            <span>
              {t(
                'Berechne Straßen- & Wege-Routing über OpenStreetMap…',
                'Calculating OpenStreetMap road & trail route…'
              )}
            </span>
          </div>
        ) : error ? (
          <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-2 space-y-2">
            <p className="text-[11px] text-amber-800 dark:text-amber-300">{error}</p>
            <button
              type="button"
              id="btn-cutter-apply-stop-route-direct"
              onClick={() => onApply(true)}
              className="w-full min-h-[36px] px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Route className="w-3.5 h-3.5" />
              <span>{t('Als Direktlinie übernehmen', 'Apply as Direct Line')}</span>
            </button>
          </div>
        ) : preview ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-emerald-900 dark:text-emerald-200 py-1.5 border-t border-emerald-200/80 dark:border-emerald-900">
              <div className="flex items-center gap-3">
                <span className="font-bold">{preview.distanceKm.toFixed(1)} km</span>
                <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400 font-semibold">
                  <TrendingUp className="w-3.5 h-3.5" />
                  +{Math.round(preview.ascentM)} m
                </span>
              </div>
              {(routeMode === 'detour-split' || (routeMode === 'smart-rejoin' && smartRejoinSplit)) && (
                <span className="inline-flex items-center gap-1 text-[11px] font-sans font-semibold text-indigo-700 dark:text-indigo-300">
                  <Scissors className="w-3 h-3" />
                  {t('inkl. Schnittpunkt', 'incl. split')}
                </span>
              )}
            </div>

            <button
              type="button"
              id="btn-cutter-apply-stop-route"
              onClick={() => onApply(false)}
              className="w-full min-h-[38px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Check className="w-4 h-4" />
              <span>{t('Routing in Route übernehmen', 'Apply Route to Track')}</span>
            </button>
          </div>
        ) : null}
      </div>
    );
  }
);

CutterStopRoutePreviewCard.displayName = 'CutterStopRoutePreviewCard';
