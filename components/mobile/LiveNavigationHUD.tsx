import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  CornerUpRight,
  Crosshair,
  Download,
  Flag,
  Loader2,
  LocateFixed,
  Mountain,
  Navigation,
  RefreshCw,
  Route,
  Square,
  Sun,
  TrendingUp,
  Undo2,
  Volume2,
  VolumeX,
  WifiOff,
  X
} from 'lucide-react';
import type { RouteTurnDirection } from '../../types';
import type { ValhallaRouteProfile } from '../../utils/valhallaRouting';
import type {
  LiveClimbProState,
  LiveDetourProgress,
  LiveDetourRoute,
  LiveGpsFix,
  LiveTrackProgress
} from '../../utils/liveNavigation';
import {
  APPROACH_PROMPT_THRESHOLD_METERS,
  formatTurnDistance,
  formatTurnInstruction,
  getClimbGradientColor
} from '../../utils/liveNavigation';
import { formatRoutePacePerKm } from '../../utils/routePlanner';
import { triggerHaptic } from '../../utils/haptics';

export interface LiveNavigationHUDProps {
  trackName: string;
  activityType?: 'cycling' | 'running';
  routingProfile?: ValhallaRouteProfile;
  gpsStatus: 'acquiring' | 'active' | 'denied' | 'unavailable';
  gpsError: string | null;
  gpsFix: LiveGpsFix | null;
  progress: LiveTrackProgress | null;
  activeDetour?: LiveDetourRoute | null;
  detourProgress?: LiveDetourProgress | null;
  isCalculatingDetour?: boolean;
  detourError?: string | null;
  autoRerouteEnabled?: boolean;
  onToggleAutoReroute?: () => void;
  onRouteToStart?: () => void;
  onRouteToNearest?: () => void;
  onRecalculateDetour?: () => void;
  onCancelDetour?: () => void;
  hasOfflinePack?: boolean;
  onOpenOfflinePack?: () => void;
  isNetworkOffline?: boolean;
  isAutoCenter: boolean;
  onToggleAutoCenter: () => void;
  isWakeLockActive: boolean;
  voiceEnabled?: boolean;
  onToggleVoice?: () => void;
  climbPro?: LiveClimbProState | null;
  onStop: () => void;
  language?: 'de' | 'en';
  bottomOffsetClass?: string;
}

const TurnDirectionIcon: React.FC<{ direction: RouteTurnDirection; className?: string }> = ({
  direction,
  className = 'w-6 h-6'
}) => {
  switch (direction) {
    case 'left':
    case 'slight-left':
    case 'sharp-left':
      return <CornerUpLeft className={className} />;
    case 'right':
    case 'slight-right':
    case 'sharp-right':
      return <CornerUpRight className={className} />;
    case 'uturn':
      return <Undo2 className={className} />;
    case 'arrive':
      return <Flag className={className} />;
    case 'start':
      return <Navigation className={className} />;
    default:
      return <ArrowUp className={className} />;
  }
};

function formatProfileLabel(profile: ValhallaRouteProfile, isEn: boolean): string {
  switch (profile) {
    case 'gravel':
      return 'Gravel';
    case 'mtb':
      return 'MTB';
    case 'running':
      return isEn ? 'Run' : 'Lauf';
    default:
      return isEn ? 'Road' : 'Rennrad';
  }
}

function formatDetourModeLabel(mode: LiveDetourRoute['mode'], isEn: boolean): string {
  switch (mode) {
    case 'approach-start':
      return isEn ? 'Approach to Start' : 'Anfahrt zum Start';
    case 'approach-nearest':
      return isEn ? 'Approach to Track' : 'Anfahrt zum Track';
    default:
      return isEn ? 'Rejoin Track' : 'Rückführung';
  }
}

function formatDetourSourceLabel(source: LiveDetourRoute['source'], isEn: boolean): string {
  switch (source) {
    case 'offline-graph':
      return 'Offline A*';
    case 'direct-fallback':
      return isEn ? 'Direct Bearing' : 'Luftlinie';
    default:
      return 'Valhalla';
  }
}

export const LiveNavigationHUD: React.FC<LiveNavigationHUDProps> = React.memo(({
  trackName,
  activityType = 'cycling',
  routingProfile = 'road',
  gpsStatus,
  gpsError,
  gpsFix,
  progress,
  activeDetour = null,
  detourProgress = null,
  isCalculatingDetour = false,
  detourError = null,
  autoRerouteEnabled = true,
  onToggleAutoReroute,
  onRouteToStart,
  onRouteToNearest,
  onRecalculateDetour,
  onCancelDetour,
  hasOfflinePack = false,
  onOpenOfflinePack,
  isNetworkOffline = false,
  isAutoCenter,
  onToggleAutoCenter,
  isWakeLockActive,
  voiceEnabled = true,
  onToggleVoice,
  climbPro = null,
  onStop,
  language = 'de',
  bottomOffsetClass = 'bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))]'
}) => {
  const isEn = language === 'en';
  const [isClimbProCollapsed, setIsClimbProCollapsed] = useState(false);
  const isOffRoute = Boolean(progress?.isOffRoute);
  const activeTurn = activeDetour
    ? detourProgress?.nextTurn ?? null
    : progress?.nextTurn ?? null;

  const liveSpeedKmh =
    gpsFix && typeof gpsFix.speedKmh === 'number' && Number.isFinite(gpsFix.speedKmh) && gpsFix.speedKmh >= 0.5
      ? gpsFix.speedKmh
      : null;

  const tempoDisplay =
    liveSpeedKmh === null
      ? activityType === 'running'
        ? '--:-- /km'
        : '0.0 km/h'
      : activityType === 'running'
      ? formatRoutePacePerKm(liveSpeedKmh)
      : `${liveSpeedKmh.toFixed(1)} km/h`;

  const showApproachActions = Boolean(
    gpsStatus === 'active' &&
      progress &&
      !activeDetour &&
      progress.distanceToTrackM >= APPROACH_PROMPT_THRESHOLD_METERS &&
      (onRouteToStart || onRouteToNearest)
  );

  return (
    <>
      {/* Top Turn-by-Turn, Detour & Off-Route Banner (Mobile-Only) */}
      <div
        id="live-nav-top-banner"
        role="region"
        aria-label={isEn ? 'Live turn-by-turn guidance' : 'Live-Abbiegehinweise'}
        className="absolute top-2 left-14 right-2 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-[400px] z-[470] flex flex-col gap-1.5 pointer-events-none select-none map-overlay-layer"
      >
        {/* Main Next-Turn / Active Detour / GPS Status Card */}
        <div
          className={`pointer-events-auto rounded-2xl shadow-xl px-3 py-2.5 border text-slate-900 dark:text-slate-100 ${
            activeDetour
              ? 'bg-cyan-50/98 dark:bg-slate-900/98 border-cyan-400/80 dark:border-cyan-500/70'
              : 'bg-white/98 dark:bg-slate-900/98 border-slate-200/90 dark:border-slate-700/90'
          }`}
        >
          {gpsStatus === 'denied' || gpsStatus === 'unavailable' ? (
            <div className="flex items-start gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-rose-100 dark:bg-rose-950/70 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-rose-700 dark:text-rose-300">
                  {gpsStatus === 'denied'
                    ? isEn
                      ? 'GPS permission denied'
                      : 'GPS-Zugriff verweigert'
                    : isEn
                    ? 'GPS unavailable on this device'
                    : 'GPS auf diesem Gerät nicht verfügbar'}
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug mt-0.5">
                  {gpsError ||
                    (isEn
                      ? 'Allow location access in browser settings to follow this track live.'
                      : 'Erlaube den Standortzugriff im Browser, um dem Track live zu folgen.')}
                </p>
              </div>
            </div>
          ) : gpsStatus === 'acquiring' || !progress ? (
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                <Loader2 className="w-5 h-5 animate-spin" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                  {isEn ? 'Acquiring GPS signal…' : 'Suche GPS-Signal…'}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {trackName}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {/* Unboxed Mode / Engine Kicker */}
              <div className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider">
                <div className="flex items-center gap-1.5 min-w-0 truncate">
                  {activeDetour ? (
                    <span className="text-cyan-700 dark:text-cyan-400 truncate">
                      {formatDetourModeLabel(activeDetour.mode, isEn)} · {formatProfileLabel(activeDetour.profile, isEn)} · {formatDetourSourceLabel(activeDetour.source, isEn)}
                    </span>
                  ) : (
                    <span className="text-slate-500 dark:text-slate-400 truncate">
                      {formatProfileLabel(routingProfile, isEn)}
                      {hasOfflinePack
                        ? isEn
                          ? ' · Offline Ready'
                          : ' · Offline bereit'
                        : ''}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {isNetworkOffline && (
                    <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                      <WifiOff className="w-3 h-3" />
                      <span>Offline</span>
                    </span>
                  )}
                  {isCalculatingDetour && (
                    <span className="inline-flex items-center gap-1 text-cyan-600 dark:text-cyan-400">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span>{isEn ? 'Routing…' : 'Berechne…'}</span>
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-3">
                <div
                  className={`w-11 h-11 rounded-xl text-white flex items-center justify-center shrink-0 shadow-sm ${
                    activeDetour
                      ? 'bg-cyan-600 dark:bg-cyan-500'
                      : 'bg-indigo-600 dark:bg-indigo-500'
                  }`}
                >
                  <TurnDirectionIcon
                    direction={activeTurn ? activeTurn.cue.direction : 'straight'}
                    className="w-6 h-6"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="text-lg font-black font-mono tabular-nums tracking-tight text-slate-950 dark:text-white leading-none">
                      {activeTurn
                        ? formatTurnDistance(activeTurn.distanceToTurnM)
                        : activeDetour && detourProgress
                        ? formatTurnDistance(detourProgress.distanceRemainingM)
                        : '—'}
                    </span>
                    <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                      {activeTurn?.cue.streetName ||
                        (activeDetour && detourProgress
                          ? isEn
                            ? `${formatTurnDistance(detourProgress.distanceRemainingM)} to track`
                            : `${formatTurnDistance(detourProgress.distanceRemainingM)} bis Track`
                          : trackName)}
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate mt-1">
                    {activeTurn
                      ? activeTurn.cue.instruction ||
                        formatTurnInstruction(activeTurn.cue.direction, language)
                      : isEn
                      ? 'Follow the highlighted route'
                      : 'Der markierten Route folgen'}
                  </div>
                </div>
                {activeDetour && onCancelDetour && (
                  <button
                    id="btn-live-nav-cancel-detour"
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      onCancelDetour();
                    }}
                    aria-label={isEn ? 'Cancel detour route' : 'Umleitung abbrechen'}
                    className="min-w-[44px] min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 active:scale-95 transition-transform shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Off-Route Alert Banner (Icon + Text + High Contrast, never color-only) */}
        {isOffRoute && progress && (
          <div
            id="live-nav-off-route-banner"
            role="alert"
            className="pointer-events-auto flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-500 dark:bg-amber-600 text-slate-950 dark:text-white shadow-lg border border-amber-600/40 dark:border-amber-400/40"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span className="text-xs font-extrabold truncate">
                {activeDetour
                  ? isEn
                    ? `Rejoining · ${detourProgress ? formatTurnDistance(detourProgress.distanceRemainingM) : `${progress.distanceToTrackM} m`}`
                    : `Rückführung · ${detourProgress ? formatTurnDistance(detourProgress.distanceRemainingM) : `${progress.distanceToTrackM} m`}`
                  : isEn
                  ? `Off route · ${progress.distanceToTrackM} m from track`
                  : `Abseits der Route · ${progress.distanceToTrackM} m vom Track`}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[11px] font-mono tabular-nums font-bold">
                {progress.bearingBackToTrackDeg}°
              </span>
              {onRecalculateDetour && (
                <button
                  id="btn-live-nav-recalculate"
                  type="button"
                  disabled={isCalculatingDetour}
                  onClick={() => {
                    triggerHaptic('light');
                    onRecalculateDetour();
                  }}
                  className="min-h-[32px] px-2.5 rounded-lg bg-slate-950/15 dark:bg-slate-950/35 font-bold text-[11px] flex items-center gap-1 active:scale-95 transition-transform disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${isCalculatingDetour ? 'animate-spin' : ''}`} />
                  <span>{isEn ? 'Reroute' : 'Route'}</span>
                </button>
              )}
            </div>
          </div>
        )}

        {detourError && (
          <div className="pointer-events-auto rounded-xl bg-rose-600 text-white px-3 py-1.5 text-[11px] font-semibold shadow-md">
            {detourError}
          </div>
        )}

        {/* Collapsible Live ClimbPro HUD Card (auto-shown 350 m before climb until summit) */}
        {gpsStatus === 'active' && climbPro && (
          <div
            id="live-nav-climbpro-card"
            role="region"
            aria-label={isEn ? 'Live ClimbPro ascent monitor' : 'Live ClimbPro Anstiegsmonitor'}
            className="pointer-events-auto rounded-2xl bg-white/98 dark:bg-slate-900/98 border border-slate-200/90 dark:border-slate-700/90 shadow-lg px-3 py-2 text-slate-900 dark:text-slate-100"
          >
            <button
              id="btn-live-nav-climbpro-toggle"
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setIsClimbProCollapsed((prev) => !prev);
              }}
              aria-expanded={!isClimbProCollapsed}
              className="w-full flex items-center justify-between gap-2 text-left cursor-pointer touch-manipulation"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <Mountain className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400 shrink-0" />
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-800 dark:text-slate-100 truncate">
                  {climbPro.status === 'approaching'
                    ? isEn
                      ? `Climb in ${formatTurnDistance(climbPro.distanceToStartM)}`
                      : `Anstieg in ${formatTurnDistance(climbPro.distanceToStartM)}`
                    : `ClimbPro · ${climbPro.climbIndex + 1}/${climbPro.totalClimbs}`}
                </span>
                <span className="text-[10px] font-mono font-black px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 shrink-0">
                  {climbPro.category === 'Ramp'
                    ? isEn
                      ? 'Ramp'
                      : 'Rampe'
                    : `Cat ${climbPro.category}`}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0 text-xs font-mono tabular-nums">
                <span className="font-bold text-slate-900 dark:text-white">
                  {formatTurnDistance(climbPro.distanceRemainingM)}
                </span>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">
                  +{climbPro.elevationRemainingM}m
                </span>
                <span
                  className="font-black"
                  style={{ color: getClimbGradientColor(climbPro.currentGradientPct) }}
                >
                  {climbPro.currentGradientPct.toFixed(1)}%
                </span>
                {isClimbProCollapsed ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                ) : (
                  <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                )}
              </div>
            </button>

            {!isClimbProCollapsed && climbPro.profileBins.length > 0 && (
              <div className="mt-1.5 flex flex-col gap-1">
                <svg
                  viewBox="0 0 220 46"
                  className="w-full h-11 overflow-visible"
                  role="img"
                  aria-label={isEn ? 'Climb gradient profile' : 'Steigungsprofil des Anstiegs'}
                >
                  {climbPro.profileBins.map((bin, idx) => {
                    const x0 = bin.startFrac * 220;
                    const x1 = bin.endFrac * 220;
                    const y0 = 42 - bin.eleStartNorm * 34;
                    const y1 = 42 - bin.eleEndNorm * 34;
                    const completed = bin.endFrac * 100 <= climbPro.progressPct;
                    return (
                      <polygon
                        key={idx}
                        points={`${x0.toFixed(1)},44 ${x0.toFixed(1)},${y0.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},44`}
                        fill={bin.color}
                        fillOpacity={completed ? 0.32 : 0.85}
                      />
                    );
                  })}
                  <polyline
                    fill="none"
                    stroke="currentColor"
                    strokeOpacity={0.35}
                    strokeWidth={1.2}
                    points={climbPro.profileBins
                      .map((bin) => `${(bin.startFrac * 220).toFixed(1)},${(42 - bin.eleStartNorm * 34).toFixed(1)}`)
                      .concat(
                        `${220},${(42 - climbPro.profileBins[climbPro.profileBins.length - 1].eleEndNorm * 34).toFixed(1)}`
                      )
                      .join(' ')}
                  />
                  {/* Live rider position dot */}
                  {(() => {
                    const clampedPct = Math.max(0, Math.min(100, climbPro.progressPct));
                    const frac = clampedPct / 100;
                    const binIdx = Math.min(
                      climbPro.profileBins.length - 1,
                      Math.floor(frac * climbPro.profileBins.length)
                    );
                    const bin = climbPro.profileBins[binIdx];
                    const localT =
                      bin && bin.endFrac > bin.startFrac
                        ? Math.max(0, Math.min(1, (frac - bin.startFrac) / (bin.endFrac - bin.startFrac)))
                        : 0;
                    const eleNorm = bin
                      ? bin.eleStartNorm + (bin.eleEndNorm - bin.eleStartNorm) * localT
                      : 0;
                    const cx = frac * 220;
                    const cy = 42 - eleNorm * 34;
                    return (
                      <>
                        <line
                          x1={cx}
                          y1={6}
                          x2={cx}
                          y2={44}
                          stroke="#0ea5e9"
                          strokeWidth={1.2}
                          strokeDasharray="2 2"
                        />
                        <circle
                          cx={cx}
                          cy={cy}
                          r={4}
                          fill="#0ea5e9"
                          stroke="#ffffff"
                          strokeWidth={2}
                        />
                      </>
                    );
                  })()}
                </svg>

                <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  <span>
                    Ø {climbPro.avgGradientPct.toFixed(1)}% · Max {climbPro.maxGradientPct.toFixed(1)}%
                  </span>
                  <span>
                    {Math.round(climbPro.progressPct)}% · {formatTurnDistance(climbPro.totalDistanceM)}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Live Telemetry, Approach & Controls Strip */}
      <div
        id="live-nav-bottom-bar"
        role="region"
        aria-label={isEn ? 'Live navigation telemetry and controls' : 'Live-Navigation Daten und Steuerung'}
        className={`absolute ${bottomOffsetClass} left-2 right-2 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-[420px] z-[470] bg-white/98 dark:bg-slate-900/98 border border-slate-200/90 dark:border-slate-700/90 rounded-2xl shadow-2xl px-3 py-2 text-slate-900 dark:text-slate-100 pointer-events-auto select-none map-overlay-layer flex flex-col gap-2`}
      >
        {/* One-Tap Mobile Approach Routing Actions (shown when > 120 m away from track) */}
        {showApproachActions && (
          <div className="flex items-center gap-2 pb-2 border-b border-slate-200/80 dark:border-slate-800">
            {onRouteToStart && (
              <button
                id="btn-live-nav-route-start"
                type="button"
                disabled={isCalculatingDetour}
                onClick={() => {
                  triggerHaptic('medium');
                  onRouteToStart();
                }}
                className="flex-1 min-h-[44px] px-3 rounded-xl bg-cyan-600 hover:bg-cyan-500 active:scale-[0.98] text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all disabled:opacity-50"
              >
                <Navigation className="w-4 h-4 shrink-0" />
                <span className="truncate">{isEn ? 'Route to Start' : 'Zum Start'}</span>
              </button>
            )}
            {onRouteToNearest && (
              <button
                id="btn-live-nav-route-nearest"
                type="button"
                disabled={isCalculatingDetour}
                onClick={() => {
                  triggerHaptic('medium');
                  onRouteToNearest();
                }}
                className="flex-1 min-h-[44px] px-3 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-bold text-xs flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all disabled:opacity-50"
              >
                <Route className="w-4 h-4 shrink-0" />
                <span className="truncate">{isEn ? 'Nearest Point' : 'Nächster Punkt'}</span>
              </button>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          {/* Unboxed Tabular Remaining Telemetry */}
          <div className="min-w-0 flex-1 flex flex-col">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono tabular-nums text-slate-800 dark:text-slate-100">
              <span className="font-black text-sm text-slate-950 dark:text-white">
                {progress ? `${progress.distanceRemainingKm.toFixed(1)} km` : '— km'}
              </span>
              <span className="text-[10px] font-sans font-semibold text-slate-500 dark:text-slate-400">
                {isEn ? 'left' : 'Rest'}
              </span>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
              <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400 font-bold">
                <TrendingUp className="w-3 h-3 shrink-0" />
                +{progress ? progress.ascentRemainingM : 0} m
              </span>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                {tempoDisplay}
              </span>
            </div>

            <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-500 dark:text-slate-400">
              <div className="flex-1 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-indigo-600 dark:bg-indigo-400 transition-all duration-300"
                  style={{ width: `${Math.max(2, progress?.progressPct ?? 0)}%` }}
                />
              </div>
              <span className="font-mono tabular-nums font-semibold shrink-0">
                {progress ? `${Math.round(progress.progressPct)}%` : '0%'}
              </span>
              {isWakeLockActive && (
                <span
                  className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400 font-semibold shrink-0"
                  title={isEn ? 'Screen kept awake' : 'Display bleibt aktiv'}
                >
                  <Sun className="w-3 h-3" />
                  <span className="hidden xs:inline">{isEn ? 'Awake' : 'Wach'}</span>
                </span>
              )}
            </div>
          </div>

          {/* 44x44px Mobile Touch Controls: Voice, Auto-Reroute, Offline Pack, Auto-Center, Stop */}
          <div className="flex items-center gap-1 shrink-0">
            {onToggleVoice && (
              <button
                id="btn-live-nav-voice"
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onToggleVoice();
                }}
                aria-pressed={voiceEnabled}
                aria-label={isEn ? 'Toggle spoken voice guidance' : 'Sprachansagen umschalten'}
                title={
                  voiceEnabled
                    ? isEn
                      ? 'Voice guidance ON'
                      : 'Sprachansagen AN'
                    : isEn
                    ? 'Voice guidance MUTED'
                    : 'Sprachansagen STUMM'
                }
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border transition-colors cursor-pointer touch-manipulation active:scale-95 ${
                  voiceEnabled
                    ? 'bg-emerald-600 text-white border-emerald-500 shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                {voiceEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>
            )}

            {onToggleAutoReroute && (
              <button
                id="btn-live-nav-auto-reroute"
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onToggleAutoReroute();
                }}
                aria-pressed={autoRerouteEnabled}
                aria-label={isEn ? 'Toggle automatic off-route rerouting' : 'Automatisches Rerouting umschalten'}
                title={
                  autoRerouteEnabled
                    ? isEn
                      ? 'Auto-reroute ON'
                      : 'Auto-Reroute AN'
                    : isEn
                    ? 'Auto-reroute OFF'
                    : 'Auto-Reroute AUS'
                }
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border transition-colors cursor-pointer touch-manipulation active:scale-95 ${
                  autoRerouteEnabled
                    ? 'bg-cyan-600 text-white border-cyan-500 shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            )}

            {onOpenOfflinePack && (
              <button
                id="btn-live-nav-offline-pack"
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onOpenOfflinePack();
                }}
                aria-label={isEn ? 'Manage offline routing pack' : 'Offline-Routing-Paket verwalten'}
                title={
                  hasOfflinePack
                    ? isEn
                      ? 'Offline routing pack downloaded'
                      : 'Offline-Routing-Paket bereit'
                    : isEn
                    ? 'Download offline routing pack'
                    : 'Offline-Routing-Paket laden'
                }
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border transition-colors cursor-pointer touch-manipulation active:scale-95 ${
                  hasOfflinePack
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                }`}
              >
                {hasOfflinePack ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
              </button>
            )}

            <button
              id="btn-live-nav-autocenter"
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onToggleAutoCenter();
              }}
              aria-pressed={isAutoCenter}
              aria-label={isEn ? 'Toggle GPS auto-center' : 'GPS Auto-Zentrierung umschalten'}
              title={
                isAutoCenter
                  ? isEn
                    ? 'Auto-center active'
                    : 'Auto-Zentrierung aktiv'
                  : isEn
                  ? 'Re-center on GPS'
                  : 'Auf GPS zentrieren'
              }
              className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border transition-colors cursor-pointer touch-manipulation active:scale-95 ${
                isAutoCenter
                  ? 'bg-indigo-600 text-white border-indigo-500 hover:bg-indigo-700 shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {isAutoCenter ? <LocateFixed className="w-5 h-5" /> : <Crosshair className="w-5 h-5" />}
            </button>

            <button
              id="btn-live-nav-stop"
              type="button"
              onClick={() => {
                triggerHaptic('medium');
                onStop();
              }}
              aria-label={isEn ? 'Stop live navigation' : 'Live-Navigation beenden'}
              title={isEn ? 'Stop navigation' : 'Navigation beenden'}
              className="min-h-[44px] px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer touch-manipulation active:scale-95"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>{isEn ? 'Stop' : 'Stopp'}</span>
            </button>
          </div>
        </div>
      </div>
    </>
  );
});
