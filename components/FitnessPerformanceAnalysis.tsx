import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  X, Activity, Zap, Heart, TrendingUp, Calendar, Filter, Award, 
  Info, BarChart2, CheckCircle2, ChevronRight, ChevronDown, Play, Maximize2,
  Database, RefreshCw, Layers, Sparkles, Sliders, AlertTriangle,
  Upload, Target, Trash2, Plus, FileText, ShieldCheck
} from 'lucide-react';
import { 
  ResponsiveContainer, LineChart, Line, AreaChart, Area, BarChart, Bar,
  XAxis, YAxis, Tooltip, CartesianGrid, Legend, ReferenceLine, ScatterChart, Scatter
} from 'recharts';
import { getApiUrl, apiFetch } from '../utils/api';
import { parseGPX, isCyclingType, isRunningType, isStopWatchType } from '../utils/gpxUtils';
import { useAppPreferences } from '../utils/appSettings';
import {
  formatDistance,
  formatElevation,
  formatSpeed,
  formatPaceFromSecPerKm,
  formatWeight,
  speedUnit,
  getLocale
} from '../utils/units';
import { NumericProfileInput } from './NumericProfileInput';
import { estimateCriticalPowerFromBests } from '../utils/wbalEngine';
import { LoadSafetyProfileTab } from './analysis/LoadSafetyProfileTab';
import { calculateVdotFromEffort, type LongitudinalActivityInput } from '../utils/sportsMetricsEngine';
import { estimateFtpFromActivities } from '../utils/ftpEstimator';
import {
  generateAdaptiveTrainingPlan,
  type TrainingVitalsSnapshot,
  type TrainingGoalType,
  type PlannedWorkout
} from '../utils/trainingPlanEngine';
import {
  suggestDailyWorkout,
  getWorkoutStepVisuals,
  type DailySportChoice,
  type DailyTimeBudgetMin,
  type DailyFeelChoice
} from '../utils/dailyWorkoutEngine';
import {
  downloadWorkoutAsFit,
  downloadWorkoutAsTcx,
  downloadWorkoutAsZwo,
  type GarminExportTargetMode
} from '../utils/garminWorkoutExporter';
import { analyzeDualSportTrainingAdvice } from '../utils/dualSportTrainingAdvice';
import { DualSportCoachCards } from './analysis/DualSportCoachCards';

export type FitnessDashboardTab = 'ctl' | 'load_safety' | 'power' | 'zones' | 'activities' | 'goals';

interface FitnessPerformanceAnalysisProps {
  onClose?: () => void;
  userWeight: number;
  userAge: number;
  userMaxHr: number;
  ftp: number;
  onUpdateFtp?: (ftp: number) => void;
  onUpdateMaxHr?: (maxHr: number) => void;
  onUpdateWeight?: (weight: number) => void;
  onUpdateAge?: (age: number) => void;
  isEmbedded?: boolean;
  initialActivities?: GarminActivity[];
  rhrBaseline?: number;
  vitals?: TrainingVitalsSnapshot | null;
  initialTab?: FitnessDashboardTab;
}

interface GarminActivity {
  id: string;
  name: string;
  type: string;
  date: string;
  distance: number;
  duration: number;
  ascent?: number;
  descent?: number;
  calories?: number;
  avg_hr?: number;
  points_json?: string;
  description?: string;
  location?: string;
  powerTelemetry?: {
    hasPower: boolean;
    avgPower: number;
    maxPower: number;
    np: number;
    variabilityIndex: number;
    peaks: Record<number, number>;
  };
}

export default function FitnessPerformanceAnalysis({
  onClose,
  userWeight,
  userAge,
  userMaxHr: initialMaxHr,
  ftp: initialFtp,
  onUpdateFtp,
  onUpdateMaxHr,
  onUpdateWeight,
  onUpdateAge,
  isEmbedded = false,
  initialActivities,
  rhrBaseline,
  vitals,
  initialTab
}: FitnessPerformanceAnalysisProps) {
  const appPrefs = useAppPreferences();
  // Local adjustable sports metrics
  const [ftp, setFtp] = useState(initialFtp || 250);
  const [maxHr, setMaxHr] = useState(initialMaxHr || 185);
  const [rhr, setRhr] = useState<number>(rhrBaseline ?? appPrefs.rhrBaseline ?? 55);
  const [fetchedVitals, setFetchedVitals] = useState<TrainingVitalsSnapshot | null>(null);

  useEffect(() => {
    const resolved = rhrBaseline ?? appPrefs.rhrBaseline;
    if (resolved && Number.isFinite(resolved)) {
      setRhr(resolved);
    }
  }, [rhrBaseline, appPrefs.rhrBaseline]);

  const effectiveRhr = Math.max(30, Math.min(Math.max(45, maxHr - 35), rhr));
  const useKarvonen = maxHr > effectiveRhr + 30;
  const classifyHrZone = useCallback(
    (hrVal: number): number => {
      const ratio = useKarvonen
        ? (hrVal - effectiveRhr) / (maxHr - effectiveRhr)
        : hrVal / Math.max(1, maxHr);
      if (ratio < 0.60) return 0;
      if (ratio < 0.70) return 1;
      if (ratio < 0.80) return 2;
      if (ratio < 0.90) return 3;
      return 4;
    },
    [useKarvonen, effectiveRhr, maxHr]
  );

  const hasInitialActivities = Boolean(initialActivities && initialActivities.length > 0);
  const [activities, setActivities] = useState<GarminActivity[]>(() =>
    hasInitialActivities && initialActivities ? initialActivities : []
  );
  const [loading, setLoading] = useState(!hasInitialActivities);
  const [error, setError] = useState<string | null>(null);
  
  // UI filter states
  const [filterType, setFilterType] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAthletePopover, setShowAthletePopover] = useState(false);
  
  // Selected single activity for detail inspection
  const [selectedActivity, setSelectedActivity] = useState<GarminActivity | null>(null);
  const [activityPoints, setActivityPoints] = useState<any[]>([]);
  const [loadingPoints, setLoadingPoints] = useState(false);

  // Active sub-tabs in the science dashboard
  // "ctl" = CTL/ATL/TSB Fitness Model
  // "load_safety" = ACWR, Monotony & Strain, Longitudinal EF & Athlete Profile
  // "power" = Power Duration MMP Curve
  // "zones" = Training Zone Polarisation
  // "activities" = Detailed list
  // "goals" = Goals & Training Plan
  const [activeTab, setActiveTab] = useState<FitnessDashboardTab>(initialTab || 'ctl');

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  // Goal and Trainingsplan States
  const [goalType, setGoalType] = useState<TrainingGoalType>('marathon');
  const [goalName, setGoalName] = useState('Saison-Highlight');
  const [goalDistance, setGoalDistance] = useState<number>(42.2);
  const [goalElevation, setGoalElevation] = useState<number>(300);
  const [goalSport, setGoalSport] = useState<'running' | 'cycling'>('running');
  const [uploadedGpxTracks, setUploadedGpxTracks] = useState<any[]>([]);
  const [gpxLoading, setGpxLoading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [planDuration, setPlanDuration] = useState<4 | 8 | 12>(8);
  const [sessionsPerWeek, setSessionsPerWeek] = useState<'auto' | 3 | 4 | 5 | 6>('auto');
  const [useVitalsAdaptation, setUseVitalsAdaptation] = useState<boolean>(true);
  const [selectedWeekIndex, setSelectedWeekIndex] = useState<number>(0);
  const [historyAnalysisRange, setHistoryAnalysisRange] = useState<'1week' | '4weeks' | 'all'>('4weeks');
  const [performanceMetric, setPerformanceMetric] = useState<'speed' | 'hr' | 'both'>('both');
  const [dailySportChoice, setDailySportChoice] = useState<DailySportChoice>('auto');
  const [dailyTimeBudget, setDailyTimeBudget] = useState<DailyTimeBudgetMin>('auto');
  const [dailyFeel, setDailyFeel] = useState<DailyFeelChoice>('auto');
  const [exportTargetMode, setExportTargetMode] = useState<GarminExportTargetMode>('auto');
  const [selectedDailyOptionIdx, setSelectedDailyOptionIdx] = useState<number>(0);
  const [showGarminImportHint, setShowGarminImportHint] = useState<boolean>(false);

  useEffect(() => {
    if (isEmbedded || !onClose) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isEmbedded, onClose]);

  // Sync default presets when goalType changes
  useEffect(() => {
    if (goalType === '10k') {
      setGoalName('Mein 10K-Wettkampf');
      setGoalDistance(10.0);
      setGoalElevation(60);
      setGoalSport('running');
    } else if (goalType === 'marathon') {
      setGoalName('Mein Marathon');
      setGoalDistance(42.2);
      setGoalElevation(300);
      setGoalSport('running');
    } else if (goalType === 'halfmarathon') {
      setGoalName('Mein Halbmarathon');
      setGoalDistance(21.1);
      setGoalElevation(150);
      setGoalSport('running');
    } else if (goalType === 'granfondo') {
      setGoalName('Alpen-Gran Fondo / Radmarathon');
      setGoalDistance(135);
      setGoalElevation(2400);
      setGoalSport('cycling');
    } else if (goalType === 'tour') {
      setGoalName('Alpenpass-Herausforderung / Radtour');
      setGoalDistance(100);
      setGoalElevation(1500);
      setGoalSport('cycling');
    }
  }, [goalType]);

  // Handle Drag & Drop for GPX
  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      await processGpxFiles(Array.from(e.dataTransfer.files));
    }
  };

  const processGpxFiles = async (files: File[]) => {
    setGpxLoading(true);
    const loadedTracks: any[] = [];
    let addedDistance = 0;
    let addedElevation = 0;

    for (const file of files) {
      if (!file.name.toLowerCase().endsWith('.gpx')) continue;
      try {
        const text = await file.text();
        const parsed = await parseGPX(text, file.name);
        if (parsed) {
          loadedTracks.push({
            id: parsed.id,
            name: parsed.name || file.name.replace(/\.[^/.]+$/, ""),
            distance: parsed.distance,
            ascent: parsed.ascent,
            descent: parsed.descent,
            maxSlope: parsed.maxSlope,
            pointsCount: parsed.points.length
          });
          addedDistance += parsed.distance;
          addedElevation += parsed.ascent;
        }
      } catch (err) {
        console.error("Error reading GPX file for goal:", err);
      }
    }

    if (loadedTracks.length > 0) {
      setUploadedGpxTracks(prev => [...prev, ...loadedTracks]);
      // If first upload of custom tour, we can set values directly. Otherwise we add them.
      setGoalDistance(prev => {
        if (uploadedGpxTracks.length === 0) return parseFloat(addedDistance.toFixed(1));
        return parseFloat((prev + addedDistance).toFixed(1));
      });
      setGoalElevation(prev => {
        if (uploadedGpxTracks.length === 0) return Math.round(addedElevation);
        return Math.round(prev + addedElevation);
      });
      // Automatically toggle sport type if it detects activity type or long distance
      const hasCycling = loadedTracks.some(t => t.name.toLowerCase().includes('cycle') || t.name.toLowerCase().includes('bike') || t.distance > 30);
      if (hasCycling) {
        setGoalSport('cycling');
      } else {
        setGoalSport('running');
      }
    }
    setGpxLoading(false);
  };

  const handleGpxUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    await processGpxFiles(Array.from(files));
  };

  const removeUploadedTrack = (id: string) => {
    const trackToRemove = uploadedGpxTracks.find(t => t.id === id);
    if (!trackToRemove) return;
    setUploadedGpxTracks(prev => prev.filter(t => t.id !== id));
    setGoalDistance(prev => Math.max(0, parseFloat((prev - trackToRemove.distance).toFixed(1))));
    setGoalElevation(prev => Math.max(0, Math.round(prev - trackToRemove.ascent)));
  };

  // Sync initialActivities when provided by parent dashboard
  useEffect(() => {
    if (initialActivities && initialActivities.length > 0) {
      setActivities(initialActivities);
      setLoading(false);
    }
  }, [initialActivities]);

  const fetchHealthMetrics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch(getApiUrl("/api/health-metrics"));
      if (!response.ok) throw new Error("Konnte Daten nicht laden");
      const result = await response.json();
      if (result.success && result.data && result.data.activities) {
        setActivities(result.data.activities);
        const rhrRows = Array.isArray(result.data.rhr) ? result.data.rhr.filter((x: any) => Number(x?.rhr) > 0) : [];
        const sleepRows = Array.isArray(result.data.sleep) ? result.data.sleep.filter((x: any) => Number(x?.duration) > 0) : [];
        const stressRows = Array.isArray(result.data.stress) ? result.data.stress.filter((x: any) => Number.isFinite(Number(x?.avg_stress))) : [];
        const stepsRows = Array.isArray(result.data.steps) ? result.data.steps.filter((x: any) => Number(x?.steps) >= 0) : [];
        if (rhrRows.length > 0 || sleepRows.length > 0 || stressRows.length > 0) {
          const rhr30 = rhrRows.slice(-30);
          const rhr7 = rhrRows.slice(-7);
          const baseRhrVal =
            rhr30.length > 0
              ? rhr30.reduce((s: number, d: any) => s + Number(d.rhr), 0) / rhr30.length
              : effectiveRhr;
          const rhr7dDelta =
            rhr7.length > 0
              ? Number((rhr7.reduce((s: number, d: any) => s + Number(d.rhr), 0) / rhr7.length - baseRhrVal).toFixed(1))
              : null;
          const sleep7 = sleepRows.slice(-7);
          const sleepLatestRow = sleepRows.length > 0 ? sleepRows[sleepRows.length - 1] : null;
          const sleepHoursLatest =
            sleepLatestRow && Number(sleepLatestRow.duration) > 0
              ? Number((Number(sleepLatestRow.duration) / 60).toFixed(1))
              : null;
          const sleepScoreLatest =
            sleepLatestRow && Number(sleepLatestRow.sleep_score ?? sleepLatestRow.sleepScore) > 0
              ? Math.round(Number(sleepLatestRow.sleep_score ?? sleepLatestRow.sleepScore))
              : null;
          const sleepHoursAvg7d =
            sleep7.length > 0
              ? Number((sleep7.reduce((s: number, d: any) => s + Number(d.duration), 0) / sleep7.length / 60).toFixed(1))
              : null;
          const stress7 = stressRows.slice(-7);
          const stressLatestRow = stressRows.length > 0 ? stressRows[stressRows.length - 1] : null;
          const stressLatest =
            stressLatestRow && Number.isFinite(Number(stressLatestRow.avg_stress))
              ? Math.round(Number(stressLatestRow.avg_stress))
              : null;
          const stressAvg7d =
            stress7.length > 0
              ? Math.round(stress7.reduce((s: number, d: any) => s + Number(d.avg_stress), 0) / stress7.length)
              : null;
          const steps7 = stepsRows.slice(-7);
          const stepsAvg7d =
            steps7.length > 0
              ? Math.round(steps7.reduce((s: number, d: any) => s + Number(d.steps), 0) / steps7.length)
              : null;
          const rhrLatestVal = rhrRows.length > 0 ? Number(rhrRows[rhrRows.length - 1].rhr) : null;
          const rhrTodayDelta =
            rhrLatestVal !== null && Number.isFinite(baseRhrVal)
              ? Number((rhrLatestVal - baseRhrVal).toFixed(1))
              : null;
          setFetchedVitals({
            readinessScore: null,
            sleepHoursAvg7d,
            sleepScoreAvg7d: null,
            sleepHoursLatest,
            sleepScoreLatest,
            rhrLatest: rhrLatestVal,
            rhrBaseline: Math.round(baseRhrVal),
            rhr7dDelta,
            rhrTodayDelta,
            stressAvg7d,
            stressLatest,
            stepsAvg7d
          });
        }
      } else {
        throw new Error("Fehler beim Verarbeiten der Server-Antwort");
      }
    } catch (err: any) {
      console.error("Error loading activities for science:", err);
      setError(err.message || "Verbindung zum Server fehlgeschlagen");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!hasInitialActivities) {
      fetchHealthMetrics();
    }
  }, [hasInitialActivities, fetchHealthMetrics]);

  // Sync props to state if they change
  useEffect(() => {
    if (initialFtp) setFtp(initialFtp);
  }, [initialFtp]);

  useEffect(() => {
    if (initialMaxHr) setMaxHr(initialMaxHr);
  }, [initialMaxHr]);

  // Handle saving FTP / Max HR changes to parents
  const handleSaveFtp = (val: number) => {
    setFtp(val);
    if (onUpdateFtp) onUpdateFtp(val);
  };

  const handleSaveMaxHr = (val: number) => {
    setMaxHr(val);
    if (onUpdateMaxHr) onUpdateMaxHr(val);
  };

  // Detailed points loader for inspector (supports both inline points_json and lazy server fetch)
  useEffect(() => {
    const normalizeRawPoints = (raw: unknown[]): any[] => {
      if (!Array.isArray(raw)) return [];
      const stride = raw.length > 900 ? Math.ceil(raw.length / 900) : 1;
      const out: any[] = [];
      for (let i = 0; i < raw.length; i += stride) {
        const pt = raw[i];
        if (Array.isArray(pt)) {
          // Compact tuple: [lng, lat, ele?, hr?, power?, time?]
          out.push({
            lng: Number(pt[0]),
            lat: Number(pt[1]),
            ele: pt[2] !== undefined && pt[2] !== null ? Number(pt[2]) : undefined,
            hr: pt[3] !== undefined && pt[3] !== null ? Number(pt[3]) : undefined,
            power: pt[4] !== undefined && pt[4] !== null ? Number(pt[4]) : undefined,
            time: pt[5] ?? i
          });
        } else if (pt && typeof pt === 'object') {
          out.push(pt);
        }
      }
      return out;
    };

    if (!selectedActivity) {
      setActivityPoints([]);
      setLoadingPoints(false);
      return;
    }

    if (selectedActivity.points_json) {
      try {
        const parsed = JSON.parse(selectedActivity.points_json);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setActivityPoints(normalizeRawPoints(parsed));
          setLoadingPoints(false);
          return;
        }
      } catch (e) {
        console.error('Error parsing points_json direct:', e);
      }
    }

    const controller = new AbortController();
    setLoadingPoints(true);
    setActivityPoints([]);

    (async () => {
      try {
        const resp = await apiFetch(
          getApiUrl(`/api/activity-track-full?id=${encodeURIComponent(String(selectedActivity.id))}`),
          { signal: controller.signal }
        );
        if (!resp.ok) {
          if (!controller.signal.aborted) setActivityPoints([]);
          return;
        }
        const json = await resp.json();
        if (controller.signal.aborted) return;
        if (json?.success && json.points_json) {
          const parsed = typeof json.points_json === 'string' ? JSON.parse(json.points_json) : json.points_json;
          setActivityPoints(Array.isArray(parsed) ? normalizeRawPoints(parsed) : []);
        } else {
          setActivityPoints([]);
        }
      } catch (err: any) {
        if (err?.name !== 'AbortError' && !controller.signal.aborted) {
          setActivityPoints([]);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoadingPoints(false);
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [selectedActivity]);

  // Stage 1: Parse points_json & pre-compute heavy telemetry ONCE when activities change (independent of FTP / maxHr)
  const parsedActivitiesTelemetry = useMemo(() => {
    const peakDurations = [1, 5, 15, 60, 300, 480, 1200, 3600];
    return activities
      .filter(act => !isStopWatchType(act.type))
      .map(act => {
      let points: any[] = [];
      if (act.points_json) {
        try {
          const parsed = JSON.parse(act.points_json);
          if (Array.isArray(parsed)) points = parsed;
        } catch (e) {}
      }

      const powerSamples: number[] = [];
      const hrSamples: number[] = [];
      let powerSum = 0;
      let hrSum = 0;

      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        if (p?.power !== undefined && p?.power !== null && p.power >= 0) {
          const pw = Number(p.power);
          if (Number.isFinite(pw)) {
            powerSamples.push(pw);
            powerSum += pw;
          }
        }
        if (p?.hr !== undefined && p?.hr !== null && p.hr > 0) {
          const h = Number(p.hr);
          if (Number.isFinite(h)) {
            hrSamples.push(h);
            hrSum += h;
          }
        }
      }

      const safeDuration = Number.isFinite(Number(act.duration)) && Number(act.duration) > 0 ? Number(act.duration) : 0;
      const precomputedPower = act.powerTelemetry?.hasPower ? act.powerTelemetry : null;
      const hasPower = Boolean(precomputedPower) || powerSamples.length > 5;
      const hasHr = hrSamples.length > 5;
      const avgHrSampled = hrSamples.length > 0 ? hrSum / hrSamples.length : 0;

      let calculatedNp = 0;
      let calculatedVi = 1.0;
      const peaks: Record<number, number> = {};

      if (precomputedPower) {
        calculatedNp = precomputedPower.np;
        calculatedVi = precomputedPower.variabilityIndex || 1.0;
        for (const d of peakDurations) {
          const peakVal = precomputedPower.peaks?.[d];
          if (peakVal && peakVal > 0) {
            peaks[d] = peakVal;
          }
        }
      } else if (hasPower) {
        // Infer average sampling interval when client points are downsampled or smart-recorded
        const dtSec =
          points.length > 1 && safeDuration > 0
            ? Math.max(1, safeDuration / Math.max(1, points.length - 1))
            : 1;
        const windowSize = Math.max(1, Math.round(30 / dtSec));
        let rollSum = 0;
        let sum4th = 0;
        let rollCount = 0;
        const powers = new Float64Array(points.length);
        for (let i = 0; i < points.length; i++) {
          const pwr = Number(points[i]?.power) || 0;
          powers[i] = pwr;
          rollSum += pwr;
          if (i >= windowSize) {
            rollSum -= powers[i - windowSize];
          }
          if (i >= windowSize - 1 || points.length < windowSize) {
            const rolledAvg = rollSum / Math.min(windowSize, i + 1);
            sum4th += rolledAvg * rolledAvg * rolledAvg * rolledAvg;
            rollCount++;
          }
        }
        calculatedNp = rollCount > 0 ? Math.round(Math.pow(sum4th / rollCount, 0.25)) : 0;
        const avgPower = powerSum / powerSamples.length;
        calculatedVi = avgPower > 0 ? calculatedNp / avgPower : 1.0;

        // Sliding window peaks for Power Duration MMP (1s, 5s, 15s, 1m, 5m, 20m, 1h)
        for (const d of peakDurations) {
          const winPts = Math.max(1, Math.round(d / dtSec));
          if ((safeDuration < d * 0.9 && points.length < d) || powers.length < winPts) continue;
          let currentSum = 0;
          for (let i = 0; i < winPts; i++) currentSum += powers[i];
          let maxSum = currentSum;
          for (let i = winPts; i < powers.length; i++) {
            currentSum += powers[i] - powers[i - winPts];
            if (currentSum > maxSum) maxSum = currentSum;
          }
          peaks[d] = Math.round(maxSum / winPts);
        }
      }

      return {
        act,
        safeDuration,
        hasPower,
        hasHr,
        avgHrSampled,
        np: calculatedNp,
        variabilityIndex: calculatedVi,
        peaks,
        pointsCount: points.length,
        powerSamples,
        hrSamples
      };
    });
  }, [activities]);

  // Stage 2: Lightweight O(N) FTP & MaxHR metric calculation without re-parsing points_json
  const calculatedActivities = useMemo(() => {
    return parsedActivitiesTelemetry.map(entry => {
      const { act, safeDuration, hasPower, avgHrSampled, np, hrSamples } = entry;
      let calculatedTss = 0;
      let calculatedIf = 0.7;

      if (hasPower) {
        calculatedIf = ftp > 0 ? np / ftp : 0.7;
        calculatedTss = ftp > 0 ? ((safeDuration * np * calculatedIf) / (ftp * 3600)) * 100 : 60;
      } else if (act.avg_hr || hrSamples.length > 0) {
        // Karvonen HRR-based hrTSS approximation when RHR + MaxHR reserve is valid
        const avgHr = act.avg_hr || avgHrSampled;
        if (useKarvonen) {
          const hrrRatio = Math.max(0.25, Math.min(1.25, (avgHr - effectiveRhr) / (maxHr - effectiveRhr)));
          calculatedIf = hrrRatio / 0.85;
        } else {
          const lthr = maxHr * 0.85; // Est Lactate Threshold HR
          calculatedIf = lthr > 0 ? avgHr / lthr : 0.7;
        }
        const durationHours = safeDuration / 3600;
        // hrTSS estimate
        calculatedTss = durationHours * Math.pow(calculatedIf, 2) * 100;
      } else {
        // Default estimate based on type
        const isCycling = isCyclingType(act.type, act.name);
        const intensity = isCycling ? 45 : 65;
        calculatedTss = (safeDuration / 3600) * intensity;
      }

      const safeTss = Number.isFinite(calculatedTss) && calculatedTss >= 0 ? Math.round(calculatedTss) : 0;

      return {
        ...act,
        tss: safeTss,
        np,
        intensityFactor: calculatedIf,
        variabilityIndex: entry.variabilityIndex,
        hasPower,
        hasHr: entry.hasHr,
        peaks: entry.peaks,
        pointsCount: entry.pointsCount,
        powerSamples: entry.powerSamples,
        hrSamples
      };
    });
  }, [parsedActivitiesTelemetry, ftp, maxHr, effectiveRhr, useKarvonen]);

  // Overall sports distribution and breakdown
  const sportBreakdown = useMemo(() => {
    let cyclingTss = 0, runningTss = 0;
    let cyclingDist = 0, runningDist = 0;
    let cyclingCount = 0, runningCount = 0;
    let cyclingDuration = 0, runningDuration = 0;

    calculatedActivities.forEach(act => {
      if (isRunningType(act.type, act.name)) {
        runningCount++;
        runningTss += act.tss || 0;
        runningDist += act.distance || 0;
        runningDuration += act.duration || 0;
      } else if (isCyclingType(act.type, act.name)) {
        cyclingCount++;
        cyclingTss += act.tss || 0;
        cyclingDist += act.distance || 0;
        cyclingDuration += act.duration || 0;
      }
    });

    return {
      cyclingTss: Math.round(cyclingTss),
      runningTss: Math.round(runningTss),
      cyclingDist: parseFloat(cyclingDist.toFixed(1)),
      runningDist: parseFloat(runningDist.toFixed(1)),
      cyclingCount,
      runningCount,
      cyclingDuration,
      runningDuration
    };
  }, [calculatedActivities]);

  // Activities filtered by the active sport modality
  const sportFilteredActivities = useMemo(() => {
    return calculatedActivities.filter(act => {
      if (filterType === 'cycling') return isCyclingType(act.type, act.name);
      if (filterType === 'running') return isRunningType(act.type, act.name);
      return true;
    });
  }, [calculatedActivities, filterType]);

  // Strictly Garmin activities for Fitness & Gesundheit performance trends (no GPX library tracks)
  const combinedTrainings = useMemo(() => {
    const list: {
      id: string;
      name: string;
      type: string;
      date: string;
      distance: number;
      duration: number;
      avg_hr?: number;
      ascent?: number;
      isTrackLibraryItem: boolean;
    }[] = [];

    activities.forEach(act => {
      const isRun = isRunningType(act.type, act.name);
      const isBike = isCyclingType(act.type, act.name);
      if (filterType === 'cycling' && !isBike) return;
      if (filterType === 'running' && !isRun) return;

      list.push({
        id: act.id,
        name: act.name,
        type: act.type || (isRun ? 'running' : 'cycling'),
        date: act.date,
        distance: act.distance,
        duration: act.duration,
        avg_hr: act.avg_hr,
        ascent: act.ascent,
        isTrackLibraryItem: false
      });
    });

    return list;
  }, [activities, filterType]);

  // Performance Trend Data over the last 4 weeks (28 days relative to the latest session)
  const performanceTrendData = useMemo(() => {
    if (combinedTrainings.length === 0) return [];

    // Sort ascending by date, keeping only valid distance-bearing non-stopwatch sessions
    const sorted = [...combinedTrainings]
      .filter(t => t.date && t.distance > 0.05 && t.duration > 0 && !isStopWatchType(t.type))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (sorted.length === 0) return [];

    // Find the latest date in the set
    const latestDateStr = sorted[sorted.length - 1].date;
    const latestDate = new Date(latestDateStr);

    // Cutoff date is 28 days before latestDate
    const cutoffDate = new Date(latestDate);
    cutoffDate.setDate(cutoffDate.getDate() - 28);

    // Filter items in the last 4 weeks (28 days)
    const last4Weeks = sorted.filter(item => new Date(item.date) >= cutoffDate);

    return last4Weeks.map(item => {
      const speed = (item.distance * 3600) / item.duration; // in km/h
      
      // Pace: min/km
      const paceMinDec = item.distance > 0 ? (item.duration / 60) / item.distance : 0;
      let paceMin = Math.floor(paceMinDec);
      let paceSec = Math.round((paceMinDec - paceMin) * 60);
      if (paceSec === 60) {
        paceMin += 1;
        paceSec = 0;
      }
      const formattedPace = item.distance > 0 ? `${paceMin}:${paceSec < 10 ? '0' : ''}${paceSec}` : '-';

      return {
        id: item.id,
        name: item.name,
        date: item.date,
        formattedDate: new Date(item.date).toLocaleDateString(getLocale(appPrefs.language), { day: '2-digit', month: '2-digit' }),
        distance: parseFloat(item.distance.toFixed(1)),
        duration: item.duration,
        avg_hr: item.avg_hr || null,
        speed: parseFloat(speed.toFixed(1)),
        pace: parseFloat(paceMinDec.toFixed(2)),
        formattedPace,
        type: item.type,
        isTrack: item.isTrackLibraryItem
      };
    });
  }, [combinedTrainings]);

  // Performance trends statistics
  const performanceStats = useMemo(() => {
    if (performanceTrendData.length === 0) {
      return {
        avgSpeed: 0,
        avgPace: '--:--',
        avgPaceDecimal: 0,
        avgHr: 0,
        totalDistance: 0,
        workoutCount: 0,
        speedTrend: 'stable',
        paceTrend: 'stable',
        hrTrend: 'stable',
        efficiencyTrend: 'stable',
        efficiencyPercent: 0,
        speedDiff: 0,
        paceDiffSec: 0,
        hrDiff: 0,
        isPureRunning: filterType === 'running',
        isPureCycling: filterType === 'cycling'
      };
    }

    const workouts = performanceTrendData;
    const count = workouts.length;
    
    const distanceWorkouts = workouts.filter(w => w.distance > 0.05 && w.duration > 0);
    const totalDist = distanceWorkouts.reduce((sum, w) => sum + w.distance, 0);
    const totalDurationSec = distanceWorkouts.reduce((sum, w) => sum + w.duration, 0);
    const totalHr = workouts.filter(w => w.avg_hr).reduce((sum, w) => sum + (w.avg_hr || 0), 0);
    const hrCount = workouts.filter(w => w.avg_hr).length;
    
    const avgSpeed = totalDurationSec > 0 ? totalDist / (totalDurationSec / 3600) : 0;
    const avgHr = hrCount > 0 ? totalHr / hrCount : 0;

    // Distance-weighted running pace calculation
    const avgPaceDecimal = totalDist > 0 ? (totalDurationSec / 60) / totalDist : 0;
    let paceM = Math.floor(avgPaceDecimal);
    let paceS = Math.round((avgPaceDecimal - paceM) * 60);
    if (paceS === 60) {
      paceM += 1;
      paceS = 0;
    }
    const avgPaceFormatted = avgPaceDecimal > 0 ? `${paceM}:${paceS < 10 ? '0' : ''}${paceS}/km` : '--:--';

    // Divide into 2 halves for trend comparison: Recent 14 days and Previous 14 days
    const sorted = [...workouts].sort((a, b) => b.date.localeCompare(a.date));
    const latestDate = new Date(sorted[0].date);
    const midCutoff = new Date(latestDate);
    midCutoff.setDate(midCutoff.getDate() - 14);

    const recentHalf = workouts.filter(w => new Date(w.date) >= midCutoff);
    const previousHalf = workouts.filter(w => new Date(w.date) < midCutoff);

    let speedTrend = 'stable';
    let paceTrend = 'stable';
    let hrTrend = 'stable';
    let efficiencyTrend = 'stable';
    
    let speedDiff = 0;
    let paceDiffSec = 0;
    let hrDiff = 0;
    let efficiencyPercent = 0;

    if (recentHalf.length > 0 && previousHalf.length > 0) {
      const recentAvgSpeed = recentHalf.reduce((sum, w) => sum + w.speed, 0) / recentHalf.length;
      const prevAvgSpeed = previousHalf.reduce((sum, w) => sum + w.speed, 0) / previousHalf.length;
      
      speedDiff = recentAvgSpeed - prevAvgSpeed;
      if (speedDiff > 0.3) speedTrend = 'up';
      else if (speedDiff < -0.3) speedTrend = 'down';

      // Pace trend: faster running pace means lower min/km
      const recentAvgPace = recentHalf.reduce((sum, w) => sum + w.pace, 0) / recentHalf.length;
      const prevAvgPace = previousHalf.reduce((sum, w) => sum + w.pace, 0) / previousHalf.length;
      paceDiffSec = Math.round((recentAvgPace - prevAvgPace) * 60);
      if (paceDiffSec <= -3) paceTrend = 'faster'; // faster is improved
      else if (paceDiffSec >= 3) paceTrend = 'slower';

      const recentHrActs = recentHalf.filter(w => w.avg_hr);
      const prevHrActs = previousHalf.filter(w => w.avg_hr);

      if (recentHrActs.length > 0 && prevHrActs.length > 0) {
        const recentAvgHr = recentHrActs.reduce((sum, w) => sum + (w.avg_hr || 0), 0) / recentHrActs.length;
        const prevAvgHr = prevHrActs.reduce((sum, w) => sum + (w.avg_hr || 0), 0) / prevHrActs.length;
        
        hrDiff = recentAvgHr - prevAvgHr;
        if (hrDiff > 1.5) hrTrend = 'up';
        else if (hrDiff < -1.5) hrTrend = 'down';

        // Efficiency Factor = Speed / HR
        const recentEf = recentAvgSpeed / recentAvgHr;
        const prevEf = prevAvgSpeed / prevAvgHr;
        
        if (prevEf > 0) {
          efficiencyPercent = ((recentEf - prevEf) / prevEf) * 100;
          if (efficiencyPercent > 1) efficiencyTrend = 'up';
          else if (efficiencyPercent < -1) efficiencyTrend = 'down';
        }
      }
    }

    return {
      avgSpeed: parseFloat(avgSpeed.toFixed(1)),
      avgPace: avgPaceFormatted,
      avgPaceDecimal: parseFloat(avgPaceDecimal.toFixed(2)),
      avgHr: Math.round(avgHr),
      totalDistance: parseFloat(totalDist.toFixed(1)),
      workoutCount: count,
      speedTrend,
      paceTrend,
      hrTrend,
      efficiencyTrend,
      efficiencyPercent: parseFloat(efficiencyPercent.toFixed(1)),
      speedDiff: parseFloat(speedDiff.toFixed(1)),
      paceDiffSec,
      hrDiff: Math.round(hrDiff),
      isPureRunning: filterType === 'running',
      isPureCycling: filterType === 'cycling'
    };
  }, [performanceTrendData, filterType]);

  // Scientific Fitness Model (CTL / ATL / TSB) daily calculation (filtered by sport)
  const fitnessTrendData = useMemo(() => {
    const normalizeIsoDate = (raw: unknown): string | null => {
      if (typeof raw !== 'string') return null;
      const trimmed = raw.trim();
      if (!trimmed) return null;
      const prefixMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
      if (prefixMatch) {
        const d = new Date(`${prefixMatch[1]}T00:00:00Z`);
        return Number.isNaN(d.getTime()) ? null : prefixMatch[1];
      }
      const parsed = new Date(trimmed);
      return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
    };

    const sortedActs = sportFilteredActivities
      .map(act => ({
        date: normalizeIsoDate(act.date),
        tss: Number.isFinite(act.tss) && act.tss >= 0 ? act.tss : 0
      }))
      .filter((act): act is { date: string; tss: number } => Boolean(act.date))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (sortedActs.length === 0) return [];

    const firstDateStr = sortedActs[0].date;
    let lastDateStr = sortedActs[sortedActs.length - 1].date;
    for (const act of calculatedActivities) {
      const dStr = normalizeIsoDate(act.date);
      if (dStr && dStr > lastDateStr) {
        lastDateStr = dStr;
      }
    }
    const todayIsoStr = new Date().toISOString().slice(0, 10);
    if (todayIsoStr > lastDateStr) {
      lastDateStr = todayIsoStr;
    }

    const start = new Date(`${firstDateStr}T00:00:00Z`);
    const end = new Date(`${lastDateStr}T00:00:00Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return [];

    // 30 days buffer before first activity to let CTL ramp up
    start.setUTCDate(start.getUTCDate() - 30);

    const bufferCutoff = new Date(start);
    bufferCutoff.setUTCDate(bufferCutoff.getUTCDate() + 25);
    const bufferCutoffStr = bufferCutoff.toISOString().slice(0, 10);

    const dateList: string[] = [];
    const current = new Date(start);
    while (current <= end) {
      dateList.push(current.toISOString().slice(0, 10));
      current.setUTCDate(current.getUTCDate() + 1);
    }

    // Map of YYYY-MM-DD -> total TSS
    const dailyTssMap: Record<string, number> = {};
    dateList.forEach(d => { dailyTssMap[d] = 0; });

    sortedActs.forEach(act => {
      dailyTssMap[act.date] = (dailyTssMap[act.date] || 0) + act.tss;
    });

    // Run Banister EWMA Filter
    let ctl = 0;
    let atl = 0;

    const ctlLambda = Math.exp(-1 / 42);
    const atlLambda = Math.exp(-1 / 7);

    return dateList.map(date => {
      const tss = dailyTssMap[date] || 0;

      const prevCtl = ctl;
      const prevAtl = atl;

      ctl = prevCtl * ctlLambda + tss * (1 - ctlLambda);
      atl = prevAtl * atlLambda + tss * (1 - atlLambda);

      // TSB is Form at the start of the day (yesterday's balance); endTsb/endAcwr reflect today's completion
      const tsb = prevCtl - prevAtl;
      const endTsb = ctl - atl;

      // Acute to Chronic Workload Ratio (ACWR): Sweet spot is 0.8 - 1.3, danger > 1.5
      const acwr = prevCtl > 10 ? prevAtl / prevCtl : 1.0;
      const endAcwr = ctl > 10 ? atl / ctl : 1.0;

      // Format date for display (de-DE)
      const dObj = new Date(`${date}T12:00:00Z`);
      const formattedDate = dObj.toLocaleDateString(getLocale(appPrefs.language), { day: '2-digit', month: '2-digit' });

      return {
        date,
        formattedDate,
        tss: Math.round(tss),
        ctl: Math.round(ctl),
        atl: Math.round(atl),
        tsb: Math.round(tsb),
        acwr: parseFloat(acwr.toFixed(2)),
        endTsb: Math.round(endTsb),
        endAcwr: parseFloat(endAcwr.toFixed(2))
      };
    }).filter(d => d.date >= bufferCutoffStr);
  }, [sportFilteredActivities, calculatedActivities]);

  // Current Fitness values (post-today balance on last day in timeline)
  const currentFitness = useMemo(() => {
    if (fitnessTrendData.length === 0) return { ctl: 0, atl: 0, tsb: 0, acwr: 1.0 };
    const latest = fitnessTrendData[fitnessTrendData.length - 1];
    return {
      ...latest,
      tsb: latest.endTsb,
      acwr: latest.endAcwr
    };
  }, [fitnessTrendData]);

  const longitudinalActivities = useMemo<LongitudinalActivityInput[]>(() => {
    return calculatedActivities
      .filter((act) => Boolean(act.date) && !isStopWatchType(act.type))
      .map((act) => ({
        id: act.id,
        name: act.name,
        date: act.date,
        sport: isRunningType(act.type, act.name) ? 'running' : 'cycling',
        distanceKm: Number(act.distance) || 0,
        durationSec: Number(act.duration) || 0,
        ascentM: act.ascent,
        tss: act.tss || 0,
        avgHr: act.avg_hr ?? null,
        avgPower: act.powerTelemetry?.avgPower ?? null,
        normalizedPower: act.hasPower ? act.np : null,
        peaks: act.hasPower ? act.peaks : null
      }));
  }, [calculatedActivities]);

  // All-time Power Curve Peak Values (filtered by sport)
  const allTimePowerCurve = useMemo(() => {
    const durations = [1, 5, 15, 60, 300, 1200, 3600];
    const maxPeaks: Record<number, { power: number; activityName: string; date: string; isRun: boolean }> = {};
    
    durations.forEach(d => {
      maxPeaks[d] = { power: 0, activityName: '', date: '', isRun: false };
    });

    sportFilteredActivities.forEach(act => {
      if (!act.hasPower || !act.peaks) return;
      const isRun = isRunningType(act.type, act.name);
      durations.forEach(d => {
        const val = act.peaks[d] || 0;
        if (val > maxPeaks[d].power) {
          maxPeaks[d] = {
            power: val,
            activityName: act.name,
            date: act.date,
            isRun
          };
        }
      });
    });

    return durations.map(d => {
      let label = `${d}s`;
      if (d === 60) label = "1m";
      if (d === 300) label = "5m";
      if (d === 1200) label = "20m";
      if (d === 3600) label = "1h";

      const peakInfo = maxPeaks[d];
      const safeWeight = Math.max(30, userWeight || 75);
      const relPower = peakInfo.power / safeWeight;

      return {
        duration: d,
        label,
        power: peakInfo.power,
        relPower: parseFloat(relPower.toFixed(2)),
        activityName: peakInfo.activityName || 'Keine Daten',
        date: peakInfo.date ? new Date(peakInfo.date).toLocaleDateString(getLocale(appPrefs.language)) : '',
        isRun: peakInfo.isRun
      };
    });
  }, [sportFilteredActivities, userWeight]);

  // Critical Power (CP) & W' (Anaerobic Work Capacity) Monod-Scherrer Regression Model
  const cpModel = useMemo(() => {
    const bests = allTimePowerCurve
      .filter(p => p.power > 0)
      .map(p => ({ durationSec: p.duration, label: p.label, watts: p.power }));
    return estimateCriticalPowerFromBests(bests, ftp || 220, userWeight || 75);
  }, [allTimePowerCurve, ftp, userWeight]);

  // Overall training polarization & zones aggregation
  const trainingZonesAggr = useMemo(() => {
    const isRunningView = filterType === 'running';
    const safeFtp = Math.max(50, ftp || 250);
    
    // Heart Rate Zones (Z1-Z5 based on user max HR)
    const hrZonesSeconds = [0, 0, 0, 0, 0];

    // Power Zones: 5 zones for Running (Vance model), 7 zones for Cycling (Coggan model)
    const pwrZonesSeconds = isRunningView ? [0, 0, 0, 0, 0] : [0, 0, 0, 0, 0, 0, 0];

    sportFilteredActivities.forEach(act => {
      const hrSamples: number[] = act.hrSamples || [];
      const powerSamples: number[] = act.powerSamples || [];
      const isRun = isRunningType(act.type, act.name);
      // Never mix running wrist-power watts into Cycling Coggan 7-zone buckets
      const includePowerZones = isRunningView || !isRun;

      // If no points, split overall duration proportionally
      if (act.pointsCount === 0) {
        if (act.avg_hr) {
          hrZonesSeconds[classifyHrZone(act.avg_hr)] += act.duration;
        }
        if (includePowerZones && act.hasPower && act.np) {
          const pwr = act.np;
          const ratio = pwr / safeFtp;
          if (isRunningView || isRun) {
            let zIdx = 0;
            if (ratio < 0.80) zIdx = 0;
            else if (ratio < 0.90) zIdx = 1;
            else if (ratio < 1.00) zIdx = 2;
            else if (ratio < 1.15) zIdx = 3;
            else zIdx = 4;
            pwrZonesSeconds[Math.min(zIdx, pwrZonesSeconds.length - 1)] += act.duration;
          } else {
            let zoneIdx = 0;
            if (ratio < 0.55) zoneIdx = 0;
            else if (ratio < 0.75) zoneIdx = 1;
            else if (ratio < 0.90) zoneIdx = 2;
            else if (ratio < 1.05) zoneIdx = 3;
            else if (ratio < 1.20) zoneIdx = 4;
            else if (ratio < 1.50) zoneIdx = 5;
            else zoneIdx = 6;
            pwrZonesSeconds[Math.min(zoneIdx, pwrZonesSeconds.length - 1)] += act.duration;
          }
        }
        return;
      }

      // Iterate compact HR and Power numeric arrays directly (with summary fallback when stream lacks HR)
      if (hrSamples.length > 0) {
        const dt = act.duration > 0 ? act.duration / hrSamples.length : 1;
        for (let i = 0; i < hrSamples.length; i++) {
          hrZonesSeconds[classifyHrZone(hrSamples[i])] += dt;
        }
      } else if (act.avg_hr) {
        hrZonesSeconds[classifyHrZone(act.avg_hr)] += act.duration;
      }

      if (includePowerZones && powerSamples.length > 0) {
        const dt = act.duration > 0 ? act.duration / powerSamples.length : 1;
        const maxZIdx = pwrZonesSeconds.length - 1;
        if (isRunningView || isRun) {
          for (let i = 0; i < powerSamples.length; i++) {
            const ratio = powerSamples[i] / safeFtp;
            let zIdx = 0;
            if (ratio < 0.80) zIdx = 0;
            else if (ratio < 0.90) zIdx = 1;
            else if (ratio < 1.00) zIdx = 2;
            else if (ratio < 1.15) zIdx = 3;
            else zIdx = 4;
            pwrZonesSeconds[Math.min(zIdx, maxZIdx)] += dt;
          }
        } else {
          for (let i = 0; i < powerSamples.length; i++) {
            const ratio = powerSamples[i] / safeFtp;
            let zoneIdx = 0;
            if (ratio < 0.55) zoneIdx = 0;
            else if (ratio < 0.75) zoneIdx = 1;
            else if (ratio < 0.90) zoneIdx = 2;
            else if (ratio < 1.05) zoneIdx = 3;
            else if (ratio < 1.20) zoneIdx = 4;
            else if (ratio < 1.50) zoneIdx = 5;
            else zoneIdx = 6;
            pwrZonesSeconds[Math.min(zoneIdx, maxZIdx)] += dt;
          }
        }
      }
    });

    const hrTotal = hrZonesSeconds.reduce((a, b) => a + b, 0);
    const pwrTotal = pwrZonesSeconds.reduce((a, b) => a + b, 0);

    const hrBound = (pct: number) =>
      useKarvonen
        ? Math.round(effectiveRhr + (maxHr - effectiveRhr) * pct)
        : Math.round(maxHr * pct);
    const hrModeTag = useKarvonen ? 'HRR' : 'HFmax';
    const hrLabels = [
      `Z1 Kompensation <60% ${hrModeTag} (<${hrBound(0.60)} bpm)`,
      `Z2 Grundlagen 1 60–70% ${hrModeTag} (${hrBound(0.60)}–${hrBound(0.70)} bpm)`,
      `Z3 Grundlagen 2 70–80% ${hrModeTag} (${hrBound(0.70)}–${hrBound(0.80)} bpm)`,
      `Z4 Entwicklungsbereich 80–90% ${hrModeTag} (${hrBound(0.80)}–${hrBound(0.90)} bpm)`,
      `Z5 Spitzenbereich >90% ${hrModeTag} (>${hrBound(0.90)} bpm)`
    ];

    const cyclingPwrLabels = [
      'Z1 Aktive Erholung <55%',
      'Z2 Ausdauer 56-75%',
      'Z3 Tempo 76-90%',
      'Z4 Laktatschwelle 91-105%',
      'Z5 VO2max 106-120%',
      'Z6 Anaerobe Kapazität 121-150%',
      'Z7 Neuromuskuläre Kraft >150%'
    ];

    const runningPwrLabels = [
      'Z1 Reg./Grundlage <80% rFTPw',
      'Z2 Aerobe Ausdauer 80-89%',
      'Z3 Schwellenleistung 90-100%',
      'Z4 Intervall-Power 101-115%',
      'Z5 Maximalpower >115%'
    ];

    const pwrLabels = isRunningView ? runningPwrLabels : cyclingPwrLabels;

    const hrData = hrZonesSeconds.map((secs, idx) => ({
      name: hrLabels[idx],
      percent: hrTotal > 0 ? parseFloat(((secs / hrTotal) * 100).toFixed(1)) : 0,
      hours: parseFloat((secs / 3600).toFixed(1))
    }));

    const pwrData = pwrZonesSeconds.map((secs, idx) => ({
      name: pwrLabels[idx] || `Z${idx + 1}`,
      percent: pwrTotal > 0 ? parseFloat(((secs / pwrTotal) * 100).toFixed(1)) : 0,
      hours: parseFloat((secs / 3600).toFixed(1))
    }));

    let classification = "Mischtraining / Nicht klassifiziert";
    if (hrTotal > 0) {
      const lowIntensityPct = hrData[0].percent + hrData[1].percent;
      const midIntensityPct = hrData[2].percent;
      const highIntensityPct = hrData[3].percent + hrData[4].percent;

      if (lowIntensityPct > 70 && highIntensityPct > 10 && midIntensityPct < 15) {
        classification = "Polarisiert (Optimal für aerobe Kapazität)";
      } else if (lowIntensityPct > 60 && midIntensityPct > highIntensityPct) {
        classification = "Pyramidal (Klassischer Strukturaufbau)";
      } else if (midIntensityPct + highIntensityPct > 50) {
        classification = "Schwellentraining (Viel Sweetspot & Tempo)";
      }
    }

    return { hrData, pwrData, classification, isRunningView };
  }, [sportFilteredActivities, maxHr, ftp, filterType, classifyHrZone, effectiveRhr, useKarvonen]);

  // Form (TSB) classification feedback
  const formStatus = useMemo(() => {
    const tsb = currentFitness.tsb;
    if (tsb > 10) return {
      label: 'Frisch (Saisonhöhepunkt)',
      color: 'text-emerald-500 bg-emerald-50 dark:bg-emerald-950/20 border-emerald-100 dark:border-emerald-900/30',
      desc: 'Hervorragender Status für Wettkämpfe oder Bestzeitversuche. Dein Körper ist erholt und voll leistungsfähig.'
    };
    if (tsb >= -10 && tsb <= 10) return {
      label: 'Übergang / Regeneration',
      color: 'text-blue-500 bg-blue-50 dark:bg-blue-950/20 border-blue-100 dark:border-blue-900/30',
      desc: 'Ausgeglichener Trainingsreiz. Ideal für Erhaltungsreize oder den sanften Einstieg in eine neue Belastungsphase.'
    };
    if (tsb < -10 && tsb >= -30) return {
      label: 'Optimaler Trainingsreiz',
      color: 'text-amber-500 bg-amber-50 dark:bg-amber-950/20 border-amber-100 dark:border-amber-900/30',
      desc: 'Hervorragende Belastungsphase (Überlastungsreiz). Hier findet die eigentliche Superkompensation und Fitnesssteigerung statt.'
    };
    return {
      label: 'Überlastung / Erschöpfung',
      color: 'text-rose-500 bg-rose-50 dark:bg-rose-950/20 border-rose-100 dark:border-rose-900/30',
      desc: 'Hohes Risiko für Übertraining oder Verletzungen! Schiebe dringend aktive Regenerationstage oder eine Entlastungswoche ein.'
    };
  }, [currentFitness.tsb]);

  // List filter logic
  const filteredActivitiesList = useMemo(() => {
    return calculatedActivities.filter(act => {
      const typeMatch = filterType === 'all' || 
        (filterType === 'cycling' && isCyclingType(act.type, act.name)) ||
        (filterType === 'running' && isRunningType(act.type, act.name));
      
      const searchMatch = searchQuery.trim() === '' || 
        act.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (act.location && act.location.toLowerCase().includes(searchQuery.toLowerCase()));

      return typeMatch && searchMatch;
    });
  }, [calculatedActivities, filterType, searchQuery]);

  const resolvedVitals = vitals ?? fetchedVitals;

  // Multi-method auto FTP estimate from synced activities
  const ftpEstimation = useMemo(() => {
    return estimateFtpFromActivities(calculatedActivities, {
      userWeightKg: userWeight || 75,
      bikeWeightKg: appPrefs.bikeWeight ?? 8.5,
      lookbackDays: 90
    });
  }, [calculatedActivities, userWeight, appPrefs.bikeWeight]);

  // Rich Activity & Performance Background Profiler (Feeds the Adaptive Trainingsplan)
  const activityProfile = useMemo(() => {
    if (!calculatedActivities || calculatedActivities.length === 0) {
      return {
        avgWeeklySessions: 0,
        avgWeeklyDistance: 0,
        avgWeeklyDuration: 0,
        avgWeeklyAscentM: 0,
        longestSessionDistanceKm: 0,
        longestSessionDurationMin: 0,
        recentAvgCyclingSpeedKmh: null as number | null,
        recentAvgRunningPaceSecKm: null as number | null,
        estimatedVdot: null as number | null,
        recentMonotony: null as number | null,
        hasRecentRunning: false,
        hasRecentCycling: false,
        isTrained: false,
        filteredCount: 0,
        historyRangeLabel: 'Ganze Historie'
      };
    }

    const allDates = calculatedActivities
      .map((a) => new Date(a.date).getTime())
      .filter((ms) => Number.isFinite(ms));
    const latestDateMs = allDates.length > 0 ? Math.max(...allDates) : Date.now();

    let filtered = calculatedActivities;
    let diffWeeks = 4;
    let rangeLabel = 'Letzte 4 Wochen';

    if (historyAnalysisRange === '1week') {
      const cutoff = latestDateMs - 7 * 24 * 60 * 60 * 1000;
      filtered = calculatedActivities.filter((a) => new Date(a.date).getTime() >= cutoff);
      diffWeeks = 1;
      rangeLabel = 'Letzte 1 Woche';
    } else if (historyAnalysisRange === '4weeks') {
      const cutoff = latestDateMs - 28 * 24 * 60 * 60 * 1000;
      filtered = calculatedActivities.filter((a) => new Date(a.date).getTime() >= cutoff);
      diffWeeks = 4;
      rangeLabel = 'Letzte 4 Wochen';
    } else {
      const minDate = allDates.length > 0 ? Math.min(...allDates) : latestDateMs - 7 * 86400000;
      const diffDays = Math.max(7, (latestDateMs - minDate) / (1000 * 60 * 60 * 24));
      diffWeeks = diffDays / 7;
      rangeLabel = 'Ganze Historie';
    }

    const newestFirstActivities = [...calculatedActivities].sort((a, b) =>
      String(b.date || '').localeCompare(String(a.date || ''))
    );

    if (filtered.length === 0) {
      filtered = newestFirstActivities.slice(0, 3);
      const dates = filtered.map((a) => new Date(a.date).getTime()).filter((ms) => Number.isFinite(ms));
      const minDate = dates.length > 0 ? Math.min(...dates) : latestDateMs - 7 * 86400000;
      const maxDate = dates.length > 0 ? Math.max(...dates) : latestDateMs;
      const diffDays = Math.max(7, (maxDate - minDate) / (1000 * 60 * 60 * 24));
      diffWeeks = diffDays / 7;
    }

    const totalSessions = filtered.length;
    const totalDistance = filtered.reduce((sum, a) => sum + (a.distance || 0), 0);
    const totalDuration = filtered.reduce((sum, a) => sum + (a.duration || 0), 0) / 3600;
    const totalAscent = filtered.reduce((sum, a) => sum + (a.ascent || 0), 0);

    const hasRecentRunning = filtered.some((a) => isRunningType(a.type, a.name));
    const hasRecentCycling = filtered.some((a) => isCyclingType(a.type, a.name));

    const goalMatched = filtered.filter((a) =>
      goalSport === 'running' ? isRunningType(a.type, a.name) : isCyclingType(a.type, a.name)
    );
    const longestPool = goalMatched.length > 0 ? goalMatched : filtered;
    const longestSessionDistanceKm = longestPool.reduce(
      (max, a) => Math.max(max, Number(a.distance) || 0),
      0
    );
    const longestSessionDurationMin = Math.round(
      longestPool.reduce((max, a) => Math.max(max, Number(a.duration) || 0), 0) / 60
    );

    const cyclingSpeeds = newestFirstActivities
      .filter((a) => isCyclingType(a.type, a.name) && (a.distance || 0) >= 5 && (a.duration || 0) >= 900)
      .slice(0, 25)
      .map((a) => Number(a.distance) / (Number(a.duration) / 3600))
      .filter((s) => Number.isFinite(s) && s >= 10 && s <= 48)
      .sort((a, b) => a - b);
    const recentAvgCyclingSpeedKmh =
      cyclingSpeeds.length > 0 ? Number(cyclingSpeeds[Math.floor(cyclingSpeeds.length / 2)].toFixed(1)) : null;

    const runActs = newestFirstActivities.filter(
      (a) => isRunningType(a.type, a.name) && (a.distance || 0) >= 2 && (a.duration || 0) >= 600
    );
    const runningPaces = runActs
      .slice(0, 20)
      .map((a) => Number(a.duration) / Number(a.distance))
      .filter((p) => Number.isFinite(p) && p >= 180 && p <= 650)
      .sort((a, b) => a - b);
    const recentAvgRunningPaceSecKm =
      runningPaces.length > 0 ? Math.round(runningPaces[Math.floor(runningPaces.length / 2)]) : null;

    let bestVdot: number | null = null;
    for (const rAct of runActs.slice(0, 30)) {
      if (Number(rAct.distance) >= 3 && Number(rAct.duration) >= 720) {
        const vdot = calculateVdotFromEffort(Number(rAct.distance) * 1000, Number(rAct.duration));
        if (vdot && (!bestVdot || vdot > bestVdot)) {
          bestVdot = vdot;
        }
      }
    }

    // Recent 7-day Foster Monotony estimate from fitnessTrendData
    const last7Trend = fitnessTrendData.slice(-7);
    let recentMonotony: number | null = null;
    if (last7Trend.length === 7) {
      const tssVals = last7Trend.map((d) => d.tss || 0);
      const mean = tssVals.reduce((s, v) => s + v, 0) / 7;
      const variance = tssVals.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / 7;
      const std = Math.sqrt(variance);
      if (std > 1 && mean > 0) {
        recentMonotony = Number((mean / std).toFixed(2));
      }
    }

    const avgWeeklySessions = totalSessions / diffWeeks;
    const avgWeeklyDistance = totalDistance / diffWeeks;
    const avgWeeklyDuration = totalDuration / diffWeeks;
    const avgWeeklyAscentM = totalAscent / diffWeeks;

    return {
      avgWeeklySessions: parseFloat(avgWeeklySessions.toFixed(1)),
      avgWeeklyDistance: parseFloat(avgWeeklyDistance.toFixed(1)),
      avgWeeklyDuration: parseFloat(avgWeeklyDuration.toFixed(1)),
      avgWeeklyAscentM: Math.round(avgWeeklyAscentM),
      longestSessionDistanceKm: parseFloat(longestSessionDistanceKm.toFixed(1)),
      longestSessionDurationMin,
      recentAvgCyclingSpeedKmh,
      recentAvgRunningPaceSecKm,
      estimatedVdot: bestVdot,
      recentMonotony,
      hasRecentRunning,
      hasRecentCycling,
      isTrained: (currentFitness.ctl || 0) > 35 || avgWeeklySessions >= 2.5,
      filteredCount: totalSessions,
      historyRangeLabel: rangeLabel
    };
  }, [calculatedActivities, currentFitness.ctl, historyAnalysisRange, goalSport, fitnessTrendData]);

  // Holistic Adaptive Training Plan combining Athlete Stats, History, Load & Garmin Vitals
  const adaptivePlan = useMemo(() => {
    const z3Pct = trainingZonesAggr.hrData?.[2]?.percent ?? 0;
    return generateAdaptiveTrainingPlan({
      goal: {
        name: goalName,
        type: goalType,
        sport: goalSport,
        distanceKm: goalDistance,
        elevationM: goalElevation,
        planWeeks: planDuration,
        sessionsPerWeek,
        useVitalsAdaptation
      },
      athlete: {
        ftp,
        estimatedFtp: ftpEstimation.recommendedFtp,
        weightKg: userWeight || 75,
        bikeWeightKg: appPrefs.bikeWeight ?? 8.5,
        age: userAge || 35,
        maxHr,
        rhrBaseline: effectiveRhr
      },
      load: {
        ctl: currentFitness.ctl || 0,
        atl: currentFitness.atl || 0,
        tsb: currentFitness.tsb || 0,
        acwr: currentFitness.acwr || 1.0,
        monotony: activityProfile.recentMonotony,
        polarizationClass: trainingZonesAggr.classification,
        z3GreyZonePct: z3Pct
      },
      history: {
        avgWeeklySessions: activityProfile.avgWeeklySessions,
        avgWeeklyDistanceKm: activityProfile.avgWeeklyDistance,
        avgWeeklyDurationHrs: activityProfile.avgWeeklyDuration,
        avgWeeklyAscentM: activityProfile.avgWeeklyAscentM,
        longestSessionDistanceKm: activityProfile.longestSessionDistanceKm,
        longestSessionDurationMin: activityProfile.longestSessionDurationMin,
        recentAvgCyclingSpeedKmh: activityProfile.recentAvgCyclingSpeedKmh,
        recentAvgRunningPaceSecKm: activityProfile.recentAvgRunningPaceSecKm,
        estimatedVdot: activityProfile.estimatedVdot
      },
      vitals: resolvedVitals
    });
  }, [
    goalName,
    goalType,
    goalSport,
    goalDistance,
    goalElevation,
    planDuration,
    sessionsPerWeek,
    useVitalsAdaptation,
    ftp,
    ftpEstimation.recommendedFtp,
    userWeight,
    appPrefs.bikeWeight,
    userAge,
    maxHr,
    effectiveRhr,
    currentFitness,
    activityProfile,
    trainingZonesAggr,
    resolvedVitals
  ]);

  const trainingRecommendations = adaptivePlan.assessment;
  const generatedPlan = adaptivePlan.weeks;

  const dailyRecommendation = useMemo(() => {
    const z3Pct = trainingZonesAggr.hrData?.[2]?.percent ?? 0;
    return suggestDailyWorkout({
      requestedSport: dailySportChoice,
      timeBudgetMin: dailyTimeBudget,
      userFeel: dailyFeel,
      useVitalsAdaptation,
      goal: {
        sport: goalSport,
        distanceKm: goalDistance,
        elevationM: goalElevation,
        phase: generatedPlan[selectedWeekIndex]?.phase,
        isHillyGoal: adaptivePlan.assessment.isHillyGoal
      },
      athlete: {
        ftp,
        estimatedFtp: ftpEstimation.recommendedFtp,
        weightKg: userWeight || 75,
        age: userAge || 35,
        maxHr,
        rhrBaseline: effectiveRhr,
        estimatedVdot: activityProfile.estimatedVdot,
        recentAvgRunningPaceSecKm: activityProfile.recentAvgRunningPaceSecKm
      },
      load: {
        ctl: currentFitness.ctl || 0,
        atl: currentFitness.atl || 0,
        tsb: currentFitness.tsb || 0,
        acwr: currentFitness.acwr || 1.0,
        monotony: activityProfile.recentMonotony,
        z3GreyZonePct: z3Pct
      },
      recentActivities: [...calculatedActivities]
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
        .slice(0, 40)
        .map((a) => ({
          date: a.date,
          type: a.type,
          name: a.name,
          distance: a.distance,
          duration: a.duration,
          ascent: a.ascent,
          tss: a.tss,
          avg_hr: a.avg_hr,
          ifScore: a.intensityFactor
        })),
      vitals: resolvedVitals
    });
  }, [
    dailySportChoice,
    dailyTimeBudget,
    dailyFeel,
    useVitalsAdaptation,
    goalSport,
    goalDistance,
    goalElevation,
    generatedPlan,
    selectedWeekIndex,
    adaptivePlan.assessment.isHillyGoal,
    ftp,
    ftpEstimation.recommendedFtp,
    userWeight,
    userAge,
    maxHr,
    effectiveRhr,
    activityProfile.estimatedVdot,
    activityProfile.recentAvgRunningPaceSecKm,
    activityProfile.recentMonotony,
    currentFitness,
    trainingZonesAggr,
    calculatedActivities,
    resolvedVitals
  ]);

  const dualSportAdvice = useMemo(() => {
    const z3Pct = trainingZonesAggr.hrData?.[2]?.percent ?? 0;
    return analyzeDualSportTrainingAdvice({
      activities: [...calculatedActivities]
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
        .slice(0, 60)
        .map((a) => ({
          id: a.id,
          date: a.date,
          type: a.type,
          name: a.name,
          distance: a.distance,
          duration: a.duration,
          ascent: a.ascent,
          tss: a.tss,
          avg_hr: a.avg_hr,
          ifScore: a.intensityFactor,
          normalizedPower: a.np > 0 ? a.np : null,
          avgPower: a.powerTelemetry?.avgPower ?? null
        })),
      athlete: {
        ftp,
        estimatedFtp: ftpEstimation.recommendedFtp,
        weightKg: userWeight || 75,
        age: userAge || 35,
        maxHr,
        rhrBaseline: effectiveRhr,
        estimatedVdot: activityProfile.estimatedVdot,
        recentAvgRunningPaceSecKm: activityProfile.recentAvgRunningPaceSecKm
      },
      load: {
        ctl: currentFitness.ctl || 0,
        atl: currentFitness.atl || 0,
        tsb: currentFitness.tsb || 0,
        acwr: currentFitness.acwr || 1.0,
        monotony: activityProfile.recentMonotony,
        z3GreyZonePct: z3Pct
      },
      vitals: resolvedVitals,
      useVitalsAdaptation,
      goal: {
        sport: goalSport,
        distanceKm: goalDistance,
        elevationM: goalElevation,
        phase: generatedPlan[selectedWeekIndex]?.phase,
        isHillyGoal: adaptivePlan.assessment.isHillyGoal
      }
    });
  }, [
    calculatedActivities,
    ftp,
    ftpEstimation.recommendedFtp,
    userWeight,
    userAge,
    maxHr,
    effectiveRhr,
    activityProfile.estimatedVdot,
    activityProfile.recentAvgRunningPaceSecKm,
    activityProfile.recentMonotony,
    currentFitness,
    trainingZonesAggr,
    resolvedVitals,
    useVitalsAdaptation,
    goalSport,
    goalDistance,
    goalElevation,
    generatedPlan,
    selectedWeekIndex,
    adaptivePlan.assessment.isHillyGoal
  ]);

  const handleSelectDualSportWorkout = useCallback((sport: 'running' | 'cycling') => {
    setDailySportChoice(sport);
    setSelectedDailyOptionIdx(0);
    const hero = document.getElementById('daily-suggested-workout-card');
    if (hero) {
      hero.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, []);

  const activeDailyOption =
    selectedDailyOptionIdx > 0 && selectedDailyOptionIdx <= dailyRecommendation.alternatives.length
      ? dailyRecommendation.alternatives[selectedDailyOptionIdx - 1]
      : null;
  const displayedDailyWorkout = activeDailyOption ? activeDailyOption.workout : dailyRecommendation.primaryWorkout;
  const displayedDailySport = activeDailyOption ? activeDailyOption.sport : dailyRecommendation.resolvedSport;
  const displayedDailyTone = activeDailyOption ? activeDailyOption.tone : dailyRecommendation.tone;
  const displayedDailyZoneBadge = activeDailyOption ? activeDailyOption.zoneBadge : dailyRecommendation.zoneBadge;
  const displayedDailyRecoveryHours = activeDailyOption
    ? activeDailyOption.estimatedRecoveryHours
    : dailyRecommendation.estimatedRecoveryHours;

  useEffect(() => {
    setSelectedDailyOptionIdx(0);
  }, [dailySportChoice, dailyTimeBudget, dailyFeel, goalSport, useVitalsAdaptation]);

  const handleExportFit = useCallback(
    (workout: PlannedWorkout, sportOverride?: 'running' | 'cycling') => {
      downloadWorkoutAsFit(workout, {
        sport: sportOverride || goalSport,
        targetMode: exportTargetMode,
        ftp,
        maxHr,
        rhr: effectiveRhr
      });
    },
    [goalSport, exportTargetMode, ftp, maxHr, effectiveRhr]
  );

  const handleExportTcx = useCallback(
    (workout: PlannedWorkout, sportOverride?: 'running' | 'cycling') => {
      downloadWorkoutAsTcx(workout, {
        sport: sportOverride || goalSport,
        targetMode: exportTargetMode,
        ftp,
        maxHr,
        rhr: effectiveRhr
      });
    },
    [goalSport, exportTargetMode, ftp, maxHr, effectiveRhr]
  );

  const handleExportZwo = useCallback(
    (workout: PlannedWorkout, sportOverride?: 'running' | 'cycling') => {
      downloadWorkoutAsZwo(workout, {
        sport: sportOverride || goalSport,
        targetMode: 'power',
        ftp,
        maxHr,
        rhr: effectiveRhr
      });
    },
    [goalSport, ftp, maxHr, effectiveRhr]
  );

  const mainContent = (
    <div className="w-full h-full flex flex-col overflow-hidden">
      {!isEmbedded && (
        <div className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-3 sm:py-4 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
            <div className="bg-amber-50 dark:bg-amber-950/50 p-2 rounded-xl border border-amber-200/80 dark:border-amber-800/60 shrink-0">
              <Zap className="w-5 h-5 text-amber-600 dark:text-amber-400" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-sm sm:text-lg font-bold text-slate-900 dark:text-white tracking-tight truncate">
                Leistungs- &amp; Fitness-Analyse
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate hidden sm:block">
                CTL/ATL/TSB-Trainingsmodelle · Power-Duration-Kurven · Laufen &amp; Radsport Coaching
              </p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-2 min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100 transition-colors cursor-pointer shrink-0"
            title="Schließen"
            aria-label="Schließen"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      )}

        {/* Compact Key Stats & Sport Modality Strip */}
        <div className="bg-slate-50/60 dark:bg-slate-950/20 border-b border-slate-100 dark:border-slate-800 px-4 py-2.5 md:px-6 shrink-0 flex flex-wrap items-center justify-between gap-2.5">
          {/* Compact Athlete Profile Trigger + Popover */}
          <div className="flex flex-wrap items-center gap-2 relative">
            <button
              type="button"
              id="btn-fitness-athlete-profile"
              onClick={() => setShowAthletePopover((prev) => !prev)}
              aria-expanded={showAthletePopover}
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                showAthletePopover
                  ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-400 dark:border-indigo-700 text-indigo-700 dark:text-indigo-200'
                  : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'
              }`}
              title="FTP, HF Max, Gewicht & Alter anpassen"
            >
              <Sliders className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <span className="font-mono tabular-nums font-bold">
                {ftp}W · {userWeight > 0 ? (ftp / userWeight).toFixed(2) : '0.00'} W/kg · {maxHr} bpm
              </span>
              <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform ${showAthletePopover ? 'rotate-180' : ''}`} />
            </button>

            {showAthletePopover && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setShowAthletePopover(false)}
                />
                <div className="absolute left-0 top-full mt-1.5 z-50 w-72 sm:w-80 max-w-[calc(100vw-2rem)] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-3.5 space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-100">Athleten-Profil</span>
                    <button
                      type="button"
                      onClick={() => setShowAthletePopover(false)}
                      className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-xs font-bold cursor-pointer"
                    >
                      ✕
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase block mb-1">FTP (Watt)</label>
                      <div className="flex items-center bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1">
                        <NumericProfileInput
                          min={50}
                          max={600}
                          step={5}
                          value={ftp}
                          onChange={handleSaveFtp}
                          ariaLabel="FTP in Watt"
                          className="w-full text-center font-mono font-extrabold tabular-nums text-sm text-amber-500 bg-transparent focus:outline-none"
                        />
                        <span className="text-xs font-bold text-slate-400 ml-1">W</span>
                      </div>
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase block mb-1">HF Max</label>
                      <div className="flex items-center bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1">
                        <NumericProfileInput
                          min={100}
                          max={230}
                          step={1}
                          value={maxHr}
                          onChange={handleSaveMaxHr}
                          ariaLabel="Maximalpuls in Schlägen pro Minute"
                          className="w-full text-center font-mono font-extrabold tabular-nums text-sm text-rose-500 bg-transparent focus:outline-none"
                        />
                        <span className="text-xs font-bold text-slate-400 ml-1">bpm</span>
                      </div>
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase block mb-1">Gewicht</label>
                      <div className="flex items-center bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1">
                        <NumericProfileInput
                          min={30}
                          max={250}
                          step={0.5}
                          allowDecimal
                          value={userWeight}
                          onChange={(val) => onUpdateWeight?.(val)}
                          ariaLabel="Gewicht in Kilogramm"
                          className="w-full text-center font-mono font-extrabold tabular-nums text-sm text-emerald-500 bg-transparent focus:outline-none"
                        />
                        <span className="text-xs font-bold text-slate-400 ml-1">kg</span>
                      </div>
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase block mb-1">Alter</label>
                      <div className="flex items-center bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1">
                        <NumericProfileInput
                          min={10}
                          max={100}
                          step={1}
                          value={userAge}
                          onChange={(val) => onUpdateAge?.(val)}
                          ariaLabel="Alter in Jahren"
                          className="w-full text-center font-mono font-extrabold tabular-nums text-sm text-indigo-500 bg-transparent focus:outline-none"
                        />
                        <span className="text-xs font-bold text-slate-400 ml-1">J</span>
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}

            {ftpEstimation.recommendedFtp !== null && Math.abs(ftpEstimation.recommendedFtp - ftp) >= 5 && (
              <button
                type="button"
                onClick={() => handleSaveFtp(ftpEstimation.recommendedFtp!)}
                title={ftpEstimation.summary}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/50 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-[11px] font-bold cursor-pointer transition-colors"
              >
                <Sparkles className="w-3 h-3 shrink-0" />
                <span>eFTP {ftpEstimation.recommendedFtp} W übernehmen</span>
              </button>
            )}
          </div>

          {/* Global Sport Modality Selector */}
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center bg-slate-100 dark:bg-slate-800/80 p-1 rounded-xl border border-slate-200/80 dark:border-slate-700/80 gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setFilterType('all')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer ${
                  filterType === 'all'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span>Alle ({calculatedActivities.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setFilterType('cycling')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer ${
                  filterType === 'cycling'
                    ? 'bg-amber-500 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span>🚴 Rad ({sportBreakdown.cyclingCount})</span>
              </button>
              <button
                type="button"
                onClick={() => setFilterType('running')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer ${
                  filterType === 'running'
                    ? 'bg-emerald-500 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span>🏃 Lauf ({sportBreakdown.runningCount})</span>
              </button>
            </div>

            {!isEmbedded && (
              <button 
                onClick={fetchHealthMetrics}
                className="flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:text-indigo-700 bg-indigo-50 hover:bg-indigo-100/60 dark:bg-indigo-950/30 dark:hover:bg-indigo-900/40 px-2.5 py-1.5 rounded-lg border border-indigo-150/40 transition-all cursor-pointer"
                title="Daten aktualisieren"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Aktualisieren</span>
              </button>
            )}
          </div>
        </div>

        {/* Main Workspace */}
        {loading ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3">
            <RefreshCw className="w-8 h-8 text-amber-500 animate-spin" />
            <p className="text-sm text-slate-500 font-bold">Lade SQLite-Aktivitäten & berechne sportwissenschaftliche Modelle...</p>
          </div>
        ) : error ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center max-w-md mx-auto">
            <AlertTriangle className="w-12 h-12 text-rose-500 mb-2" />
            <h3 className="text-base font-black text-slate-800 dark:text-white uppercase">Konnte Fitness-Daten nicht laden</h3>
            <p className="text-xs text-slate-500 mt-1 mb-4">{error}</p>
            <button 
              onClick={fetchHealthMetrics}
              className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs px-4 py-2 rounded-xl transition-all"
            >
              Erneut versuchen
            </button>
          </div>
        ) : activities.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center max-w-lg mx-auto">
            <Database className="w-16 h-16 text-slate-300 dark:text-slate-700 mb-3" />
            <h3 className="text-lg font-black text-slate-800 dark:text-white uppercase tracking-tight">Keine Garmin-Aktivitäten in SQLite gefunden</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
              Für eine sportwissenschaftliche Fitness-Analyse müssen zuerst Garmin-Aktivitäten importiert werden. 
              Klicke im Hauptfenster auf <strong>'Garmin Fitness & Gesundheit'</strong> und lade deine SQLite Garmin-Backup-Datei (.db) oder synchronisiere die Tabellen direkt im Workspace.
            </p>
            <div className="mt-6 flex gap-3">
              <button 
                onClick={onClose}
                className="bg-slate-200 hover:bg-slate-300 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-white font-bold text-xs px-5 py-2.5 rounded-xl transition-all cursor-pointer"
              >
                Schließen
              </button>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
            {/* Left Nav Tabs */}
            <div className="w-full md:w-56 bg-slate-50 dark:bg-slate-950/20 border-b md:border-b-0 md:border-r border-slate-100 dark:border-slate-800 p-3 flex flex-row md:flex-col gap-1.5 overflow-x-auto shrink-0 scrollbar-none">
              <button
                onClick={() => { setActiveTab('ctl'); setSelectedActivity(null); }}
                className={`w-full flex items-center justify-center md:justify-start gap-2.5 px-3 py-2.5 rounded-xl text-xs font-black uppercase transition-all cursor-pointer border whitespace-nowrap shrink-0 ${activeTab === 'ctl' ? 'bg-amber-500 border-amber-500 text-white shadow-md' : 'bg-white hover:bg-slate-100 dark:bg-slate-800 border-slate-200/50 dark:border-slate-700/50 text-slate-700 dark:text-slate-300'}`}
              >
                <TrendingUp className="w-4 h-4" />
                Fitness-Trend (CTL/TSB)
              </button>

              <button
                id="btn-fitness-tab-load-safety"
                onClick={() => { setActiveTab('load_safety'); setSelectedActivity(null); }}
                className={`w-full flex items-center justify-center md:justify-start gap-2.5 px-3 py-2.5 rounded-xl text-xs font-black uppercase transition-all cursor-pointer border whitespace-nowrap shrink-0 ${activeTab === 'load_safety' ? 'bg-amber-500 border-amber-500 text-white shadow-md' : 'bg-white hover:bg-slate-100 dark:bg-slate-800 border-slate-200/50 dark:border-slate-700/50 text-slate-700 dark:text-slate-300'}`}
              >
                <ShieldCheck className="w-4 h-4" />
                Load Safety &amp; Profil
              </button>
              
              <button
                onClick={() => { setActiveTab('power'); setSelectedActivity(null); }}
                className={`w-full flex items-center justify-center md:justify-start gap-2.5 px-3 py-2.5 rounded-xl text-xs font-black uppercase transition-all cursor-pointer border whitespace-nowrap shrink-0 ${activeTab === 'power' ? 'bg-amber-500 border-amber-500 text-white shadow-md' : 'bg-white hover:bg-slate-100 dark:bg-slate-800 border-slate-200/50 dark:border-slate-700/50 text-slate-700 dark:text-slate-300'}`}
              >
                <Zap className="w-4 h-4" />
                Power-Duration (MMP)
              </button>
              
              <button
                onClick={() => { setActiveTab('zones'); setSelectedActivity(null); }}
                className={`w-full flex items-center justify-center md:justify-start gap-2.5 px-3 py-2.5 rounded-xl text-xs font-black uppercase transition-all cursor-pointer border whitespace-nowrap shrink-0 ${activeTab === 'zones' ? 'bg-amber-500 border-amber-500 text-white shadow-md' : 'bg-white hover:bg-slate-100 dark:bg-slate-800 border-slate-200/50 dark:border-slate-700/50 text-slate-700 dark:text-slate-300'}`}
              >
                <Heart className="w-4 h-4" />
                Puls- & Wattbereiche
              </button>

              <button
                onClick={() => { setActiveTab('goals'); setSelectedActivity(null); }}
                className={`w-full flex items-center justify-center md:justify-start gap-2.5 px-3 py-2.5 rounded-xl text-xs font-black uppercase transition-all cursor-pointer border whitespace-nowrap shrink-0 ${activeTab === 'goals' ? 'bg-amber-500 border-amber-500 text-white shadow-md' : 'bg-white hover:bg-slate-100 dark:bg-slate-800 border-slate-200/50 dark:border-slate-700/50 text-slate-700 dark:text-slate-300'}`}
              >
                <Target className="w-4 h-4" />
                Ziele & Trainingsplan
              </button>
              
              <button
                onClick={() => { setActiveTab('activities'); }}
                className={`w-full flex items-center justify-center md:justify-start gap-2.5 px-3 py-2.5 rounded-xl text-xs font-black uppercase transition-all cursor-pointer border whitespace-nowrap shrink-0 ${activeTab === 'activities' ? 'bg-amber-500 border-amber-500 text-white shadow-md' : 'bg-white hover:bg-slate-100 dark:bg-slate-800 border-slate-200/50 dark:border-slate-700/50 text-slate-700 dark:text-slate-300'}`}
              >
                <BarChart2 className="w-4 h-4" />
                Einzel-Aktivitäten ({activities.length})
              </button>
            </div>

            {/* Right Work Area */}
            <div className="flex-1 overflow-y-auto p-4 md:p-6 bg-white dark:bg-slate-900">
              
              {activeTab === 'load_safety' && (
                <LoadSafetyProfileTab
                  activities={longitudinalActivities}
                  dailySeries={fitnessTrendData}
                  ftp={ftp}
                  weightKg={userWeight}
                />
              )}

              {/* TAB 1: CTL / ATL / TSB Training Load Trends */}
              {activeTab === 'ctl' && (
                <div className="space-y-6">
                  {/* Banner / Current status cards */}
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700 p-4 rounded-2xl">
                      <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-1">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider">Fitness (CTL)</span>
                        <TrendingUp className="w-4 h-4 text-emerald-500" />
                      </div>
                      <div className="text-2xl font-black text-slate-800 dark:text-white font-mono flex items-baseline gap-1">
                        {currentFitness.ctl}
                        <span className="text-xs text-slate-400 font-bold">Wurzel</span>
                      </div>
                      <p className="text-[9px] text-slate-400 leading-normal mt-1">42-Tage-Durchschnitt der Belastung.</p>
                    </div>

                    <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700 p-4 rounded-2xl">
                      <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-1">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider">Müdigkeit (ATL)</span>
                        <Activity className="w-4 h-4 text-rose-500" />
                      </div>
                      <div className="text-2xl font-black text-slate-800 dark:text-white font-mono flex items-baseline gap-1">
                        {currentFitness.atl}
                        <span className="text-xs text-slate-400 font-bold">Punkte</span>
                      </div>
                      <p className="text-[9px] text-slate-400 leading-normal mt-1">7-Tage-Durchschnitt deiner Belastung.</p>
                    </div>

                    <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700 p-4 rounded-2xl">
                      <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-1">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider">Form (TSB)</span>
                        <Zap className="w-4 h-4 text-amber-500" />
                      </div>
                      <div className={`text-2xl font-black font-mono flex items-baseline gap-1 ${currentFitness.tsb >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
                        {currentFitness.tsb > 0 ? `+${currentFitness.tsb}` : currentFitness.tsb}
                        <span className="text-xs text-slate-400 font-bold">Form</span>
                      </div>
                      <p className="text-[9px] text-slate-400 leading-normal mt-1">Differenz aus Fitness und Müdigkeit.</p>
                    </div>

                    <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700 p-4 rounded-2xl">
                      <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-1">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider">ACWR-Sicherheitsindex</span>
                        <Info className="w-4 h-4 text-indigo-500" />
                      </div>
                      <div className={`text-2xl font-black font-mono flex items-baseline gap-1 ${currentFitness.acwr > 1.5 ? 'text-rose-500' : currentFitness.acwr >= 0.8 && currentFitness.acwr <= 1.3 ? 'text-emerald-500' : 'text-amber-500'}`}>
                        {currentFitness.acwr}
                        <span className="text-xs text-slate-400 font-bold">Quotient</span>
                      </div>
                      <p className="text-[9px] text-slate-400 leading-normal mt-1">Verhältnis Kurzzeit- zu Langzeitbelastung.</p>
                    </div>
                  </div>

                  {/* Sport Specific Breakdown Banner */}
                  {filterType === 'all' ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="bg-amber-500/5 dark:bg-amber-950/20 border border-amber-200/60 dark:border-amber-900/40 p-3.5 rounded-2xl flex items-center justify-between">
                        <div className="flex items-center gap-2.5">
                          <span className="text-xl">🚴</span>
                          <div>
                            <span className="text-[10px] font-black uppercase tracking-wider text-amber-700 dark:text-amber-300">Radsport Belastungsanteil</span>
                            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                              {sportBreakdown.cyclingCount} Aktivitäten • {formatDistance(sportBreakdown.cyclingDist, appPrefs.unitSystem, appPrefs.language, 1)}
                            </p>
                          </div>
                        </div>
                        <div className="text-right">
                          <span className="text-sm font-mono font-black text-amber-600 dark:text-amber-400">{sportBreakdown.cyclingTss} TSS</span>
                          <p className="text-[9px] text-slate-400 font-semibold">Rad-Trainingsstress</p>
                        </div>
                      </div>

                      <div className="bg-emerald-500/5 dark:bg-emerald-950/20 border border-emerald-200/60 dark:border-emerald-900/40 p-3.5 rounded-2xl flex items-center justify-between">
                        <div className="flex items-center gap-2.5">
                          <span className="text-xl">🏃</span>
                          <div>
                            <span className="text-[10px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300">Laufsport Belastungsanteil</span>
                            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                              {sportBreakdown.runningCount} Aktivitäten • {formatDistance(sportBreakdown.runningDist, appPrefs.unitSystem, appPrefs.language, 1)}
                            </p>
                          </div>
                        </div>
                        <div className="text-right">
                          <span className="text-sm font-mono font-black text-emerald-600 dark:text-emerald-400">{sportBreakdown.runningTss} TSS</span>
                          <p className="text-[9px] text-slate-400 font-semibold">Lauf-Trainingsstress</p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className={`p-3 rounded-2xl border flex items-center justify-between ${
                      filterType === 'running'
                        ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/40 text-emerald-800 dark:text-emerald-300'
                        : 'bg-amber-50/50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900/40 text-amber-800 dark:text-amber-300'
                    }`}>
                      <div className="flex items-center gap-2 text-xs font-black">
                        <span>{filterType === 'running' ? '🏃' : '🚴'}</span>
                        <span>{filterType === 'running' ? 'Laufsport-spezifisches Fitness- & Ermüdungsmodell aktiv (hrTSS / rFTPw)' : 'Radsport-spezifisches Fitness- & Ermüdungsmodell aktiv (Coggan TSS / FTP)'}</span>
                      </div>
                      <span className="text-[10px] font-mono font-bold opacity-80">
                        {filterType === 'running' ? `${sportBreakdown.runningCount} Einheiten (${formatDistance(sportBreakdown.runningDist, appPrefs.unitSystem, appPrefs.language, 1)})` : `${sportBreakdown.cyclingCount} Einheiten (${formatDistance(sportBreakdown.cyclingDist, appPrefs.unitSystem, appPrefs.language, 1)})`}
                      </span>
                    </div>
                  )}

                  {/* Form Evaluation Callout */}
                  <div className={`border p-4 rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-3 ${formStatus.color}`}>
                    <div>
                      <div className="flex items-center gap-1.5 font-black text-xs uppercase">
                        <Sparkles className="w-4 h-4 animate-spin-slow" />
                        Aktueller Zustand: {formStatus.label}
                      </div>
                      <p className="text-xs mt-1 leading-relaxed opacity-90">{formStatus.desc}</p>
                    </div>
                    {currentFitness.acwr > 1.5 && (
                      <div className="flex items-center gap-2 bg-red-500/10 text-red-600 border border-red-500/20 px-3 py-2 rounded-xl text-xs font-bold max-w-sm">
                        <AlertTriangle className="w-5 h-5 shrink-0" />
                        Achtung: ACWR über 1.5! Du steigerst die Belastung zu schnell. Erhöhtes Verletzungsrisiko!
                      </div>
                    )}
                  </div>

                  {/* Graph */}
                  <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 rounded-3xl p-4">
                    <h3 className="text-xs font-black text-slate-700 dark:text-slate-350 uppercase tracking-wider mb-4 flex items-center gap-1.5">
                      <Calendar className="w-4 h-4 text-amber-500" />
                      Trainingsstress-Verlauf & Formkurve (CTL / ATL / TSB)
                    </h3>
                    
                    <div className="h-80 w-full min-w-0">
                      {fitnessTrendData.length === 0 ? (
                        <div className="h-full flex flex-col items-center justify-center text-center px-4 text-xs text-slate-400 gap-1">
                          <span>Keine Trainingsstress-Daten für den gewählten Sport-Filter vorhanden.</span>
                          <span>Synchronisiere Garmin-Aktivitäten oder wechsle den Filter oben (Alle / Laufen / Radfahren).</span>
                        </div>
                      ) : (
                        <ResponsiveContainer width="100%" height={320} minWidth={0}>
                          <AreaChart
                            data={fitnessTrendData}
                            margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                          >
                            <defs>
                              <linearGradient id="colorCtl" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor="#10b981" stopOpacity={0.2}/>
                                <stop offset="95%" stopColor="#10b981" stopOpacity={0}/>
                              </linearGradient>
                              <linearGradient id="colorAtl" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor="#f43f5e" stopOpacity={0.15}/>
                                <stop offset="95%" stopColor="#f43f5e" stopOpacity={0}/>
                              </linearGradient>
                              <linearGradient id="colorTsb" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.15}/>
                                <stop offset="95%" stopColor="#3b82f6" stopOpacity={0}/>
                              </linearGradient>
                            </defs>
                            <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                            <XAxis 
                              dataKey="formattedDate" 
                              stroke="#888888" 
                              fontSize={10}
                              tickLine={false} 
                            />
                            <YAxis 
                              stroke="#888888" 
                              fontSize={10}
                              tickLine={false}
                            />
                            <Tooltip 
                              contentStyle={{ backgroundColor: 'rgba(15, 23, 42, 0.95)', border: 'none', borderRadius: '12px', fontSize: '11px', color: '#fff' }}
                              labelStyle={{ fontWeight: 'bold', color: '#94a3b8' }}
                            />
                            <Legend wrapperStyle={{ fontSize: '10px', paddingTop: '10px' }} />
                            <Area type="monotone" name="Fitness (CTL)" dataKey="ctl" stroke="#10b981" strokeWidth={2.5} fillOpacity={1} fill="url(#colorCtl)" />
                            <Area type="monotone" name="Erschöpfung (ATL)" dataKey="atl" stroke="#f43f5e" strokeWidth={1.5} fillOpacity={1} fill="url(#colorAtl)" />
                            <Area type="monotone" name="Form (TSB)" dataKey="tsb" stroke="#3b82f6" strokeWidth={2} fillOpacity={1} fill="url(#colorTsb)" />
                            <ReferenceLine y={0} stroke="#475569" strokeDasharray="3 3" />
                            <ReferenceLine y={-30} label={{ value: 'Überlastungsgrenze', fill: '#f43f5e', fontSize: 9, position: 'bottom' }} stroke="#f43f5e" strokeDasharray="3 3" opacity={0.3} />
                            <ReferenceLine y={10} label={{ value: 'Frischegrenze', fill: '#10b981', fontSize: 9, position: 'top' }} stroke="#10b981" strokeDasharray="3 3" opacity={0.3} />
                          </AreaChart>
                        </ResponsiveContainer>
                      )}
                    </div>
                  </div>

                  {/* TAB 1 - SECTION 2: Training Performance Development (Last 4 Weeks) */}
                  <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 rounded-3xl p-4 md:p-6 space-y-6">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div>
                        <h3 className="text-xs font-black text-slate-700 dark:text-slate-350 uppercase tracking-wider mb-1 flex items-center gap-1.5">
                          <Activity className="w-4 h-4 text-emerald-500" />
                          Trainingsleistung & Entwicklung (Letzte 4 Wochen)
                        </h3>
                        <p className="text-[11px] text-slate-500 leading-normal">
                          Visualisierung deiner durchschnittlichen Herzfrequenz und Geschwindigkeit aller geladenen Aktivitäten.
                        </p>
                      </div>

                      {/* Metric Toggle Buttons */}
                      <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl self-start md:self-center">
                        <button
                          type="button"
                          onClick={() => setPerformanceMetric('both')}
                          className={`px-2.5 py-1.5 rounded-lg text-[10px] font-bold uppercase transition-all flex items-center gap-1 ${performanceMetric === 'both' ? 'bg-white dark:bg-slate-700 text-slate-800 dark:text-white shadow-sm' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
                        >
                          <Layers className="w-3.5 h-3.5 text-indigo-500" />
                          Kombiniert
                        </button>
                        <button
                          type="button"
                          onClick={() => setPerformanceMetric('speed')}
                          className={`px-2.5 py-1.5 rounded-lg text-[10px] font-bold uppercase transition-all flex items-center gap-1 ${performanceMetric === 'speed' ? 'bg-white dark:bg-slate-700 text-slate-800 dark:text-white shadow-sm' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
                        >
                          <TrendingUp className="w-3.5 h-3.5 text-emerald-500" />
                          Tempo
                        </button>
                        <button
                          type="button"
                          onClick={() => setPerformanceMetric('hr')}
                          className={`px-2.5 py-1.5 rounded-lg text-[10px] font-bold uppercase transition-all flex items-center gap-1 ${performanceMetric === 'hr' ? 'bg-white dark:bg-slate-700 text-slate-800 dark:text-white shadow-sm' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
                        >
                          <Heart className="w-3.5 h-3.5 text-rose-500" />
                          Puls
                        </button>
                      </div>
                    </div>

                    {performanceTrendData.length === 0 ? (
                      <div className="h-64 flex flex-col items-center justify-center text-center p-6 border border-dashed border-slate-200 dark:border-slate-800 rounded-2xl">
                        <Info className="w-8 h-8 text-slate-400 mb-2" />
                        <p className="text-xs font-bold text-slate-600 dark:text-slate-400">Keine Aktivitätsdaten aus den letzten 4 Wochen vorhanden</p>
                        <p className="text-[10px] text-slate-400 mt-1 max-w-sm">Importiere GPX-Tracks im Dashboard oder lade Trainingsdateien, um den Leistungstrend zu visualisieren.</p>
                      </div>
                    ) : (
                      <>
                        {/* Chart Container */}
                        <div className="h-72 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart
                              data={performanceTrendData}
                              margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                            >
                              <CartesianGrid strokeDasharray="3 3" opacity={0.1} />
                              <XAxis 
                                dataKey="formattedDate" 
                                stroke="#888888" 
                                fontSize={9}
                                tickLine={false} 
                              />
                              
                              {/* Left Y-Axis for Heart Rate */}
                              {(performanceMetric === 'hr' || performanceMetric === 'both') && (
                                <YAxis 
                                  yAxisId="left"
                                  domain={['dataMin - 10', 'dataMax + 10']}
                                  stroke="#f43f5e" 
                                  fontSize={9}
                                  tickLine={false}
                                  label={{ value: 'Puls (bpm)', angle: -90, position: 'insideLeft', style: { fill: '#f43f5e', fontSize: 9, fontWeight: 'bold' } }}
                                />
                              )}

                              {/* Right Y-Axis for Speed */}
                              {(performanceMetric === 'speed' || performanceMetric === 'both') && (
                                <YAxis 
                                  yAxisId="right"
                                  orientation="right"
                                  domain={['dataMin - 2', 'dataMax + 2']}
                                  stroke="#10b981" 
                                  fontSize={9}
                                  tickLine={false}
                                  label={{ value: 'Geschwindigkeit (km/h)', angle: 90, position: 'insideRight', style: { fill: '#10b981', fontSize: 9, fontWeight: 'bold' } }}
                                />
                              )}

                              <Tooltip 
                                content={({ active, payload }) => {
                                  if (active && payload && payload.length) {
                                    const data = payload[0].payload;
                                    return (
                                      <div className="bg-slate-900/95 text-white p-3 rounded-xl border border-slate-700/50 shadow-xl text-xs space-y-1.5 max-w-xs">
                                        <p className="font-extrabold text-[11px] truncate text-slate-200">{data.name}</p>
                                        <p className="text-[10px] text-slate-400 font-bold">{data.date} • {data.type === 'cycling' ? 'Radsport' : 'Laufsport'}</p>
                                        <div className="border-t border-slate-800 my-1 pt-1 space-y-1 text-[10px]">
                                          <div className="flex justify-between gap-4">
                                            <span className="text-slate-400">Distanz:</span>
                                            <span className="font-mono font-bold text-white">{data.distance} km</span>
                                          </div>
                                          <div className="flex justify-between gap-4">
                                            <span className="text-slate-400">Dauer:</span>
                                            <span className="font-mono font-bold text-white">
                                              {Math.floor(data.duration / 3600)}h {Math.floor((data.duration % 3600) / 60)}m
                                            </span>
                                          </div>
                                          <div className="flex justify-between gap-4">
                                            <span className="text-slate-400">Geschwindigkeit:</span>
                                            <span className="font-mono font-bold text-emerald-400">{data.speed} km/h</span>
                                          </div>
                                          <div className="flex justify-between gap-4">
                                            <span className="text-slate-400">Pace:</span>
                                            <span className="font-mono font-bold text-teal-400">{data.formattedPace} min/km</span>
                                          </div>
                                          {data.avg_hr && (
                                            <div className="flex justify-between gap-4">
                                              <span className="text-slate-400">⌀ Puls:</span>
                                              <span className="font-mono font-bold text-rose-400">{data.avg_hr} bpm</span>
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  }
                                  return null;
                                }}
                              />

                              <Legend wrapperStyle={{ fontSize: '9px', paddingTop: '8px' }} />

                              {/* Heart Rate Line */}
                              {(performanceMetric === 'hr' || performanceMetric === 'both') && (
                                <Line 
                                  yAxisId="left"
                                  type="monotone" 
                                  name="Durchschnittspuls (bpm)" 
                                  dataKey="avg_hr" 
                                  stroke="#f43f5e" 
                                  strokeWidth={2} 
                                  dot={{ r: 3, fill: '#f43f5e' }}
                                  activeDot={{ r: 5 }}
                                  connectNulls
                                />
                              )}

                              {/* Speed Line */}
                              {(performanceMetric === 'speed' || performanceMetric === 'both') && (
                                <Line 
                                  yAxisId="right"
                                  type="monotone" 
                                  name="Geschwindigkeit (km/h)" 
                                  dataKey="speed" 
                                  stroke="#10b981" 
                                  strokeWidth={2} 
                                  dot={{ r: 3, fill: '#10b981' }}
                                  activeDot={{ r: 5 }}
                                />
                              )}
                            </LineChart>
                          </ResponsiveContainer>
                        </div>

                        {/* Summary Cards */}
                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                          <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-2xl flex items-center gap-2.5">
                            <div className="p-2 rounded-xl bg-amber-500/10 text-amber-500 shrink-0">
                              <Calendar className="w-4 h-4" />
                            </div>
                            <div>
                              <p className="text-[9px] font-black uppercase text-slate-400 tracking-wider">Workouts</p>
                              <p className="text-sm font-black text-slate-800 dark:text-white font-mono">{performanceStats.workoutCount}</p>
                            </div>
                          </div>

                          <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-2xl flex items-center gap-2.5">
                            <div className="p-2 rounded-xl bg-indigo-500/10 text-indigo-500 shrink-0">
                              <Target className="w-4 h-4" />
                            </div>
                            <div>
                              <p className="text-[9px] font-black uppercase text-slate-400 tracking-wider">Gesamtdistanz</p>
                              <p className="text-sm font-black text-slate-800 dark:text-white font-mono">{formatDistance(performanceStats.totalDistance, appPrefs.unitSystem, appPrefs.language, 1)}</p>
                            </div>
                          </div>

                          <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-2xl flex items-center gap-2.5">
                            <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-500 shrink-0">
                              <TrendingUp className="w-4 h-4" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-[9px] font-black uppercase text-slate-400 tracking-wider">
                                {filterType === 'running' ? '⌀ Lauf-Pace' : filterType === 'cycling' ? '⌀ Rad-Tempo' : '⌀ Tempo / Pace'}
                              </p>
                              <div className="flex items-baseline gap-1.5">
                                {filterType === 'running' ? (
                                  <>
                                    <span className="text-sm font-black text-slate-800 dark:text-white font-mono">
                                      {performanceStats.avgPaceDecimal > 0
                                        ? formatPaceFromSecPerKm(performanceStats.avgPaceDecimal * 60, appPrefs.unitSystem, true)
                                        : performanceStats.avgPace}
                                    </span>
                                    {performanceStats.paceDiffSec !== 0 && (
                                      <span className={`text-[9px] font-black flex items-center ${performanceStats.paceTrend === 'faster' ? 'text-emerald-500' : 'text-rose-500'}`}>
                                        {performanceStats.paceDiffSec <= 0 ? `${performanceStats.paceDiffSec}s` : `+${performanceStats.paceDiffSec}s`}
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    <span className="text-sm font-black text-slate-800 dark:text-white font-mono">
                                      {formatSpeed(performanceStats.avgSpeed, appPrefs.unitSystem, 1).replace(` ${speedUnit(appPrefs.unitSystem)}`, '')} <span className="text-[10px] font-bold text-slate-400">{speedUnit(appPrefs.unitSystem)}</span>
                                    </span>
                                    {performanceStats.speedDiff !== 0 && (
                                      <span className={`text-[9px] font-black flex items-center ${performanceStats.speedTrend === 'up' ? 'text-emerald-500' : 'text-rose-500'}`}>
                                        {performanceStats.speedDiff > 0 ? `+${performanceStats.speedDiff}` : performanceStats.speedDiff}
                                      </span>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-2xl flex items-center gap-2.5">
                            <div className="p-2 rounded-xl bg-rose-500/10 text-rose-500 shrink-0">
                              <Heart className="w-4 h-4" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-[9px] font-black uppercase text-slate-400 tracking-wider">⌀ Herzfrequenz</p>
                              <div className="flex items-baseline gap-1.5">
                                <span className="text-sm font-black text-slate-800 dark:text-white font-mono">{performanceStats.avgHr > 0 ? `${performanceStats.avgHr} bpm` : '--'}</span>
                                {performanceStats.avgHr > 0 && performanceStats.hrDiff !== 0 && (
                                  <span className={`text-[9px] font-black flex items-center ${performanceStats.hrTrend === 'down' ? 'text-emerald-500' : 'text-rose-500'}`}>
                                    {performanceStats.hrDiff > 0 ? `+${performanceStats.hrDiff}` : performanceStats.hrDiff}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Scientific Insights */}
                        <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-900/50 border border-slate-150 dark:border-slate-800 text-[11px] leading-relaxed text-slate-600 dark:text-slate-350 flex items-start gap-3">
                          <Sparkles className="w-4 h-4 text-amber-500 shrink-0 mt-0.5 animate-spin-slow" />
                          <div>
                            <span className="font-extrabold text-slate-700 dark:text-white uppercase tracking-wider text-[9px] block mb-1">
                              {filterType === 'running' ? 'Lauf-Leistungsanalyse & Pace-Trend' : filterType === 'cycling' ? 'Radsport Leistungsanalyse & Speed-Trend' : 'Sportart-Übergreifende Leistungsanalyse'}
                            </span>
                            {performanceStats.avgHr === 0 ? (
                              <p>
                                {filterType === 'running' ? (
                                  <span>Deine durchschnittliche Pace beträgt <strong>{performanceStats.avgPace}</strong>.</span>
                                ) : (
                                  <span>Deine durchschnittliche Geschwindigkeit beträgt <strong>{performanceStats.avgSpeed} km/h</strong>.</span>
                                )}
                                {performanceStats.speedDiff > 0 ? (
                                  <span> Sie hat sich im Vergleich zur ersten Hälfte der 4 Wochen gesteigert – ein exzellenter Trend!</span>
                                ) : performanceStats.speedDiff < 0 ? (
                                  <span> Sie ist im Vergleich zur ersten Hälfte leicht gesunken. Achte auf gezielte Regeneration.</span>
                                ) : (
                                  <span> Deine Leistung bleibt über die letzten 4 Wochen konstant stabil.</span>
                                )}
                              </p>
                            ) : (
                              <p>
                                {performanceStats.efficiencyTrend === 'up' && (
                                  <span>
                                    🚀 <strong>Hervorragend!</strong> Deine aerobe Effizienz (Geschwindigkeit im Verhältnis zur Herzfrequenz) hat sich in den letzten 14 Tagen um <strong>{performanceStats.efficiencyPercent}% verbessert</strong>. 
                                    Das bedeutet, du erreichst dieselbe Geschwindigkeit bei einem niedrigeren Puls – ein klassischer Beleg für gesteigerte kardiovaskuläre Fitness!
                                  </span>
                                )}
                                {performanceStats.efficiencyTrend === 'down' && (
                                  <span>
                                    ⚠️ <strong>Erhöhte Belastung:</strong> Deine Trainingseffizienz ist um <strong>{Math.abs(performanceStats.efficiencyPercent)}% gesunken</strong>. 
                                    Dies kann auf akute Müdigkeit, unzureichende Erholung, Stress oder einen Infekt hindeuten. Reduziere die Intensität für 2–3 Tage.
                                  </span>
                                )}
                                {performanceStats.efficiencyTrend === 'stable' && (
                                  <span>
                                    ⚖️ <strong>Konsolidierungsphase:</strong> Deine aerobe Effizienz ist mit <strong>{performanceStats.efficiencyPercent}% Veränderung stabil</strong>. 
                                    Dein Körper hat sich gut an das aktuelle Trainingsniveau angepasst. Ein neuer Reiz (z. B. Intervalle) könnte neue Leistungszuwächse triggern.
                                  </span>
                                )}
                              </p>
                            )}
                          </div>
                        </div>
                      </>
                    )}
                  </div>

                  {/* Science explanation */}
                  <div className="bg-slate-50 dark:bg-slate-800/20 border border-slate-100 dark:border-slate-800 rounded-2xl p-4 text-xs leading-relaxed text-slate-500 dark:text-slate-400 space-y-2">
                    <h4 className="font-extrabold text-slate-700 dark:text-slate-350 uppercase tracking-wide flex items-center gap-1.5 text-[10px]">
                      <Info className="w-3.5 h-3.5 text-indigo-500" />
                      Hintergrund des Banister-Modells (Coggan-Algorithmus)
                    </h4>
                    <p>
                      Dieses Cockpit berechnet deine aerobe Leistungsfähigkeit mittels der <strong>Drei-Parameter-Systemtheorie</strong> nach Dr. Andrew Coggan.
                      Jedes Mal, wenn du trainierst, erzeugst du einen <strong>TSS (Training Stress Score)</strong>. Jedes Training hat zwei gegensätzliche Wirkungen: 
                      Es steigert deine Fitness (Langzeit-Belastung CTL, gedämpft über 42 Tage) und erzeugt gleichzeitig Müdigkeit (Kurzzeit-Erschöpfung ATL, gedämpft über 7 Tage).
                    </p>
                    <p>
                      Deine tatsächliche tagesaktuelle <strong>Form (TSB, Training Stress Balance)</strong> ergibt sich aus der Differenz deiner gestrigen Fitness abzüglich der gestrigen Müdigkeit. 
                      Optimales Training findet statt, wenn du dich kontinuierlich in einer <i>Überlastungs-Superkompensation</i> (TSB von -10 bis -30) befindest, ohne die kritische Schwelle von -30 zu durchbrechen, was ein Übertraining auslösen würde.
                    </p>
                  </div>
                </div>
              )}

              {/* TAB 2: Power-Duration MMP Curve */}
              {activeTab === 'power' && (
                <div className="space-y-6">
                  <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 rounded-3xl p-4 md:p-6">
                    <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
                      <h3 className="text-xs font-black text-slate-700 dark:text-slate-350 uppercase tracking-wider flex items-center gap-1.5">
                        <Zap className="w-4 h-4 text-amber-500" />
                        {filterType === 'running' 
                          ? 'Running Power-Duration (MMP) - Stryd/Vance-Modell' 
                          : filterType === 'cycling' 
                          ? 'Radsport Power-Duration (MMP) - Andy Coggan-Modell' 
                          : 'All-time Mean Maximal Power (MMP) - Leistungskurve'}
                      </h3>
                      <span className={`text-[10px] font-black uppercase px-2.5 py-0.5 rounded-full border ${
                        filterType === 'running'
                          ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : filterType === 'cycling'
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                      }`}>
                        {filterType === 'running' ? 'Lauf-Watt / Critical Power' : filterType === 'cycling' ? 'Kurbelleistung / Rad-FTP' : 'Kombinierte Peaks'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mb-6">
                      {filterType === 'running'
                        ? 'Zeigt deine historisch besten Lauf-Leistungswerte (Running Power in Watt) über typische Belastungsfenster (1s bis 1h).'
                        : filterType === 'cycling'
                        ? 'Zeigt deine historisch besten Tretleistungen an der Kurbel (Radsport-MMP nach Andy Coggan).'
                        : 'Zeigt deine historisch besten Leistungspeaks (Watt) über verschiedene Belastungszeiträume hinweg.'}
                    </p>

                    <div className="h-80 w-full mb-6">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart
                          data={allTimePowerCurve}
                          margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                        >
                          <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                          <XAxis 
                            dataKey="label" 
                            stroke="#888888" 
                            fontSize={10} 
                            tickLine={false} 
                          />
                          <YAxis 
                            stroke="#888888" 
                            fontSize={10} 
                            tickLine={false}
                            label={{ value: 'Absolute Leistung (W)', angle: -90, position: 'insideLeft', fontSize: 10, fill: '#888888' }}
                          />
                          <Tooltip 
                            contentStyle={{ backgroundColor: 'rgba(15, 23, 42, 0.95)', border: 'none', borderRadius: '12px', fontSize: '11px', color: '#fff' }}
                            formatter={(value: any, name: any, props: any) => {
                              if (name === "Absolute Power") return [`${value} W (${props.payload.relPower} W/kg)`, name];
                              return [value, name];
                            }}
                          />
                          <Line 
                            type="monotone" 
                            name="Absolute Power" 
                            dataKey="power" 
                            stroke={filterType === 'running' ? '#10b981' : '#f59e0b'} 
                            strokeWidth={3} 
                            activeDot={{ r: 6 }} 
                            dot={{ stroke: filterType === 'running' ? '#10b981' : '#f59e0b', strokeWidth: 2, r: 4, fill: '#fff' }}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>

                    {/* Peak Values Cards with source reference */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                      {allTimePowerCurve.filter(item => [1, 5, 60, 1200].includes(item.duration)).map((item) => (
                        <div key={item.duration} className="bg-white dark:bg-slate-800 border border-slate-200/50 dark:border-slate-700 p-4 rounded-2xl shadow-sm">
                          <span className="text-[9px] font-extrabold uppercase tracking-widest text-slate-400">
                            Peak {item.duration === 1 ? '1 Sekunde (Sprint)' : item.duration === 5 ? '5 Sekunden (Sprint)' : item.duration === 60 ? '1 Minute (Anaerob)' : '20 Minuten (Schwelle / FTP)'}
                          </span>
                          <div className="text-xl font-black text-slate-800 dark:text-white font-mono tabular-nums mt-1">
                            {item.power} W
                          </div>
                          <div className="text-xs font-bold text-slate-500 font-mono tabular-nums mt-0.5">
                            {item.relPower} W/kg
                          </div>
                          <div className="text-[9px] text-slate-400 mt-2 truncate font-semibold" title={item.activityName}>
                            {item.isRun ? 'Lauf · ' : 'Rad · '} {item.activityName || 'N/A'}
                          </div>
                          <div className="text-[8px] text-slate-400 font-mono mt-0.5">
                            {item.date || 'N/A'}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Critical Power (CP) & W' Monod-Scherrer Model (GoldenCheetah / WKO5 Style) */}
                  <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/60 dark:border-slate-800 rounded-3xl p-4 md:p-6 space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 dark:border-slate-800 pb-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-xl bg-violet-600 text-white flex items-center justify-center shrink-0">
                          <Target className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="text-xs font-black text-slate-900 dark:text-white uppercase tracking-wider">
                              Critical Power (CP) &amp; W&apos;-Modell (Monod-Scherrer)
                            </h3>
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300 border border-violet-200 dark:border-violet-800 font-mono">
                              R² = {cpModel.rSquared.toFixed(3)}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            Trennt deine aerobe Dauerleistungsgrenze (CP) von deiner anaeroben Arbeitskapazität (W&apos;) über CP
                          </p>
                        </div>
                      </div>

                      <div className="px-3 py-1 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-xs font-black text-indigo-700 dark:text-indigo-300">
                        Fahrertyp: {cpModel.phenotype}
                      </div>
                    </div>

                    {/* CP & W' KPI Grid */}
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 block">
                          Critical Power (CP)
                        </span>
                        <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400 font-mono tabular-nums mt-1">
                          {cpModel.cpWatts} W
                        </div>
                        <span className="text-xs font-mono font-bold text-slate-500 tabular-nums">
                          {cpModel.cpWkg} W/kg (Aerobe Schwelle)
                        </span>
                      </div>

                      <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 block">
                          Anaerobe Batterie (W&apos;)
                        </span>
                        <div className="text-2xl font-black text-violet-600 dark:text-violet-400 font-mono tabular-nums mt-1">
                          {cpModel.wPrimeKj} kJ
                        </div>
                        <span className="text-xs font-mono font-bold text-slate-500 tabular-nums">
                          {Math.round(cpModel.wPrimeJoules / Math.max(40, userWeight))} J/kg Reserve &gt; CP
                        </span>
                      </div>

                      <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 block">
                          Maximalleistung (Pmax)
                        </span>
                        <div className="text-2xl font-black text-amber-600 dark:text-amber-400 font-mono tabular-nums mt-1">
                          {cpModel.pMaxWatts} W
                        </div>
                        <span className="text-xs font-mono font-bold text-slate-500 tabular-nums">
                          {(cpModel.pMaxWatts / Math.max(40, userWeight)).toFixed(1)} W/kg Neuromuskulär
                        </span>
                      </div>

                      <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 block">
                          W&apos; / CP Verhältnis
                        </span>
                        <div className="text-2xl font-black text-slate-900 dark:text-white font-mono tabular-nums mt-1">
                          {(cpModel.wPrimeJoules / Math.max(100, cpModel.cpWatts)).toFixed(0)} s
                        </div>
                        <span className="text-xs font-semibold text-slate-500">
                          Anaerobe Erschöpfungszeit @ 2×CP
                        </span>
                      </div>
                    </div>

                    {/* Phenotype Description */}
                    <div className="p-3.5 rounded-2xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-200/60 dark:border-indigo-900/40 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                      <strong className="text-indigo-700 dark:text-indigo-300">{cpModel.phenotype}:</strong> {cpModel.phenotypeDescription}
                    </div>

                    {/* Aerobic vs Anaerobic Power Contribution Table */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        <span>Modellierte Leistung &amp; Energiesystem-Anteil (Aerob CP vs. Anaerob W&apos;)</span>
                        <div className="flex items-center gap-3 text-[10px]">
                          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                            <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 inline-block" /> Aerob (CP)
                          </span>
                          <span className="inline-flex items-center gap-1 text-violet-600 dark:text-violet-400">
                            <span className="w-2.5 h-2.5 rounded-xs bg-violet-500 inline-block" /> Anaerob (W&apos;)
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2 text-xs">
                        {cpModel.curvePoints.map((pt) => {
                          const total = Math.max(1, pt.modeledWatts);
                          const aeroPct = Math.round((pt.aerobicWatts / total) * 100);
                          const anaeroPct = Math.max(0, 100 - aeroPct);
                          return (
                            <div key={pt.durationSec} className="p-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700 space-y-1.5">
                              <div className="flex items-center justify-between font-mono">
                                <span className="font-black text-slate-500 text-[10px] uppercase">{pt.label}</span>
                                <span className="font-black text-slate-900 dark:text-white tabular-nums">{pt.modeledWatts} W</span>
                              </div>
                              <div className="h-2 w-full bg-slate-100 dark:bg-slate-900 rounded-full overflow-hidden flex">
                                <div style={{ width: `${aeroPct}%` }} className="bg-emerald-500" title={`Aerob: ${pt.aerobicWatts}W (${aeroPct}%)`} />
                                <div style={{ width: `${anaeroPct}%` }} className="bg-violet-500" title={`Anaerob: ${pt.anaerobicWatts}W (${anaeroPct}%)`} />
                              </div>
                              <div className="flex justify-between text-[10px] font-mono tabular-nums text-slate-500">
                                <span className="text-emerald-600 dark:text-emerald-400">{aeroPct}% CP</span>
                                <span className="text-violet-600 dark:text-violet-400">{anaeroPct}% W&apos;</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Sport Science context */}
                  <div className="bg-slate-50 dark:bg-slate-800/20 border border-slate-100 dark:border-slate-800 rounded-2xl p-4 text-xs leading-relaxed text-slate-500 dark:text-slate-400 space-y-2">
                    <h4 className="font-extrabold text-slate-700 dark:text-slate-350 uppercase tracking-wide flex items-center gap-1.5 text-[10px]">
                      <Award className="w-3.5 h-3.5 text-amber-500" />
                      Athletenprofil & Trainingsimplikationen
                    </h4>
                    <p>
                      Die Leistungskurve ordnet dich in physiologische Kategorien ein:
                    </p>
                    <ul className="list-disc list-inside space-y-1 ml-1">
                      <li><strong>5s Peak &gt; 10 W/kg:</strong> Starke neuromuskuläre Rekrutierung (Sprinter-Profil).</li>
                      <li><strong>1m Peak &gt; 6 W/kg:</strong> Hohe anaerobe Kapazität (Kriteriums-Spezialist / Puncheur).</li>
                      <li><strong>5m Peak &gt; 4.5 W/kg:</strong> Exzellente maximale Sauerstoffaufnahme (VO2 Max, Klassik-Profil).</li>
                      <li><strong>20m Peak &gt; 3.5 W/kg:</strong> Starke Laktatschwelle (Zeitfahrer- / Bergfahrer-Profil). FTP entspricht ca. 95% deines 20-Minuten-Peaks.</li>
                    </ul>
                  </div>
                </div>
              )}

              {/* TAB 3: Zones & Polarization Analysis */}
              {activeTab === 'zones' && (
                <div className="space-y-6">
                  {/* Polarization classification */}
                  <div className="bg-indigo-500/5 border border-indigo-150 rounded-2xl p-4 flex items-center justify-between">
                    <div>
                      <span className="text-[9px] font-extrabold text-indigo-500 uppercase tracking-wider block">Verteilung & Struktur</span>
                      <h4 className="text-sm font-black text-slate-800 dark:text-white mt-1">
                        Klassifizierung: <span className="text-indigo-600 dark:text-indigo-400">{trainingZonesAggr.classification}</span>
                      </h4>
                    </div>
                    <Layers className="w-8 h-8 text-indigo-500 opacity-60" />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {/* Heart Rate Zones Chart */}
                    <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 rounded-3xl p-4">
                      <h3 className="text-xs font-black text-slate-700 dark:text-slate-350 uppercase tracking-wider mb-4 flex items-center gap-1.5">
                        <Heart className="w-4 h-4 text-rose-500" />
                        Pulsbereiche (HF) - Gesamtverteilung
                      </h3>

                      <div className="h-64 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            layout="vertical"
                            data={trainingZonesAggr.hrData}
                            margin={{ top: 10, right: 10, left: 30, bottom: 5 }}
                          >
                            <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                            <XAxis type="number" stroke="#888888" fontSize={9} tickLine={false} unit="%" />
                            <YAxis type="category" dataKey="name" stroke="#888888" fontSize={9} width={60} tickLine={false} />
                            <Tooltip contentStyle={{ backgroundColor: 'rgba(15, 23, 42, 0.95)', border: 'none', borderRadius: '10px', fontSize: '10px', color: '#fff' }} />
                            <Bar dataKey="percent" name="Prozentanteil" fill="#f43f5e" radius={[0, 4, 4, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>

                      <div className="mt-4 space-y-2">
                        {trainingZonesAggr.hrData.map((item, idx) => (
                          <div key={idx} className="flex justify-between items-center text-xs">
                            <span className="text-slate-500 font-semibold">{item.name.split(' (')[0]}</span>
                            <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                              {item.percent}% ({item.hours}h)
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Power Zones Chart */}
                    <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 rounded-3xl p-4">
                      <h3 className="text-xs font-black text-slate-700 dark:text-slate-350 uppercase tracking-wider mb-4 flex items-center gap-1.5">
                        <Zap className="w-4 h-4 text-amber-500" />
                        {filterType === 'running' 
                          ? 'Lauf-Power (5 Vance-Zonen) - Verteilung' 
                          : 'Leistungsbereiche (Coggan 7-Zonen) - Verteilung'}
                      </h3>

                      <div className="h-64 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            layout="vertical"
                            data={trainingZonesAggr.pwrData}
                            margin={{ top: 10, right: 10, left: 30, bottom: 5 }}
                          >
                            <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                            <XAxis type="number" stroke="#888888" fontSize={9} tickLine={false} unit="%" />
                            <YAxis type="category" dataKey="name" stroke="#888888" fontSize={9} width={60} tickLine={false} />
                            <Tooltip contentStyle={{ backgroundColor: 'rgba(15, 23, 42, 0.95)', border: 'none', borderRadius: '10px', fontSize: '10px', color: '#fff' }} />
                            <Bar dataKey="percent" name="Prozentanteil" fill="#fbbf24" radius={[0, 4, 4, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>

                      <div className="mt-4 space-y-2">
                        {trainingZonesAggr.pwrData.map((item, idx) => (
                          <div key={idx} className="flex justify-between items-center text-xs">
                            <span className="text-slate-500 font-semibold">{item.name.split(/\s+[<>\d]/)[0]}</span>
                            <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                              {item.percent}% ({item.hours}h)
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 5: Interactive Goals & Sports Science Training Advisor */}
              {activeTab === 'goals' && (
                <div className="space-y-6">
                  {/* Clean Flat Header */}
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                          Trainings-Coach (EWMA &amp; Dual-Sport)
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          CTL {Math.round(currentFitness.ctl || 0)} · ATL {Math.round(currentFitness.atl || 0)} · TSB {Math.round(currentFitness.tsb || 0)}
                        </span>
                      </div>
                      <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white tracking-tight mt-1">
                        {dualSportAdvice.overallHeadline}
                      </h2>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
                        Präzise Tagesempfehlungen und 7-Tage-Steuerung für Laufen &amp; Radsport aus deinen letzten Aktivitäten, Vitaldaten und Belastungstrends.
                      </p>
                    </div>
                  </div>

                  {/* DAILY SUGGESTED WORKOUT HERO CARD */}
                  <div
                    id="daily-suggested-workout-card"
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5"
                  >
                    <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          <span className="inline-flex items-center gap-1 font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                            <Sparkles className="w-3.5 h-3.5" />
                            Heutige Trainingsempfehlung
                          </span>
                          <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                          <span
                            className={`font-semibold ${
                              displayedDailyTone === 'rose'
                                ? 'text-rose-700 dark:text-rose-400'
                                : displayedDailyTone === 'sky'
                                  ? 'text-sky-700 dark:text-sky-400'
                                  : displayedDailyTone === 'emerald'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {displayedDailyZoneBadge}
                          </span>
                          <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-600 dark:text-slate-300">
                            {displayedDailySport === 'running' ? 'Laufen' : 'Radsport'} · Readiness {dailyRecommendation.dailyReadinessScore}/100
                          </span>
                        </div>
                        <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white tracking-tight">
                          {displayedDailyWorkout.title}
                        </h3>
                        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                          {dailyRecommendation.sportReason} {displayedDailyWorkout.description}
                        </p>
                        {dualSportAdvice.latestCitations.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                              Basis letzte Einheiten:
                            </span>
                            {dualSportAdvice.latestCitations.slice(0, 2).map((cit, cIdx) => (
                              <span key={`${cit.sport}-${cIdx}`} className="font-mono tabular-nums">
                                {cit.summaryText}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Intensity KPI Pills */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
                        <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700 px-3 py-2 rounded-2xl text-center">
                          <span className="block text-[8.5px] font-extrabold text-slate-400 uppercase">RPE (1–10)</span>
                          <span className="text-sm font-mono font-black text-slate-800 dark:text-white">
                            {activeDailyOption ? `${activeDailyOption.rpeRange[0]}–${activeDailyOption.rpeRange[1]}` : `${dailyRecommendation.rpeRange[0]}–${dailyRecommendation.rpeRange[1]}`}
                          </span>
                        </div>
                        <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700 px-3 py-2 rounded-2xl text-center">
                          <span className="block text-[8.5px] font-extrabold text-slate-400 uppercase">Ziel-IF</span>
                          <span className="text-sm font-mono font-black text-indigo-500">
                            {(activeDailyOption ? activeDailyOption.targetIf : dailyRecommendation.targetIf).toFixed(2)}
                          </span>
                        </div>
                        <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700 px-3 py-2 rounded-2xl text-center">
                          <span className="block text-[8.5px] font-extrabold text-slate-400 uppercase">Dauer / TSS</span>
                          <span className="text-sm font-mono font-black text-amber-500">
                            {displayedDailyWorkout.estimatedDurationMin}m · {displayedDailyWorkout.tss}
                          </span>
                        </div>
                        <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700 px-3 py-2 rounded-2xl text-center">
                          <span className="block text-[8.5px] font-extrabold text-slate-400 uppercase">Erholung</span>
                          <span className="text-sm font-mono font-black text-emerald-500">
                            ~{displayedDailyRecoveryHours} h
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Controls Bar: Sport, Time Budget, Daily Feel, Garmin Target Mode */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <div className="space-y-1">
                        <span className="text-[9px] font-extrabold text-slate-400 uppercase tracking-wider block">Sportart heute</span>
                        <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl">
                          {([
                            { id: 'auto', label: 'Auto' },
                            { id: 'running', label: 'Laufen' },
                            { id: 'cycling', label: 'Rad' }
                          ] as const).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setDailySportChoice(opt.id)}
                              className={`flex-1 py-1 rounded-lg text-[10px] font-extrabold cursor-pointer transition-all ${
                                dailySportChoice === opt.id
                                  ? 'bg-indigo-600 text-white shadow-xs'
                                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <span className="text-[9px] font-extrabold text-slate-400 uppercase tracking-wider block">Zeitbudget</span>
                        <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl">
                          {(['auto', 30, 45, 60, 90] as const).map((mins) => (
                            <button
                              key={String(mins)}
                              type="button"
                              onClick={() => setDailyTimeBudget(mins)}
                              className={`flex-1 py-1 rounded-lg text-[10px] font-extrabold cursor-pointer transition-all ${
                                dailyTimeBudget === mins
                                  ? 'bg-indigo-600 text-white shadow-xs'
                                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
                              }`}
                            >
                              {mins === 'auto' ? 'Auto' : `${mins}m`}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <span className="text-[9px] font-extrabold text-slate-400 uppercase tracking-wider block">Tagesform</span>
                        <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl">
                          {([
                            { id: 'auto', label: 'Auto' },
                            { id: 'fresh', label: 'Frisch' },
                            { id: 'normal', label: 'Normal' },
                            { id: 'tired', label: 'Müde' }
                          ] as const).map((f) => (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => setDailyFeel(f.id)}
                              className={`flex-1 py-1 rounded-lg text-[10px] font-extrabold cursor-pointer transition-all ${
                                dailyFeel === f.id
                                  ? 'bg-indigo-600 text-white shadow-xs'
                                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
                              }`}
                            >
                              {f.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <span className="text-[9px] font-extrabold text-slate-400 uppercase tracking-wider block">Garmin Ziel-Steuerung</span>
                        <div className="flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl">
                          {([
                            { id: 'auto', label: 'Auto' },
                            { id: 'power', label: 'Watt' },
                            { id: 'hr', label: 'Puls' },
                            { id: 'pace', label: 'Pace' }
                          ] as const).map((tm) => (
                            <button
                              key={tm.id}
                              type="button"
                              onClick={() => setExportTargetMode(tm.id)}
                              className={`flex-1 py-1 rounded-lg text-[10px] font-extrabold cursor-pointer transition-all ${
                                exportTargetMode === tm.id
                                  ? 'bg-amber-500 text-slate-900 shadow-xs'
                                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
                              }`}
                            >
                              {tm.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Visual Intensity Profile + Why Today Factors */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
                      <div className="lg:col-span-5 bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/70 rounded-2xl p-3.5 flex flex-col justify-between gap-3">
                        <div className="flex items-center justify-between text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                          <span>Intensitätsprofil</span>
                          <span className="font-mono text-slate-500 dark:text-slate-300">
                            {displayedDailyWorkout.estimatedDurationMin} Min {displayedDailyWorkout.targetDistanceKm ? `· ~${formatDistance(displayedDailyWorkout.targetDistanceKm, appPrefs.unitSystem, appPrefs.language, 1)}` : ''}
                          </span>
                        </div>
                        <div className="h-16 flex items-end gap-1 pt-2">
                          {getWorkoutStepVisuals(displayedDailyWorkout, displayedDailySport, ftp, maxHr, effectiveRhr).map((seg, idx) => (
                            <div
                              key={idx}
                              title={`${seg.label}: ${seg.minutes} Min`}
                              style={{ flexGrow: Math.max(1, seg.minutes), height: `${seg.heightPct}%` }}
                              className={`${seg.colorClass} rounded-t-md min-w-[6px] transition-all opacity-90 hover:opacity-100`}
                            />
                          ))}
                        </div>
                        <div className="space-y-1 border-t border-slate-200/70 dark:border-slate-700 pt-2">
                          {displayedDailyWorkout.steps.map((st, sIdx) => (
                            <div key={sIdx} className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                              <span className="font-bold text-slate-700 dark:text-slate-200">
                                {st.reps && st.reps > 1 ? `${st.reps}× ` : ''}{st.name} ({st.durationMinutes}m{st.restDurationMinutes ? ` / +${st.restDurationMinutes}m` : ''})
                              </span>
                              <span className="font-mono font-bold text-slate-500 dark:text-slate-300">
                                {displayedDailySport === 'cycling' && st.targetWattsRange
                                  ? `${st.targetWattsRange[0]}–${st.targetWattsRange[1]} W`
                                  : st.targetPaceRangeSecKm
                                    ? `${formatPaceFromSecPerKm(st.targetPaceRangeSecKm[0], appPrefs.unitSystem, false)}–${formatPaceFromSecPerKm(st.targetPaceRangeSecKm[1], appPrefs.unitSystem, true)}`
                                    : st.targetHrBpmRange
                                      ? `${st.targetHrBpmRange[0]}–${st.targetHrBpmRange[1]} bpm`
                                      : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="lg:col-span-7 flex flex-col justify-between gap-3">
                        <div className="space-y-2">
                          <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 block">
                            Warum heute dieses Training?
                          </span>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {dailyRecommendation.factors.slice(0, 4).map((f, idx) => (
                              <div
                                key={idx}
                                className={`p-2.5 rounded-xl border text-[10px] space-y-0.5 ${
                                  f.impact === 'limit'
                                    ? 'bg-rose-50/70 dark:bg-rose-950/25 border-rose-200 dark:border-rose-900/50 text-rose-700 dark:text-rose-300'
                                    : f.impact === 'caution'
                                      ? 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200 dark:border-amber-900/50 text-amber-700 dark:text-amber-300'
                                      : f.impact === 'positive'
                                        ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-900/50 text-emerald-700 dark:text-emerald-300'
                                        : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1 font-extrabold">
                                  <span>{f.label}</span>
                                  <span className="font-mono">{f.value}</span>
                                </div>
                                <p className="opacity-85 leading-snug">{f.detail}</p>
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Alternatives & Garmin Export Actions */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setSelectedDailyOptionIdx(0)}
                              className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border cursor-pointer transition-all ${
                                selectedDailyOptionIdx === 0
                                  ? 'bg-indigo-600 border-indigo-600 text-white'
                                  : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              Empfehlung
                            </button>
                            {dailyRecommendation.alternatives.map((alt, aIdx) => (
                              <button
                                key={aIdx}
                                type="button"
                                onClick={() => setSelectedDailyOptionIdx(aIdx + 1)}
                                className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border cursor-pointer transition-all ${
                                  selectedDailyOptionIdx === aIdx + 1
                                    ? 'bg-indigo-600 border-indigo-600 text-white'
                                    : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-indigo-400'
                                }`}
                              >
                                {alt.label}
                              </button>
                            ))}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleExportFit(displayedDailyWorkout, displayedDailySport)}
                              className="flex items-center gap-1 bg-amber-500 hover:bg-amber-600 text-slate-900 font-black px-3 py-1.5 rounded-xl text-[10px] transition-all cursor-pointer shadow-xs"
                              title="Als native binäre Garmin .FIT Workout-Datei herunterladen"
                            >
                              <Upload className="w-3 h-3 rotate-180" />
                              Garmin .FIT
                            </button>
                            <button
                              type="button"
                              onClick={() => handleExportTcx(displayedDailyWorkout, displayedDailySport)}
                              className="flex items-center gap-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold px-2.5 py-1.5 rounded-xl text-[10px] transition-all cursor-pointer border border-slate-200 dark:border-slate-700"
                              title="Als Training Center Database (.TCX) herunterladen"
                            >
                              <FileText className="w-3 h-3" />
                              .TCX
                            </button>
                            {displayedDailySport === 'cycling' && (
                              <button
                                type="button"
                                onClick={() => handleExportZwo(displayedDailyWorkout, displayedDailySport)}
                                className="flex items-center gap-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold px-2.5 py-1.5 rounded-xl text-[10px] transition-all cursor-pointer border border-slate-200 dark:border-slate-700"
                                title="Als Zwift / Smart-Trainer (.ZWO) herunterladen"
                              >
                                .ZWO
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setShowGarminImportHint((v) => !v)}
                              className="p-1.5 rounded-xl text-slate-400 hover:text-indigo-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
                              title="Garmin Import-Hinweis anzeigen"
                            >
                              <Info className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {showGarminImportHint && (
                          <div className="bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-900/60 rounded-xl p-2.5 text-[10px] text-indigo-800 dark:text-indigo-200 leading-relaxed">
                            <strong>Garmin Import:</strong> Verbinde deine Garmin-Uhr oder deinen Edge per USB (macOS z. B. mit OpenMTP / Android File Transfer) und kopiere die heruntergeladene <code className="font-mono font-bold">.fit</code>-Datei in den Ordner <code className="font-mono font-bold">GARMIN/NewFiles/</code>. Nach dem Trennen erscheint die Einheit automatisch unter <em>Training → Trainings</em>.
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* SIDE-BY-SIDE RUNNING & CYCLING COACH CARDS */}
                  <DualSportCoachCards
                    advice={dualSportAdvice}
                    activeSportChoice={dailySportChoice}
                    onSelectSportWorkout={(sport) => handleSelectDualSportWorkout(sport)}
                    onExportFit={handleExportFit}
                    onExportTcx={handleExportTcx}
                    onExportZwo={handleExportZwo}
                  />

                  {/* Main Work Grid */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                    {/* LEFT PANEL: Goal definition & GPX Parser */}
                    <div className="lg:col-span-5 space-y-6">
                      <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 p-5 rounded-3xl space-y-5">
                        <h3 className="text-xs font-black text-slate-700 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                          <Sliders className="w-4 h-4 text-indigo-500" />
                          1. Ziel-Konfiguration
                        </h3>

                        {/* Presets */}
                        <div className="space-y-1.5">
                          <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">Ziel-Schablone wählen</label>
                          <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                            {[
                              { id: '10k' as const, label: '10K' },
                              { id: 'halfmarathon' as const, label: 'Halbmarathon' },
                              { id: 'marathon' as const, label: 'Marathon' },
                              { id: 'granfondo' as const, label: 'Gran Fondo' },
                              { id: 'tour' as const, label: 'Eigene Tour' }
                            ].map((preset) => (
                              <button
                                key={preset.id}
                                type="button"
                                onClick={() => setGoalType(preset.id)}
                                className={`py-2 px-1.5 rounded-xl text-[11px] font-extrabold transition-all border cursor-pointer ${
                                  goalType === preset.id
                                    ? 'bg-indigo-600 border-indigo-600 text-white shadow-xs'
                                    : 'bg-white hover:bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                                }`}
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Sessions per week & Vitals Adaptation */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                          <div className="space-y-1">
                            <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">
                              Einheiten pro Woche ({adaptivePlan.resolvedSessionsPerWeek}×)
                            </label>
                            <div className="flex bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-0.5 rounded-xl">
                              {(['auto', 3, 4, 5, 6] as const).map((cnt) => (
                                <button
                                  key={String(cnt)}
                                  type="button"
                                  onClick={() => setSessionsPerWeek(cnt)}
                                  className={`flex-1 py-1 rounded-lg text-[10px] font-extrabold cursor-pointer transition-all ${
                                    sessionsPerWeek === cnt
                                      ? 'bg-indigo-600 text-white'
                                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
                                  }`}
                                >
                                  {cnt === 'auto' ? 'Auto' : `${cnt}×`}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="space-y-1">
                            <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">
                              Vitaldaten-Anpassung
                            </label>
                            <button
                              type="button"
                              onClick={() => setUseVitalsAdaptation((v) => !v)}
                              className={`w-full py-1.5 px-3 rounded-xl border text-[11px] font-bold flex items-center justify-between cursor-pointer transition-colors ${
                                useVitalsAdaptation
                                  ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
                                  : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500'
                              }`}
                            >
                              <span>{useVitalsAdaptation ? 'Aktiv (Garmin Vital & Last)' : 'Aus (Basisplan)'}</span>
                              <span className="font-mono text-[10px]">{useVitalsAdaptation ? 'AN' : 'AUS'}</span>
                            </button>
                          </div>
                        </div>

                        {/* Goal Name */}
                        <div className="space-y-1">
                          <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">Name des Ziels</label>
                          <input
                            type="text"
                            value={goalName}
                            onChange={e => setGoalName(e.target.value)}
                            placeholder="Z.B. Hamburg Marathon"
                            className="w-full px-3 py-2 text-xs font-bold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:border-indigo-500 text-slate-800 dark:text-white"
                          />
                        </div>

                        {/* Sport Selector */}
                        <div className="space-y-1.5">
                          <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">Sportart</label>
                          <div className="flex gap-2">
                            <button
                              onClick={() => setGoalSport('running')}
                              className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold transition-all border flex items-center justify-center gap-1.5 ${goalSport === 'running' ? 'bg-emerald-500/10 border-emerald-500 text-emerald-500' : 'bg-white border-slate-200 dark:bg-slate-800 dark:border-slate-700 text-slate-600 dark:text-slate-400'}`}
                            >
                              🏃 Laufen
                            </button>
                            <button
                              onClick={() => setGoalSport('cycling')}
                              className={`flex-1 py-2 px-3 rounded-xl text-xs font-bold transition-all border flex items-center justify-center gap-1.5 ${goalSport === 'cycling' ? 'bg-amber-500/10 border-amber-500 text-amber-500' : 'bg-white border-slate-200 dark:bg-slate-800 dark:border-slate-700 text-slate-600 dark:text-slate-400'}`}
                            >
                              🚴 Radsport
                            </button>
                          </div>
                        </div>

                        {/* Distance & Elevation inputs */}
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">Distanz (km)</label>
                            <div className="relative">
                              <input
                                type="number"
                                step="0.1"
                                value={goalDistance}
                                onChange={e => setGoalDistance(Math.max(0, parseFloat(e.target.value) || 0))}
                                className="w-full pl-3 pr-8 py-2 text-xs font-mono font-extrabold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:border-indigo-500 text-slate-800 dark:text-white"
                              />
                              <span className="absolute right-3 top-2.5 text-[9px] font-bold text-slate-400 uppercase">km</span>
                            </div>
                          </div>

                          <div className="space-y-1">
                            <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">Höhenmeter (hm)</label>
                            <div className="relative">
                              <input
                                type="number"
                                value={goalElevation}
                                onChange={e => setGoalElevation(Math.max(0, parseInt(e.target.value) || 0))}
                                className="w-full pl-3 pr-8 py-2 text-xs font-mono font-extrabold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:border-indigo-500 text-slate-800 dark:text-white"
                              />
                              <span className="absolute right-3 top-2.5 text-[9px] font-bold text-slate-400 uppercase">m</span>
                            </div>
                          </div>
                        </div>

                        {/* GPX Upload Zone */}
                        <div className="space-y-2">
                          <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">
                            GPX-Dateien laden (Optional für exakte Strecke)
                          </label>
                          <div
                            onDragEnter={handleDrag}
                            onDragOver={handleDrag}
                            onDragLeave={handleDrag}
                            onDrop={handleDrop}
                            className={`border-2 border-dashed rounded-2xl p-4 text-center transition-all relative ${dragActive ? 'border-indigo-500 bg-indigo-500/5' : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'} hover:border-indigo-500/50 cursor-pointer`}
                          >
                            <input
                              type="file"
                              multiple
                              accept=".gpx"
                              onChange={handleGpxUpload}
                              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                              id="gpx-goal-uploader"
                            />
                            <div className="flex flex-col items-center justify-center gap-1">
                              <Upload className="w-5 h-5 text-indigo-500 mb-1" />
                              <p className="text-[10px] font-black text-slate-700 dark:text-slate-300">
                                GPX-Dateien hier hineinziehen oder klicken
                              </p>
                              <p className="text-[8px] text-slate-400">
                                Ermittelt Höhenprofil & Distanz mehrerer GPX-Abschnitte dynamisch
                              </p>
                            </div>
                          </div>

                          {gpxLoading && (
                            <div className="text-center py-2 text-[10px] font-bold text-slate-400 flex items-center justify-center gap-1.5">
                              <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-500" />
                              Lese GPX-Tracks ein...
                            </div>
                          )}

                          {/* Uploaded GPX Tracks list */}
                          {uploadedGpxTracks.length > 0 && (
                            <div className="space-y-1.5 pt-2">
                              <div className="flex justify-between items-center">
                                <span className="text-[9px] font-extrabold text-slate-400 uppercase">Geladene Route ({uploadedGpxTracks.length})</span>
                                <button
                                  onClick={() => {
                                    setUploadedGpxTracks([]);
                                    setGoalDistance(
                                      goalType === '10k' ? 10 : goalType === 'marathon' ? 42.2 : goalType === 'halfmarathon' ? 21.1 : goalType === 'granfondo' ? 135 : 100
                                    );
                                    setGoalElevation(
                                      goalType === '10k' ? 60 : goalType === 'marathon' ? 300 : goalType === 'halfmarathon' ? 150 : goalType === 'granfondo' ? 2400 : 1500
                                    );
                                  }}
                                  className="text-[8px] font-bold text-rose-500 hover:underline cursor-pointer"
                                >
                                  Alle löschen
                                </button>
                              </div>
                              <div className="max-h-36 overflow-y-auto space-y-1 pr-1 border border-slate-100 dark:border-slate-800 rounded-xl p-1.5 bg-white dark:bg-slate-900">
                                {uploadedGpxTracks.map((track) => (
                                  <div key={track.id} className="flex items-center justify-between bg-slate-50 dark:bg-slate-800/40 p-1.5 rounded-lg border border-slate-100 dark:border-slate-800 text-[10px]">
                                    <div className="truncate flex-1 pr-2">
                                      <span className="font-extrabold text-slate-700 dark:text-slate-300 block truncate">{track.name}</span>
                                      <span className="font-mono text-slate-400 text-[8px] font-medium">
                                        {track.distance.toFixed(1)} km | ▲ {Math.round(track.ascent)} hm | {track.pointsCount} Punkte
                                      </span>
                                    </div>
                                    <button
                                      onClick={() => removeUploadedTrack(track.id)}
                                      className="text-slate-400 hover:text-rose-500 p-1 transition-colors cursor-pointer"
                                      title="Track entfernen"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* RIGHT PANEL: Sports Science Recommendations */}
                    <div className="lg:col-span-7 space-y-6">
                      {/* Vorbereitungs Score Card */}
                      <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 p-5 rounded-3xl space-y-4">
                        <div className="flex justify-between items-start">
                          <div>
                            <span className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">Berechnete Bereitschaft</span>
                            <h3 className="text-sm font-black text-slate-800 dark:text-white mt-0.5">
                              Ziel-Vorbereitungsindex
                            </h3>
                          </div>
                          <div className={`text-xl font-mono font-black ${trainingRecommendations.readinessScore >= 80 ? 'text-emerald-500' : trainingRecommendations.readinessScore >= 50 ? 'text-amber-500' : 'text-rose-500'}`}>
                            {trainingRecommendations.readinessScore}%
                          </div>
                        </div>

                        {/* Progress bar */}
                        <div className="h-2 w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                          <div 
                            className={`h-full rounded-full transition-all duration-500 ${trainingRecommendations.readinessScore >= 80 ? 'bg-emerald-500' : trainingRecommendations.readinessScore >= 50 ? 'bg-amber-500' : 'bg-rose-500'}`}
                            style={{ width: `${trainingRecommendations.readinessScore}%` }}
                          />
                        </div>

                        {/* Comparison blocks */}
                        <div className="grid grid-cols-2 gap-4 pt-2">
                          <div className="bg-white dark:bg-slate-800 p-3 rounded-2xl border border-slate-150 dark:border-slate-750">
                            <span className="block text-[8px] font-extrabold text-slate-400 uppercase">Aktuelle Fitness (CTL)</span>
                            <span className="text-base font-mono font-black text-slate-800 dark:text-white">{currentFitness.ctl}</span>
                          </div>
                          <div className="bg-white dark:bg-slate-800 p-3 rounded-2xl border border-slate-150 dark:border-slate-750">
                            <span className="block text-[8px] font-extrabold text-slate-400 uppercase">Empfohlene Fitness (Ziel-CTL)</span>
                            <span className="text-base font-mono font-black text-indigo-500">{trainingRecommendations.targetCtl}</span>
                          </div>
                        </div>

                        {/* Text callout feedback based on readiness */}
                        <div className="text-xs leading-relaxed text-slate-500 dark:text-slate-400 pt-1">
                          {trainingRecommendations.readinessScore >= 90 ? (
                            <div className="flex gap-2 items-start bg-emerald-500/5 text-emerald-600 dark:text-emerald-400 border border-emerald-500/10 p-3 rounded-2xl">
                              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                              <p>
                                <strong>Hervorragend vorbereitet!</strong> Dein aerobes CTL-Belastungsniveau ist stark genug, um das Ziel <strong>'{goalName}'</strong> souverän und gesund zu bewältigen. Halte dieses Level stabil und vermeide extreme Erhöhungen vor dem Event.
                              </p>
                            </div>
                          ) : trainingRecommendations.readinessScore >= 60 ? (
                            <div className="flex gap-2 items-start bg-amber-500/5 text-amber-600 dark:text-amber-400 border border-amber-500/10 p-3 rounded-2xl">
                              <Award className="w-4 h-4 shrink-0 mt-0.5" />
                              <p>
                                <strong>Solide Zwischenbasis!</strong> Du bist bereits auf einem guten Weg. Um das Risiko für muskuläre Übermüdung oder Krämpfe zu minimieren, solltest du deine Fitness durch progressive Steigerungen um weitere <strong>{trainingRecommendations.ctlGap} CTL-Punkte</strong> ausbauen.
                              </p>
                            </div>
                          ) : (
                            <div className="flex gap-2 items-start bg-rose-500/5 text-rose-600 dark:text-rose-400 border border-rose-500/10 p-3 rounded-2xl">
                              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                              <p>
                                <strong>Intensiver Trainingsaufbau empfohlen!</strong> Deine aktuelle Fitness (CTL = {currentFitness.ctl}) liegt deutlich unter dem sportwissenschaftlichen Zielkorridor. Um Verletzungen der Sehnen oder Gelenke zu verhindern, solltest du ein strukturiertes Ausdauertraining beginnen.
                              </p>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Bento grid metrics */}
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        <div className="bg-white dark:bg-slate-800 border border-slate-150 dark:border-slate-750 p-3 rounded-2xl">
                          <span className="block text-[8px] font-extrabold text-slate-400 uppercase">Wochen-TSS Ziel</span>
                          <span className="text-sm font-mono font-black text-slate-800 dark:text-white block mt-0.5">
                            {trainingRecommendations.weeklyTssTargetRange[0]} - {trainingRecommendations.weeklyTssTargetRange[1]}
                          </span>
                          <span className="text-[7.5px] font-bold text-slate-400">Punkte Trainingsstress</span>
                        </div>

                        <div className="bg-white dark:bg-slate-800 border border-slate-150 dark:border-slate-750 p-3 rounded-2xl">
                          <span className="block text-[8px] font-extrabold text-slate-400 uppercase">Est. Event-Dauer</span>
                          <span className="text-sm font-mono font-black text-indigo-500 block mt-0.5">
                            {trainingRecommendations.estDurationHours} Std
                          </span>
                          <span className="text-[7.5px] font-bold text-slate-400">Unter Belastung</span>
                        </div>

                        <div className="bg-white dark:bg-slate-800 border border-slate-150 dark:border-slate-750 p-3 rounded-2xl">
                          <span className="block text-[8px] font-extrabold text-slate-400 uppercase">Est. Event-Stress</span>
                          <span className="text-sm font-mono font-black text-amber-500 block mt-0.5">
                            {trainingRecommendations.estTss} TSS
                          </span>
                          <span className="text-[7.5px] font-bold text-slate-400">Einzeltagesreiz</span>
                        </div>

                        <div className="bg-white dark:bg-slate-800 border border-slate-150 dark:border-slate-750 p-3 rounded-2xl">
                          <span className="block text-[8px] font-extrabold text-slate-400 uppercase">Sichere Steigerung</span>
                          <span className="text-sm font-mono font-black text-emerald-500 block mt-0.5">
                            +{trainingRecommendations.safeWeeklyCtlRamp} CTL / W
                          </span>
                          <span className="text-[7.5px] font-bold text-slate-400">{trainingRecommendations.deloadRatioLabel}</span>
                        </div>
                      </div>

                      {/* 4-Pillar Adaptive Context Strip (Athlete + History + Vitals + Signals) */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-3.5 rounded-2xl space-y-1.5">
                          <span className="text-[9px] font-black uppercase tracking-wider text-amber-500 block">
                            Athletenprofil
                          </span>
                          <div className="text-xs font-mono font-bold text-slate-800 dark:text-slate-100">
                            {ftp} W ({userWeight > 0 ? (ftp / userWeight).toFixed(2) : '0.00'} W/kg) · {formatWeight(userWeight, appPrefs.unitSystem, 1)}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            Alter {userAge} J. · Karvonen {effectiveRhr}–{maxHr} bpm
                          </div>
                          {ftpEstimation.recommendedFtp !== null && (
                            <div className="flex items-center justify-between gap-1 pt-1 border-t border-slate-100 dark:border-slate-800 text-[10px]">
                              <span className="text-indigo-600 dark:text-indigo-400 font-bold">
                                eFTP: {ftpEstimation.recommendedFtp} W ({ftpEstimation.bestMethod?.label})
                              </span>
                              {Math.abs(ftpEstimation.recommendedFtp - ftp) >= 5 && (
                                <button
                                  type="button"
                                  onClick={() => handleSaveFtp(ftpEstimation.recommendedFtp!)}
                                  className="px-1.5 py-0.5 rounded bg-indigo-600 text-white font-bold text-[9px] cursor-pointer"
                                >
                                  Übernehmen
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-3.5 rounded-2xl space-y-1.5">
                          <span className="text-[9px] font-black uppercase tracking-wider text-indigo-500 block">
                            Trainingshistorie
                          </span>
                          <div className="text-xs font-mono font-bold text-slate-800 dark:text-slate-100">
                            CTL {currentFitness.ctl} · TSB {currentFitness.tsb} · ACWR {currentFitness.acwr}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            Längste: {formatDistance(activityProfile.longestSessionDistanceKm, appPrefs.unitSystem, appPrefs.language, 1)} · {activityProfile.avgWeeklySessions}×/Woche
                          </div>
                          {activityProfile.estimatedVdot && (
                            <div className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                              VDOT {activityProfile.estimatedVdot.toFixed(1)} · Schwelle {formatPaceFromSecPerKm(adaptivePlan.runningPaces.thresholdSecKm, appPrefs.unitSystem, true)}
                            </div>
                          )}
                        </div>

                        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-3.5 rounded-2xl space-y-1.5">
                          <span className="text-[9px] font-black uppercase tracking-wider text-rose-500 block">
                            Garmin Vitaldaten &amp; Schutz
                          </span>
                          <div className="text-xs font-mono font-bold text-slate-800 dark:text-slate-100">
                            Readiness: {resolvedVitals?.readinessScore ?? '—'} · Schlaf: {resolvedVitals?.sleepHoursAvg7d ?? '—'} h
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            RHR-Trend: {resolvedVitals?.rhr7dDelta !== null && resolvedVitals?.rhr7dDelta !== undefined ? `${resolvedVitals.rhr7dDelta >= 0 ? '+' : ''}${resolvedVitals.rhr7dDelta} bpm` : '—'} · Stress: {resolvedVitals?.stressAvg7d ?? '—'}
                          </div>
                          <div
                            className={`text-[10px] font-bold ${
                              adaptivePlan.vitalsModulation.status === 'recovery'
                                ? 'text-rose-600 dark:text-rose-400'
                                : adaptivePlan.vitalsModulation.status === 'caution'
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-emerald-600 dark:text-emerald-400'
                            }`}
                          >
                            W1 Faktor: {Math.round(adaptivePlan.vitalsModulation.appliedMultiplier * 100)}% ({adaptivePlan.vitalsModulation.intensityCap})
                          </div>
                        </div>
                      </div>

                      {adaptivePlan.coachingSignals.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {adaptivePlan.coachingSignals.map((sig, idx) => (
                            <div
                              key={idx}
                              title={sig.detail}
                              className={`px-3 py-1.5 rounded-xl border text-[10px] font-semibold flex items-center gap-1.5 ${
                                sig.tone === 'rose'
                                  ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900/50 text-rose-700 dark:text-rose-300'
                                  : sig.tone === 'amber'
                                    ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/50 text-amber-700 dark:text-amber-300'
                                    : sig.tone === 'emerald'
                                      ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/50 text-emerald-700 dark:text-emerald-300'
                                      : 'bg-indigo-50 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-900/50 text-indigo-700 dark:text-indigo-300'
                              }`}
                            >
                              <span className="font-black">{sig.title}:</span>
                              <span className="opacity-90">{sig.detail}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* SCIENTIFIC PERIODIZED TRAINING PLAN */}
                      <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 p-5 rounded-3xl space-y-5">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div>
                            <h4 className="text-xs font-black text-slate-800 dark:text-white uppercase tracking-wider flex items-center gap-1.5">
                              <Calendar className="w-4 h-4 text-indigo-500" />
                              3. Dein Wissenschaftlicher Trainingsplan
                            </h4>
                            <span className="text-[9px] text-slate-400 font-bold block mt-0.5">
                              Periodisiertes Ausdauermodell (Base &gt; Build &gt; Peak &gt; Taper)
                            </span>
                          </div>
                          
                          {/* Duration Selectors */}
                          <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                            {([4, 8, 12] as const).map((d) => (
                              <button
                                key={d}
                                onClick={() => {
                                  setPlanDuration(d);
                                  setSelectedWeekIndex(0);
                                }}
                                className={`px-2.5 py-1 rounded-lg text-[10px] font-extrabold transition-all ${planDuration === d ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'}`}
                              >
                                {d} Wochen
                              </button>
                            ))}
                          </div>
                        </div>

                         {/* Activity Profile Adaptation Badge & Database History Selector */}
                        <div className="bg-white dark:bg-slate-900 border border-slate-150 dark:border-slate-750 p-4 rounded-2xl space-y-4">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                            <div>
                              <span className="text-[9px] font-extrabold text-slate-400 uppercase tracking-wider block">
                                SQLite Datenbank-Analysefenster
                              </span>
                              <span className="text-[11px] text-slate-600 dark:text-slate-300 font-bold block mt-0.5">
                                Zeitraum für die Ermittlung deines Ist-Zustands:
                              </span>
                            </div>
                            <div className="flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl self-start sm:self-auto">
                              <button
                                onClick={() => setHistoryAnalysisRange('1week')}
                                className={`px-2 py-1 rounded-lg text-[9px] font-extrabold transition-all cursor-pointer ${historyAnalysisRange === '1week' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'}`}
                              >
                                Letzte Woche
                              </button>
                              <button
                                onClick={() => setHistoryAnalysisRange('4weeks')}
                                className={`px-2 py-1 rounded-lg text-[9px] font-extrabold transition-all cursor-pointer ${historyAnalysisRange === '4weeks' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'}`}
                              >
                                Letzte 4 Wochen
                              </button>
                              <button
                                onClick={() => setHistoryAnalysisRange('all')}
                                className={`px-2 py-1 rounded-lg text-[9px] font-extrabold transition-all cursor-pointer ${historyAnalysisRange === 'all' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'}`}
                              >
                                Ganze Historie
                              </button>
                            </div>
                          </div>

                          <div className="flex gap-3 items-start">
                            <div className="bg-emerald-500/10 p-1.5 rounded-xl border border-emerald-500/20 text-emerald-500 shrink-0">
                              <Activity className="w-4 h-4" />
                            </div>
                            <div className="text-[11px] leading-relaxed">
                              <strong className="text-slate-700 dark:text-slate-300 block">
                                Analyse: {activityProfile.historyRangeLabel} ({activityProfile.filteredCount} von {activities.length} Aktivitäten geladen)
                              </strong>
                              <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                                Im ausgewählten Zeitraum zeigt deine Trainingshistorie durchschnittlich <strong className="text-indigo-500">{activityProfile.avgWeeklySessions} Einheiten</strong> mit <strong className="text-indigo-500">{activityProfile.avgWeeklyDistance} km</strong> pro Woche. 
                                {activityProfile.isTrained ? (
                                  <span className="text-emerald-500 font-medium"> Aufgrund deiner stabilen sportlichen Basis startet dein Trainingsplan direkt mit anspruchsvollen Schwellenreizen.</span>
                                ) : (
                                  <span className="text-amber-500 font-medium"> Aufgrund des geringeren aktuellen Volumens wurde die Intensität gedämpft, um eine Gelenk- und Sehnenüberlastung zu vermeiden.</span>
                                )}
                              </p>
                            </div>
                          </div>
                        </div>

                        {/* Horizontal Week Timeline Picker */}
                        <div className="space-y-2">
                          <label className="text-[10px] font-extrabold text-slate-400 uppercase tracking-wider block">Woche auswählen</label>
                          <div className="flex gap-2 overflow-x-auto pb-1.5 scrollbar-thin">
                            {generatedPlan.map((week, idx) => (
                              <button
                                key={week.weekNumber}
                                onClick={() => setSelectedWeekIndex(idx)}
                                className={`shrink-0 py-2 px-3.5 rounded-xl text-center border transition-all cursor-pointer ${selectedWeekIndex === idx ? 'bg-indigo-600 border-indigo-600 text-white shadow-md' : 'bg-white hover:bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'}`}
                              >
                                <span className="block text-[10px] font-black uppercase">W{week.weekNumber}</span>
                                <span className="block text-[8px] font-mono opacity-80 mt-0.5">
                                  {week.targetTss} TSS · {week.estimatedHours}h{week.vitalsAdapted ? ' 🩺' : ''}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Active Week Details Card */}
                        {generatedPlan[selectedWeekIndex] && (
                          <div className="space-y-4 pt-1">
                            {/* Phase Theory Box */}
                            <div className="bg-indigo-500/5 border border-indigo-500/10 p-4 rounded-2xl space-y-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <span className="bg-indigo-600 text-white text-[9px] px-2 py-0.5 rounded-md font-extrabold uppercase tracking-wide">
                                    {generatedPlan[selectedWeekIndex].phase}
                                  </span>
                                  {generatedPlan[selectedWeekIndex].vitalsAdapted && (
                                    <span className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[9px] px-2 py-0.5 rounded-md font-extrabold uppercase">
                                      Vital- &amp; Last-angepasst
                                    </span>
                                  )}
                                </div>
                                <span className="text-xs font-mono font-extrabold text-indigo-600 dark:text-indigo-400">
                                  Soll: {generatedPlan[selectedWeekIndex].targetTss} TSS · ~{generatedPlan[selectedWeekIndex].estimatedHours} Std
                                </span>
                              </div>
                              <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-350 pt-1">
                                {generatedPlan[selectedWeekIndex].phaseDesc}
                              </p>
                            </div>

                            {/* Workouts Container */}
                            <div className="space-y-3.5">
                              {generatedPlan[selectedWeekIndex].workouts.map((workout: PlannedWorkout, wIdx: number) => (
                                <div 
                                  key={wIdx} 
                                  className="bg-white dark:bg-slate-800 border border-slate-150 dark:border-slate-750 rounded-2xl p-4 space-y-3 shadow-xs hover:border-indigo-500/30 transition-all"
                                >
                                  {/* Workout Header */}
                                  <div className="flex justify-between items-start gap-2">
                                    <div>
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="text-[8px] font-mono font-extrabold px-1.5 py-0.5 rounded-md uppercase bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                                          {workout.dayLabel}
                                        </span>
                                        <span className="text-[8px] font-mono font-extrabold px-1.5 py-0.5 rounded-md uppercase bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 border border-indigo-100 dark:border-indigo-950">
                                          Einheit {wIdx + 1} • {workout.tss} TSS • ~{workout.estimatedDurationMin} Min
                                        </span>
                                        {workout.targetDistanceKm && (
                                          <span className="text-[8px] font-mono font-bold text-slate-400">
                                            (~{formatDistance(workout.targetDistanceKm, appPrefs.unitSystem, appPrefs.language, 1)})
                                          </span>
                                        )}
                                      </div>
                                      <h5 className="text-xs font-extrabold text-slate-800 dark:text-white mt-1.5">
                                        {workout.title}
                                      </h5>
                                    </div>
                                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                        <button
                                          type="button"
                                          onClick={() => handleExportFit(workout)}
                                          className="flex items-center gap-1 bg-amber-500 hover:bg-amber-600 text-slate-900 font-extrabold px-2.5 py-1 rounded-lg text-[9px] transition-all cursor-pointer shadow-xs"
                                          title="Als native Garmin .FIT Workout-Datei für Uhr/Edge herunterladen (GARMIN/NewFiles/)"
                                        >
                                          <Upload className="w-3 h-3 rotate-180" />
                                          Garmin .FIT
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleExportTcx(workout)}
                                          className="flex items-center gap-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 font-bold px-2 py-1 rounded-lg text-[9px] transition-all cursor-pointer"
                                          title="Als .TCX Workout herunterladen"
                                        >
                                          <FileText className="w-3 h-3" />
                                          .TCX
                                        </button>
                                        {goalSport === 'cycling' && (
                                          <button
                                            type="button"
                                            onClick={() => handleExportZwo(workout)}
                                            className="flex items-center gap-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 font-bold px-2 py-1 rounded-lg text-[9px] transition-all cursor-pointer"
                                            title="Als Zwift .ZWO Workout herunterladen"
                                          >
                                            .ZWO
                                          </button>
                                        )}
                                      </div>
                                    </div>

                                  <div className="h-5 flex items-end gap-0.5 pt-0.5">
                                    {getWorkoutStepVisuals(workout, goalSport, ftp, maxHr, effectiveRhr).map((seg, sBarIdx) => (
                                      <div
                                        key={sBarIdx}
                                        title={`${seg.label}: ${seg.minutes} Min`}
                                        style={{ flexGrow: Math.max(1, seg.minutes), height: `${seg.heightPct}%` }}
                                        className={`${seg.colorClass} rounded-t-sm min-w-[4px] opacity-85`}
                                      />
                                    ))}
                                  </div>

                                  <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed">
                                    {workout.description}
                                  </p>
                                  <p className="text-[9.5px] font-semibold text-indigo-600 dark:text-indigo-400">
                                    Begründung: {workout.rationale}
                                  </p>

                                  {/* Workout Steps */}
                                  <div className="border-t border-slate-100 dark:border-slate-755 pt-2.5 space-y-1.5">
                                    <span className="text-[8px] font-extrabold text-slate-400 uppercase tracking-wider block">
                                      Geplante Abschnitte (Workouts-Struktur)
                                    </span>
                                    <div className="space-y-1">
                                      {workout.steps.map((step, sIdx) => (
                                        <div 
                                          key={sIdx} 
                                          className="flex flex-wrap items-center justify-between gap-2 text-[10px] bg-slate-50 dark:bg-slate-800/65 p-1.5 rounded-lg border border-slate-100/50 dark:border-slate-800"
                                        >
                                          <div className="flex items-center gap-2">
                                            <span className="font-mono text-slate-400 text-[8px]">{sIdx + 1}.</span>
                                            <span className="font-bold text-slate-700 dark:text-slate-300">
                                              {step.name} {step.reps && step.reps > 1 ? `(${step.reps}x)` : ''}
                                            </span>
                                          </div>
                                          <div className="flex flex-wrap items-center gap-2 font-mono">
                                            <span className="text-slate-500 font-bold">
                                              {step.durationMinutes} Min
                                            </span>
                                            {step.restDurationMinutes ? (
                                              <span className="text-slate-400 text-[9px]">
                                                (+{step.restDurationMinutes}m Pause)
                                              </span>
                                            ) : null}
                                            <span className="text-slate-300">|</span>
                                            {goalSport === 'cycling' && step.targetWattsRange ? (
                                              <span className="text-amber-500 font-black">
                                                {step.targetWattsRange[0]}–{step.targetWattsRange[1]} W ({step.targetFtpPercent}% FTP)
                                              </span>
                                            ) : step.targetPaceRangeSecKm ? (
                                              <span className="text-indigo-500 font-black">
                                                {formatPaceFromSecPerKm(step.targetPaceRangeSecKm[0], appPrefs.unitSystem, false)}–{formatPaceFromSecPerKm(step.targetPaceRangeSecKm[1], appPrefs.unitSystem, true)}
                                              </span>
                                            ) : null}
                                            {step.targetHrBpmRange && (
                                              <span className="text-emerald-500 font-black">
                                                {step.targetHrBpmRange[0]}–{step.targetHrBpmRange[1]} bpm ({step.targetHrrPercent ?? step.targetHrPercent}% HRR)
                                              </span>
                                            )}
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>

                            {/* Garmin Import Guide */}
                            <div className="bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 text-[10px] text-slate-500 dark:text-slate-400 space-y-1.5">
                              <h6 className="font-extrabold text-slate-700 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1 text-[9px]">
                                <Info className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                                Wie lade ich das Training auf meine Garmin Uhr?
                              </h6>
                              <ol className="list-decimal list-inside space-y-1 pl-1">
                                <li>Lade das Workout über die <strong className="text-amber-500 font-bold">Garmin Export</strong> Buttons als <strong className="font-bold">.TCX</strong> herunter.</li>
                                <li>Gehe auf <a href="https://connect.garmin.com" target="_blank" rel="noopener noreferrer" className="text-indigo-500 hover:underline font-bold">connect.garmin.com</a> im Browser.</li>
                                <li>Öffne im Menü links <strong className="font-semibold">"Training & Planung" &gt; "Trainings"</strong>.</li>
                                <li>Klicke ganz oben rechts auf <strong className="font-semibold">"Training importieren"</strong> und wähle die heruntergeladene Datei aus.</li>
                                <li>Das Training erscheint jetzt in deiner Garmin Connect Bibliothek und kann an dein Garmin Gerät (Fenix, Forerunner, Edge etc.) übertragen werden!</li>
                              </ol>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 4: Comprehensive Activity List & Inspector */}
              {activeTab === 'activities' && !selectedActivity && (
                <div className="space-y-4">
                  {/* Search and Filters */}
                  <div className="flex flex-col sm:flex-row gap-3 items-center justify-between">
                    <div className="relative w-full sm:w-72">
                      <input 
                        type="text"
                        placeholder="Aktivität suchen..."
                        value={searchQuery}
                        onChange={e => setSearchQuery(e.target.value)}
                        className="w-full pl-3 pr-3 py-2 bg-slate-50 border border-slate-200 dark:bg-slate-800 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-white focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    
                    <div className="flex gap-2 w-full sm:w-auto overflow-x-auto">
                      <button
                        onClick={() => setFilterType('all')}
                        className={`px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${filterType === 'all' ? 'bg-slate-800 text-white' : 'bg-slate-50 hover:bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}
                      >
                        Alle Sportarten
                      </button>
                      <button
                        onClick={() => setFilterType('cycling')}
                        className={`px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${filterType === 'cycling' ? 'bg-amber-500 text-white' : 'bg-slate-50 hover:bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}
                      >
                        🚴 Radsport
                      </button>
                      <button
                        onClick={() => setFilterType('running')}
                        className={`px-3 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${filterType === 'running' ? 'bg-emerald-500 text-white' : 'bg-slate-50 hover:bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}
                      >
                        🏃 Laufen
                      </button>
                    </div>
                  </div>

                  {/* List Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {filteredActivitiesList.map((act) => {
                      const isCycling = isCyclingType(act.type, act.name);
                      
                      return (
                        <div 
                          key={act.id}
                          onClick={() => setSelectedActivity(act)}
                          className="bg-white dark:bg-slate-800 border border-slate-200/60 dark:border-slate-750 rounded-2xl p-4 shadow-sm hover:shadow-md hover:border-amber-500/30 transition-all cursor-pointer group flex flex-col justify-between h-44"
                        >
                          <div>
                            <div className="flex justify-between items-start gap-1">
                              <span className="text-[10px] font-mono text-slate-400 font-bold">
                                {new Date(act.date).toLocaleDateString('de-DE')}
                              </span>
                              <span className={`text-[9px] font-extrabold px-1.5 py-0.5 rounded-md uppercase border ${isCycling ? 'bg-amber-500/5 text-amber-500 border-amber-500/10' : 'bg-emerald-500/5 text-emerald-500 border-emerald-500/10'}`}>
                                {isCycling ? '🚴 Radsport' : '🏃 Laufen'}
                              </span>
                            </div>
                            
                            <h4 className="text-xs font-extrabold text-slate-800 dark:text-white mt-2 group-hover:text-amber-500 transition-colors line-clamp-1">
                              {act.name}
                            </h4>
                            
                            {act.location && (
                              <p className="text-[9px] text-slate-400 font-semibold mt-0.5">
                                📍 {act.location}
                              </p>
                            )}

                            {/* Mini metrics bar */}
                            <div className="grid grid-cols-3 gap-2 mt-4 text-center">
                              <div className="bg-slate-50 dark:bg-slate-900/60 p-1 rounded-lg">
                                <span className="block text-[8px] text-slate-400 uppercase font-bold">Distanz</span>
                                <span className="text-xs font-black font-mono text-slate-700 dark:text-slate-300">{act.distance.toFixed(1)} km</span>
                              </div>
                              <div className="bg-slate-50 dark:bg-slate-900/60 p-1 rounded-lg">
                                <span className="block text-[8px] text-slate-400 uppercase font-bold">Dauer</span>
                                <span className="text-xs font-black font-mono text-slate-700 dark:text-slate-300">
                                  {Math.floor(act.duration / 3600)}h {Math.floor((act.duration % 3600) / 60)}m
                                </span>
                              </div>
                              <div className="bg-slate-50 dark:bg-slate-900/60 p-1 rounded-lg">
                                <span className="block text-[8px] text-slate-400 uppercase font-bold">Belastung</span>
                                <span className="text-xs font-black font-mono text-amber-500">{act.tss} TSS</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
                            <span>Wissenschaftlich analysieren</span>
                            <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* TAB 4-B: Detailed Activity Deep-Dive Inspector */}
              {activeTab === 'activities' && selectedActivity && (
                <div className="space-y-6">
                  {/* Back button */}
                  <button 
                    onClick={() => setSelectedActivity(null)}
                    className="flex items-center gap-1.5 text-xs font-extrabold text-slate-500 hover:text-slate-700 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 px-3.5 py-2 rounded-xl transition-all cursor-pointer"
                  >
                    ← Zurück zur Übersicht
                  </button>

                  <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 rounded-3xl p-5 space-y-6">
                    {/* Activity metadata */}
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-200/40">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-mono text-slate-400 font-bold">
                            {new Date(selectedActivity.date).toLocaleDateString('de-DE')}
                          </span>
                          <span className={`text-[9px] font-extrabold px-2 py-0.5 rounded-md uppercase border ${selectedActivity.type.toLowerCase().includes('cycle') || selectedActivity.type.toLowerCase().includes('bike') ? 'bg-amber-500/5 text-amber-500 border-amber-500/10' : 'bg-emerald-500/5 text-emerald-500 border-emerald-500/10'}`}>
                            {selectedActivity.type.toLowerCase().includes('cycle') || selectedActivity.type.toLowerCase().includes('bike') ? '🚴 Radsport' : '🏃 Laufen'}
                          </span>
                        </div>
                        <h2 className="text-base font-black text-slate-800 dark:text-white mt-1">
                          {selectedActivity.name}
                        </h2>
                        {selectedActivity.location && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                            📍 {selectedActivity.location}
                          </p>
                        )}
                      </div>

                      {/* Advanced sports metrics */}
                      <div className="flex flex-wrap gap-2">
                        <div className="bg-amber-500/5 text-amber-500 border border-amber-500/10 rounded-2xl px-3.5 py-2 text-center shadow-2xs">
                          <span className="block text-[8px] font-extrabold uppercase tracking-wider text-amber-600">Normalized Power</span>
                          <span className="text-lg font-black font-mono">
                            {(selectedActivity as any).np > 0 ? `${(selectedActivity as any).np} W` : 'Keine Daten'}
                          </span>
                        </div>
                        
                        <div className="bg-indigo-500/5 text-indigo-500 border border-indigo-500/10 rounded-2xl px-3.5 py-2 text-center shadow-2xs">
                          <span className="block text-[8px] font-extrabold uppercase tracking-wider text-indigo-600">Intensitätsfaktor (IF)</span>
                          <span className="text-lg font-black font-mono">
                            {(selectedActivity as any).intensityFactor ? (selectedActivity as any).intensityFactor.toFixed(2) : '0.00'}
                          </span>
                        </div>

                        <div className="bg-emerald-500/5 text-emerald-500 border border-emerald-500/10 rounded-2xl px-3.5 py-2 text-center shadow-2xs">
                          <span className="block text-[8px] font-extrabold uppercase tracking-wider text-emerald-600">Stress-Score (TSS)</span>
                          <span className="text-lg font-black font-mono">
                            {(selectedActivity as any).tss} TSS
                          </span>
                        </div>

                        <div className="bg-rose-500/5 text-rose-500 border border-rose-500/10 rounded-2xl px-3.5 py-2 text-center shadow-2xs">
                          <span className="block text-[8px] font-extrabold uppercase tracking-wider text-rose-600">Variabilitätsindex (VI)</span>
                          <span className="text-lg font-black font-mono">
                            {(selectedActivity as any).variabilityIndex ? (selectedActivity as any).variabilityIndex.toFixed(2) : '1.00'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Simple summary cards */}
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
                      <div className="bg-white dark:bg-slate-800 p-3.5 rounded-2xl border border-slate-200/50">
                        <span className="text-[9px] text-slate-400 font-extrabold uppercase block mb-0.5">Distanz</span>
                        <span className="text-lg font-black font-mono text-slate-800 dark:text-white">{selectedActivity.distance.toFixed(2)} km</span>
                      </div>
                      
                      <div className="bg-white dark:bg-slate-800 p-3.5 rounded-2xl border border-slate-200/50">
                        <span className="text-[9px] text-slate-400 font-extrabold uppercase block mb-0.5">Dauer</span>
                        <span className="text-lg font-black font-mono text-slate-800 dark:text-white">
                          {Math.floor(selectedActivity.duration / 3600)}h {Math.floor((selectedActivity.duration % 3600) / 60)}m {Math.floor(selectedActivity.duration % 60)}s
                        </span>
                      </div>

                      <div className="bg-white dark:bg-slate-800 p-3.5 rounded-2xl border border-slate-200/50">
                        <span className="text-[9px] text-slate-400 font-extrabold uppercase block mb-0.5">Höhenmeter</span>
                        <span className="text-lg font-black font-mono text-slate-800 dark:text-white">
                          ▲ {Math.round(selectedActivity.ascent || 0)} m | ▼ {Math.round(selectedActivity.descent || 0)} m
                        </span>
                      </div>

                      <div className="bg-white dark:bg-slate-800 p-3.5 rounded-2xl border border-slate-200/50">
                        <span className="text-[9px] text-slate-400 font-extrabold uppercase block mb-0.5">Kalorien & Herzfrequenz</span>
                        <span className="text-sm font-black font-mono text-slate-800 dark:text-white block mt-0.5">
                          🔥 {selectedActivity.calories || 0} kcal
                        </span>
                        <span className="text-[9px] font-bold text-slate-400 font-mono block mt-0.5">
                          Ø Puls: {selectedActivity.avg_hr || 'N/A'} bpm
                        </span>
                      </div>
                    </div>

                    {/* Dual-Axis Telemetry Chart */}
                    {loadingPoints ? (
                      <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl p-6 flex items-center justify-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                        <RefreshCw className="w-4 h-4 animate-spin text-indigo-500" />
                        <span>Lade detaillierte Telemetrie-Punkte aus SQLite…</span>
                      </div>
                    ) : activityPoints.length > 5 ? (
                      <div className="bg-white dark:bg-slate-800 border border-slate-250/50 rounded-2xl p-4">
                        <h3 className="text-xs font-black text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-4">
                          Detailliertes Telemetrie-Diagramm
                        </h3>

                        <div className="h-72 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart
                              data={activityPoints}
                              margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                            >
                              <CartesianGrid strokeDasharray="3 3" opacity={0.15} />
                              <XAxis 
                                dataKey="time" 
                                stroke="#888888" 
                                fontSize={8}
                                tickFormatter={(val) => {
                                  if (!val) return '';
                                  try {
                                    const d = new Date(val);
                                    return Number.isNaN(d.getTime())
                                      ? String(val)
                                      : d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
                                  } catch {
                                    return '';
                                  }
                                }}
                                tickLine={false} 
                              />
                              <YAxis 
                                yAxisId="left"
                                stroke="#888888" 
                                fontSize={8}
                                tickLine={false}
                                label={{ value: 'Puls / Watt', angle: -90, position: 'insideLeft', fontSize: 8 }}
                              />
                              <YAxis 
                                yAxisId="right"
                                orientation="right"
                                stroke="#888888" 
                                fontSize={8}
                                tickLine={false}
                                label={{ value: 'Höhe (m)', angle: 90, position: 'insideRight', fontSize: 8 }}
                              />
                              <Tooltip 
                                contentStyle={{ backgroundColor: 'rgba(15, 23, 42, 0.95)', border: 'none', borderRadius: '12px', fontSize: '10px', color: '#fff' }}
                              />
                              
                              <Line yAxisId="left" type="monotone" name="Puls (bpm)" dataKey="hr" stroke="#f43f5e" strokeWidth={1.5} dot={false} />
                              <Line yAxisId="left" type="monotone" name="Leistung (W)" dataKey="power" stroke="#fbbf24" strokeWidth={1.5} dot={false} />
                              <Line yAxisId="right" type="monotone" name="Höhe (m)" dataKey="ele" stroke="#3b82f6" strokeWidth={1} dot={false} />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    ) : (
                      <div className="bg-white dark:bg-slate-800 border border-slate-250/50 rounded-2xl p-6 text-center text-xs text-slate-500">
                        Keine detaillierten GPX/FIT-Verlaufspunkte vorhanden (Aktivität hat eventuell nur Zusammenfassungsdaten).
                      </div>
                    )}
                  </div>
                </div>
              )}

            </div>
          </div>
        )}
    </div>
  );

  useEffect(() => {
    if (isEmbedded) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = originalOverflow;
    };
  }, [onClose, isEmbedded]);

  if (isEmbedded) {
    return mainContent;
  }

  return (
    <div 
      className="fixed inset-0 z-[2000] bg-slate-900/50 backdrop-blur-md flex items-center justify-center p-0 md:p-4 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] overflow-hidden cursor-pointer" 
      onClick={onClose}
    >
      <motion.div 
        initial={{ opacity: 0, scale: 0.95, y: 15 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 15 }}
        className="w-full h-full md:max-w-7xl md:h-[92vh] bg-white dark:bg-slate-900 md:rounded-2xl shadow-2xl flex flex-col overflow-hidden border border-slate-100 dark:border-slate-800 cursor-default"
        onClick={(e) => e.stopPropagation()}
      >
        {mainContent}
      </motion.div>
    </div>
  );
}
