import { PlannedWeek, PlannedWorkout, WorkoutStep } from './trainingPlanEngine';
import { GarminExportTargetMode, GarminWorkoutExportOptions } from './garminWorkoutExporter';

export interface GarminConnectSportType {
  sportTypeId: 1 | 2;
  sportTypeKey: 'running' | 'cycling';
}

export interface GarminConnectStepType {
  stepTypeId: 1 | 2 | 3 | 4 | 5 | 6;
  stepTypeKey: 'warmup' | 'cooldown' | 'interval' | 'recovery' | 'rest' | 'repeat';
}

export interface GarminConnectEndCondition {
  conditionTypeId: 2 | 7;
  conditionTypeKey: 'time' | 'iterations';
}

export interface GarminConnectTargetType {
  workoutTargetTypeId: 1 | 2 | 4 | 6;
  workoutTargetTypeKey: 'no.target' | 'power.zone' | 'heart.rate.zone' | 'pace.zone';
}

export interface GarminConnectExecutableStepDTO {
  type: 'ExecutableStepDTO';
  stepId: null;
  stepOrder: number;
  childStepId: number | null;
  description: string | null;
  stepType: GarminConnectStepType;
  endCondition: { conditionTypeId: 2; conditionTypeKey: 'time' };
  endConditionValue: number;
  targetType: GarminConnectTargetType;
  targetValueOne: number | null;
  targetValueTwo: number | null;
  zoneNumber: null;
}

export interface GarminConnectRepeatGroupDTO {
  type: 'RepeatGroupDTO';
  stepId: null;
  stepOrder: number;
  stepType: { stepTypeId: 6; stepTypeKey: 'repeat' };
  childStepId: number;
  numberOfIterations: number;
  smartRepeat: false;
  endCondition: { conditionTypeId: 7; conditionTypeKey: 'iterations' };
  endConditionValue: number;
  workoutSteps: GarminConnectExecutableStepDTO[];
}

export type GarminConnectWorkoutStepDTO =
  | GarminConnectExecutableStepDTO
  | GarminConnectRepeatGroupDTO;

export interface GarminConnectWorkoutPayload {
  workoutName: string;
  description: string;
  sportType: GarminConnectSportType;
  estimatedDurationInSecs: number;
  workoutSegments: Array<{
    segmentOrder: 1;
    sportType: GarminConnectSportType;
    workoutSteps: GarminConnectWorkoutStepDTO[];
  }>;
}

export interface GarminConnectScheduledItem {
  date: string;
  dayLabel?: string;
  workout: GarminConnectWorkoutPayload;
}

export interface GarminConnectPasteBundle {
  source: 'GPX Route Master';
  version: 1;
  createdAt: string;
  items: GarminConnectScheduledItem[];
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const WEEKDAY_OFFSETS_FROM_MON: Record<string, number> = {
  mo: 0,
  mon: 0,
  montag: 0,
  di: 1,
  tue: 1,
  dienstag: 1,
  mi: 2,
  wed: 2,
  mittwoch: 2,
  do: 3,
  thu: 3,
  donnerstag: 3,
  fr: 4,
  fri: 4,
  freitag: 4,
  sa: 5,
  sat: 5,
  samstag: 5,
  so: 6,
  sun: 6,
  sonntag: 6,
};

export function formatLocalIsoDate(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getTodayIsoDate(ref?: Date): string {
  return formatLocalIsoDate(ref ? new Date(ref.getTime()) : new Date());
}

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function addDaysToIsoDate(isoDate: string, deltaDays: number): string {
  const safeBase = isValidIsoDate(isoDate) ? isoDate : getTodayIsoDate();
  const [y, m, d] = safeBase.split('-').map(Number);
  const dt = new Date(y, m - 1, d + Math.round(deltaDays));
  return formatLocalIsoDate(dt);
}

/**
 * Returns the Monday ISO date for the current week plus `weekOffset` weeks.
 */
export function getMondayIsoForWeekOffset(weekOffset = 0, ref?: Date): string {
  const now = ref ? new Date(ref.getTime()) : new Date();
  const localMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysSinceMonday = (localMidnight.getDay() + 6) % 7;
  localMidnight.setDate(localMidnight.getDate() - daysSinceMonday + Math.round(weekOffset) * 7);
  return formatLocalIsoDate(localMidnight);
}

export function resolveWeekdayDateFromMonday(
  mondayIso: string,
  dayLabel: string,
  fallbackIndex = 0
): string {
  const key = (dayLabel || '').trim().toLowerCase().replace(/\.$/, '');
  const offset =
    key in WEEKDAY_OFFSETS_FROM_MON
      ? WEEKDAY_OFFSETS_FROM_MON[key]
      : Math.max(0, Math.min(6, Math.round(fallbackIndex)));
  return addDaysToIsoDate(mondayIso, offset);
}

export function formatGermanShortDate(isoDate: string): string {
  if (!isValidIsoDate(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-');
  return `${d}.${m}.${y}`;
}

function inferGarminStepType(step: WorkoutStep): GarminConnectStepType {
  if (step.phase === 'warmup') return { stepTypeId: 1, stepTypeKey: 'warmup' };
  if (step.phase === 'cooldown') return { stepTypeId: 2, stepTypeKey: 'cooldown' };
  if (step.phase === 'recovery') return { stepTypeId: 4, stepTypeKey: 'recovery' };
  if (step.phase === 'work') return { stepTypeId: 3, stepTypeKey: 'interval' };

  const lower = (step.name || '').toLowerCase();
  if (
    lower.includes('warm') ||
    lower.includes('einlauf') ||
    lower.includes('einfahr') ||
    lower.includes('einroll')
  ) {
    return { stepTypeId: 1, stepTypeKey: 'warmup' };
  }
  if (lower.includes('cool') || lower.includes('auslauf') || lower.includes('ausfahr')) {
    return { stepTypeId: 2, stepTypeKey: 'cooldown' };
  }
  if (lower.includes('erhol') || lower.includes('regeneration') || lower.includes('locker')) {
    return { stepTypeId: 4, stepTypeKey: 'recovery' };
  }
  if (lower.includes('pause')) {
    return { stepTypeId: 5, stepTypeKey: 'rest' };
  }
  return { stepTypeId: 3, stepTypeKey: 'interval' };
}

interface GarminTargetSelection {
  targetType: GarminConnectTargetType;
  targetValueOne: number | null;
  targetValueTwo: number | null;
}

function resolveGarminConnectTarget(
  step: WorkoutStep,
  options: GarminWorkoutExportOptions,
  isRestStep = false
): GarminTargetSelection {
  const sport = options.sport;
  const mode: GarminExportTargetMode = options.targetMode || 'auto';
  const ftp = Math.max(80, Math.round(options.ftp || 250));
  const maxHr = Math.max(110, Math.round(options.maxHr || 185));
  const rhr = Math.max(35, Math.min(maxHr - 30, Math.round(options.rhr || 55)));

  const computePowerBounds = (): [number, number] | null => {
    if (isRestStep) {
      return [Math.round(ftp * 0.42), Math.round(ftp * 0.55)];
    }
    if (step.targetWattsRange) {
      const lo = Math.max(40, Math.round(step.targetWattsRange[0]));
      const hi = Math.max(lo + 5, Math.round(step.targetWattsRange[1]));
      return [lo, hi];
    }
    if (step.targetFtpPercent) {
      const mid = (ftp * step.targetFtpPercent) / 100;
      return [Math.max(40, Math.round(mid * 0.94)), Math.round(mid * 1.06)];
    }
    return null;
  };

  const computeHrBounds = (): [number, number] | null => {
    if (isRestStep) {
      const lo = Math.max(rhr, Math.round(rhr + (maxHr - rhr) * 0.45));
      const hi = Math.max(lo + 5, Math.round(rhr + (maxHr - rhr) * 0.58));
      return [lo, hi];
    }
    if (step.targetHrBpmRange) {
      const lo = Math.max(rhr, Math.round(step.targetHrBpmRange[0]));
      const hi = Math.min(maxHr, Math.max(lo + 2, Math.round(step.targetHrBpmRange[1])));
      return [lo, hi];
    }
    if (step.targetHrPercent) {
      const mid = (maxHr * step.targetHrPercent) / 100;
      return [Math.max(rhr, Math.round(mid * 0.94)), Math.min(maxHr, Math.round(mid * 1.06))];
    }
    return null;
  };

  // Garmin Connect pace.zone expects speed in meters/second with slower speed as targetValueOne
  const computePaceSpeedMps = (): [number, number] | null => {
    if (isRestStep || !step.targetPaceRangeSecKm) return null;
    const slowSecKm = Math.max(step.targetPaceRangeSecKm[0], step.targetPaceRangeSecKm[1], 160);
    const fastSecKm = Math.max(
      150,
      Math.min(step.targetPaceRangeSecKm[0], step.targetPaceRangeSecKm[1])
    );
    const slowerMps = Number((1000 / slowSecKm).toFixed(3));
    const fasterMps = Number((1000 / fastSecKm).toFixed(3));
    return slowerMps <= fasterMps ? [slowerMps, fasterMps] : [fasterMps, slowerMps];
  };

  const power = computePowerBounds();
  const hr = computeHrBounds();
  const paceMps = computePaceSpeedMps();

  if ((mode === 'power' || (mode === 'auto' && sport === 'cycling')) && power) {
    return {
      targetType: { workoutTargetTypeId: 2, workoutTargetTypeKey: 'power.zone' },
      targetValueOne: power[0],
      targetValueTwo: power[1],
    };
  }

  if ((mode === 'pace' || (mode === 'auto' && sport === 'running')) && paceMps) {
    return {
      targetType: { workoutTargetTypeId: 6, workoutTargetTypeKey: 'pace.zone' },
      targetValueOne: paceMps[0],
      targetValueTwo: paceMps[1],
    };
  }

  if (mode === 'pace' && isRestStep) {
    return {
      targetType: { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' },
      targetValueOne: null,
      targetValueTwo: null,
    };
  }

  if (hr) {
    return {
      targetType: { workoutTargetTypeId: 4, workoutTargetTypeKey: 'heart.rate.zone' },
      targetValueOne: hr[0],
      targetValueTwo: hr[1],
    };
  }

  if (power) {
    return {
      targetType: { workoutTargetTypeId: 2, workoutTargetTypeKey: 'power.zone' },
      targetValueOne: power[0],
      targetValueTwo: power[1],
    };
  }

  if (paceMps) {
    return {
      targetType: { workoutTargetTypeId: 6, workoutTargetTypeKey: 'pace.zone' },
      targetValueOne: paceMps[0],
      targetValueTwo: paceMps[1],
    };
  }

  return {
    targetType: { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' },
    targetValueOne: null,
    targetValueTwo: null,
  };
}

/**
 * Serializes a PlannedWorkout into Garmin Connect's native `workout-service` JSON schema.
 * Maintains strict depth-first sequential `stepOrder` numbering and valid RepeatGroupDTO linkage.
 */
export function buildGarminConnectWorkoutPayload(
  workout: PlannedWorkout,
  options: GarminWorkoutExportOptions
): GarminConnectWorkoutPayload {
  const sportType: GarminConnectSportType =
    options.sport === 'running'
      ? { sportTypeId: 1, sportTypeKey: 'running' }
      : { sportTypeId: 2, sportTypeKey: 'cycling' };

  const workoutSteps: GarminConnectWorkoutStepDTO[] = [];
  let nextStepOrder = 1;
  let nextChildGroupId = 1;
  let totalSeconds = 0;

  for (const step of workout.steps) {
    const reps = step.reps && step.reps > 1 ? Math.round(step.reps) : 1;
    const workSeconds = Math.max(10, Math.round(step.durationMinutes * 60));
    const workTarget = resolveGarminConnectTarget(step, options, false);

    if (reps > 1) {
      const repeatOrder = nextStepOrder++;
      const groupId = nextChildGroupId++;
      const children: GarminConnectExecutableStepDTO[] = [];

      children.push({
        type: 'ExecutableStepDTO',
        stepId: null,
        stepOrder: nextStepOrder++,
        childStepId: groupId,
        description: (step.name || 'Intervall').slice(0, 120),
        stepType: { stepTypeId: 3, stepTypeKey: 'interval' },
        endCondition: { conditionTypeId: 2, conditionTypeKey: 'time' },
        endConditionValue: workSeconds,
        targetType: workTarget.targetType,
        targetValueOne: workTarget.targetValueOne,
        targetValueTwo: workTarget.targetValueTwo,
        zoneNumber: null,
      });

      let restSeconds = 0;
      if (step.restDurationMinutes && step.restDurationMinutes > 0) {
        restSeconds = Math.max(5, Math.round(step.restDurationMinutes * 60));
        const restTarget = resolveGarminConnectTarget(step, options, true);
        children.push({
          type: 'ExecutableStepDTO',
          stepId: null,
          stepOrder: nextStepOrder++,
          childStepId: groupId,
          description: 'Erholung / Pause',
          stepType: { stepTypeId: 4, stepTypeKey: 'recovery' },
          endCondition: { conditionTypeId: 2, conditionTypeKey: 'time' },
          endConditionValue: restSeconds,
          targetType: restTarget.targetType,
          targetValueOne: restTarget.targetValueOne,
          targetValueTwo: restTarget.targetValueTwo,
          zoneNumber: null,
        });
      }

      totalSeconds += reps * (workSeconds + restSeconds);

      workoutSteps.push({
        type: 'RepeatGroupDTO',
        stepId: null,
        stepOrder: repeatOrder,
        stepType: { stepTypeId: 6, stepTypeKey: 'repeat' },
        childStepId: groupId,
        numberOfIterations: reps,
        smartRepeat: false,
        endCondition: { conditionTypeId: 7, conditionTypeKey: 'iterations' },
        endConditionValue: reps,
        workoutSteps: children,
      });
    } else {
      totalSeconds += workSeconds;
      workoutSteps.push({
        type: 'ExecutableStepDTO',
        stepId: null,
        stepOrder: nextStepOrder++,
        childStepId: null,
        description: (step.name || 'Block').slice(0, 120),
        stepType: inferGarminStepType(step),
        endCondition: { conditionTypeId: 2, conditionTypeKey: 'time' },
        endConditionValue: workSeconds,
        targetType: workTarget.targetType,
        targetValueOne: workTarget.targetValueOne,
        targetValueTwo: workTarget.targetValueTwo,
        zoneNumber: null,
      });
    }
  }

  const descriptionParts = [
    workout.description?.trim(),
    workout.fuelingSummary ? `Verpflegung: ${workout.fuelingSummary}` : '',
    workout.scientificBasis ? `Basis: ${workout.scientificBasis}` : '',
  ].filter(Boolean);

  return {
    workoutName: (workout.title || 'Garmin Training').trim().slice(0, 100),
    description: descriptionParts.join(' · ').slice(0, 500),
    sportType,
    estimatedDurationInSecs:
      totalSeconds > 0 ? totalSeconds : Math.max(60, Math.round(workout.estimatedDurationMin * 60)),
    workoutSegments: [
      {
        segmentOrder: 1,
        sportType,
        workoutSteps,
      },
    ],
  };
}

export function buildGarminConnectSingleBundle(
  workout: PlannedWorkout,
  dateIso: string,
  options: GarminWorkoutExportOptions
): GarminConnectPasteBundle {
  const safeDate = isValidIsoDate(dateIso) ? dateIso : getTodayIsoDate();
  return {
    source: 'GPX Route Master',
    version: 1,
    createdAt: new Date().toISOString(),
    items: [
      {
        date: safeDate,
        dayLabel: workout.dayLabel,
        workout: buildGarminConnectWorkoutPayload(workout, options),
      },
    ],
  };
}

export function buildGarminConnectWeekBundle(
  week: PlannedWeek,
  mondayIso: string,
  options: GarminWorkoutExportOptions
): GarminConnectPasteBundle {
  const safeMonday = isValidIsoDate(mondayIso) ? mondayIso : getMondayIsoForWeekOffset(0);
  const items: GarminConnectScheduledItem[] = week.workouts.map((wo, idx) => ({
    date: resolveWeekdayDateFromMonday(safeMonday, wo.dayLabel, idx),
    dayLabel: wo.dayLabel,
    workout: buildGarminConnectWorkoutPayload(wo, options),
  }));

  return {
    source: 'GPX Route Master',
    version: 1,
    createdAt: new Date().toISOString(),
    items,
  };
}

/**
 * Generates an inspectable, origin-guarded Console paste script that runs strictly
 * inside the user's already-authenticated `connect.garmin.com` browser session.
 */
export function generateGarminConnectConsoleSnippet(bundle: GarminConnectPasteBundle): string {
  const serialized = JSON.stringify(bundle);
  return `(async function () {
  if (location.protocol !== 'https:' || location.hostname !== 'connect.garmin.com') {
    console.error('[Garmin Import] Bitte zuerst auf https://connect.garmin.com einloggen und dort ausführen.');
    return;
  }
  const bundle = ${serialized};
  const items = Array.isArray(bundle && bundle.items) ? bundle.items : [];
  if (items.length === 0 || items.length > 21) {
    console.error('[Garmin Import] Ungültige Anzahl Workouts (erlaubt: 1–21).');
    return;
  }
  const readHeaders = () => {
    const h = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/plain, */*',
      'DI-Backend': 'connectapi.garmin.com',
      'NK': 'NT',
      'X-Requested-With': 'XMLHttpRequest'
    };
    const metaCsrf = document.querySelector('meta[name="csrf-token"]');
    if (metaCsrf && metaCsrf.getAttribute('content')) {
      h['connect-csrf-token'] = metaCsrf.getAttribute('content');
    }
    try {
      const rawTok = localStorage.getItem('token');
      if (rawTok) {
        const parsed = JSON.parse(rawTok);
        const access = parsed && (parsed.access_token || parsed.token);
        if (access) h['Authorization'] = 'Bearer ' + access;
      }
    } catch (_) {}
    return h;
  };
  const postJson = async (paths, body) => {
    let lastStatus = 0;
    for (const p of paths) {
      const res = await fetch(p, {
        method: 'POST',
        credentials: 'include',
        headers: readHeaders(),
        body: JSON.stringify(body)
      });
      if (res.ok) return res.json().catch(() => ({}));
      lastStatus = res.status;
      if (res.status !== 404) {
        const txt = await res.text().catch(() => '');
        throw new Error('HTTP ' + res.status + (txt ? ': ' + txt.slice(0, 140) : ''));
      }
    }
    throw new Error('Endpunkt nicht erreichbar (HTTP ' + lastStatus + ')');
  };
  let okCount = 0;
  for (const item of items) {
    if (!item || !item.workout || typeof item.workout.workoutName !== 'string' || !Array.isArray(item.workout.workoutSegments)) {
      console.error('[Garmin Import] Überspringe ungültigen Workout-Eintrag.');
      continue;
    }
    try {
      const created = await postJson(
        ['/gc-api/workout-service/workout', '/modern/proxy/workout-service/workout'],
        item.workout
      );
      const id = created && created.workoutId;
      if (id && item.date && /^\\d{4}-\\d{2}-\\d{2}$/.test(item.date)) {
        await postJson(
          ['/gc-api/workout-service/schedule/' + encodeURIComponent(String(id)), '/modern/proxy/workout-service/schedule/' + encodeURIComponent(String(id))],
          { date: item.date }
        );
      }
      okCount++;
      console.log('[Garmin Import] OK:', item.workout.workoutName, '->', item.date || 'Bibliothek', '(ID ' + (id || '-') + ')');
    } catch (err) {
      console.error('[Garmin Import] Fehler bei', item.workout.workoutName, err);
    }
  }
  console.log('[Garmin Import] Fertig:', okCount + '/' + items.length, 'Workouts angelegt & geplant.');
})();`;
}

/**
 * Generates a compact, origin-guarded `javascript:` bookmarklet that opens an inline
 * paste modal directly on `connect.garmin.com` using safe DOM APIs (no innerHTML).
 */
export function generateGarminConnectBookmarkletHref(): string {
  const code = `(function(){
if(location.protocol!=='https:'||location.hostname!=='connect.garmin.com'){alert('Bitte öffne zuerst https://connect.garmin.com (eingeloggt) und klicke dann erneut auf dieses Lesezeichen.');return;}
var existing=document.getElementById('gpxrm-garmin-paste-overlay');
if(existing){existing.remove();}
var overlay=document.createElement('div');
overlay.id='gpxrm-garmin-paste-overlay';
overlay.style.cssText='position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,0.62);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;';
var box=document.createElement('div');
box.style.cssText='width:100%;max-width:540px;background:#ffffff;color:#0f172a;border:1px solid #cbd5e1;border-radius:12px;padding:18px;box-shadow:0 20px 40px rgba(0,0,0,0.22);';
var head=document.createElement('div');
head.style.cssText='display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;';
var title=document.createElement('div');
title.textContent='Garmin Connect Workout-Import';
title.style.cssText='font-size:15px;font-weight:700;';
var closeBtn=document.createElement('button');
closeBtn.type='button';
closeBtn.textContent='Schließen';
closeBtn.style.cssText='border:1px solid #cbd5e1;background:#f8fafc;color:#334155;border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer;';
closeBtn.onclick=function(){overlay.remove();};
head.appendChild(title);
head.appendChild(closeBtn);
var hint=document.createElement('div');
hint.textContent='Füge das kopierte Training (oder die komplette Woche) unten ein und klicke auf Importieren.';
hint.style.cssText='font-size:12px;color:#475569;margin-bottom:10px;';
var ta=document.createElement('textarea');
ta.rows=8;
ta.placeholder='Strg+V / Cmd+V: Kopiertes Garmin-JSON hier einfügen...';
ta.style.cssText='width:100%;box-sizing:border-box;font-family:ui-monospace,SFMono-Regular,monospace;font-size:11px;padding:10px;border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc;color:#0f172a;margin-bottom:10px;';
var actions=document.createElement('div');
actions.style.cssText='display:flex;align-items:center;gap:8px;flex-wrap:wrap;';
var runBtn=document.createElement('button');
runBtn.type='button';
runBtn.textContent='In Garmin Connect importieren';
runBtn.style.cssText='border:none;background:#4f46e5;color:#ffffff;border-radius:8px;padding:8px 14px;font-size:12px;font-weight:600;cursor:pointer;';
var reloadBtn=document.createElement('button');
reloadBtn.type='button';
reloadBtn.textContent='Kalender neu laden';
reloadBtn.style.cssText='display:none;border:1px solid #cbd5e1;background:#ffffff;color:#0f172a;border-radius:8px;padding:8px 12px;font-size:12px;cursor:pointer;';
reloadBtn.onclick=function(){location.reload();};
var log=document.createElement('pre');
log.style.cssText='margin:10px 0 0;max-height:160px;overflow:auto;font-size:11px;font-family:ui-monospace,SFMono-Regular,monospace;background:#f1f5f9;color:#0f172a;padding:8px;border-radius:8px;white-space:pre-wrap;display:none;';
var addLog=function(line){log.style.display='block';log.textContent+=(log.textContent?'\\n':'')+line;};
var readHeaders=function(){
var h={'Content-Type':'application/json','Accept':'application/json, text/plain, */*','DI-Backend':'connectapi.garmin.com','NK':'NT','X-Requested-With':'XMLHttpRequest'};
var m=document.querySelector('meta[name="csrf-token"]');
if(m&&m.getAttribute('content')){h['connect-csrf-token']=m.getAttribute('content');}
try{var t=localStorage.getItem('token');if(t){var p=JSON.parse(t);var a=p&&(p.access_token||p.token);if(a)h['Authorization']='Bearer '+a;}}catch(e){}
return h;
};
var postJson=async function(paths,body){
var last=0;
for(var i=0;i<paths.length;i++){
var res=await fetch(paths[i],{method:'POST',credentials:'include',headers:readHeaders(),body:JSON.stringify(body)});
if(res.ok){return res.json().catch(function(){return {};});}
last=res.status;
if(res.status!==404){var txt=await res.text().catch(function(){return '';});throw new Error('HTTP '+res.status+(txt?': '+txt.slice(0,120):''));}
}
throw new Error('Endpunkt nicht erreichbar (HTTP '+last+')');
};
runBtn.onclick=async function(){
log.textContent='';
var raw=(ta.value||'').trim();
if(!raw){addLog('Bitte zuerst das kopierte JSON einfügen.');return;}
var parsed;
try{parsed=JSON.parse(raw);}catch(e){addLog('Ungültiges JSON. Bitte erneut aus dem Training-Tab kopieren.');return;}
var items=Array.isArray(parsed.items)?parsed.items:(parsed.workoutName?[{date:'',workout:parsed}]:[]);
if(!items.length){addLog('Keine Workouts im JSON gefunden.');return;}
if(items.length>21){addLog('Maximal 21 Workouts pro Import erlaubt.');return;}
runBtn.disabled=true;
runBtn.textContent='Importiere...';
var ok=0;
for(var i=0;i<items.length;i++){
var it=items[i];
if(!it||!it.workout||typeof it.workout.workoutName!=='string'||!Array.isArray(it.workout.workoutSegments)){addLog('Überspringe ungültigen Eintrag #'+(i+1));continue;}
try{
var created=await postJson(['/gc-api/workout-service/workout','/modern/proxy/workout-service/workout'],it.workout);
var id=created&&created.workoutId;
if(id&&it.date&&/^\\d{4}-\\d{2}-\\d{2}$/.test(it.date)){
await postJson(['/gc-api/workout-service/schedule/'+encodeURIComponent(String(id)),'/modern/proxy/workout-service/schedule/'+encodeURIComponent(String(id))],{date:it.date});
addLog('OK · '+it.date+' · '+it.workout.workoutName+' (geplant)');
}else{
addLog('OK · Bibliothek · '+it.workout.workoutName);
}
ok++;
}catch(err){
addLog('Fehler bei '+(it.workout&&it.workout.workoutName?it.workout.workoutName:'Workout')+': '+(err&&err.message?err.message:String(err)));
}
}
addLog('Fertig: '+ok+'/'+items.length+' Workouts übertragen.');
runBtn.disabled=false;
runBtn.textContent='In Garmin Connect importieren';
if(ok>0){reloadBtn.style.display='inline-block';}
};
actions.appendChild(runBtn);
actions.appendChild(reloadBtn);
box.appendChild(head);
box.appendChild(hint);
box.appendChild(ta);
box.appendChild(actions);
box.appendChild(log);
overlay.appendChild(box);
document.body.appendChild(overlay);
if(navigator.clipboard&&navigator.clipboard.readText){
navigator.clipboard.readText().then(function(txt){if(txt&&txt.trim().indexOf('{')===0){ta.value=txt;}}).catch(function(){});
}
ta.focus();
})();`;

  const singleLine = code
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('');

  return `javascript:${singleLine}`;
}

export function sanitizeGarminJsonFilename(title: string): string {
  const safe = (title || 'Workout')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/Ä/g, 'Ae')
    .replace(/Ö/g, 'Oe')
    .replace(/Ü/g, 'Ue')
    .replace(/ø/g, 'oe')
    .replace(/Ø/g, 'Oe')
    .replace(/ß/g, 'ss')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return `Garmin_${safe || 'Workout'}.json`;
}

function triggerJsonDownload(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Downloads a single native Garmin Connect Workout `.json` file (directly compatible
 * with Garmin Connect Chrome extensions such as "Share your Garmin Connect workout").
 */
export function downloadGarminConnectWorkoutJson(
  workout: PlannedWorkout,
  options: GarminWorkoutExportOptions
): void {
  const payload = buildGarminConnectWorkoutPayload(workout, options);
  triggerJsonDownload(payload, sanitizeGarminJsonFilename(workout.title));
}

/**
 * Downloads a scheduled week bundle `.json` containing all workouts and their ISO dates.
 */
export function downloadGarminConnectWeekJson(
  week: PlannedWeek,
  mondayIso: string,
  options: GarminWorkoutExportOptions
): void {
  const bundle = buildGarminConnectWeekBundle(week, mondayIso, options);
  const safeMonday = isValidIsoDate(mondayIso) ? mondayIso : getMondayIsoForWeekOffset(0);
  triggerJsonDownload(bundle, `Garmin_Woche_${week.weekNumber}_${safeMonday}.json`);
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    return false;
  }
  return false;
}
