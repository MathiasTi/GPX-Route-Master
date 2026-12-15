import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  X, Activity, Zap, Heart, TrendingUp, Calendar, Filter, Award, 
  Info, BarChart2, CheckCircle2, ChevronRight, ChevronDown, Play, Maximize2,
  Database, RefreshCw, Layers, Sparkles, Sliders, AlertTriangle,
  Upload, Target, Trash2, Plus, FileText, ShieldCheck, Scale, Repeat
} from 'lucide-react';
import { 
  ResponsiveContainer, LineChart, Line, AreaChart, Area, BarChart, Bar,
  XAxis, YAxis, Tooltip, CartesianGrid, Legend, ReferenceLine, ScatterChart, Scatter
} from 'recharts';
import { getApiUrl, apiFetch } from '../utils/api';
import { isCyclingType, isEBikeType, isRunningType, isStopWatchType } from '../utils/gpxUtils';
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
import { type LongitudinalActivityInput } from '../utils/sportsMetricsEngine';
import { estimateFtpFromActivities } from '../utils/ftpEstimator';
import type { TrainingVitalsSnapshot } from '../utils/trainingPlanEngine';
import { SeasonPolarizationTab } from './analysis/SeasonPolarizationTab';
import { PrAndHausrundenTab, type PrAndHausrundenActivity } from './analysis/PrAndHausrundenTab';
import type { SeasonActivityInput } from '../utils/seasonAndPolarizationEngine';
import {
  calendarDaysBetween,
  classifyActivityCategory,
  computeDatasetQualityReport,
  computeUnifiedActivityLoad,
  computeUnifiedBanisterSeries,
  extractActivitySamples,
  formatLocalIsoDay,
  toLocalIsoDay
} from '../utils/trainingLoadEngine';

export type FitnessDashboardTab = 'ctl' | 'load_safety' | 'season_8020' | 'prs_routes' | 'power' | 'zones' | 'activities';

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
  const [activeTab, setActiveTab] = useState<FitnessDashboardTab>(initialTab || 'ctl');

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  const [performanceMetric, setPerformanceMetric] = useState<'speed' | 'hr' | 'both'>('both');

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
      .map(act => ({ act, classification: classifyActivityCategory(act.type, act.name) }))
      .filter(({ classification }) => !classification.isStopWatch)
      .map(({ act, classification }) => {
        let points: any[] = [];
        if (act.points_json) {
          try {
            const parsed = JSON.parse(act.points_json);
            if (Array.isArray(parsed)) points = parsed;
          } catch (e) {}
        }

        const extracted = extractActivitySamples(points, {
          allowPower: classification.isCogganPowerEligible
        });
        const { powerSamples, hrSamples, powerSum, hrSum, hrSpikeCount, powerSpikeCount } = extracted;

        const safeDuration = Number.isFinite(Number(act.duration)) && Number(act.duration) > 0 ? Number(act.duration) : 0;
        const precomputedPower = act.powerTelemetry?.hasPower ? act.powerTelemetry : null;
        const hasRawPower = Boolean(precomputedPower) || powerSamples.length > 5;
        // Gate running wrist power, other sports & e-bike motor power out of Coggan cycling NP / FTP TSS / MMP / zones
        const hasPower = classification.isCogganPowerEligible && hasRawPower;
        const hasHr = hrSamples.length > 5;
        const avgHrSampled = hrSamples.length > 0 ? hrSum / hrSamples.length : 0;
        const avgPowerSampled = powerSamples.length > 0 ? powerSum / powerSamples.length : 0;

        let calculatedNp = 0;
        let calculatedVi = 1.0;
        const peaks: Record<number, number> = {};

        if (hasPower && precomputedPower) {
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
            const rawPt = points[i];
            const rawPwr = Array.isArray(rawPt) ? Number(rawPt[4]) : Number(rawPt?.power);
            const pwr = Number.isFinite(rawPwr) && rawPwr >= 0 && rawPwr <= 2500 ? rawPwr : 0;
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
          calculatedVi = avgPowerSampled > 0 ? calculatedNp / avgPowerSampled : 1.0;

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
          classification,
          safeDuration,
          hasPower,
          hasHr,
          avgHrSampled,
          avgPowerSampled,
          hrSpikeCount,
          powerSpikeCount,
          np: calculatedNp,
          variabilityIndex: calculatedVi,
          peaks,
          pointsCount: points.length,
          points,
          powerSamples: hasPower ? powerSamples : [],
          hrSamples
        };
      });
  }, [activities]);

  // Stage 2: Lightweight O(N) FTP & MaxHR metric calculation via unified trainingLoadEngine
  const calculatedActivities = useMemo(() => {
    return parsedActivitiesTelemetry.map(entry => {
      const { act, classification, safeDuration, hasPower, avgHrSampled, np, hrSamples } = entry;
      const unifiedLoad = computeUnifiedActivityLoad({
        durationSec: safeDuration,
        category: classification.category,
        isEBike: classification.isEBike,
        isCogganPowerEligible: classification.isCogganPowerEligible,
        normalizedPower: hasPower ? np : null,
        avgHr: act.avg_hr || (avgHrSampled > 0 ? avgHrSampled : null),
        ftp,
        maxHr,
        rhr: effectiveRhr
      });

      return {
        ...act,
        tss: unifiedLoad.tss,
        np,
        intensityFactor: unifiedLoad.intensityFactor,
        loadSource: unifiedLoad.source,
        loadSourceLabel: unifiedLoad.sourceLabel,
        isEstimatedLoad: unifiedLoad.isEstimated,
        sportCategory: classification.category,
        isEBike: classification.isEBike,
        hrSpikeCount: entry.hrSpikeCount,
        powerSpikeCount: entry.powerSpikeCount,
        avgPowerSampled: entry.avgPowerSampled,
        variabilityIndex: entry.variabilityIndex,
        hasPower,
        hasHr: entry.hasHr,
        peaks: entry.peaks,
        pointsCount: entry.pointsCount,
        points: entry.points,
        powerSamples: entry.powerSamples,
        hrSamples
      };
    });
  }, [parsedActivitiesTelemetry, ftp, maxHr, effectiveRhr]);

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
  }, [combinedTrainings, appPrefs.language]);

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
      // Duration- and distance-weighted averages prevent short 10-min commutes from skewing 14-day trends
      const recentDist = recentHalf.reduce((sum, w) => sum + w.distance, 0);
      const recentDurSec = recentHalf.reduce((sum, w) => sum + w.duration, 0);
      const prevDist = previousHalf.reduce((sum, w) => sum + w.distance, 0);
      const prevDurSec = previousHalf.reduce((sum, w) => sum + w.duration, 0);

      const recentAvgSpeed = recentDurSec > 0 ? recentDist / (recentDurSec / 3600) : 0;
      const prevAvgSpeed = prevDurSec > 0 ? prevDist / (prevDurSec / 3600) : 0;
      
      speedDiff = recentAvgSpeed - prevAvgSpeed;
      if (speedDiff > 0.3) speedTrend = 'up';
      else if (speedDiff < -0.3) speedTrend = 'down';

      // Pace trend: faster running pace means lower min/km (distance-weighted)
      const recentAvgPace = recentDist > 0 ? (recentDurSec / 60) / recentDist : 0;
      const prevAvgPace = prevDist > 0 ? (prevDurSec / 60) / prevDist : 0;
      paceDiffSec = recentAvgPace > 0 && prevAvgPace > 0 ? Math.round((recentAvgPace - prevAvgPace) * 60) : 0;
      if (paceDiffSec <= -3) paceTrend = 'faster'; // faster is improved
      else if (paceDiffSec >= 3) paceTrend = 'slower';

      const recentHrActs = recentHalf.filter(w => w.avg_hr);
      const prevHrActs = previousHalf.filter(w => w.avg_hr);

      if (recentHrActs.length > 0 && prevHrActs.length > 0) {
        const recentHrDur = recentHrActs.reduce((sum, w) => sum + Math.max(1, w.duration), 0);
        const prevHrDur = prevHrActs.reduce((sum, w) => sum + Math.max(1, w.duration), 0);
        const recentHrDist = recentHrActs.reduce((sum, w) => sum + w.distance, 0);
        const prevHrDist = prevHrActs.reduce((sum, w) => sum + w.distance, 0);

        const recentAvgHr = recentHrActs.reduce((sum, w) => sum + (w.avg_hr || 0) * Math.max(1, w.duration), 0) / recentHrDur;
        const prevAvgHr = prevHrActs.reduce((sum, w) => sum + (w.avg_hr || 0) * Math.max(1, w.duration), 0) / prevHrDur;
        const recentHrAvgSpeed = recentHrDur > 0 ? recentHrDist / (recentHrDur / 3600) : 0;
        const prevHrAvgSpeed = prevHrDur > 0 ? prevHrDist / (prevHrDur / 3600) : 0;

        hrDiff = recentAvgHr - prevAvgHr;
        if (hrDiff > 1.5) hrTrend = 'up';
        else if (hrDiff < -1.5) hrTrend = 'down';

        // Efficiency Factor = Weighted Speed / Weighted HR on the exact HR-bearing workout subset
        const recentEf = recentAvgHr > 0 ? recentHrAvgSpeed / recentAvgHr : 0;
        const prevEf = prevAvgHr > 0 ? prevHrAvgSpeed / prevAvgHr : 0;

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

  // Scientific Fitness Model (CTL / ATL / TSB + Bias-Corrected EWMA ACWR) daily calculation (filtered by sport)
  const fitnessTrendData = useMemo(() => {
    const sortedActs = sportFilteredActivities
      .map(act => ({
        date: toLocalIsoDay(act.date),
        tss: Number.isFinite(act.tss) && act.tss >= 0 ? act.tss : 0
      }))
      .filter((act): act is { date: string; tss: number } => Boolean(act.date))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (sortedActs.length === 0) return [];

    const firstDateStr = sortedActs[0].date;
    let lastDateStr = sortedActs[sortedActs.length - 1].date;
    for (const act of calculatedActivities) {
      const dStr = toLocalIsoDay(act.date);
      if (dStr && dStr > lastDateStr) {
        lastDateStr = dStr;
      }
    }
    const todayLocalStr = formatLocalIsoDay(new Date());
    if (todayLocalStr > lastDateStr) {
      lastDateStr = todayLocalStr;
    }

    const dailyTssMap = new Map<string, number>();
    sortedActs.forEach(act => {
      dailyTssMap.set(act.date, (dailyTssMap.get(act.date) || 0) + act.tss);
    });

    return computeUnifiedBanisterSeries(dailyTssMap, {
      startDay: firstDateStr,
      endDay: lastDateStr,
      locale: getLocale(appPrefs.language)
    });
  }, [sportFilteredActivities, calculatedActivities, appPrefs.language]);

  // Current Fitness values (post-today balance on last day in timeline)
  const currentFitness = useMemo(() => {
    if (fitnessTrendData.length === 0) {
      return { ctl: 0, atl: 0, tsb: 0, acwr: null as number | null, acuteLoad7d: 0, chronicLoad42d: 0 };
    }
    const latest = fitnessTrendData[fitnessTrendData.length - 1];
    return {
      ...latest,
      tsb: latest.endTsb,
      acwr: latest.endAcwr
    };
  }, [fitnessTrendData]);

  // Transparent dataset quality & sensor coverage report for the active sport scope
  const datasetQuality = useMemo(() => {
    const validDays = sportFilteredActivities
      .map((a) => toLocalIsoDay(a.date))
      .filter((d): d is string => Boolean(d))
      .sort();
    const spanDays =
      validDays.length >= 2
        ? Math.max(1, calendarDaysBetween(validDays[0], validDays[validDays.length - 1]) + 1)
        : validDays.length;
    return computeDatasetQualityReport({
      activities: sportFilteredActivities.map((act) => ({
        date: act.date,
        loadSource: act.loadSource,
        category: act.sportCategory,
        isEBike: act.isEBike,
        hrSpikeCount: act.hrSpikeCount,
        powerSpikeCount: act.powerSpikeCount
      })),
      historySpanDays: spanDays
    });
  }, [sportFilteredActivities]);

  const longitudinalActivities = useMemo<LongitudinalActivityInput[]>(() => {
    return calculatedActivities
      .filter((act) => Boolean(act.date) && !isStopWatchType(act.type))
      .map((act) => ({
        id: act.id,
        name: act.name,
        date: toLocalIsoDay(act.date) || act.date,
        sport: act.sportCategory,
        distanceKm: Number(act.distance) || 0,
        durationSec: Number(act.duration) || 0,
        ascentM: act.ascent,
        tss: act.tss || 0,
        avgHr: act.avg_hr ?? null,
        avgPower: act.hasPower
          ? act.powerTelemetry?.avgPower ?? (act.avgPowerSampled > 0 ? Math.round(act.avgPowerSampled) : null)
          : null,
        normalizedPower: act.hasPower ? act.np : null,
        peaks: act.hasPower ? act.peaks : null
      }));
  }, [calculatedActivities]);

  const seasonActivities = useMemo<SeasonActivityInput[]>(() => {
    return calculatedActivities
      .filter((act) => Boolean(act.date) && !isStopWatchType(act.type))
      .map((act) => ({
        id: act.id,
        name: act.name,
        date: toLocalIsoDay(act.date) || act.date,
        sport: act.sportCategory,
        distanceKm: Number(act.distance) || 0,
        durationSec: Number(act.duration) || 0,
        ascentM: Number(act.ascent) || 0,
        tss: act.tss || 0,
        avgHr: act.avg_hr ?? null,
        intensityFactor: act.intensityFactor ?? null,
        hrSamples: act.hrSamples,
        powerSamples: act.hasPower ? act.powerSamples : []
      }));
  }, [calculatedActivities]);

  const prRouteActivities = useMemo<PrAndHausrundenActivity[]>(() => {
    return calculatedActivities
      .filter(
        (act) =>
          Boolean(act.date) &&
          !isStopWatchType(act.type) &&
          (act.sportCategory === 'cycling' || act.sportCategory === 'running')
      )
      .map((act) => ({
        id: act.id,
        name: act.name,
        date: toLocalIsoDay(act.date) || act.date,
        sport: act.sportCategory === 'running' ? 'running' : 'cycling',
        distanceKm: Number(act.distance) || 0,
        durationSec: Number(act.duration) || 0,
        ascentM: Number(act.ascent) || 0,
        avgHr: act.avg_hr ?? null,
        avgPowerW: act.hasPower
          ? act.powerTelemetry?.avgPower ?? (act.avgPowerSampled > 0 ? Math.round(act.avgPowerSampled) : null)
          : null,
        np: act.hasPower ? act.np : null,
        peaks: act.hasPower ? act.peaks : null,
        points: act.points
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
  }, [sportFilteredActivities, userWeight, appPrefs.language]);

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
      const isEbike = isEBikeType(act.type, act.name);
      // Never mix running wrist-power or e-bike motor power into Cycling Coggan 7-zone buckets
      const includePowerZones = !isEbike && (isRunningView || !isRun);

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


  // Multi-method auto FTP estimate from synced activities
  const ftpEstimation = useMemo(() => {
    return estimateFtpFromActivities(calculatedActivities, {
      userWeightKg: userWeight || 75,
      bikeWeightKg: appPrefs.bikeWeight ?? 8.5,
      lookbackDays: 90
    });
  }, [calculatedActivities, userWeight, appPrefs.bikeWeight]);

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
                className="flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:text-indigo-700 bg-indigo-50 hover:bg-indigo-100/60 dark:bg-indigo-950/30 dark:hover:bg-indigo-900/40 px-2.5 py-1.5 rounded-lg border border-indigo-200/40 transition-all cursor-pointer"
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
                id="btn-fitness-tab-season-8020"
                onClick={() => { setActiveTab('season_8020'); setSelectedActivity(null); }}
                className={`w-full flex items-center justify-center md:justify-start gap-2.5 px-3 py-2.5 rounded-xl text-xs font-black uppercase transition-all cursor-pointer border whitespace-nowrap shrink-0 ${activeTab === 'season_8020' ? 'bg-amber-500 border-amber-500 text-white shadow-md' : 'bg-white hover:bg-slate-100 dark:bg-slate-800 border-slate-200/50 dark:border-slate-700/50 text-slate-700 dark:text-slate-300'}`}
              >
                <Scale className="w-4 h-4" />
                Saison &amp; 80/20
              </button>

              <button
                id="btn-fitness-tab-prs-routes"
                onClick={() => { setActiveTab('prs_routes'); setSelectedActivity(null); }}
                className={`w-full flex items-center justify-center md:justify-start gap-2.5 px-3 py-2.5 rounded-xl text-xs font-black uppercase transition-all cursor-pointer border whitespace-nowrap shrink-0 ${activeTab === 'prs_routes' ? 'bg-amber-500 border-amber-500 text-white shadow-md' : 'bg-white hover:bg-slate-100 dark:bg-slate-800 border-slate-200/50 dark:border-slate-700/50 text-slate-700 dark:text-slate-300'}`}
              >
                <Repeat className="w-4 h-4" />
                PRs &amp; Hausrunden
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
                onClick={() => { setActiveTab('activities'); }}
                className={`w-full flex items-center justify-center md:justify-start gap-2.5 px-3 py-2.5 rounded-xl text-xs font-black uppercase transition-all cursor-pointer border whitespace-nowrap shrink-0 ${activeTab === 'activities' ? 'bg-amber-500 border-amber-500 text-white shadow-md' : 'bg-white hover:bg-slate-100 dark:bg-slate-800 border-slate-200/50 dark:border-slate-700/50 text-slate-700 dark:text-slate-300'}`}
              >
                <BarChart2 className="w-4 h-4" />
                Einzel-Aktivitäten ({calculatedActivities.length})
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
                  vitals={vitals}
                />
              )}

              {activeTab === 'season_8020' && (
                <SeasonPolarizationTab
                  activities={seasonActivities}
                  ftp={ftp}
                  maxHr={maxHr}
                  rhr={effectiveRhr}
                />
              )}

              {activeTab === 'prs_routes' && (
                <PrAndHausrundenTab
                  activities={prRouteActivities}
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
                        <span className="text-xs text-slate-400 font-bold">TSS/T</span>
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
                        <span className="text-[10px] font-extrabold uppercase tracking-wider">ACWR (EWMA 7T / 42T)</span>
                        <Info className="w-4 h-4 text-indigo-500" />
                      </div>
                      <div className={`text-2xl font-black font-mono tabular-nums flex items-baseline gap-1 ${currentFitness.acwr === null ? 'text-slate-400' : currentFitness.acwr > 1.5 ? 'text-rose-500' : currentFitness.acwr >= 0.8 && currentFitness.acwr <= 1.3 ? 'text-emerald-500' : 'text-amber-500'}`}>
                        {currentFitness.acwr !== null ? currentFitness.acwr.toFixed(2) : '–'}
                        {currentFitness.acwr !== null && (
                          <span className="text-xs text-slate-400 font-bold">Quotient</span>
                        )}
                      </div>
                      <p className="text-[9px] text-slate-400 leading-normal mt-1">
                        {currentFitness.acwr !== null
                          ? `Akut ${currentFitness.acuteLoad7d} · Chronisch ${currentFitness.chronicLoad42d} TSS/T`
                          : 'Mind. 14 Tage Historie nötig.'}
                      </p>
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
                        <span>{filterType === 'running' ? 'Laufsport-spezifisches Fitness- & Ermüdungsmodell aktiv (Karvonen hrTSS)' : 'Radsport-spezifisches Fitness- & Ermüdungsmodell aktiv (Coggan TSS / FTP)'}</span>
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
                    {currentFitness.acwr !== null && currentFitness.acwr > 1.5 && (
                      <div className="flex items-center gap-2 bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20 px-3 py-2 rounded-xl text-xs font-bold max-w-sm">
                        <AlertTriangle className="w-5 h-5 shrink-0" />
                        Achtung: ACWR über 1.5! Du steigerst die Belastung zu schnell. Erhöhtes Verletzungsrisiko!
                      </div>
                    )}
                  </div>

                  {/* Transparent Data Quality & Sensor Coverage Strip */}
                  {datasetQuality.totalActivities > 0 && (
                    <div
                      id="fitness-data-quality-strip"
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                          <ShieldCheck className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                          <span>Datenqualität &amp; Sensor-Basis</span>
                        </div>
                        <div className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                          <span>Power: {datasetQuality.powerCount}</span>
                          <span aria-hidden="true"> · </span>
                          <span>HF: {datasetQuality.hrCount}</span>
                          <span aria-hidden="true"> · </span>
                          <span
                            className={
                              datasetQuality.estimatedSharePct >= 30
                                ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                : ''
                            }
                          >
                            Geschätzt: {datasetQuality.estimatedCount} ({datasetQuality.estimatedSharePct}%)
                          </span>
                          <span aria-hidden="true"> · </span>
                          <span>Historie: {datasetQuality.historySpanDays} Tage</span>
                        </div>
                      </div>
                      {datasetQuality.warnings.length > 0 && (
                        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
                          {datasetQuality.warnings.map((w) => (
                            <div
                              key={w.id}
                              className="flex items-start gap-2 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed"
                            >
                              {w.severity === 'warning' ? (
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                              ) : (
                                <Info className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                              )}
                              <span>
                                <strong className="text-slate-800 dark:text-slate-100">{w.title}:</strong> {w.detail}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Graph */}
                  <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 rounded-2xl p-4">
                    <h3 className="text-xs font-black text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-4 flex items-center gap-1.5">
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
                  <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 rounded-2xl p-4 md:p-6 space-y-6">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div>
                        <h3 className="text-xs font-black text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1 flex items-center gap-1.5">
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
                          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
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
                        <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300 flex items-start gap-3">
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
                    <h4 className="font-extrabold text-slate-700 dark:text-slate-300 uppercase tracking-wide flex items-center gap-1.5 text-[10px]">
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
                  <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 rounded-2xl p-4 md:p-6">
                    <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
                      <h3 className="text-xs font-black text-slate-700 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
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
                      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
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
                  <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/60 dark:border-slate-800 rounded-2xl p-4 md:p-6 space-y-5">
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
                    <h4 className="font-extrabold text-slate-700 dark:text-slate-300 uppercase tracking-wide flex items-center gap-1.5 text-[10px]">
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
                  <div className="bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60 rounded-2xl p-4 flex items-center justify-between gap-3">
                    <div>
                      <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider block">Verteilung &amp; Struktur</span>
                      <h4 className="text-sm font-black text-slate-900 dark:text-white mt-1">
                        Klassifizierung: <span className="text-indigo-600 dark:text-indigo-400">{trainingZonesAggr.classification}</span>
                      </h4>
                    </div>
                    <Layers className="w-7 h-7 text-indigo-500/70 shrink-0" />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {/* Heart Rate Zones Chart */}
                    <div className="bg-white dark:bg-slate-900/60 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4">
                      <h3 className="text-xs font-black text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-4 flex items-center gap-1.5">
                        <Heart className="w-4 h-4 text-rose-500" />
                        Pulsbereiche (HF) - Gesamtverteilung
                      </h3>

                      <div className="h-64 w-full">
                        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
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

                      <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800/70">
                        {trainingZonesAggr.hrData.map((item, idx) => (
                          <div key={idx} className="flex justify-between items-center py-1.5 text-xs gap-2">
                            <span className="text-slate-600 dark:text-slate-400 font-medium truncate">{item.name.split(' (')[0]}</span>
                            <span className="font-mono tabular-nums font-bold text-slate-800 dark:text-slate-200 shrink-0">
                              {item.percent}% ({item.hours}h)
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Power Zones Chart */}
                    <div className="bg-white dark:bg-slate-900/60 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4">
                      <h3 className="text-xs font-black text-slate-700 dark:text-slate-200 uppercase tracking-wider mb-4 flex items-center gap-1.5">
                        <Zap className="w-4 h-4 text-amber-500" />
                        {filterType === 'running' 
                          ? 'Lauf-Power (5 Vance-Zonen) - Verteilung' 
                          : 'Leistungsbereiche (Coggan 7-Zonen) - Verteilung'}
                      </h3>

                      <div className="h-64 w-full">
                        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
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

                      <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800/70">
                        {trainingZonesAggr.pwrData.map((item, idx) => (
                          <div key={idx} className="flex justify-between items-center py-1.5 text-xs gap-2">
                            <span className="text-slate-600 dark:text-slate-400 font-medium truncate">{item.name.split(/\s+[<>\d]/)[0]}</span>
                            <span className="font-mono tabular-nums font-bold text-slate-800 dark:text-slate-200 shrink-0">
                              {item.percent}% ({item.hours}h)
                            </span>
                          </div>
                        ))}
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
                      const sportLabel = act.isEBike
                        ? '⚡ E-Bike'
                        : act.sportCategory === 'cycling'
                        ? '🚴 Radsport'
                        : act.sportCategory === 'running'
                        ? '🏃 Laufen'
                        : 'Sonstige';
                      const sportColorClass = act.isEBike
                        ? 'text-sky-600 dark:text-sky-400'
                        : act.sportCategory === 'cycling'
                        ? 'text-amber-600 dark:text-amber-400'
                        : act.sportCategory === 'running'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-500 dark:text-slate-400';
                      const shortSource =
                        act.loadSource === 'power'
                          ? 'Power'
                          : act.loadSource === 'hr'
                          ? 'HF'
                          : 'Geschätzt';
                      
                      return (
                        <div 
                          key={act.id}
                          onClick={() => setSelectedActivity(act)}
                          className="bg-white dark:bg-slate-800 border border-slate-200/60 dark:border-slate-700 rounded-2xl p-4 shadow-sm hover:shadow-md hover:border-amber-500/30 transition-all cursor-pointer group flex flex-col justify-between min-h-44"
                        >
                          <div>
                            <div className="flex justify-between items-start gap-2">
                              <span className="text-[10px] font-mono tabular-nums text-slate-400 font-bold">
                                {new Date(act.date).toLocaleDateString('de-DE')}
                              </span>
                              <span className={`text-[10px] font-bold uppercase tracking-wide ${sportColorClass}`}>
                                {sportLabel}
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
                              <div className="bg-slate-50 dark:bg-slate-900/60 p-1.5 rounded-lg">
                                <span className="block text-[8px] text-slate-400 uppercase font-bold">Distanz</span>
                                <span className="text-xs font-black font-mono tabular-nums text-slate-700 dark:text-slate-300">{act.distance.toFixed(1)} km</span>
                              </div>
                              <div className="bg-slate-50 dark:bg-slate-900/60 p-1.5 rounded-lg">
                                <span className="block text-[8px] text-slate-400 uppercase font-bold">Dauer</span>
                                <span className="text-xs font-black font-mono tabular-nums text-slate-700 dark:text-slate-300">
                                  {Math.floor(act.duration / 3600)}h {Math.floor((act.duration % 3600) / 60)}m
                                </span>
                              </div>
                              <div className="bg-slate-50 dark:bg-slate-900/60 p-1.5 rounded-lg">
                                <span className="block text-[8px] text-slate-400 uppercase font-bold">Belastung</span>
                                <span className="text-xs font-black font-mono tabular-nums text-amber-600 dark:text-amber-400 block">{act.tss} TSS</span>
                                <span className={`block text-[9px] font-medium ${act.isEstimatedLoad ? 'text-amber-600/90 dark:text-amber-400/90' : 'text-slate-400'}`}>
                                  {shortSource}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between pt-2 mt-2 border-t border-slate-100 dark:border-slate-800 text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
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
              {activeTab === 'activities' && selectedActivity && (() => {
                const isRide = isCyclingType(selectedActivity.type, selectedActivity.name);
                const avgSpdKmh =
                  selectedActivity.duration > 0 && selectedActivity.distance > 0
                    ? Number((selectedActivity.distance / (selectedActivity.duration / 3600)).toFixed(1))
                    : 0;
                const runPaceStr =
                  !isRide && selectedActivity.duration > 0 && selectedActivity.distance > 0
                    ? (() => {
                        const secKm = Math.round(selectedActivity.duration / selectedActivity.distance);
                        const m = Math.floor(secKm / 60);
                        const s = secKm % 60;
                        return `${m}:${String(s).padStart(2, '0')} /km`;
                      })()
                    : null;
                const avgPwrVal =
                  Number((selectedActivity as any).avg_power) ||
                  Number(selectedActivity.powerTelemetry?.avgPower) ||
                  0;
                const npVal =
                  Number((selectedActivity as any).np) ||
                  Number(selectedActivity.powerTelemetry?.np) ||
                  avgPwrVal;
                const avgHrVal = Number(selectedActivity.avg_hr) || 0;
                const efVal =
                  avgHrVal > 45
                    ? npVal > 0
                      ? Number((npVal / avgHrVal).toFixed(2))
                      : avgSpdKmh > 0
                      ? Number(((avgSpdKmh / avgHrVal) * 10).toFixed(2))
                      : null
                    : null;
                const workKj =
                  avgPwrVal > 0 && selectedActivity.duration > 0
                    ? Math.round((avgPwrVal * selectedActivity.duration) / 1000)
                    : npVal > 0 && selectedActivity.duration > 0
                    ? Math.round((npVal * 0.92 * selectedActivity.duration) / 1000)
                    : null;

                // Compute live peaks & H1->H2 cardiac drift from loaded telemetry points
                const hrs = activityPoints
                  .map((p: any) => Number(p.hr))
                  .filter((v: number) => Number.isFinite(v) && v > 40 && v < 235);
                const pwrs = activityPoints
                  .map((p: any) => Number(p.power))
                  .filter((v: number) => Number.isFinite(v) && v > 0 && v < 2500);
                const eles = activityPoints
                  .map((p: any) => Number(p.ele))
                  .filter((v: number) => Number.isFinite(v));
                const maxHrPt = hrs.length > 0 ? Math.round(Math.max(...hrs)) : (selectedActivity as any).max_hr || null;
                const maxPwrPt = pwrs.length > 0 ? Math.round(Math.max(...pwrs)) : null;
                const minElePt = eles.length > 0 ? Math.round(Math.min(...eles)) : null;
                const maxElePt = eles.length > 0 ? Math.round(Math.max(...eles)) : null;

                let hrDriftPct: number | null = null;
                if (hrs.length >= 16) {
                  const mid = Math.floor(hrs.length / 2);
                  const h1 = hrs.slice(0, mid).reduce((a, b) => a + b, 0) / mid;
                  const h2 = hrs.slice(mid).reduce((a, b) => a + b, 0) / (hrs.length - mid);
                  if (h1 > 50) {
                    hrDriftPct = Number((((h2 - h1) / h1) * 100).toFixed(1));
                  }
                }

                return (
                <div className="space-y-6">
                  {/* Back button */}
                  <button 
                    onClick={() => setSelectedActivity(null)}
                    className="flex items-center gap-1.5 text-xs font-extrabold text-slate-500 hover:text-slate-700 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 px-3.5 py-2 rounded-xl transition-all cursor-pointer"
                  >
                    ← Zurück zur Übersicht
                  </button>

                  <div className="bg-slate-50 dark:bg-slate-800/30 border border-slate-200/50 dark:border-slate-800 rounded-2xl p-5 space-y-5">
                    {/* Activity metadata */}
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-200/40 dark:border-slate-800">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-mono text-slate-400 font-bold">
                            {new Date(selectedActivity.date).toLocaleDateString('de-DE')}
                          </span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md uppercase border ${isRide ? 'bg-amber-500/5 text-amber-600 dark:text-amber-400 border-amber-500/20' : 'bg-emerald-500/5 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'}`}>
                            {isRide ? 'Radsport' : 'Laufen'}
                          </span>
                        </div>
                        <h2 className="text-base font-black text-slate-800 dark:text-white mt-1">
                          {selectedActivity.name}
                        </h2>
                        {selectedActivity.location && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                            {selectedActivity.location}
                          </p>
                        )}
                      </div>

                      {/* Advanced sports metrics */}
                      <div className="flex flex-wrap gap-2">
                        <div className="bg-amber-500/5 text-amber-600 dark:text-amber-400 border border-amber-500/15 rounded-xl px-3.5 py-2 text-center">
                          <span className="block text-[9px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">Normalized Power</span>
                          <span className="text-lg font-black font-mono tabular-nums">
                            {npVal > 0 ? `${npVal} W` : 'Keine Daten'}
                          </span>
                        </div>
                        
                        <div className="bg-indigo-500/5 text-indigo-600 dark:text-indigo-400 border border-indigo-500/15 rounded-xl px-3.5 py-2 text-center">
                          <span className="block text-[9px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">Intensitätsfaktor (IF)</span>
                          <span className="text-lg font-black font-mono tabular-nums">
                            {(selectedActivity as any).intensityFactor ? (selectedActivity as any).intensityFactor.toFixed(2) : '0.00'}
                          </span>
                        </div>

                        <div className="bg-emerald-500/5 text-emerald-600 dark:text-emerald-400 border border-emerald-500/15 rounded-xl px-3.5 py-2 text-center">
                          <span className="block text-[9px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Stress-Score (TSS)</span>
                          <span className="text-lg font-black font-mono tabular-nums">
                            {(selectedActivity as any).tss} TSS
                          </span>
                        </div>

                        <div className="bg-rose-500/5 text-rose-600 dark:text-rose-400 border border-rose-500/15 rounded-xl px-3.5 py-2 text-center">
                          <span className="block text-[9px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">Variabilitätsindex (VI)</span>
                          <span className="text-lg font-black font-mono tabular-nums">
                            {(selectedActivity as any).variabilityIndex ? (selectedActivity as any).variabilityIndex.toFixed(2) : '1.00'}
                          </span>
                        </div>

                        {efVal !== null && (
                          <div className="bg-sky-500/5 text-sky-600 dark:text-sky-400 border border-sky-500/15 rounded-xl px-3.5 py-2 text-center">
                            <span className="block text-[9px] font-bold uppercase tracking-wider text-sky-600 dark:text-sky-400">Efficiency Factor</span>
                            <span className="text-lg font-black font-mono tabular-nums">
                              {efVal}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Primary & Physiological Summary Cards */}
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-center">
                      <div className="bg-white dark:bg-slate-800 p-3.5 rounded-xl border border-slate-200/70 dark:border-slate-700/70">
                        <span className="text-[10px] text-slate-400 font-bold uppercase block mb-0.5">Distanz &amp; Tempo</span>
                        <span className="text-lg font-black font-mono tabular-nums text-slate-800 dark:text-white block">
                          {selectedActivity.distance.toFixed(2)} km
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-indigo-600 dark:text-indigo-400 font-semibold">
                          {runPaceStr ? `${runPaceStr} (${avgSpdKmh} km/h)` : `Ø ${avgSpdKmh} km/h`}
                        </span>
                      </div>
                      
                      <div className="bg-white dark:bg-slate-800 p-3.5 rounded-xl border border-slate-200/70 dark:border-slate-700/70">
                        <span className="text-[10px] text-slate-400 font-bold uppercase block mb-0.5">Bewegungszeit</span>
                        <span className="text-lg font-black font-mono tabular-nums text-slate-800 dark:text-white block">
                          {Math.floor(selectedActivity.duration / 3600)}h {Math.floor((selectedActivity.duration % 3600) / 60)}m {Math.floor(selectedActivity.duration % 60)}s
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500">
                          {workKj ? `${workKj} kJ Arbeit` : `${selectedActivity.calories || 0} kcal`}
                        </span>
                      </div>

                      <div className="bg-white dark:bg-slate-800 p-3.5 rounded-xl border border-slate-200/70 dark:border-slate-700/70">
                        <span className="text-[10px] text-slate-400 font-bold uppercase block mb-0.5">Höhenprofil</span>
                        <span className="text-lg font-black font-mono tabular-nums text-slate-800 dark:text-white block">
                          +{Math.round(selectedActivity.ascent || 0)} m / -{Math.round(selectedActivity.descent || 0)} m
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500">
                          {minElePt !== null && maxElePt !== null
                            ? `${minElePt}–${maxElePt} m ü.NN`
                            : selectedActivity.distance > 0
                            ? `${Math.round(((selectedActivity.ascent || 0) / selectedActivity.distance))} Hm/km`
                            : '–'}
                        </span>
                      </div>

                      <div className="bg-white dark:bg-slate-800 p-3.5 rounded-xl border border-slate-200/70 dark:border-slate-700/70">
                        <span className="text-[10px] text-slate-400 font-bold uppercase block mb-0.5">Herzfrequenz</span>
                        <span className="text-lg font-black font-mono tabular-nums text-rose-600 dark:text-rose-400 block">
                          {selectedActivity.avg_hr ? `Ø ${selectedActivity.avg_hr} bpm` : 'Kein HF-Sensor'}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500">
                          {maxHrPt ? `Max ${maxHrPt} bpm` : '–'}
                          {hrDriftPct !== null ? ` · Drift ${hrDriftPct > 0 ? '+' : ''}${hrDriftPct}%` : ''}
                        </span>
                      </div>

                      <div className="bg-white dark:bg-slate-800 p-3.5 rounded-xl border border-slate-200/70 dark:border-slate-700/70 col-span-2 md:col-span-1">
                        <span className="text-[10px] text-slate-400 font-bold uppercase block mb-0.5">Energie &amp; Spitzenlast</span>
                        <span className="text-lg font-black font-mono tabular-nums text-amber-600 dark:text-amber-400 block">
                          {maxPwrPt ? `Peak ${maxPwrPt} W` : `${selectedActivity.calories || 0} kcal`}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500">
                          {npVal > 0 && userWeight > 0
                            ? `${(npVal / userWeight).toFixed(2)} W/kg (NP)`
                            : `${selectedActivity.calories || 0} kcal Gesamt`}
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
                      <div className="bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 rounded-2xl p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-xs font-black text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                            Synchronisiertes Telemetrie-Diagramm ({activityPoints.length} Messpunkte)
                          </h3>
                          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {hrs.length > 0 && <span className="text-rose-500">● Puls (Ø {selectedActivity.avg_hr || Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length)} bpm)</span>}
                            {pwrs.length > 0 && <span className="text-amber-500">● Leistung (Max {maxPwrPt} W)</span>}
                            {eles.length > 0 && <span className="text-blue-500">● Höhe ({minElePt}–{maxElePt} m)</span>}
                          </div>
                        </div>

                        <div className="h-72 w-full">
                          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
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
                      <div className="bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 rounded-2xl p-6 text-center text-xs text-slate-500">
                        Keine detaillierten GPX/FIT-Verlaufspunkte vorhanden (Aktivität hat eventuell nur Zusammenfassungsdaten).
                      </div>
                    )}
                  </div>
                </div>
                );
              })()}

            </div>
          </div>
        )}
    </div>
  );

  useEffect(() => {
    if (isEmbedded || !onClose) return;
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
