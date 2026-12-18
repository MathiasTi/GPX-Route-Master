import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  CornerUpLeft,
  CornerUpRight,
  Crosshair,
  Download,
  Flag,
  Loader2,
  LocateFixed,
  Mountain,
  Navigation,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Route,
  Square,
  Sun,
  TrendingUp,
  Undo2,
  Volume2,
  VolumeX,
  WifiOff,
  X,
  ZoomIn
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
  formatArrivalClock,
  formatLiveEta,
  formatTurnDistance,
  formatTurnInstruction,
  getClimbGradientColor
} from '../../utils/liveNavigation';
import type { LiveAudioMode } from '../../utils/voiceGuidance';
import { formatRoutePacePerKm } from '../../utils/routePlanner';
import { triggerHaptic } from '../../utils/haptics';

export type LiveNavRunMode = 'live-gps' | 'simulation';

export interface LiveNavigationHUDProps {
  trackName: string;
  activityType?: 'cycling' | 'running';
  routingProfile?: ValhallaRouteProfile;
  onCycleRoutingProfile?: () => void;
  mode?: LiveNavRunMode;
  canUseLiveGps?: boolean;
  onSwitchMode?: (mode: LiveNavRunMode) => void;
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
  isHeadingUp?: boolean;
  onToggleHeadingUp?: () => void;
  autoZoomEnabled?: boolean;
  onToggleAutoZoom?: () => void;
  isSunlightMode?: boolean;
  onToggleSunlightMode?: () => void;
  isWakeLockActive: boolean;
  audioMode?: LiveAudioMode;
  voiceEnabled?: boolean;
  onToggleVoice?: () => void;
  climbPro?: LiveClimbProState | null;
  // Simulation preview controls
  simPlaying?: boolean;
  onToggleSimPlaying?: () => void;
  simSpeedMultiplier?: number;
  onCycleSimSpeed?: () => void;
  simDistanceKm?: number;
  simTotalDistanceKm?: number;
  onScrubSimDistance?: (km: number) => void;
  simOffRouteActive?: boolean;
  onToggleSimOffRoute?: () => void;
  onStop: () => void;
  language?: 'de' | 'en';
  bottomOffsetClass?: string;
}

const TurnDirectionIcon: React.FC<{
  direction: RouteTurnDirection;
  roundaboutExitCount?: number;
  className?: string;
}> = ({ direction, roundaboutExitCount, className = 'w-6 h-6' }) => {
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
    case 'roundabout':
      return (
        <span className="relative inline-flex items-center justify-center">
          <RotateCw className={className} />
          {typeof roundaboutExitCount === 'number' && roundaboutExitCount >= 1 && (
            <span className="absolute text-[9px] font-black font-mono leading-none">
              {roundaboutExitCount}
            </span>
          )}
        </span>
      );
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
    case 'osrm':
      return 'OSRM';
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
  onCycleRoutingProfile,
  mode = 'live-gps',
  canUseLiveGps = true,
  onSwitchMode,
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
  isHeadingUp = false,
  onToggleHeadingUp,
  autoZoomEnabled = true,
  onToggleAutoZoom,
  isSunlightMode = false,
  onToggleSunlightMode,
  isWakeLockActive,
  audioMode,
  voiceEnabled = true,
  onToggleVoice,
  climbPro = null,
  simPlaying = false,
  onToggleSimPlaying,
  simSpeedMultiplier = 5,
  onCycleSimSpeed,
  simDistanceKm = 0,
  simTotalDistanceKm = 0,
  onScrubSimDistance,
  simOffRouteActive = false,
  onToggleSimOffRoute,
  onStop,
  language = 'de',
  bottomOffsetClass = 'bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))]'
}) => {
  const isEn = language === 'en';
  const [isClimbProCollapsed, setIsClimbProCollapsed] = useState(false);
  const [isTurnsDrawerOpen, setIsTurnsDrawerOpen] = useState(false);

  const effectiveAudioMode: LiveAudioMode = audioMode ?? (voiceEnabled ? 'voice' : 'muted');
  const isOffRoute = Boolean(progress?.isOffRoute);
  const isWrongWay = Boolean(progress?.isWrongWay && !activeDetour);
  const activeTurn = activeDetour
    ? detourProgress?.nextTurn ?? null
    : progress?.nextTurn ?? null;
  const activeSecondTurn = activeDetour
    ? detourProgress?.secondTurn ?? null
    : progress?.secondTurn ?? null;
  const upcomingTurns = progress?.upcomingTurns ?? [];

  const liveSpeedKmh =
    typeof progress?.smoothedSpeedKmh === 'number' &&
    Number.isFinite(progress.smoothedSpeedKmh) &&
    progress.smoothedSpeedKmh >= 0.5
      ? progress.smoothedSpeedKmh
      : gpsFix && typeof gpsFix.speedKmh === 'number' && Number.isFinite(gpsFix.speedKmh) && gpsFix.speedKmh >= 0.5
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

  // Surface token presets: Sunlight High-Contrast vs Calm Precision Light/Dark
  const cardSurfaceClass = isSunlightMode
    ? 'bg-white text-black border-2 border-black shadow-2xl'
    : activeDetour
    ? 'bg-cyan-50/98 dark:bg-slate-900/98 border border-cyan-400/80 dark:border-cyan-500/70 text-slate-900 dark:text-slate-100 shadow-xl'
    : 'bg-white/98 dark:bg-slate-900/98 border border-slate-200/90 dark:border-slate-700/90 text-slate-900 dark:text-slate-100 shadow-xl';

  const neutralCardClass = isSunlightMode
    ? 'bg-white text-black border-2 border-black shadow-2xl'
    : 'bg-white/98 dark:bg-slate-900/98 border border-slate-200/90 dark:border-slate-700/90 text-slate-900 dark:text-slate-100 shadow-2xl';

  const mutedTextClass = isSunlightMode
    ? 'text-neutral-800'
    : 'text-slate-500 dark:text-slate-400';

  const idleBtnClass = isSunlightMode
    ? 'bg-neutral-100 text-black border-2 border-black hover:bg-neutral-200'
    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700';

  const secondTurnGapM =
    activeTurn && activeSecondTurn
      ? Math.max(10, activeSecondTurn.distanceToTurnM - activeTurn.distanceToTurnM)
      : null;

  return (
    <>
      {/* Top Turn-by-Turn, Turn-After-Next, Detour, Wrong-Way & Off-Route Banner */}
      <div
        id="live-nav-top-banner"
        role="region"
        aria-label={isEn ? 'Live turn-by-turn guidance' : 'Live-Abbiegehinweise'}
        className="absolute top-2 left-14 right-2 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-[440px] z-[470] flex flex-col gap-1.5 pointer-events-none select-none map-overlay-layer"
      >
        {/* Main Next-Turn / Active Detour / GPS Status Card */}
        <div className={`pointer-events-auto rounded-2xl px-3 py-2.5 ${cardSurfaceClass}`}>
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
                {onSwitchMode && (
                  <button
                    type="button"
                    onClick={() => onSwitchMode('simulation')}
                    className="mt-2 min-h-[36px] px-3 rounded-lg bg-indigo-600 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{isEn ? 'Open Simulation Preview' : 'Simulations-Vorschau starten'}</span>
                  </button>
                )}
              </div>
            </div>
          ) : gpsStatus === 'acquiring' || !progress ? (
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                <Loader2 className="w-5 h-5 animate-spin" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold truncate">
                  {isEn ? 'Acquiring GPS signal…' : 'Suche GPS-Signal…'}
                </div>
                <div className={`text-[11px] truncate ${mutedTextClass}`}>{trackName}</div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {/* Unboxed Mode / Profile / Engine Kicker */}
              <div className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider">
                <div className="flex items-center gap-1.5 min-w-0 truncate">
                  {mode === 'simulation' && (
                    <span
                      className={
                        isSunlightMode
                          ? 'text-black font-black'
                          : 'text-indigo-600 dark:text-indigo-400 font-black'
                      }
                    >
                      {isEn ? 'SIM' : 'SIM'}
                    </span>
                  )}
                  {activeDetour ? (
                    <span
                      className={`truncate ${
                        isSunlightMode ? 'text-black font-black' : 'text-cyan-700 dark:text-cyan-400'
                      }`}
                    >
                      {formatDetourModeLabel(activeDetour.mode, isEn)} ·{' '}
                      {formatProfileLabel(activeDetour.profile, isEn)} ·{' '}
                      {formatDetourSourceLabel(activeDetour.source, isEn)}
                    </span>
                  ) : (
                    <button
                      id="btn-live-nav-profile"
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        onCycleRoutingProfile?.();
                      }}
                      title={isEn ? 'Tap to switch routing profile' : 'Tippen um Routing-Profil zu wechseln'}
                      className={`truncate text-left cursor-pointer hover:underline ${mutedTextClass}`}
                    >
                      {formatProfileLabel(routingProfile, isEn)}
                      {hasOfflinePack
                        ? isEn
                          ? ' · Offline Ready'
                          : ' · Offline bereit'
                        : ''}
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {canUseLiveGps && onSwitchMode && (
                    <button
                      id="btn-live-nav-mode-switch"
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        onSwitchMode(mode === 'simulation' ? 'live-gps' : 'simulation');
                      }}
                      className={`px-1.5 py-0.5 rounded font-bold cursor-pointer ${
                        isSunlightMode
                          ? 'border border-black text-black'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {mode === 'simulation' ? 'GPS' : 'SIM'}
                    </button>
                  )}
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

              {/* Primary Maneuver Row (clickable to toggle upcoming turns drawer) */}
              <div className="flex items-center gap-3">
                <button
                  id="btn-live-nav-turns-drawer"
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setIsTurnsDrawerOpen((prev) => !prev);
                  }}
                  aria-expanded={isTurnsDrawerOpen}
                  aria-label={isEn ? 'Toggle upcoming turns list' : 'Nächste Abbiegehinweise anzeigen'}
                  className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer touch-manipulation"
                >
                  <div
                    className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 shadow-sm ${
                      isSunlightMode
                        ? 'bg-amber-400 text-black border-2 border-black'
                        : activeDetour
                        ? 'bg-cyan-600 dark:bg-cyan-500 text-white'
                        : 'bg-indigo-600 dark:bg-indigo-500 text-white'
                    }`}
                  >
                    <TurnDirectionIcon
                      direction={activeTurn ? activeTurn.cue.direction : 'straight'}
                      roundaboutExitCount={activeTurn?.cue.roundaboutExitCount}
                      className="w-7 h-7"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span
                        className={`font-black font-mono tabular-nums tracking-tight leading-none ${
                          isSunlightMode
                            ? 'text-2xl text-black'
                            : 'text-xl text-slate-950 dark:text-white'
                        }`}
                      >
                        {activeTurn
                          ? formatTurnDistance(activeTurn.distanceToTurnM)
                          : activeDetour && detourProgress
                          ? formatTurnDistance(detourProgress.distanceRemainingM)
                          : '—'}
                      </span>
                      <span className={`text-xs font-semibold truncate ${mutedTextClass}`}>
                        {activeTurn?.cue.streetName ||
                          (activeDetour && detourProgress
                            ? isEn
                              ? `${formatTurnDistance(detourProgress.distanceRemainingM)} to track`
                              : `${formatTurnDistance(detourProgress.distanceRemainingM)} bis Track`
                            : trackName)}
                      </span>
                    </div>
                    <div
                      className={`text-xs font-bold truncate mt-1 flex items-center gap-1 ${
                        isSunlightMode ? 'text-black' : 'text-slate-800 dark:text-slate-100'
                      }`}
                    >
                      <span className="truncate">
                        {activeTurn
                          ? activeTurn.cue.instruction ||
                            formatTurnInstruction(
                              activeTurn.cue.direction,
                              language,
                              activeTurn.cue.roundaboutExitCount
                            )
                          : isEn
                          ? 'Follow the highlighted route'
                          : 'Der markierten Route folgen'}
                      </span>
                      {upcomingTurns.length > 1 &&
                        (isTurnsDrawerOpen ? (
                          <ChevronUp className="w-3.5 h-3.5 shrink-0 opacity-60" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-60" />
                        ))}
                    </div>
                  </div>
                </button>
                {activeDetour && onCancelDetour && (
                  <button
                    id="btn-live-nav-cancel-detour"
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      onCancelDetour();
                    }}
                    aria-label={isEn ? 'Cancel detour route' : 'Umleitung abbrechen'}
                    className={`min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center active:scale-95 transition-transform shrink-0 cursor-pointer ${idleBtnClass}`}
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Secondary "Then…" Turn-After-Next Preview Strip */}
              {activeSecondTurn && secondTurnGapM !== null && (
                <div
                  id="live-nav-second-turn"
                  className={`mt-0.5 pt-1.5 border-t flex items-center gap-2 text-[11px] ${
                    isSunlightMode
                      ? 'border-black/25 text-black font-bold'
                      : 'border-slate-200/80 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <span className="text-[10px] font-black uppercase tracking-wider shrink-0 opacity-75">
                    {isEn ? 'Then' : 'Danach'}
                  </span>
                  <TurnDirectionIcon
                    direction={activeSecondTurn.cue.direction}
                    roundaboutExitCount={activeSecondTurn.cue.roundaboutExitCount}
                    className="w-3.5 h-3.5 shrink-0"
                  />
                  <span className="font-mono tabular-nums font-bold shrink-0">
                    +{formatTurnDistance(secondTurnGapM)}
                  </span>
                  <span className="truncate font-semibold">
                    {activeSecondTurn.cue.streetName ||
                      activeSecondTurn.cue.instruction ||
                      formatTurnInstruction(
                        activeSecondTurn.cue.direction,
                        language,
                        activeSecondTurn.cue.roundaboutExitCount
                      )}
                  </span>
                </div>
              )}

              {/* Expandable Upcoming Maneuvers List */}
              {isTurnsDrawerOpen && upcomingTurns.length > 0 && (
                <div
                  id="live-nav-upcoming-turns"
                  className={`mt-1 pt-2 border-t flex flex-col gap-1 max-h-44 overflow-y-auto ${
                    isSunlightMode
                      ? 'border-black/30'
                      : 'border-slate-200/80 dark:border-slate-800'
                  }`}
                >
                  {upcomingTurns.slice(0, 6).map((t, idx) => (
                    <div
                      key={`${t.cue.index}-${idx}`}
                      className={`flex items-center gap-2 py-1 text-xs ${
                        idx === 0 ? 'font-bold' : 'opacity-85'
                      }`}
                    >
                      <TurnDirectionIcon
                        direction={t.cue.direction}
                        roundaboutExitCount={t.cue.roundaboutExitCount}
                        className="w-4 h-4 shrink-0"
                      />
                      <span className="font-mono tabular-nums font-bold w-14 shrink-0 text-right">
                        {formatTurnDistance(t.distanceToTurnM)}
                      </span>
                      <span className="truncate flex-1">
                        {t.cue.streetName
                          ? `${t.cue.streetName} · ${t.cue.instruction}`
                          : t.cue.instruction ||
                            formatTurnInstruction(
                              t.cue.direction,
                              language,
                              t.cue.roundaboutExitCount
                            )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Wrong-Way Alert Banner */}
        {isWrongWay && (
          <div
            id="live-nav-wrong-way-banner"
            role="alert"
            className="pointer-events-auto flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-rose-600 text-white shadow-lg border border-rose-400/50"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Undo2 className="w-4 h-4 shrink-0" />
              <span className="text-xs font-extrabold truncate">
                {isEn
                  ? 'Wrong direction — Please turn around'
                  : 'Falsche Richtung — Bitte wenden'}
              </span>
            </div>
          </div>
        )}

        {/* Off-Route Alert Banner (Icon + Text + High Contrast, never color-only) */}
        {isOffRoute && progress && (
          <div
            id="live-nav-off-route-banner"
            role="alert"
            className={`pointer-events-auto flex items-center justify-between gap-2 px-3 py-2 rounded-xl shadow-lg ${
              isSunlightMode
                ? 'bg-amber-400 text-black border-2 border-black'
                : 'bg-amber-500 dark:bg-amber-600 text-slate-950 dark:text-white border border-amber-600/40 dark:border-amber-400/40'
            }`}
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
                  className="min-h-[32px] px-2.5 rounded-lg bg-slate-950/15 dark:bg-slate-950/35 font-bold text-[11px] flex items-center gap-1 active:scale-95 transition-transform disabled:opacity-50 cursor-pointer"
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
            className={`pointer-events-auto rounded-2xl px-3 py-2 ${neutralCardClass}`}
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
                <span className="text-[11px] font-extrabold uppercase tracking-wider truncate">
                  {climbPro.status === 'approaching'
                    ? isEn
                      ? `Climb in ${formatTurnDistance(climbPro.distanceToStartM)}`
                      : `Anstieg in ${formatTurnDistance(climbPro.distanceToStartM)}`
                    : `ClimbPro · ${climbPro.climbIndex + 1}/${climbPro.totalClimbs}`}
                </span>
                <span
                  className={`text-[10px] font-mono font-black px-1.5 py-0.5 rounded shrink-0 ${
                    isSunlightMode
                      ? 'bg-black text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {climbPro.category === 'Ramp'
                    ? isEn
                      ? 'Ramp'
                      : 'Rampe'
                    : `Cat ${climbPro.category}`}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0 text-xs font-mono tabular-nums">
                <span className="font-bold">{formatTurnDistance(climbPro.distanceRemainingM)}</span>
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
                  <ChevronDown className="w-3.5 h-3.5 opacity-60" />
                ) : (
                  <ChevronUp className="w-3.5 h-3.5 opacity-60" />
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

                <div className={`flex items-center justify-between text-[10px] font-mono tabular-nums ${mutedTextClass}`}>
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

      {/* Bottom Live Telemetry, Simulation Dock, Approach & Controls Strip */}
      <div
        id="live-nav-bottom-bar"
        role="region"
        aria-label={isEn ? 'Live navigation telemetry and controls' : 'Live-Navigation Daten und Steuerung'}
        className={`absolute ${bottomOffsetClass} left-2 right-2 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-[480px] z-[470] rounded-2xl px-3 py-2.5 pointer-events-auto select-none map-overlay-layer flex flex-col gap-2 ${neutralCardClass}`}
      >
        {/* Simulation Preview Playback Dock (Desktop & Mobile Simulation Mode) */}
        {mode === 'simulation' && onToggleSimPlaying && (
          <div
            id="live-nav-sim-dock"
            className={`flex items-center gap-2 pb-2 border-b ${
              isSunlightMode ? 'border-black/25' : 'border-slate-200/80 dark:border-slate-800'
            }`}
          >
            <button
              id="btn-live-sim-play"
              type="button"
              onClick={() => {
                triggerHaptic('light');
                onToggleSimPlaying();
              }}
              aria-label={simPlaying ? (isEn ? 'Pause simulation' : 'Simulation pausieren') : (isEn ? 'Play simulation' : 'Simulation abspielen')}
              className="min-h-[38px] min-w-[38px] rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center shrink-0 cursor-pointer active:scale-95 transition-transform"
            >
              {simPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            </button>

            {onCycleSimSpeed && (
              <button
                id="btn-live-sim-speed"
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onCycleSimSpeed();
                }}
                title={isEn ? 'Change simulation playback speed' : 'Simulationsgeschwindigkeit ändern'}
                className={`min-h-[38px] px-2.5 rounded-xl font-mono tabular-nums text-xs font-black shrink-0 cursor-pointer active:scale-95 ${idleBtnClass}`}
              >
                {simSpeedMultiplier}×
              </button>
            )}

            <div className="flex-1 flex flex-col gap-0.5 min-w-0">
              <input
                id="input-live-sim-scrub"
                type="range"
                min={0}
                max={Math.max(0.1, simTotalDistanceKm)}
                step={Math.max(0.01, simTotalDistanceKm / 400)}
                value={Math.min(simTotalDistanceKm, Math.max(0, simDistanceKm))}
                onChange={(e) => onScrubSimDistance?.(Number(e.target.value))}
                aria-label={isEn ? 'Simulation route progress' : 'Simulations-Streckenfortschritt'}
                className="w-full accent-indigo-600 cursor-pointer h-2"
              />
              <div className={`flex justify-between text-[10px] font-mono tabular-nums ${mutedTextClass}`}>
                <span>{simDistanceKm.toFixed(1)} km</span>
                <span>{simTotalDistanceKm.toFixed(1)} km</span>
              </div>
            </div>

            {onToggleSimOffRoute && (
              <button
                id="btn-live-sim-offroute"
                type="button"
                onClick={() => {
                  triggerHaptic('medium');
                  onToggleSimOffRoute();
                }}
                aria-pressed={simOffRouteActive}
                title={
                  isEn
                    ? 'Simulate 75m off-route drift to test smart forward rerouting'
                    : '75m Streckenabweichung simulieren (Auto-Reroute testen)'
                }
                className={`min-h-[38px] px-2.5 rounded-xl text-[11px] font-bold flex items-center gap-1 shrink-0 cursor-pointer active:scale-95 transition-colors whitespace-nowrap ${
                  simOffRouteActive
                    ? 'bg-amber-500 text-slate-950 border border-amber-600'
                    : idleBtnClass
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{isEn ? 'Off-Route' : 'Abseits'}</span>
              </button>
            )}
          </div>
        )}

        {/* One-Tap Approach Routing Actions (shown when > 120 m away from track) */}
        {showApproachActions && (
          <div
            className={`flex items-center gap-2 pb-2 border-b ${
              isSunlightMode ? 'border-black/25' : 'border-slate-200/80 dark:border-slate-800'
            }`}
          >
            {onRouteToStart && (
              <button
                id="btn-live-nav-route-start"
                type="button"
                disabled={isCalculatingDetour}
                onClick={() => {
                  triggerHaptic('medium');
                  onRouteToStart();
                }}
                className="flex-1 min-h-[44px] px-3 rounded-xl bg-cyan-600 hover:bg-cyan-500 active:scale-[0.98] text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all disabled:opacity-50 cursor-pointer"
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
                className="flex-1 min-h-[44px] px-3 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-bold text-xs flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer"
              >
                <Route className="w-4 h-4 shrink-0" />
                <span className="truncate">{isEn ? 'Nearest Point' : 'Nächster Punkt'}</span>
              </button>
            )}
          </div>
        )}

        {/* Live Telemetry Strip: Remaining Distance, Ascent, Speed/Pace, ETA & Finish Clock */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <span className={`font-black ${isSunlightMode ? 'text-base text-black' : 'text-sm text-slate-950 dark:text-white'}`}>
                {progress ? `${progress.distanceRemainingKm.toFixed(1)} km` : '— km'}
              </span>
              <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400 font-bold">
                <TrendingUp className="w-3 h-3 shrink-0" />
                +{progress ? progress.ascentRemainingM : 0} m
              </span>
              <span aria-hidden="true" className="opacity-35">·</span>
              <span className="font-bold">{tempoDisplay}</span>
              {typeof progress?.currentGradientPct === 'number' && Math.abs(progress.currentGradientPct) >= 1 && (
                <>
                  <span aria-hidden="true" className="opacity-35">·</span>
                  <span
                    className="font-black"
                    style={{ color: isSunlightMode ? '#000000' : getClimbGradientColor(progress.currentGradientPct) }}
                  >
                    {progress.currentGradientPct > 0 ? '+' : ''}
                    {progress.currentGradientPct.toFixed(1)}%
                  </span>
                </>
              )}
            </div>

            {/* Live Remaining ETA + Finish Clock */}
            <div className="flex items-center gap-1.5 shrink-0 text-right">
              <span className={`font-black ${isSunlightMode ? 'text-black' : 'text-indigo-700 dark:text-indigo-300'}`}>
                {formatLiveEta(progress?.etaSeconds, language)}
              </span>
              <span className={`text-[11px] font-semibold ${mutedTextClass}`}>
                {formatArrivalClock(progress?.estimatedArrivalMs)}
              </span>
            </div>
          </div>

          <div className={`flex items-center gap-2 text-[10px] ${mutedTextClass}`}>
            <div
              className={`flex-1 h-1.5 rounded-full overflow-hidden ${
                isSunlightMode ? 'bg-neutral-300' : 'bg-slate-200 dark:bg-slate-800'
              }`}
            >
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  isSunlightMode ? 'bg-black' : 'bg-indigo-600 dark:bg-indigo-400'
                }`}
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

        {/* Thumb-Friendly 44px Controls Strip */}
        <div className="flex items-center justify-between gap-1 overflow-x-auto">
          <div className="flex items-center gap-1 shrink-0">
            {onToggleVoice && (
              <button
                id="btn-live-nav-voice"
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onToggleVoice();
                }}
                aria-pressed={effectiveAudioMode !== 'muted'}
                aria-label={isEn ? 'Cycle audio mode (Voice, Chimes, Muted)' : 'Audio-Modus umschalten (Sprache, Töne, Stumm)'}
                title={
                  effectiveAudioMode === 'voice'
                    ? isEn
                      ? 'Voice + Chimes ON'
                      : 'Sprache + Töne AN'
                    : effectiveAudioMode === 'chimes'
                    ? isEn
                      ? 'Chimes only'
                      : 'Nur Signaltöne'
                    : isEn
                    ? 'Audio MUTED'
                    : 'Audio STUMM'
                }
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer touch-manipulation active:scale-95 ${
                  effectiveAudioMode === 'voice'
                    ? 'bg-emerald-600 text-white border border-emerald-500 shadow-sm'
                    : effectiveAudioMode === 'chimes'
                    ? 'bg-sky-600 text-white border border-sky-500 shadow-sm'
                    : idleBtnClass
                }`}
              >
                {effectiveAudioMode === 'voice' ? (
                  <Volume2 className="w-4 h-4" />
                ) : effectiveAudioMode === 'chimes' ? (
                  <Bell className="w-4 h-4" />
                ) : (
                  <VolumeX className="w-4 h-4" />
                )}
              </button>
            )}

            {onToggleHeadingUp && (
              <button
                id="btn-live-nav-heading-up"
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onToggleHeadingUp();
                }}
                aria-pressed={isHeadingUp}
                aria-label={isEn ? 'Toggle Heading-Up vs North-Up map' : 'Fahrtrichtung oben / Nordausrichtung umschalten'}
                title={
                  isHeadingUp
                    ? isEn
                      ? 'Heading-Up active'
                      : 'Fahrtrichtung oben aktiv'
                    : isEn
                    ? 'North-Up active'
                    : 'Nordausrichtung aktiv'
                }
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer touch-manipulation active:scale-95 ${
                  isHeadingUp
                    ? 'bg-indigo-600 text-white border border-indigo-500 shadow-sm'
                    : idleBtnClass
                }`}
              >
                <Compass className="w-4 h-4" />
              </button>
            )}

            {onToggleAutoZoom && (
              <button
                id="btn-live-nav-auto-zoom"
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onToggleAutoZoom();
                }}
                aria-pressed={autoZoomEnabled}
                aria-label={isEn ? 'Toggle turn & speed auto-zoom' : 'Auto-Zoom umschalten'}
                title={
                  autoZoomEnabled
                    ? isEn
                      ? 'Auto-Zoom ON'
                      : 'Auto-Zoom AN'
                    : isEn
                    ? 'Auto-Zoom OFF'
                    : 'Auto-Zoom AUS'
                }
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer touch-manipulation active:scale-95 ${
                  autoZoomEnabled
                    ? 'bg-indigo-600 text-white border border-indigo-500 shadow-sm'
                    : idleBtnClass
                }`}
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            )}

            {onToggleSunlightMode && (
              <button
                id="btn-live-nav-sunlight"
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  onToggleSunlightMode();
                }}
                aria-pressed={isSunlightMode}
                aria-label={isEn ? 'Toggle Sunlight High-Contrast HUD' : 'Sonnenlicht-Kontrastmodus umschalten'}
                title={
                  isSunlightMode
                    ? isEn
                      ? 'Sunlight High-Contrast ON'
                      : 'Sonnenlicht-Kontrast AN'
                    : isEn
                    ? 'Sunlight High-Contrast OFF'
                    : 'Sonnenlicht-Kontrast AUS'
                }
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer touch-manipulation active:scale-95 ${
                  isSunlightMode
                    ? 'bg-amber-400 text-black border-2 border-black shadow-sm'
                    : idleBtnClass
                }`}
              >
                <Sun className="w-4 h-4" />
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
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer touch-manipulation active:scale-95 ${
                  autoRerouteEnabled
                    ? 'bg-cyan-600 text-white border border-cyan-500 shadow-sm'
                    : idleBtnClass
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
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer touch-manipulation active:scale-95 ${
                  hasOfflinePack
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700'
                    : idleBtnClass
                }`}
              >
                {hasOfflinePack ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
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
                  ? 'Re-center on position'
                  : 'Auf Position zentrieren'
              }
              className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer touch-manipulation active:scale-95 ${
                isAutoCenter
                  ? 'bg-indigo-600 text-white border border-indigo-500 hover:bg-indigo-700 shadow-sm'
                  : idleBtnClass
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
