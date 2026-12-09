import React from 'react';
import { GitCompareArrows, Loader2 } from 'lucide-react';
import type { GPXPoint } from '../../types';
import type { ValhallaRouteProfile } from '../../utils/valhallaRouting';

export interface ProfileCompareEntry {
  status: 'idle' | 'loading' | 'ready' | 'error';
  points?: GPXPoint[];
  outboundPoints?: GPXPoint[];
  returnPoints?: GPXPoint[];
  distanceKm?: number;
  ascentM?: number;
  error?: string;
}

export type ProfileCompareMap = Partial<Record<ValhallaRouteProfile, ProfileCompareEntry>>;

export const PROFILE_META: Record<
  ValhallaRouteProfile,
  { labelDe: string; labelEn: string; color: string }
> = {
  road: { labelDe: 'Rennrad', labelEn: 'Road', color: '#2563eb' },
  gravel: { labelDe: 'Gravel', labelEn: 'Gravel', color: '#d97706' },
  mtb: { labelDe: 'MTB', labelEn: 'MTB', color: '#16a34a' },
  running: { labelDe: 'Laufen', labelEn: 'Run', color: '#9333ea' }
};

export const ALL_VALHALLA_PROFILES: readonly ValhallaRouteProfile[] = [
  'road',
  'gravel',
  'mtb',
  'running'
];

export interface CutterProfileCompareStripProps {
  language: 'de' | 'en';
  activeProfile: ValhallaRouteProfile;
  comparisons: ProfileCompareMap;
  hoveredProfile: ValhallaRouteProfile | null;
  isComparing: boolean;
  baselineKm?: number;
  disabled?: boolean;
  buttonId?: string;
  onTriggerCompare: () => void;
  onSelectProfile: (profile: ValhallaRouteProfile) => void;
  onHoverProfile: (profile: ValhallaRouteProfile | null) => void;
}

export const CutterProfileCompareStrip: React.FC<CutterProfileCompareStripProps> = React.memo(
  ({
    language,
    activeProfile,
    comparisons,
    hoveredProfile,
    isComparing,
    baselineKm,
    disabled = false,
    buttonId = 'btn-cutter-compare-profiles',
    onTriggerCompare,
    onSelectProfile,
    onHoverProfile
  }) => {
    const t = (de: string, en: string) => (language === 'en' ? en : de);
    const hasAnyEntries = ALL_VALHALLA_PROFILES.some((p) => {
      const entry = comparisons[p];
      return entry && entry.status !== 'idle';
    });

    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            {t('Profil-Vergleich', 'Profile Comparison')}
          </span>
          <button
            type="button"
            id={buttonId}
            disabled={disabled || isComparing}
            onClick={onTriggerCompare}
            className="min-h-[30px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
          >
            {isComparing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400" />
            ) : (
              <GitCompareArrows className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            )}
            <span>
              {isComparing
                ? t('Vergleiche…', 'Comparing…')
                : hasAnyEntries
                ? t('Neu vergleichen', 'Refresh Compare')
                : t('Alle 4 vergleichen', 'Compare all 4')}
            </span>
          </button>
        </div>

        {hasAnyEntries && (
          <div
            id="cutter-profile-compare-grid"
            className="grid grid-cols-2 gap-1.5"
            onMouseLeave={() => onHoverProfile(null)}
          >
            {ALL_VALHALLA_PROFILES.map((prof) => {
              const meta = PROFILE_META[prof];
              const entry = comparisons[prof];
              const isSelected = activeProfile === prof;
              const isHovered = hoveredProfile === prof;
              const isReady = entry?.status === 'ready' && typeof entry.distanceKm === 'number';
              const deltaKm =
                isReady && typeof baselineKm === 'number'
                  ? Number((entry.distanceKm! - baselineKm).toFixed(1))
                  : null;

              return (
                <button
                  key={prof}
                  type="button"
                  id={`btn-cutter-compare-card-${prof}`}
                  disabled={entry?.status === 'loading'}
                  onMouseEnter={() => {
                    if (isReady) onHoverProfile(prof);
                  }}
                  onFocus={() => {
                    if (isReady) onHoverProfile(prof);
                  }}
                  onClick={() => onSelectProfile(prof)}
                  className={`p-2 rounded-lg border text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/35'
                      : isHovered
                      ? 'border-indigo-400 bg-indigo-50/40 dark:bg-indigo-950/25'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      <span
                        aria-hidden="true"
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: meta.color }}
                      />
                      <span>{language === 'en' ? meta.labelEn : meta.labelDe}</span>
                    </span>
                    {isSelected && (
                      <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                        {t('Aktiv', 'Active')}
                      </span>
                    )}
                  </div>

                  <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {entry?.status === 'loading' ? (
                      <span className="inline-flex items-center gap-1 text-slate-400">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>…</span>
                      </span>
                    ) : entry?.status === 'error' ? (
                      <span className="text-rose-600 dark:text-rose-400 font-sans text-[10px]">
                        {t('Nicht verfügbar', 'Unavailable')}
                      </span>
                    ) : isReady ? (
                      <div className="flex items-baseline justify-between gap-1">
                        <span className="font-bold text-slate-900 dark:text-slate-100">
                          {entry.distanceKm!.toFixed(1)} km
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          +{Math.round(entry.ascentM || 0)} m
                        </span>
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </div>

                  {deltaKm !== null && (
                    <div
                      className={`text-[10px] font-mono tabular-nums mt-0.5 ${
                        deltaKm <= 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {deltaKm > 0 ? `+${deltaKm.toFixed(1)}` : deltaKm.toFixed(1)} km
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }
);

CutterProfileCompareStrip.displayName = 'CutterProfileCompareStrip';
