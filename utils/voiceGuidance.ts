import type { RouteTurnDirection } from '../types';
import type {
  LiveClimbProState,
  LiveDetourProgress,
  LiveDetourRoute,
  LiveNextTurn,
  LiveTrackProgress
} from './liveNavigation';
import { formatTurnInstruction } from './liveNavigation';

export type VoiceCueBand = '200m' | '40m';
export type LiveAudioMode = 'voice' | 'chimes' | 'muted';

export interface VoiceGuidanceState {
  announcedTurnBands: Record<string, true>;
  wasOffRoute: boolean;
  wasWrongWay?: boolean;
  announcedClimbIndices: Record<number, true>;
  activeClimbIndex: number | null;
  activeClimbEndKm: number | null;
  announcedSummitIndices: Record<number, true>;
}

export interface VoiceCueEvaluationInput {
  language: 'de' | 'en';
  gpsStatus: 'acquiring' | 'active' | 'denied' | 'unavailable';
  progress: LiveTrackProgress | null;
  activeDetour: LiveDetourRoute | null;
  detourProgress: LiveDetourProgress | null;
  autoRerouteEnabled: boolean;
  climbPro: LiveClimbProState | null;
  prevState: VoiceGuidanceState;
  speedKmh?: number | null;
}

export type VoiceCueReason =
  | 'turn-warning'
  | 'turn-now'
  | 'off-route'
  | 'back-on-route'
  | 'wrong-way'
  | 'climb-approach'
  | 'climb-summit'
  | null;

export interface VoiceCueEvaluationResult {
  utterance: string | null;
  priority: 'high' | 'normal';
  reason: VoiceCueReason;
  nextState: VoiceGuidanceState;
}

export function createInitialVoiceGuidanceState(): VoiceGuidanceState {
  return {
    announcedTurnBands: {},
    wasOffRoute: false,
    wasWrongWay: false,
    announcedClimbIndices: {},
    activeClimbIndex: null,
    activeClimbEndKm: null,
    announcedSummitIndices: {}
  };
}

/**
 * Computes speed-adaptive distance bands for warning (~25s ahead) and action (~6.5s ahead) cues.
 * When speed is unknown/omitted, preserves classic 140–240m / 0–55m bands.
 */
export function computeVoiceCueBands(speedKmh?: number | null): {
  warningMinM: number;
  warningMaxM: number;
  actionMaxM: number;
} {
  if (typeof speedKmh !== 'number' || !Number.isFinite(speedKmh) || speedKmh <= 1) {
    return { warningMinM: 140, warningMaxM: 240, actionMaxM: 55 };
  }
  const speedMps = speedKmh / 3.6;
  const warningCenterM = Math.max(110, Math.min(380, Math.round(speedMps * 25)));
  const actionMaxM = Math.max(38, Math.min(95, Math.round(speedMps * 6.5)));
  return {
    warningMinM: Math.max(actionMaxM + 25, warningCenterM - 55),
    warningMaxM: warningCenterM + 55,
    actionMaxM
  };
}

function cleanSpeechText(raw: string | undefined | null): string {
  if (!raw) return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

function buildTurnPhrase(
  turn: LiveNextTurn,
  band: VoiceCueBand,
  language: 'de' | 'en',
  secondTurn?: LiveNextTurn | null
): string {
  const isEn = language === 'en';
  const dir: RouteTurnDirection = turn.cue.direction;
  const street = cleanSpeechText(turn.cue.streetName);
  const rawInstruction = cleanSpeechText(turn.cue.instruction);
  const action =
    rawInstruction ||
    formatTurnInstruction(dir, language, turn.cue.roundaboutExitCount);

  if (dir === 'arrive') {
    if (band === '40m') {
      return isEn ? 'You have reached the finish.' : 'Ziel erreicht.';
    }
    const roundedArrive = Math.max(100, Math.min(400, Math.round(turn.distanceToTurnM / 50) * 50));
    return isEn
      ? `In ${roundedArrive} meters, finish ahead.`
      : `In ${roundedArrive} Metern Ziel erreicht.`;
  }

  const streetSuffix =
    street && !action.toLowerCase().includes(street.toLowerCase())
      ? isEn
        ? ` onto ${street}`
        : ` auf ${street}`
      : '';

  // Chain immediate follow-up turn when within 120m of the primary maneuver
  let thenSuffix = '';
  if (
    secondTurn &&
    secondTurn.cue.direction !== 'straight' &&
    secondTurn.cue.direction !== 'start' &&
    secondTurn.distanceToTurnM - turn.distanceToTurnM <= 120
  ) {
    const nextAction =
      cleanSpeechText(secondTurn.cue.instruction) ||
      formatTurnInstruction(
        secondTurn.cue.direction,
        language,
        secondTurn.cue.roundaboutExitCount
      );
    if (nextAction) {
      thenSuffix = isEn
        ? `, then ${nextAction.charAt(0).toLowerCase()}${nextAction.slice(1)}`
        : `, danach ${nextAction}`;
    }
  }

  if (band === '40m') {
    return isEn
      ? `${action}${streetSuffix}${thenSuffix} now.`
      : `Jetzt ${action}${streetSuffix}${thenSuffix}.`;
  }

  const roundedDist = Math.max(100, Math.min(400, Math.round(turn.distanceToTurnM / 50) * 50));
  return isEn
    ? `In ${roundedDist} meters, ${action.charAt(0).toLowerCase()}${action.slice(1)}${streetSuffix}${thenSuffix}.`
    : `In ${roundedDist} Metern ${action}${streetSuffix}${thenSuffix}.`;
}

function buildClimbApproachPhrase(
  climbPro: LiveClimbProState,
  language: 'de' | 'en'
): string {
  const isEn = language === 'en';
  const distKm = (climbPro.totalDistanceM / 1000).toFixed(1);
  const grade = climbPro.avgGradientPct.toFixed(1);
  if (isEn) {
    return `Climb ahead: ${distKm} kilometers, ${grade} percent average grade.`;
  }
  return `Anstieg voraus: ${distKm.replace('.', ',')} Kilometer, ${grade.replace('.', ',')} Prozent Steigung.`;
}

function getTurnCueKey(turn: LiveNextTurn, isDetour: boolean): string {
  return `${isDetour ? 'detour' : 'track'}:${turn.cue.index}:${turn.cue.direction}:${Math.round(turn.cue.distFromStartKm * 100)}`;
}

/**
 * Pure, deterministic spoken cue evaluator for turn-by-turn navigation.
 * Deduplicates turn announcements across speed-adaptive warning and action bands,
 * chains immediate turn-after-next cues, and handles wrong-way, off-route, rejoin, and ClimbPro transitions.
 */
export function evaluateVoiceGuidanceCue(
  input: VoiceCueEvaluationInput
): VoiceCueEvaluationResult {
  const {
    language,
    gpsStatus,
    progress,
    activeDetour,
    detourProgress,
    autoRerouteEnabled,
    climbPro,
    prevState,
    speedKmh
  } = input;

  const nextState: VoiceGuidanceState = {
    announcedTurnBands: { ...prevState.announcedTurnBands },
    wasOffRoute: prevState.wasOffRoute,
    wasWrongWay: Boolean(prevState.wasWrongWay),
    announcedClimbIndices: { ...prevState.announcedClimbIndices },
    activeClimbIndex: prevState.activeClimbIndex,
    activeClimbEndKm: prevState.activeClimbEndKm,
    announcedSummitIndices: { ...prevState.announcedSummitIndices }
  };

  if (gpsStatus !== 'active' || !progress) {
    return { utterance: null, priority: 'normal', reason: null, nextState };
  }

  const isEn = language === 'en';
  const currentlyOffRoute = Boolean(progress.isOffRoute);
  const currentlyWrongWay = Boolean(progress.isWrongWay);

  // 1. Off-route / back-on-route transitions have top priority
  if (!prevState.wasOffRoute && currentlyOffRoute) {
    nextState.wasOffRoute = true;
    nextState.wasWrongWay = false;
    const utterance = autoRerouteEnabled
      ? isEn
        ? 'Off route. Recalculating.'
        : 'Strecke verlassen. Neuberechnung läuft.'
      : isEn
      ? 'Off route.'
      : 'Strecke verlassen.';
    return { utterance, priority: 'high', reason: 'off-route', nextState };
  }

  if (prevState.wasOffRoute && !currentlyOffRoute) {
    nextState.wasOffRoute = false;
    return {
      utterance: isEn ? 'Back on route.' : 'Zurück auf der Strecke.',
      priority: 'high',
      reason: 'back-on-route',
      nextState
    };
  }

  nextState.wasOffRoute = currentlyOffRoute;

  // 1b. Wrong-way alert on track
  if (!prevState.wasWrongWay && currentlyWrongWay && !activeDetour) {
    nextState.wasWrongWay = true;
    return {
      utterance: isEn
        ? 'Wrong direction. Please turn around.'
        : 'Falsche Richtung. Bitte wenden.',
      priority: 'high',
      reason: 'wrong-way',
      nextState
    };
  }
  nextState.wasWrongWay = currentlyWrongWay;

  // 2. Upcoming turn cues (detour maneuvers take priority while detour is active)
  const usingDetour = Boolean(activeDetour && detourProgress?.nextTurn);
  const nextTurn = usingDetour ? detourProgress!.nextTurn! : progress.nextTurn;
  const secondTurn = usingDetour
    ? detourProgress?.secondTurn ?? null
    : progress.secondTurn ?? null;

  const effectiveSpeedKmh =
    speedKmh !== undefined ? speedKmh : progress.smoothedSpeedKmh ?? null;
  const bands = computeVoiceCueBands(effectiveSpeedKmh);

  if (nextTurn && nextTurn.cue.direction !== 'start' && nextTurn.cue.direction !== 'straight') {
    const distM = nextTurn.distanceToTurnM;
    const cueKey = getTurnCueKey(nextTurn, usingDetour);

    if (distM >= 0 && distM <= bands.actionMaxM) {
      const bandKey = `${cueKey}:40m`;
      if (!nextState.announcedTurnBands[bandKey]) {
        nextState.announcedTurnBands[bandKey] = true;
        // Also suppress late warning for the same cue
        nextState.announcedTurnBands[`${cueKey}:200m`] = true;
        return {
          utterance: buildTurnPhrase(nextTurn, '40m', language, secondTurn),
          priority: 'high',
          reason: 'turn-now',
          nextState
        };
      }
    } else if (distM >= bands.warningMinM && distM <= bands.warningMaxM) {
      const bandKey = `${cueKey}:200m`;
      if (!nextState.announcedTurnBands[bandKey]) {
        nextState.announcedTurnBands[bandKey] = true;
        return {
          utterance: buildTurnPhrase(nextTurn, '200m', language, secondTurn),
          priority: 'normal',
          reason: 'turn-warning',
          nextState
        };
      }
    }
  }

  // 3. ClimbPro approach & summit announcements (only when on the main route)
  if (!usingDetour && !currentlyOffRoute) {
    const reachedActiveSummit =
      prevState.activeClimbIndex !== null &&
      prevState.activeClimbEndKm !== null &&
      !nextState.announcedSummitIndices[prevState.activeClimbIndex] &&
      progress.distanceCompletedKm >= prevState.activeClimbEndKm - 0.025 &&
      (!climbPro ||
        climbPro.climbIndex !== prevState.activeClimbIndex ||
        climbPro.distanceRemainingM <= 15);

    if (reachedActiveSummit && prevState.activeClimbIndex !== null) {
      nextState.announcedSummitIndices[prevState.activeClimbIndex] = true;
      const switchedToDifferentClimb =
        climbPro && climbPro.climbIndex !== prevState.activeClimbIndex;
      nextState.activeClimbIndex = switchedToDifferentClimb ? climbPro.climbIndex : null;
      nextState.activeClimbEndKm = switchedToDifferentClimb ? climbPro.endKm : null;
      return {
        utterance: isEn ? 'Summit reached.' : 'Gipfel erreicht.',
        priority: 'normal',
        reason: 'climb-summit',
        nextState
      };
    }

    if (climbPro) {
      if (climbPro.status === 'climbing') {
        nextState.activeClimbIndex = climbPro.climbIndex;
        nextState.activeClimbEndKm = climbPro.endKm;
      }
      if (!nextState.announcedClimbIndices[climbPro.climbIndex]) {
        nextState.announcedClimbIndices[climbPro.climbIndex] = true;
        return {
          utterance: buildClimbApproachPhrase(climbPro, language),
          priority: 'normal',
          reason: 'climb-approach',
          nextState
        };
      }
    } else {
      nextState.activeClimbIndex = null;
      nextState.activeClimbEndKm = null;
    }
  }

  return { utterance: null, priority: 'normal', reason: null, nextState };
}

let sharedAudioCtx: AudioContext | null = null;

function getNavigationAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new AudioCtor();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/**
 * Synthesizes clean, low-latency bike-computer chimes via Web Audio API.
 * Reliable on mobile browsers even when SpeechSynthesis is muted or unsupported.
 */
export function playNavigationChime(reason: VoiceCueReason): boolean {
  if (!reason) return false;
  const ctx = getNavigationAudioContext();
  if (!ctx) return false;

  const scheduleTone = (
    freqHz: number,
    startOffsetSec: number,
    durationSec: number,
    gainPeak = 0.14,
    type: OscillatorType = 'sine'
  ) => {
    const now = ctx.currentTime + startOffsetSec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqHz, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  };

  try {
    switch (reason) {
      case 'turn-warning':
        scheduleTone(660, 0, 0.14, 0.11);
        return true;
      case 'turn-now':
        scheduleTone(784, 0, 0.1, 0.14);
        scheduleTone(1046.5, 0.11, 0.16, 0.15);
        return true;
      case 'off-route':
      case 'wrong-way':
        scheduleTone(520, 0, 0.14, 0.16, 'triangle');
        scheduleTone(370, 0.16, 0.22, 0.16, 'triangle');
        return true;
      case 'back-on-route':
        scheduleTone(587.3, 0, 0.11, 0.12);
        scheduleTone(880, 0.11, 0.18, 0.13);
        return true;
      case 'climb-approach':
        scheduleTone(523.25, 0, 0.12, 0.11);
        scheduleTone(659.25, 0.13, 0.15, 0.11);
        return true;
      case 'climb-summit':
        scheduleTone(523.25, 0, 0.1, 0.12);
        scheduleTone(659.25, 0.1, 0.1, 0.12);
        scheduleTone(784, 0.2, 0.22, 0.14);
        return true;
      default:
        return false;
    }
  } catch {
    return false;
  }
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  );
}

function selectPreferredVoice(language: 'de' | 'en'): SpeechSynthesisVoice | null {
  if (!isSpeechSynthesisSupported()) return null;
  try {
    const voices = window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;
    const prefix = language === 'en' ? 'en' : 'de';
    const exactLocal = voices.find(
      (v) => v.lang.toLowerCase().startsWith(prefix) && v.localService
    );
    if (exactLocal) return exactLocal;
    const anyMatch = voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
    return anyMatch || null;
  } catch {
    return null;
  }
}

/**
 * Unlocks Web Speech API and Web Audio API inside a direct touch/click gesture (required on iOS Safari).
 */
export function unlockNavigationSpeech(): void {
  getNavigationAudioContext();
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.getVoices();
    const silent = new window.SpeechSynthesisUtterance(' ');
    silent.volume = 0;
    silent.rate = 2;
    window.speechSynthesis.speak(silent);
  } catch {
    // Ignore browser speech restrictions silently
  }
}

export function cancelNavigationSpeech(): void {
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore
  }
}

export function speakNavigationCue(text: string, language: 'de' | 'en'): boolean {
  const cleaned = cleanSpeechText(text);
  if (!cleaned || !isSpeechSynthesisSupported()) return false;
  try {
    window.speechSynthesis.cancel();
    const utterance = new window.SpeechSynthesisUtterance(cleaned);
    utterance.lang = language === 'en' ? 'en-US' : 'de-DE';
    utterance.rate = 1.02;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;
    const preferredVoice = selectPreferredVoice(language);
    if (preferredVoice) {
      utterance.voice = preferredVoice;
    }
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
