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

export interface VoiceGuidanceState {
  announcedTurnBands: Record<string, true>;
  wasOffRoute: boolean;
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
}

export interface VoiceCueEvaluationResult {
  utterance: string | null;
  priority: 'high' | 'normal';
  reason: 'turn-warning' | 'turn-now' | 'off-route' | 'back-on-route' | 'climb-approach' | 'climb-summit' | null;
  nextState: VoiceGuidanceState;
}

export function createInitialVoiceGuidanceState(): VoiceGuidanceState {
  return {
    announcedTurnBands: {},
    wasOffRoute: false,
    announcedClimbIndices: {},
    activeClimbIndex: null,
    activeClimbEndKm: null,
    announcedSummitIndices: {}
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
  language: 'de' | 'en'
): string {
  const isEn = language === 'en';
  const dir: RouteTurnDirection = turn.cue.direction;
  const street = cleanSpeechText(turn.cue.streetName);
  const rawInstruction = cleanSpeechText(turn.cue.instruction);
  const action = rawInstruction || formatTurnInstruction(dir, language);

  if (dir === 'arrive') {
    if (band === '40m') {
      return isEn ? 'You have reached the finish.' : 'Ziel erreicht.';
    }
    return isEn ? 'In 200 meters, finish ahead.' : 'In 200 Metern Ziel erreicht.';
  }

  const streetSuffix =
    street && !action.toLowerCase().includes(street.toLowerCase())
      ? isEn
        ? ` onto ${street}`
        : ` auf ${street}`
      : '';

  if (band === '40m') {
    return isEn ? `${action}${streetSuffix} now.` : `Jetzt ${action}${streetSuffix}.`;
  }

  const roundedDist = Math.max(150, Math.min(250, Math.round(turn.distanceToTurnM / 50) * 50));
  return isEn
    ? `In ${roundedDist} meters, ${action.charAt(0).toLowerCase()}${action.slice(1)}${streetSuffix}.`
    : `In ${roundedDist} Metern ${action}${streetSuffix}.`;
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
 * Pure, deterministic spoken cue evaluator for mobile turn-by-turn navigation.
 * Deduplicates turn announcements across 200m warning and 40m action bands, plus
 * off-route/rejoin and ClimbPro approach/summit transitions.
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
    prevState
  } = input;

  const nextState: VoiceGuidanceState = {
    announcedTurnBands: { ...prevState.announcedTurnBands },
    wasOffRoute: prevState.wasOffRoute,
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

  // 1. Off-route / back-on-route transitions have top priority
  if (!prevState.wasOffRoute && currentlyOffRoute) {
    nextState.wasOffRoute = true;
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

  // 2. Upcoming turn cues (detour maneuvers take priority while detour is active)
  const usingDetour = Boolean(activeDetour && detourProgress?.nextTurn);
  const nextTurn = usingDetour ? detourProgress!.nextTurn! : progress.nextTurn;

  if (nextTurn && nextTurn.cue.direction !== 'start' && nextTurn.cue.direction !== 'straight') {
    const distM = nextTurn.distanceToTurnM;
    const cueKey = getTurnCueKey(nextTurn, usingDetour);

    if (distM >= 0 && distM <= 55) {
      const bandKey = `${cueKey}:40m`;
      if (!nextState.announcedTurnBands[bandKey]) {
        nextState.announcedTurnBands[bandKey] = true;
        // Also suppress late 200m warning for the same cue
        nextState.announcedTurnBands[`${cueKey}:200m`] = true;
        return {
          utterance: buildTurnPhrase(nextTurn, '40m', language),
          priority: 'high',
          reason: 'turn-now',
          nextState
        };
      }
    } else if (distM >= 140 && distM <= 240) {
      const bandKey = `${cueKey}:200m`;
      if (!nextState.announcedTurnBands[bandKey]) {
        nextState.announcedTurnBands[bandKey] = true;
        return {
          utterance: buildTurnPhrase(nextTurn, '200m', language),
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
 * Unlocks Web Speech API inside a direct mobile touch gesture (required on iOS Safari).
 */
export function unlockNavigationSpeech(): void {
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
