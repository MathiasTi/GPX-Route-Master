import React, { useState, useMemo, useEffect } from 'react';
import { 
  Calendar, Download, FileText, Check, MapPin, 
  ArrowLeft, ArrowRight, Activity, Clock, Flame, 
  Heart, ArrowUpRight, Info, HelpCircle, FileSpreadsheet, FileCode, Sliders, Bell
} from 'lucide-react';
import { motion } from 'motion/react';
import { isCyclingType, isRunningType } from '../utils/gpxUtils';

function extractDatePrefix(dateStr: string | undefined): string {
  if (!dateStr) return '';
  return String(dateStr).trim().slice(0, 10);
}

function parseSafeActivityDate(dateStr: string | undefined): Date | null {
  if (!dateStr) return null;
  const normalized = String(dateStr).trim().replace(' ', 'T');
  const d = new Date(normalized);
  if (!isNaN(d.getTime())) return d;
  const prefix = extractDatePrefix(dateStr);
  if (/^\d{4}-\d{2}-\d{2}$/.test(prefix)) {
    const [y, m, day] = prefix.split('-').map(Number);
    return new Date(y, m - 1, day, 12, 0, 0);
  }
  return null;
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
  description?: string;
  location?: string;
  points_json?: string;
}

interface GarminActivitiesCalendarProps {
  activities: GarminActivity[];
  onLoadActivity: (activity: GarminActivity) => void;
}

export const GarminActivitiesCalendar: React.FC<GarminActivitiesCalendarProps> = ({ 
  activities, 
  onLoadActivity 
}) => {
  // Use latest activity date as reference, or current date
  const referenceDate = useMemo(() => {
    const now = new Date();
    if (activities.length > 0) {
      const validDates = activities
        .map(a => parseSafeActivityDate(a.date))
        .filter((d): d is Date => d !== null)
        .sort((a, b) => b.getTime() - a.getTime());
      if (validDates.length > 0) {
        return validDates[0];
      }
    }
    return now;
  }, [activities]);

  // Compute 30 days window start
  const thirtyDaysAgo = useMemo(() => {
    const d = new Date(referenceDate);
    d.setDate(d.getDate() - 30);
    return d;
  }, [referenceDate]);

  // Filter activities in the last 30 days for top-bar statistics
  const last30DaysActivities = useMemo(() => {
    return activities.filter(act => {
      const actDate = parseSafeActivityDate(act.date);
      return actDate !== null && actDate >= thirtyDaysAgo && actDate <= referenceDate;
    });
  }, [activities, thirtyDaysAgo, referenceDate]);

  // Calendar State
  const [currentYear, setCurrentYear] = useState(referenceDate.getFullYear());
  const [currentMonth, setCurrentMonth] = useState(referenceDate.getMonth()); // 0-11
  const [selectedDayStr, setSelectedDayStr] = useState<string | null>(
    referenceDate.toISOString().split('T')[0]
  );

  // Sync displayed month to the latest activity's month when activities finish loading
  useEffect(() => {
    setCurrentYear(referenceDate.getFullYear());
    setCurrentMonth(referenceDate.getMonth());
    setSelectedDayStr(referenceDate.toISOString().split('T')[0]);
  }, [referenceDate]);
  
  // Export Konfigurator States
  const [exportFormat, setExportFormat] = useState<'ics' | 'csv' | 'md' | 'json'>('ics');
  const [exportRange, setExportRange] = useState<'30days' | 'current_month' | 'all'>('30days');
  const [exportSport, setExportSport] = useState<'all' | 'running' | 'cycling'>('all');
  const [icsReminder, setIcsReminder] = useState<string>('-PT15M'); // 15 mins before by default
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  // Month names
  const monthNames = [
    "Januar", "Februar", "März", "April", "Mai", "Juni",
    "Juli", "August", "September", "Oktober", "November", "Dezember"
  ];

  // Calendar Generation
  const daysInMonth = useMemo(() => {
    return new Date(currentYear, currentMonth + 1, 0).getDate();
  }, [currentYear, currentMonth]);

  const firstDayOfWeek = useMemo(() => {
    // 0 = Sunday, 1 = Monday ... 6 = Saturday
    const day = new Date(currentYear, currentMonth, 1).getDay();
    // Adjust to Monday = 0, Sunday = 6
    return day === 0 ? 6 : day - 1;
  }, [currentYear, currentMonth]);

  // Activities mapped to dates for quick lookup
  const activitiesByDate = useMemo(() => {
    const map = new Map<string, GarminActivity[]>();
    activities.forEach(act => {
      const dStr = extractDatePrefix(act.date);
      if (!dStr) return;
      const existing = map.get(dStr) || [];
      existing.push(act);
      map.set(dStr, existing);
    });
    return map;
  }, [activities]);

  // Select day handler
  const handleDayClick = (day: number) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    const dStr = `${currentYear}-${pad(currentMonth + 1)}-${pad(day)}`;
    setSelectedDayStr(dStr);
  };

  // Nav month
  const handlePrevMonth = () => {
    if (currentMonth === 0) {
      setCurrentMonth(11);
      setCurrentYear(prev => prev - 1);
    } else {
      setCurrentMonth(prev => prev - 1);
    }
  };

  const handleNextMonth = () => {
    if (currentMonth === 11) {
      setCurrentMonth(0);
      setCurrentYear(prev => prev + 1);
    } else {
      setCurrentMonth(prev => prev + 1);
    }
  };

  // Helper to escape special characters in ICS strings to comply with RFC 5545
  const escapeIcsText = (text: string | undefined): string => {
    if (!text) return '';
    return text
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '');
  };

  // Safe Date parsing helper for ICS export
  const parseActivityDate = (dateStr: string): Date => {
    const d = new Date(dateStr);
    if (!isNaN(d.getTime())) return d;
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      const year = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10) - 1;
      const day = parseInt(parts[2], 10);
      return new Date(year, month, day, 10, 0, 0); // default to 10:00 AM local
    }
    return new Date();
  };

  // Format Date for ICS: YYYYMMDDTHHMMSSZ (UTC)
  const formatIcsDate = (date: Date): string => {
    const pad = (num: number) => String(num).padStart(2, '0');
    const yyyy = date.getUTCFullYear();
    const mm = pad(date.getUTCMonth() + 1);
    const dd = pad(date.getUTCDate());
    const hh = pad(date.getUTCHours());
    const min = pad(date.getUTCMinutes());
    const ss = pad(date.getUTCSeconds());
    return `${yyyy}${mm}${dd}T${hh}${min}${ss}Z`;
  };

  // Format Duration for description: e.g. "1 Std. 12 Min."
  const formatDurationText = (seconds: number) => {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    if (hrs > 0) return `${hrs} Std. ${mins} Min.`;
    return `${mins} Min. ${secs} Sek.`;
  };

  // Generate VEVENT block with optional custom Alarm/Reminder
  const generateVEventWithAlarm = (act: GarminActivity, reminderCode: string): string => {
    const startDate = parseActivityDate(act.date);
    const endDate = new Date(startDate.getTime() + (act.duration || 3600) * 1000);
    const stamp = formatIcsDate(new Date());
    const startStr = formatIcsDate(startDate);
    const endStr = formatIcsDate(endDate);

    const descLines = [
      `Sportart: ${escapeIcsText(act.type || 'Aktivität')}`,
      `Distanz: ${act.distance.toFixed(2)} km`,
      `Dauer: ${formatDurationText(act.duration)}`,
      act.calories ? `Kalorien: ${act.calories} kcal` : '',
      act.avg_hr ? `Ø Puls: ${act.avg_hr} bpm` : '',
      act.ascent ? `Höhenmeter: +${Math.round(act.ascent)}m` : '',
      act.description ? `Beschreibung: ${escapeIcsText(act.description)}` : '',
      act.location ? `Ort: ${escapeIcsText(act.location)}` : ''
    ].filter(Boolean).join('\\n');

    let alarmBlock = '';
    if (reminderCode !== 'none') {
      let reminderText = 'Training anstehend!';
      if (reminderCode === '-PT15M') reminderText = 'In 15 Minuten: Training anstehend!';
      if (reminderCode === '-PT1H') reminderText = 'In 1 Stunde: Training anstehend!';
      if (reminderCode === '-P1D') reminderText = 'Morgen: Training anstehend!';
      
      alarmBlock = [
        'BEGIN:VALARM',
        `TRIGGER:${reminderCode}`,
        'ACTION:DISPLAY',
        `DESCRIPTION:Erinnerung: ${escapeIcsText(act.name || 'Training')} (${act.distance.toFixed(1)} km) - ${reminderText}`,
        'END:VALARM'
      ].join('\r\n') + '\r\n';
    }

    return [
      'BEGIN:VEVENT',
      `UID:garmin-activity-${act.id}@gpxroutemaster.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${startStr}`,
      `DTEND:${endStr}`,
      `SUMMARY:${escapeIcsText(act.name || 'Garmin Aktivität')}`,
      `DESCRIPTION:${descLines}`,
      `LOCATION:${escapeIcsText(act.location || '')}`,
      alarmBlock ? alarmBlock.trim() : '',
      'END:VEVENT'
    ].filter(Boolean).join('\r\n');
  };

  // Export SINGLE activity as .ics (uses 15 min reminder by default)
  const exportSingleIcs = (act: GarminActivity) => {
    const event = generateVEventWithAlarm(act, '-PT15M');
    const icsContent = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//GPX Route Master//Garmin Activities//DE',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      event,
      'END:VCALENDAR'
    ].join('\r\n');

    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    
    // Generate clean filename
    const sanitizedName = (act.name || 'aktivitaet').toLowerCase().replace(/[^a-z0-9]/g, '_');
    link.setAttribute('download', `garmin_${extractDatePrefix(act.date)}_${sanitizedName}.ics`);
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 100);
    
    setExportSuccess(`Einzeltermin "${act.name}" erfolgreich exportiert!`);
    setTimeout(() => setExportSuccess(null), 3000);
  };

  // Excel / CSV Export helper
  const exportToCsv = (acts: GarminActivity[]) => {
    const headers = ["ID", "Datum", "Name", "Sportart", "Distanz (km)", "Dauer (Sekunden)", "Dauer (Formatiert)", "Kalorien (kcal)", "Puls (Avg)", "Ort", "Beschreibung"];
    const rows = acts.map(act => [
      act.id,
      extractDatePrefix(act.date),
      `"${(act.name || '').replace(/"/g, '""')}"`,
      act.type || 'Aktivität',
      act.distance.toFixed(2),
      act.duration,
      formatDurationText(act.duration),
      act.calories || '',
      act.avg_hr || '',
      `"${(act.location || '').replace(/"/g, '""')}"`,
      `"${(act.description || '').replace(/"/g, '""')}"`
    ]);
    
    // Join with semicolon for standard European Excel compatibility
    const csvContent = [headers.join(';'), ...rows.map(r => r.join(';'))].join('\n');
    // Write UTF-8 BOM to make sure German Umlaute like 'März', 'Aktivität', 'Höhenmeter' display correctly in Excel
    const blob = new Blob([new Uint8Array([0xEF, 0xBB, 0xBF]), csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `garmin_trainingsplan_export_${new Date().toISOString().split('T')[0]}.csv`);
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 100);
  };

  // Markdown Trainings-Report Export helper
  const exportToMarkdown = (acts: GarminActivity[]) => {
    const totalDistance = acts.reduce((sum, a) => sum + a.distance, 0);
    const totalDuration = acts.reduce((sum, a) => sum + a.duration, 0);
    const totalCalories = acts.reduce((sum, a) => sum + (a.calories || 0), 0);
    const runActs = acts.filter(a => isRunningType(a.type, a.name));
    const bikeActs = acts.filter(a => isCyclingType(a.type, a.name));
    
    const mdLines = [
      `# 🏃 GARMIN CONNECT TRAININGSPLAN & AKTIVITÄTEN-BERICHT`,
      `**Erstellt am**: ${new Date().toLocaleDateString('de-DE')} um ${new Date().toLocaleTimeString('de-DE')}`,
      `**Exportierte Einheiten**: ${acts.length}`,
      ``,
      `## 📊 ZUSAMMENFASSUNG`,
      `- **Gesamtdistanz**: ${totalDistance.toFixed(2)} km`,
      `- **Gesamtdauer**: ${formatDurationText(totalDuration)}`,
      `- **Energieverbrauch**: ${totalCalories.toLocaleString('de-DE')} kcal`,
      `- **Laufeinheiten**: ${runActs.length} (${runActs.reduce((s, a) => s + a.distance, 0).toFixed(1)} km)`,
      `- **Radeinheiten**: ${bikeActs.length} (${bikeActs.reduce((s, a) => s + a.distance, 0).toFixed(1)} km)`,
      ``,
      `## 🗓️ DETAIL-PLAN DER EINHEITEN`,
      `| Datum | Sportart | Name der Einheit | Distanz | Dauer | Puls (Ø) | Ort / Location |`,
      `| :--- | :--- | :--- | :--- | :--- | :--- | :--- |`
    ];
    
    // Sort chronologically
    const sortedActs = [...acts].sort((a, b) => (parseSafeActivityDate(a.date)?.getTime() || 0) - (parseSafeActivityDate(b.date)?.getTime() || 0));
    
    sortedActs.forEach(act => {
      const typeStr = isRunningType(act.type, act.name) ? '🏃 Laufen' : isCyclingType(act.type, act.name) ? '🚴 Radsport' : '⏱️ Andere';
      mdLines.push(`| ${extractDatePrefix(act.date)} | ${typeStr} | ${act.name || 'Einheit'} | ${act.distance.toFixed(2)} km | ${formatDurationText(act.duration)} | ${act.avg_hr ? `${act.avg_hr} bpm` : '-'} | ${act.location || '-'} |`);
    });
    
    mdLines.push(
      ``,
      `---`,
      `*Dieser Bericht wurde automatisch aus Ihrem Garmin-Aktivitätsverlauf generiert. Viel Erfolg beim Training!*`
    );
    
    const mdContent = mdLines.join('\n');
    const blob = new Blob([mdContent], { type: 'text/markdown;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `garmin_trainingsbericht_${new Date().toISOString().split('T')[0]}.md`);
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 100);
  };

  // JSON Raw Data Export helper
  const exportToJson = (acts: GarminActivity[]) => {
    const jsonContent = JSON.stringify(acts, null, 2);
    const blob = new Blob([jsonContent], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `garmin_trainingsdaten_${new Date().toISOString().split('T')[0]}.json`);
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 100);
  };

  // Helper filters to apply the range
  const applyRangeFilter = (acts: GarminActivity[], rangeType: '30days' | 'current_month' | 'all') => {
    if (rangeType === 'all') return acts;
    if (rangeType === '30days') {
      return acts.filter(act => {
        const actDate = parseSafeActivityDate(act.date);
        return actDate !== null && actDate >= thirtyDaysAgo && actDate <= referenceDate;
      });
    }
    if (rangeType === 'current_month') {
      return acts.filter(act => {
        const actDate = parseSafeActivityDate(act.date);
        return actDate !== null && actDate.getFullYear() === currentYear && actDate.getMonth() === currentMonth;
      });
    }
    return acts;
  };

  const applySportFilter = (acts: GarminActivity[], sportType: 'all' | 'running' | 'cycling') => {
    if (sportType === 'all') return acts;
    if (sportType === 'running') {
      return acts.filter(a => isRunningType(a.type, a.name));
    }
    if (sportType === 'cycling') {
      return acts.filter(a => isCyclingType(a.type, a.name));
    }
    return acts;
  };

  // Main Unified Export Trigger
  const handleConfiguredExport = () => {
    let filtered = applyRangeFilter(activities, exportRange);
    filtered = applySportFilter(filtered, exportSport);

    if (filtered.length === 0) {
      setExportError("Keine Aktivitäten für diese Filterkombination gefunden.");
      setTimeout(() => setExportError(null), 4000);
      return;
    }

    if (exportFormat === 'ics') {
      const events = filtered.map(act => generateVEventWithAlarm(act, icsReminder)).join('\r\n');
      const icsContent = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//GPX Route Master//Garmin Activities//DE',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        events,
        'END:VCALENDAR'
      ].join('\r\n');

      const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      
      let rangeName = 'gesamt';
      if (exportRange === '30days') rangeName = 'letzte_30_tage';
      if (exportRange === 'current_month') rangeName = `${monthNames[currentMonth].toLowerCase()}_${currentYear}`;
      
      link.setAttribute('download', `garmin_trainingsplan_${rangeName}.ics`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 100);

      setExportSuccess(`Trainingsplan im Kalender-Format (.ics) mit ${filtered.length} Einheiten erfolgreich exportiert!`);
    } 
    else if (exportFormat === 'csv') {
      exportToCsv(filtered);
      setExportSuccess(`Trainingsdaten im Excel-Format (.csv) mit ${filtered.length} Einheiten exportiert!`);
    } 
    else if (exportFormat === 'md') {
      exportToMarkdown(filtered);
      setExportSuccess(`Trainingsbericht im Markdown-Format (.md) mit ${filtered.length} Einheiten exportiert!`);
    } 
    else if (exportFormat === 'json') {
      exportToJson(filtered);
      setExportSuccess(`Trainingsdaten im JSON-Format mit ${filtered.length} Einheiten exportiert!`);
    }

    setTimeout(() => setExportSuccess(null), 4000);
  };

  // Selected Day info and activities
  const selectedDayActivities = useMemo(() => {
    if (!selectedDayStr) return [];
    return activitiesByDate.get(selectedDayStr) || [];
  }, [selectedDayStr, activitiesByDate]);

  const formattedSelectedDate = useMemo(() => {
    if (!selectedDayStr) return '';
    const d = new Date(selectedDayStr);
    return d.toLocaleDateString('de-DE', {
      weekday: 'long',
      day: '2-digit',
      month: 'long',
      year: 'numeric'
    });
  }, [selectedDayStr]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 h-full">
      {/* LEFT: Calendar view (8 cols) */}
      <div className="lg:col-span-8 flex flex-col space-y-4">
        {/* Top Controls Bar */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs">
          <div className="flex items-center gap-2">
            <button 
              onClick={handlePrevMonth}
              className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-all cursor-pointer border border-slate-200 dark:border-slate-800"
            >
              <ArrowLeft className="w-4 h-4 text-slate-600 dark:text-slate-300" />
            </button>
            <h2 className="text-sm font-black text-slate-800 dark:text-slate-100 min-w-[140px] text-center font-sans uppercase tracking-wider">
              {monthNames[currentMonth]} {currentYear}
            </h2>
            <button 
              onClick={handleNextMonth}
              className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-all cursor-pointer border border-slate-200 dark:border-slate-800"
            >
              <ArrowRight className="w-4 h-4 text-slate-600 dark:text-slate-300" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="text-[11px] font-bold text-slate-500 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-xl flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-orange-500" />
              <span>Letzte 30 Tage: <strong>{last30DaysActivities.length}</strong> Einheiten</span>
            </div>
            
            {/* Quick action linked to config panel */}
            <a
              href="#export-settings-card"
              className="px-3 py-1.5 rounded-xl text-[10px] bg-orange-500 text-white hover:bg-orange-600 shadow-sm shadow-orange-500/15 font-black uppercase tracking-wider transition-all flex items-center gap-1 cursor-pointer"
              title="Direkt zum konfigurierbaren Trainingsplan-Export springen"
            >
              <Download className="w-3.5 h-3.5" />
              Trainingsplan Exportieren
            </a>
          </div>
        </div>

        {/* Calendar Grid Container */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs flex-1 min-h-[420px] flex flex-col">
          {/* Weekday headers */}
          <div className="grid grid-cols-7 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 text-center font-sans font-black text-[10px] uppercase tracking-wider text-slate-400 py-3 shrink-0">
            <div>Mo</div>
            <div>Di</div>
            <div>Mi</div>
            <div>Do</div>
            <div>Fr</div>
            <div>Sa</div>
            <div>So</div>
          </div>

          {/* Grid Cells */}
          <div className="grid grid-cols-7 grid-rows-6 flex-1 divide-x divide-y divide-slate-100 dark:divide-slate-800/80 border-t border-slate-100 dark:border-slate-800/80">
            {/* Empty cells before the first day of month */}
            {Array.from({ length: firstDayOfWeek }).map((_, i) => (
              <div 
                key={`empty-start-${i}`} 
                className="bg-slate-50/30 dark:bg-slate-950/10 min-h-[60px]"
              />
            ))}

            {/* Days of the month */}
            {Array.from({ length: daysInMonth }).map((_, i) => {
              const day = i + 1;
              const pad = (n: number) => String(n).padStart(2, '0');
              const cellDateStr = `${currentYear}-${pad(currentMonth + 1)}-${pad(day)}`;
              const dayActs = activitiesByDate.get(cellDateStr) || [];
              const isSelected = selectedDayStr === cellDateStr;
              
              // Determine if this cell date is within the "last 30 days" window
              const cellDateObj = new Date(cellDateStr);
              const isIn30Days = cellDateObj >= thirtyDaysAgo && cellDateObj <= referenceDate;

              return (
                <div
                  key={`day-${day}`}
                  onClick={() => handleDayClick(day)}
                  className={`p-1.5 flex flex-col justify-between cursor-pointer transition-all hover:bg-slate-50/60 dark:hover:bg-slate-800/10 relative min-h-[65px] ${
                    isSelected 
                      ? 'ring-2 ring-orange-500/85 z-10 bg-orange-500/[0.03] dark:bg-orange-500/[0.01]' 
                      : ''
                  } ${
                    isIn30Days 
                      ? 'border-orange-500/15 bg-slate-50/[0.15]' 
                      : 'opacity-55 hover:opacity-100'
                  }`}
                >
                  {/* Day Indicator */}
                  <div className="flex justify-between items-center">
                    <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded-md ${
                      isSelected
                        ? 'bg-orange-500 text-white font-black'
                        : isIn30Days
                        ? 'text-slate-900 dark:text-slate-100 font-bold bg-orange-50 dark:bg-orange-950/20'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}>
                      {day}
                    </span>

                    {/* Badge showing sum distance if multiple activities */}
                    {dayActs.length > 1 && (
                      <span className="text-[8px] font-black font-mono px-1 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 rounded">
                        x{dayActs.length}
                      </span>
                    )}
                  </div>

                  {/* Day Activities List (Pills) */}
                  <div className="flex-1 flex flex-col justify-end space-y-1 mt-1.5">
                    {dayActs.slice(0, 3).map((act, idx) => {
                      const isRun = isRunningType(act.type, act.name);
                      const isBike = isCyclingType(act.type, act.name);
                      
                      let badgeBg = "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700/70";
                      if (isRun) {
                        badgeBg = "bg-emerald-50 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/60";
                      } else if (isBike) {
                        badgeBg = "bg-blue-50 dark:bg-blue-950/35 text-blue-700 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800/60";
                      }

                      return (
                        <div 
                          key={`${act.id}-${idx}`}
                          className={`text-[9px] font-semibold px-1.5 py-0.5 rounded-md truncate font-mono ${badgeBg}`}
                          title={`${act.name}: ${act.distance.toFixed(1)} km`}
                        >
                          {isRun ? '🏃' : isBike ? '🚴' : '⏱️'} {act.distance > 0 ? `${act.distance.toFixed(1)}k` : act.name}
                        </div>
                      );
                    })}

                    {dayActs.length > 3 && (
                      <div className="text-[8px] font-bold text-center text-slate-500 dark:text-slate-400">
                        +{dayActs.length - 3} weitere
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Empty cells at the end to complete the calendar grid */}
            {Array.from({ length: (42 - (daysInMonth + firstDayOfWeek)) % 7 }).map((_, i) => (
              <div 
                key={`empty-end-${i}`} 
                className="bg-slate-50/40 dark:bg-slate-950/20 min-h-[60px]"
              />
            ))}
          </div>
        </div>
      </div>

      {/* RIGHT: Selected Day Panel & Trainingsplan-Export-Center (4 cols) */}
      <div className="lg:col-span-4 flex flex-col space-y-4 h-full min-w-0">
        {/* Selected Day Panel */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 rounded-2xl flex-1 flex flex-col overflow-hidden min-h-[280px]">
          {/* Header info */}
          <div className="border-b border-slate-200 dark:border-slate-800 pb-3.5 shrink-0">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Details für ausgewählten Tag
            </span>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-1 font-sans">
              {formattedSelectedDate}
            </h3>
          </div>

          {/* Activities list on that day */}
          <div className="flex-1 overflow-y-auto py-3 space-y-3">
            {selectedDayActivities.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-4">
                <div className="p-3 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 rounded-full mb-3 border border-slate-200/80 dark:border-slate-700/70">
                  <Calendar className="w-5 h-5" />
                </div>
                <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Keine Aktivitäten an diesem Tag
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-[220px] mt-1 leading-relaxed">
                  Wähle einen markierten Tag im Kalender aus, um Distanz, Puls, Kalorien und Export-Optionen anzuzeigen.
                </p>
              </div>
            ) : (
              selectedDayActivities.map((act) => {
                const isRun = isRunningType(act.type, act.name);
                const isBike = isCyclingType(act.type, act.name);

                return (
                  <div 
                    key={act.id}
                    className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors flex flex-col space-y-3"
                  >
                    {/* Activity title */}
                    <div className="flex justify-between items-start gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className={`p-2 rounded-xl text-white shrink-0 ${
                          isRun ? 'bg-emerald-600' : isBike ? 'bg-blue-600' : 'bg-slate-600'
                        }`}>
                          {isRun ? (
                            <span className="text-xs font-bold">🏃</span>
                          ) : isBike ? (
                            <span className="text-xs font-bold">🚴</span>
                          ) : (
                            <Activity className="w-3.5 h-3.5" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 leading-tight truncate max-w-[150px]" title={act.name}>
                            {act.name}
                          </h4>
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                            {act.type || 'Aktivität'}
                          </span>
                        </div>
                      </div>

                      {/* Location */}
                      {act.location && (
                        <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-0.5 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded-md truncate max-w-[105px] shrink-0" title={act.location}>
                          <MapPin className="w-2.5 h-2.5 shrink-0" />
                          {act.location}
                        </span>
                      )}
                    </div>

                    {/* Metrics Grid */}
                    <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-2 rounded-xl flex flex-col">
                        <span className="text-[9px] font-sans font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Distanz</span>
                        <span className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">
                          {Number.isFinite(act.distance) ? `${act.distance.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km` : '—'}
                        </span>
                      </div>
                      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-2 rounded-xl flex flex-col">
                        <span className="text-[9px] font-sans font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Dauer</span>
                        <span className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">
                          {formatDurationText(act.duration)}
                        </span>
                      </div>
                      {act.calories && (
                        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-2 rounded-xl flex flex-col">
                          <span className="text-[9px] font-sans font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Kalorien</span>
                          <span className="text-xs font-bold text-orange-600 dark:text-orange-400 mt-0.5 tabular-nums">
                            {Math.round(act.calories)} kcal
                          </span>
                        </div>
                      )}
                      {act.avg_hr && (
                        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-2 rounded-xl flex flex-col">
                          <span className="text-[9px] font-sans font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Ø Puls</span>
                          <span className="text-xs font-bold text-rose-600 dark:text-rose-400 mt-0.5 tabular-nums">
                            {Math.round(act.avg_hr)} bpm
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Actions on this item */}
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => exportSingleIcs(act)}
                        className="min-h-[38px] sm:min-h-[32px] py-1.5 bg-orange-50 hover:bg-orange-100 dark:bg-orange-950/30 dark:hover:bg-orange-950/50 text-orange-700 dark:text-orange-300 text-[10px] font-bold uppercase rounded-xl border border-orange-200/70 dark:border-orange-900/40 transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                        title="Diesen einzelnen Termin als .ics herunterladen"
                      >
                        <Download className="w-3.5 h-3.5 shrink-0" />
                        ICS Export
                      </button>

                      <button
                        type="button"
                        onClick={() => onLoadActivity(act)}
                        className="min-h-[38px] sm:min-h-[32px] py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-[10px] font-bold uppercase rounded-xl border border-slate-200 dark:border-slate-700 transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                        title="Aktivität auf Karte laden"
                      >
                        <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                        Workspace
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Export Success Message Overlay */}
          {exportSuccess && (
            <div role="status" className="bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 px-3.5 py-2.5 rounded-xl flex items-center gap-2 text-xs font-semibold shrink-0 mt-2">
              <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>{exportSuccess}</span>
            </div>
          )}

          {/* Export Error Message Overlay */}
          {exportError && (
            <div role="alert" className="bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 px-3.5 py-2.5 rounded-xl flex items-center gap-2 text-xs font-semibold shrink-0 mt-2">
              <Info className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span>{exportError}</span>
            </div>
          )}
        </div>

        {/* Trainingsplan-Export-Center Configurator */}
        <div id="export-settings-card" className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 rounded-2xl flex flex-col space-y-4">
          <div className="flex items-center gap-2.5 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div className="p-2 rounded-xl bg-orange-50 dark:bg-orange-950/40 border border-orange-200/70 dark:border-orange-900/40 text-orange-600 dark:text-orange-400 shrink-0">
              <Sliders className="w-4 h-4" />
            </div>
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider font-sans text-slate-900 dark:text-slate-100">
                Trainingsplan Export-Center
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
                Individuelle Formate & Filter zusammenstellen
              </p>
            </div>
          </div>

          {/* Format Selection */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">Export-Format</label>
            <div className="grid grid-cols-4 gap-1.5">
              <button
                type="button"
                onClick={() => setExportFormat('ics')}
                className={`min-h-[44px] py-2 px-1 rounded-xl flex flex-col items-center justify-center border transition-colors cursor-pointer ${
                  exportFormat === 'ics' 
                    ? 'bg-orange-600 border-orange-600 text-white font-bold shadow-xs' 
                    : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-700/80 text-slate-700 dark:text-slate-300'
                }`}
                title="iCalendar Kalenderdatei (.ics) für Apple, Google, Outlook"
              >
                <Calendar className={`w-4 h-4 mb-1 ${exportFormat === 'ics' ? 'text-white' : 'text-slate-500 dark:text-slate-400'}`} />
                <span className="text-[10px] font-bold uppercase">ICS</span>
              </button>

              <button
                type="button"
                onClick={() => setExportFormat('csv')}
                className={`min-h-[44px] py-2 px-1 rounded-xl flex flex-col items-center justify-center border transition-colors cursor-pointer ${
                  exportFormat === 'csv' 
                    ? 'bg-orange-600 border-orange-600 text-white font-bold shadow-xs' 
                    : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-700/80 text-slate-700 dark:text-slate-300'
                }`}
                title="Semicolon-Separated CSV für Microsoft Excel oder Google Sheets"
              >
                <FileSpreadsheet className={`w-4 h-4 mb-1 ${exportFormat === 'csv' ? 'text-white' : 'text-slate-500 dark:text-slate-400'}`} />
                <span className="text-[10px] font-bold uppercase">Excel</span>
              </button>

              <button
                type="button"
                onClick={() => setExportFormat('md')}
                className={`min-h-[44px] py-2 px-1 rounded-xl flex flex-col items-center justify-center border transition-colors cursor-pointer ${
                  exportFormat === 'md' 
                    ? 'bg-orange-600 border-orange-600 text-white font-bold shadow-xs' 
                    : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-700/80 text-slate-700 dark:text-slate-300'
                }`}
                title="Schöner Markdown-Zusammenfassungsbericht (.md) für Notizen-Apps"
              >
                <FileText className={`w-4 h-4 mb-1 ${exportFormat === 'md' ? 'text-white' : 'text-slate-500 dark:text-slate-400'}`} />
                <span className="text-[10px] font-bold uppercase">Report</span>
              </button>

              <button
                type="button"
                onClick={() => setExportFormat('json')}
                className={`min-h-[44px] py-2 px-1 rounded-xl flex flex-col items-center justify-center border transition-colors cursor-pointer ${
                  exportFormat === 'json' 
                    ? 'bg-orange-600 border-orange-600 text-white font-bold shadow-xs' 
                    : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-700/80 text-slate-700 dark:text-slate-300'
                }`}
                title="Strukturierte JSON-Rohdaten (.json) für Programmierer & Backups"
              >
                <FileCode className={`w-4 h-4 mb-1 ${exportFormat === 'json' ? 'text-white' : 'text-slate-500 dark:text-slate-400'}`} />
                <span className="text-[10px] font-bold uppercase">JSON</span>
              </button>
            </div>
          </div>

          {/* Range Selection */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">Zeitraum</label>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => setExportRange('30days')}
                className={`min-h-[36px] py-1.5 px-1.5 text-[10px] font-bold rounded-lg uppercase border transition-colors cursor-pointer whitespace-nowrap ${
                  exportRange === '30days' 
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100' 
                    : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700/80'
                }`}
              >
                30 Tage
              </button>
              <button
                type="button"
                onClick={() => setExportRange('current_month')}
                className={`min-h-[36px] py-1.5 px-1.5 text-[10px] font-bold rounded-lg uppercase border transition-colors cursor-pointer whitespace-nowrap ${
                  exportRange === 'current_month' 
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100' 
                    : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700/80'
                }`}
                title={`Nur Aktivitäten aus ${monthNames[currentMonth]} ${currentYear} exportieren`}
              >
                Aktiv. Monat
              </button>
              <button
                type="button"
                onClick={() => setExportRange('all')}
                className={`min-h-[36px] py-1.5 px-1.5 text-[10px] font-bold rounded-lg uppercase border transition-colors cursor-pointer whitespace-nowrap ${
                  exportRange === 'all' 
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100' 
                    : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700/80'
                }`}
              >
                Alle ({activities.length})
              </button>
            </div>
          </div>

          {/* Sportart Selection */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">Sportart filtern</label>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => setExportSport('all')}
                className={`min-h-[36px] py-1.5 px-1.5 text-[10px] font-bold rounded-lg uppercase border transition-colors cursor-pointer whitespace-nowrap ${
                  exportSport === 'all' 
                    ? 'bg-orange-50 dark:bg-orange-500/15 border-orange-300 dark:border-orange-500/50 text-orange-700 dark:text-orange-300' 
                    : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700/80'
                }`}
              >
                Alle
              </button>
              <button
                type="button"
                onClick={() => setExportSport('running')}
                className={`min-h-[36px] py-1.5 px-1.5 text-[10px] font-bold rounded-lg uppercase border transition-colors flex items-center justify-center gap-0.5 cursor-pointer whitespace-nowrap ${
                  exportSport === 'running' 
                    ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-300 dark:border-emerald-500/50 text-emerald-700 dark:text-emerald-300' 
                    : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700/80'
                }`}
              >
                🏃 Laufen
              </button>
              <button
                type="button"
                onClick={() => setExportSport('cycling')}
                className={`min-h-[36px] py-1.5 px-1.5 text-[10px] font-bold rounded-lg uppercase border transition-colors flex items-center justify-center gap-0.5 cursor-pointer whitespace-nowrap ${
                  exportSport === 'cycling' 
                    ? 'bg-blue-50 dark:bg-blue-500/15 border-blue-300 dark:border-blue-500/50 text-blue-700 dark:text-blue-300' 
                    : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700/80'
                }`}
              >
                🚴 Rad
              </button>
            </div>
          </div>

          {/* ICS specific options: Reminder */}
          {exportFormat === 'ics' && (
            <div className="space-y-1.5 bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl border border-slate-200 dark:border-slate-700/80">
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5 text-orange-500 dark:text-orange-400" />
                <span>Kalender-Erinnerung (Alarm)</span>
              </label>
              <select
                value={icsReminder}
                onChange={(e) => setIcsReminder(e.target.value)}
                className="w-full min-h-[38px] text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-800 dark:text-slate-100 outline-none focus:border-orange-500 cursor-pointer"
              >
                <option value="none">Keine Erinnerung</option>
                <option value="-PT15M">15 Minuten vorher</option>
                <option value="-PT1H">1 Stunde vorher</option>
                <option value="-P1D">1 Tag vorher</option>
              </select>
            </div>
          )}

          {/* Download button */}
          <button
            type="button"
            onClick={handleConfiguredExport}
            className="w-full min-h-[44px] py-2.5 bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs uppercase tracking-wider rounded-xl transition-colors flex items-center justify-center gap-2 shadow-xs cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Jetzt Exportieren</span>
          </button>
        </div>

        {/* Legend Panel */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 rounded-2xl text-xs">
          <h4 className="font-bold text-slate-900 dark:text-slate-100 mb-2 flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
            <span>Erklärung & Legende</span>
          </h4>
          <div className="space-y-2 text-slate-600 dark:text-slate-400 leading-relaxed text-[11px]">
            <div className="flex items-center gap-2">
              <div className="w-3 h-3 bg-emerald-500 rounded-sm shrink-0" />
              <span><strong>Laufsport</strong> (Joggen, Trail, Wandern)</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-3 h-3 bg-blue-500 rounded-sm shrink-0" />
              <span><strong>Radsport</strong> (Rennrad, Gravel, MTB, Indoor)</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-3 h-3 bg-slate-400 rounded-sm shrink-0" />
              <span><strong>Andere Einheiten</strong> (Kraftsport, Cardio, Yoga)</span>
            </div>
            <p className="border-t border-slate-200 dark:border-slate-800 pt-2 mt-2">
              Das <strong>orange umrandete 30-Tage-Fenster</strong> basiert auf dem Datum Ihrer aktuellsten aufgezeichneten Garmin-Einheit.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
