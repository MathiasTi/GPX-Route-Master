import React, { useState, useMemo, useEffect } from 'react';
import {
  X,
  Search,
  BookOpen,
  Library,
  Mountain,
  Zap,
  TrendingUp,
  Heart,
  Activity,
  Flame,
  Calculator,
  ChevronRight,
  ChevronLeft,
  Award,
  ExternalLink,
  Check,
  Copy,
  RotateCcw,
  Footprints,
  CheckCircle2,
  AlertTriangle,
  FileText,
  Layers
} from 'lucide-react';
import { triggerHaptic } from '../utils/haptics';
import { minettiGapFactor, formatPaceSeconds } from '../utils/runningMetricsEngine';
import {
  SCIENTIFIC_PAPERS,
  PAPER_TOPICS,
  getPaperById,
  getPapersForMetric,
  resolveMetricIdAlias,
  type ScientificPaper,
  type PaperTopic
} from '../utils/scientificLibraryData';

export {
  SCIENTIFIC_PAPERS,
  PAPER_TOPICS,
  getPaperById,
  getPapersForMetric,
  resolveMetricIdAlias,
  type ScientificPaper,
  type PaperTopic
};

export type MetricCategory =
  | 'all'
  | 'running'
  | 'climbing'
  | 'power'
  | 'training_load'
  | 'cardio'
  | 'efficiency'
  | 'nutrition';

export type CalculatorType = 'vam' | 'tss' | 'if_vi' | 'climb_score' | 'running_gap';

export interface GlossaryMetric {
  id: string;
  name: string;
  shortName: string;
  category: Exclude<MetricCategory, 'all'>;
  badgeColor: string;
  definition: string;
  formula?: string;
  unit: string;
  origin?: string;
  interpretation: {
    good: string;
    warning?: string;
    pro?: string;
  };
  benchmarks: { label: string; value: string; desc: string }[];
  practicalTips: string[];
  tags: string[];
  paperIds: string[];
  calculatorId?: CalculatorType;
}

export const GLOSSARY_METRICS: GlossaryMetric[] = [
  // --- CLIMBING & SLOPE ---
  {
    id: 'vam',
    name: 'Velocità Ascensionale Media',
    shortName: 'VAM',
    category: 'climbing',
    badgeColor: 'purple',
    definition:
      'Die mittlere vertikale Steiggeschwindigkeit in Höhenmetern pro Stunde (m/h). Entwickelt vom italienischen Sportwissenschaftler Dr. Michele Ferrari, dient sie als universeller Gradmesser für die reine Kletterleistung an Pässen und Steigungen.',
    formula: 'VAM (m/h) = (Höhengewinn in m / Kletterzeit in Sekunden) × 3600',
    unit: 'm/h (Höhenmeter pro Stunde)',
    origin: 'Dr. Michele Ferrari (1990er Jahre)',
    interpretation: {
      good: '900 – 1.200 m/h für ambitionierte Amateure und Gran-Fondo-Fahrer an 7–10 % Steigung.',
      warning: '< 500 m/h an steilen Rampen deutet auf Trittfrequenzprobleme oder Überlastung hin.',
      pro: '1.600 – 1.850 m/h bei Profis an Monumentalanstiegen (z.B. Alpe d\'Huez, Stelvio).'
    },
    benchmarks: [
      { label: 'Hobby / Einsteiger', value: '400 – 700 m/h', desc: 'Grundlegendes Klettern auf Genusstouren' },
      { label: 'Ambitionierter Amateur', value: '900 – 1.250 m/h', desc: 'Top-Platzierungen bei Jedermann-Rennen / Gran Fondos' },
      { label: 'WorldTour Profi', value: '1.500 – 1.800+ m/h', desc: 'Attacken auf Tour de France Bergetappen' }
    ],
    practicalTips: [
      'VAM ist stark steigungsabhängig: An 10 % Steigung ist die VAM deutlich höher als an 4 % (da weniger Leistung gegen Luftwiderstand verloren geht).',
      'Verwende VAM primär für Anstiege mit mindestens 5–7 % konstanter Steigung und über 10 Minuten Dauer.',
      'Aus der VAM lässt sich näherungsweise die relative Leistung berechnen: W/kg ≈ VAM / (200 + 10 × Steigung in %).'
    ],
    tags: ['Klettern', 'Höhenmeter', 'Steigrate', 'Bergpass', 'Alpe d\'Huez', 'VAM'],
    paperIds: ['martin_1998'],
    calculatorId: 'vam'
  },
  {
    id: 'climb_category',
    name: 'Bergwertungs-Kategorien (HC / Kat 1–4)',
    shortName: 'Climb Cat (HC–4)',
    category: 'climbing',
    badgeColor: 'rose',
    definition:
      'Offizielle Einstufung von Anstiegen basierend auf der UCI / Tour de France Methodik. Die Klassifizierung gewichtet Kletterdistanz, kumulierte Höhenmeter und die durchschnittliche prozentuale Steigung mathematisch.',
    formula: 'Climb-Score = Höhenmeter (m) × Steigung (%) × √(Distanz in km)',
    unit: 'Kategorie (HC, 1, 2, 3, 4)',
    origin: 'Tour de France / UCI Standard',
    interpretation: {
      good: 'Kat 3–4 für welliges Training, Kat 1–2 für Bergfahrten, HC für Hochgebirgspässe.',
      warning: 'HC-Anstiege erfordern gezieltes Pacing unterhalb der FTP zur Vermeidung des "Hungerastes".',
      pro: 'HC-Pässe verlangen von Profis 40–80 Minuten bei 5,5–6,2 W/kg Dauerleistung.'
    },
    benchmarks: [
      { label: 'Kategorie 4', value: 'Score < 20', desc: 'Kurze Wellen (z.B. 1,5 km @ 5 %, +75 Hm)' },
      { label: 'Kategorie 3', value: 'Score 20 – 49', desc: 'Typische Mittelgebirgsanstiege (z.B. 4 km @ 6 %, +240 Hm)' },
      { label: 'Kategorie 2', value: 'Score 50 – 119', desc: 'Spürbare Pässe (z.B. 8 km @ 6 %, +480 Hm)' },
      { label: 'Kategorie 1', value: 'Score 120 – 199', desc: 'Schwere Alpenpässe (z.B. 12 km @ 7,5 %, +900 Hm)' },
      { label: 'Hors Catégorie (HC)', value: 'Score ≥ 200', desc: 'Monumentalanstiege (z.B. Alpe d\'Huez, Stelvio, Mont Ventoux)' }
    ],
    practicalTips: [
      'Ein HC-Anstieg kann auch kürzer sein, wenn die Durchschnittssteigung extrem steil ist (> 12 %).',
      'Teile schwere Anstiege mental in 3 Abschnitte: Start 5 % unter Schwellenleistung, Mitte konstant, Finale nach Tagesform.'
    ],
    tags: ['Bergwertung', 'HC', 'Kategorie 1', 'Steigung', 'Pässe', 'Tour de France'],
    paperIds: ['martin_1998'],
    calculatorId: 'climb_score'
  },
  {
    id: 'gradient',
    name: 'Momentane & Durchschnittliche Steigung',
    shortName: 'Steigung (%)',
    category: 'climbing',
    badgeColor: 'amber',
    definition:
      'Das Verhältnis von vertikalem Höhengewinn zur horizontalen Distanz entlang der Erdoberfläche in Prozent. 100 % entspricht einem Winkel von 45 Grad (100 m Höhe auf 100 m Horizontaldistanz).',
    formula: 'Steigung (%) = (ΔHöhe / ΔDistanz) × 100',
    unit: '% (Prozent)',
    origin: 'Geodäsie / Straßenbau-Normung',
    interpretation: {
      good: '3–6 % ideales Tempotraining im Sitzen.',
      warning: '> 14 % verlangt angepasste Übersetzung (z.B. 34/32 oder 34/34) um Knieüberlastungen zu meiden.',
      pro: 'An 20 %+ Steilrampen schalten Profis in den Wiegetritt und nutzen Körperschwerpunkt-Verlagerung.'
    },
    benchmarks: [
      { label: 'Flach / Leicht', value: '0 – 3 %', desc: 'Hohe Geschwindigkeiten, aero-relevant' },
      { label: 'Mäßig', value: '4 – 7 %', desc: 'Klassischer Rhythmus-Anstieg' },
      { label: 'Steil', value: '8 – 13 %', desc: 'Hoher Drehmomentbedarf, Schwerkraft dominiert' },
      { label: 'Extrem-Rampe', value: '≥ 14 %', desc: 'Körperschwerpunkt nach vorne, Wiegetritt erforderlich' }
    ],
    practicalTips: [
      'Bei Steigungen über 8 % sinkt der Luftwiderstandsanteil auf unter 10 %; das Systemgewicht (Fahrer + Rad) wird zum dominierenden Faktor.',
      'Achte an steilen Rampen auf eine Trittfrequenz von mindestens 70–75 rpm, um Laktatanhäufung in den Oberschenkeln zu verlangsamen.'
    ],
    tags: ['Steigung', 'Gradient', 'Slope', 'Gefälle', 'Höhenprofil'],
    paperIds: ['martin_1998', 'minetti_2002']
  },

  // --- POWER & PACING ---
  {
    id: 'ftp',
    name: 'Functional Threshold Power',
    shortName: 'FTP',
    category: 'power',
    badgeColor: 'amber',
    definition:
      'Die höchste durchschnittliche mechanische Leistung in Watt, die ein Athlet über einen Zeitraum von rund 60 Minuten im Zustand eines metabolischen Gleichgewichts (Laktat-Steady-State) aufrechterhalten kann.',
    formula: 'FTP ≈ 95 % der durchschnittlichen 20-Minuten-Bestleistung (20-Min-Test)',
    unit: 'Watt (W) bzw. Watt/kg (W/kg)',
    origin: 'Dr. Andrew Coggan & Hunter Allen',
    interpretation: {
      good: '3,0 – 4,0 W/kg für fitte Hobby- & Amateursportler.',
      warning: 'FTP überschätzt? Wenn Schwellenintervalle (z.B. 3×10 min @ 100%) nicht durchgehalten werden können.',
      pro: '5,8 – 6,6 W/kg bei Grand-Tour-Siegern (z.B. Pogačar, Vingegaard).'
    },
    benchmarks: [
      { label: 'Gelegenheitsfahrer', value: '1,8 – 2,5 W/kg', desc: '150 – 200 W bei 80 kg' },
      { label: 'Trainierter Amateur', value: '3,2 – 4,2 W/kg', desc: '240 – 315 W bei 75 kg' },
      { label: 'Elite / A-Klasse', value: '4,5 – 5,3 W/kg', desc: '320 – 370 W bei 70 kg' },
      { label: 'WorldTour Kletterspezialist', value: '5,8 – 6,5 W/kg', desc: '380 – 430 W bei 65 kg' }
    ],
    practicalTips: [
      'Die FTP bildet das Fundament für alle Coggan-Trainingszonen (Z1 bis Z7) sowie für TSS- und IF-Berechnungen.',
      'Wiederhole FTP-Tests alle 6–8 Wochen oder passe den Wert an, wenn deine Herzfrequenz bei Schwelleneinheiten signifikant sinkt.'
    ],
    tags: ['FTP', 'Watt', 'Schwellenleistung', 'Coggan', 'Leistungsmesser', 'W/kg'],
    paperIds: ['coggan_allen_2010', 'ronnestad_2020'],
    calculatorId: 'tss'
  },
  {
    id: 'np',
    name: 'Normalized Power',
    shortName: 'NP',
    category: 'power',
    badgeColor: 'blue',
    definition:
      'Ein mathematisches Modell, das die physiologischen Kosten ungleichmäßiger Belastung erfasst. Da kurze harte Antritte exponentiell mehr Laktat und Glykogen verbrauchen als gleichmäßiges Fahren, berechnet NP einen gewichteten 4.-Potenz-Mittelwert über ein 30-Sekunden-Gleitfenster.',
    formula: 'NP = ⁴√[ Mittelwert( (30s gleitender Watt-Durchschnitt)⁴ ) ]',
    unit: 'Watt (W)',
    origin: 'Dr. Andrew Coggan',
    interpretation: {
      good: 'NP liegt bei gleichmäßigem Zeitfahren sehr nah an der Avg Power (NP/AvgP ≈ 1.02).',
      warning: 'Bei Kriterien oder Fahrten mit vielen Ampelstopps ist NP 15–25 % höher als Avg Power.',
      pro: 'Profis nutzen NP, um das wahre physiologische Belastungsmaß von hügeligen Klassikern zu quantifizieren.'
    },
    benchmarks: [
      { label: 'Perfektes Zeitfahren', value: 'NP ≈ Avg Power + 2%', desc: 'Nahezu perfekte Kraftdosierung' },
      { label: 'Hügeliges Solotraining', value: 'NP ≈ Avg Power + 6–10%', desc: 'Normale Schwankungen an kurzen Anstiegen' },
      { label: 'Kriterium / Gruppenrennen', value: 'NP ≈ Avg Power + 15–25%', desc: 'Extremer Erschöpfungsfaktor durch Kurvenantritte' }
    ],
    practicalTips: [
      'Nutze NP immer dann zur Energie- und Belastungsanalyse, wenn das Profil nicht absolut bretteben war.',
      'Normalized Power erfordert mindestens 20 Minuten kontinuierliche Aufzeichnung, um mathematisch valide zu sein.'
    ],
    tags: ['Normalized Power', 'NP', 'Coggan', 'Leistungsanalyse', 'Watt'],
    paperIds: ['coggan_allen_2010'],
    calculatorId: 'if_vi'
  },
  {
    id: 'if',
    name: 'Intensity Factor',
    shortName: 'IF',
    category: 'power',
    badgeColor: 'indigo',
    definition:
      'Das Verhältnis der Normalized Power (NP) zur Functional Threshold Power (FTP). Der Intensity Factor beschreibt, wie intensiv eine Trainingseinheit oder ein Wettkampf relativ zur maximalen Schwellenleistungsfähigkeit des Athleten war.',
    formula: 'IF = Normalized Power (NP) / Functional Threshold Power (FTP)',
    unit: 'Dezimalzahl (dimensionslos)',
    origin: 'Dr. Andrew Coggan',
    interpretation: {
      good: 'IF 0,65 – 0,75 für lange Grundlagenausdauer (Zone 2).',
      warning: 'IF > 1,05 über 60 Minuten bedeutet, dass die hinterlegte FTP zu niedrig eingestellt ist.',
      pro: 'Olympisches Zeitfahren: IF 1,00 – 1,05 über 45–60 Minuten.'
    },
    benchmarks: [
      { label: 'Regeneration (Z1)', value: 'IF < 0,75', desc: 'Aktive Erholung ohne messbare Ermüdung' },
      { label: 'Grundlagenausdauer (Z2)', value: 'IF 0,75 – 0,85', desc: 'Lange Fahrten (3–6 Stunden)' },
      { label: 'Tempo / SweetSpot (Z3/Z4)', value: 'IF 0,85 – 0,95', desc: 'Intensive Trainingseinheiten (1,5–3 Stunden)' },
      { label: 'Schwellen-Rennen / TT', value: 'IF 0,95 – 1,05', desc: 'Maximale All-Out Belastung (45–60 min)' },
      { label: 'Kriterium / Bahn', value: 'IF > 1,05', desc: 'Kurze, extrem explosive Wettkämpfe (< 45 min)' }
    ],
    practicalTips: [
      'Ein IF von 0,80 fühlt sich in der ersten Stunde leicht an, führt aber nach 4 Stunden zu starker muskulärer Erschöpfung.',
      'Kombiniere IF mit TSS, um die Gesamtbelastung einer Ausfahrt präzise zu steuern.'
    ],
    tags: ['Intensity Factor', 'IF', 'Intensität', 'Trainingssteuerung', 'FTP'],
    paperIds: ['coggan_allen_2010'],
    calculatorId: 'if_vi'
  },
  {
    id: 'vi',
    name: 'Variability Index',
    shortName: 'VI',
    category: 'power',
    badgeColor: 'cyan',
    definition:
      'Das Verhältnis von Normalized Power (NP) zur einfachen Durchschnittsleistung (Average Power). Der VI misst die Gleichmäßigkeit (Pacing-Effizienz) einer Fahrt.',
    formula: 'VI = Normalized Power (NP) / Average Power (Avg Power)',
    unit: 'Dezimalzahl (z.B. 1.03)',
    origin: 'TrainingPeaks / Coggan',
    interpretation: {
      good: 'VI ≤ 1,05 für Zeitfahren, Triathlons und flache Langstrecken.',
      warning: 'VI > 1,20 im Solotraining deutet auf unökonomisches Pacing (Überpacen an Bergen) hin.',
      pro: 'Bei Kriterien ist ein hoher VI (> 1,25) renntaktisch unvermeidbar.'
    },
    benchmarks: [
      { label: 'Zeitfahren / Ironman', value: '1,00 – 1,05', desc: 'Perfektes Pacing für maximale aerobe Effizienz' },
      { label: 'Hügeliger Gran Fondo', value: '1,06 – 1,12', desc: 'Gute Tempodosierung an Pässen' },
      { label: 'Straßenrennen / MTB', value: '1,15 – 1,30+', desc: 'Aggressives Renngeschehen mit harten Attacken' }
    ],
    practicalTips: [
      'Im Zeitfahren oder Triathlon kostet jeder Antritt mit VI > 1,08 wertvolle Glykogenreserven für den Laufsplit.',
      'Um den VI zu senken: Trete an Kuppen und leichten Gefällestücken moderat weiter, statt komplett auf 0 Watt abzufallen.'
    ],
    tags: ['Variability Index', 'VI', 'Pacing', 'Gleichmäßigkeit', 'Triathlon'],
    paperIds: ['coggan_allen_2010'],
    calculatorId: 'if_vi'
  },
  {
    id: 'w_kg',
    name: 'Leistungsgewicht (Power-to-Weight Ratio)',
    shortName: 'W/kg',
    category: 'power',
    badgeColor: 'emerald',
    definition:
      'Die mechanische Wattleistung geteilt durch das Körpergewicht des Sportlers in Kilogramm. Bei Steigungen über 6–7 % ist das Leistungsgewicht der ausschlaggebende Faktor für die Klettergeschwindigkeit.',
    formula: 'W/kg = Leistung (Watt) / Körpergewicht (kg)',
    unit: 'W/kg (Watt pro Kilogramm)',
    origin: 'Klassische Radsport-Biomechanik',
    interpretation: {
      good: '3,5 W/kg Schwellenleistung ermöglicht zügiges Klettern in den Alpen.',
      warning: 'Gewichtsverlust darf nicht auf Kosten von Muskelmasse oder Immunsystem gehen.',
      pro: '> 6,0 W/kg über 30–40 Minuten ist das Maß der Weltklasse an Bergetappen.'
    },
    benchmarks: [
      { label: 'Freizeit', value: '2,0 – 2,5 W/kg', desc: 'Solide Ausdauerbasis' },
      { label: 'Sportlich', value: '3,0 – 3,8 W/kg', desc: 'Top 30% bei Jedermann-Rennen' },
      { label: 'Sehr stark', value: '4,0 – 4,8 W/kg', desc: 'Podiumsfähig in Amateurklassen' },
      { label: 'WorldTour Spitzenkletterer', value: '6,0 – 6,8 W/kg', desc: 'Tour de France Bergankünfte' }
    ],
    practicalTips: [
      'Auf Flachstücken dominiert die absolute Wattleistung geteilt durch die Stirnfläche (W/CdA), am Berg dominiert W/kg.',
      '1 kg Gewichtsverlust spart an einem 1.000-Hm-Anstieg bei gleicher Wattzahl rund 1 Minute Kletterzeit.'
    ],
    tags: ['W/kg', 'Watt pro Kilogramm', 'Leistungsgewicht', 'Klettern', 'Watt'],
    paperIds: ['coggan_allen_2010', 'martin_1998', 'ronnestad_2020']
  },

  // --- TRAINING LOAD & FITNESS MODELING ---
  {
    id: 'tss',
    name: 'Training Stress Score',
    shortName: 'TSS',
    category: 'training_load',
    badgeColor: 'purple',
    definition:
      'Ein standardisiertes Maß zur Quantifizierung der gesamten physiologischen Trainingsbelastung einer Einheit. Genau 100 TSS entsprechen einer Stunde All-Out-Fahrt exakt an der Functional Threshold Power (FTP).',
    formula: 'TSS = (Dauer in s × Normalized Power × Intensity Factor) / (FTP × 3600) × 100',
    unit: 'Punkte (TSS)',
    origin: 'Dr. Andrew Coggan',
    interpretation: {
      good: '150 – 250 TSS für lange Wochenendausfahrten.',
      warning: '> 400 TSS an einem Tag erfordert mehrere Tage gezielte Regeneration.',
      pro: 'Tour de France Bergetappen erreichen oft 300 – 450 TSS pro Tag über 3 Wochen.'
    },
    benchmarks: [
      { label: 'Leicht', value: '< 150 TSS', desc: 'Vollständige Erholung meist am nächsten Tag' },
      { label: 'Mittel', value: '150 – 300 TSS', desc: 'Spürbare Ermüdung für 1–2 Tage' },
      { label: 'Hart', value: '300 – 450 TSS', desc: 'Signifikante Erschöpfung für 2–3 Tage' },
      { label: 'Extrem', value: '> 450 TSS', desc: 'Erschöpfung über mehrere Tage / Regenerationswoche nötig' }
    ],
    practicalTips: [
      'TSS wächst quadratisch mit der Intensität: 30 Minuten bei 100 % FTP erzeugen mehr TSS als 60 Minuten bei 50 % FTP.',
      'Verwende TSS als täglichen Baustein zur Berechnung von Fitness (CTL), Ermüdung (ATL) und Form (TSB).'
    ],
    tags: ['TSS', 'Training Stress Score', 'Belastung', 'Coggan', 'Trainingssteuerung'],
    paperIds: ['coggan_allen_2010', 'foster_1998'],
    calculatorId: 'tss'
  },
  {
    id: 'ctl',
    name: 'Chronic Training Load (Fitness)',
    shortName: 'CTL',
    category: 'training_load',
    badgeColor: 'blue',
    definition:
      'Ein exponentiell gewichteter gleitender Durchschnitt des täglichen Training Stress Scores (TSS) über die letzten 42 Tage (6 Wochen). CTL repräsentiert deine langfristig aufgebaute Ausdauer-Fitness und Belastungsverträglichkeit.',
    formula: 'CTL_heute = CTL_gestern + (TSS_heute - CTL_gestern) × (1 - e^(-1/42))',
    unit: 'Punkte/Tag (TSS/Tag)',
    origin: 'Dr. Andrew Coggan Performance Management Chart (PMC)',
    interpretation: {
      good: 'Steigerung um 3–7 CTL-Punkte pro Woche ist optimal und nachhaltig.',
      warning: 'Steigerung > 10 Punkte/Woche erhöht das Verletzungs- und Übertrainingsrisiko drastisch.',
      pro: 'WorldTour-Profis halten während der Grand-Tour-Saison eine CTL von 130 – 160+.'
    },
    benchmarks: [
      { label: 'Freizeitsportler', value: '30 – 50 CTL', desc: 'Solide Fitness für Touren bis 3 Stunden' },
      { label: 'Ambitionierter Amateur', value: '70 – 100 CTL', desc: 'Bereit für schwere Gran Fondos und Mehrtagestouren' },
      { label: 'Nationaler Elite-Fahrer', value: '100 – 130 CTL', desc: 'Sehr hohes Trainingsvolumen (15–20 Std./Woche)' },
      { label: 'WorldTour Profi', value: '130 – 165+ CTL', desc: 'Höchstes internationales Wettkampfniveau' }
    ],
    practicalTips: [
      'Eine hohe CTL schützt vor schneller Ermüdung bei langen Etappen.',
      'Plane alle 3–4 Wochen eine Regenerationswoche mit 40–50 % weniger TSS ein, damit sich der Körper anpassen kann.'
    ],
    tags: ['CTL', 'Fitness', 'Ausdauerbasis', 'PMC', 'Periodisierung'],
    paperIds: ['banister_1975', 'morton_1990', 'coggan_allen_2010', 'gabbett_2016', 'williams_2017']
  },
  {
    id: 'atl',
    name: 'Acute Training Load (Ermüdung)',
    shortName: 'ATL',
    category: 'training_load',
    badgeColor: 'rose',
    definition:
      'Ein exponentiell gewichteter gleitender Durchschnitt des täglichen TSS über die letzten 7 Tage. ATL bildet die kurzfristige akute Ermüdung und Muskelschöpfung ab.',
    formula: 'ATL_heute = ATL_gestern + (TSS_heute - ATL_gestern) × (1 - e^(-1/7))',
    unit: 'Punkte/Tag (TSS/Tag)',
    origin: 'Dr. Andrew Coggan Performance Management Chart (PMC)',
    interpretation: {
      good: 'Kurzzeitige Spitzen nach einem harten Trainingslager sind normal und erwünscht.',
      warning: 'Wenn ATL dauerhaft mehr als 30–40 Punkte über CTL liegt, droht akutes Übertraining.',
      pro: 'Profis nutzen Tapering-Phasen, um die ATL vor Saisonhöhepunkten gezielt abzubauen.'
    },
    benchmarks: [
      { label: 'Erholt / Ruhewoche', value: 'ATL < CTL - 15', desc: 'Geringe akute Müdigkeit, frische Muskeln' },
      { label: 'Normale Trainingswoche', value: 'ATL ≈ CTL ± 10', desc: 'Gleichgewicht von Reiz und Erholung' },
      { label: 'Intensiv-Block / Camp', value: 'ATL > CTL + 30', desc: 'Sehr hohe akute Müdigkeit' }
    ],
    practicalTips: [
      'ATL reagiert sehr schnell auf harte Tage (z.B. ein 300-TSS-Wochenende lässt ATL sofort nach oben schnellen).',
      'Nutze Schlaf, eiweißreiche Ernährung und Kompression, um die Regeneration bei hoher ATL zu beschleunigen.'
    ],
    tags: ['ATL', 'Ermüdung', 'Fatigue', 'PMC', 'Erholung'],
    paperIds: ['banister_1975', 'morton_1990', 'coggan_allen_2010', 'gabbett_2016', 'williams_2017']
  },
  {
    id: 'tsb',
    name: 'Training Stress Balance (Form & Frische)',
    shortName: 'TSB',
    category: 'training_load',
    badgeColor: 'emerald',
    definition:
      'Die mathematische Differenz zwischen langfristiger Fitness (CTL) und akuter Ermüdung (ATL). TSB gibt an, wie "frisch" und wettkampffit der Körper an einem bestimmten Tag ist.',
    formula: 'TSB = CTL (Fitness) - ATL (Ermüdung)',
    unit: 'Punkte (TSB)',
    origin: 'Dr. Andrew Coggan Performance Management Chart (PMC)',
    interpretation: {
      good: 'TSB zwischen +5 und +20 am Wettkampftag signalisiert maximale Topform ("Peak Form").',
      warning: 'TSB < -30 über längere Zeit deutet auf schwere Übermüdung und Infektanfälligkeit hin.',
      pro: 'Im harten Trainingslager liegt der TSB oft bewusst bei -15 bis -25, um Superkompensation auszulösen.'
    },
    benchmarks: [
      { label: 'Wettkampf-Topform (Peak)', value: '+10 bis +25 TSB', desc: 'Maximale Frische, optimal für Bestzeiten' },
      { label: 'Gute Rennform', value: '0 bis +10 TSB', desc: 'Gute Leistungsabgabe für solide Wettkämpfe' },
      { label: 'Optimaler Trainingsreiz', value: '-10 bis -25 TSB', desc: 'Effektiver Fitnessaufbau ohne Übertraining' },
      { label: 'Hohe Überlastung', value: '< -30 TSB', desc: 'Erhöhtes Risiko für Leistungseinbruch und Krankheit' }
    ],
    practicalTips: [
      'Tapering vor einem Event: Reduziere das Volumen um 40–60 %, halte aber kurze, hochintensive Intervalle bei, um den TSB auf +15 zu heben, ohne CTL zu verlieren.',
      'Ein dauerhaft hoher TSB (> +25) bedeutet, dass zu wenig trainiert wird und die Fitness (CTL) abbaut.'
    ],
    tags: ['TSB', 'Form', 'Frische', 'Tapering', 'PMC', 'Superkompensation'],
    paperIds: ['banister_1975', 'morton_1990', 'coggan_allen_2010']
  },
  {
    id: 'acwr',
    name: 'Acute:Chronic Workload Ratio (Entkoppelt / EWMA)',
    shortName: 'ACWR',
    category: 'training_load',
    badgeColor: 'indigo',
    definition:
      'Das Verhältnis aus akuter Trainingslast (7-Tage-EWMA) zur vorangegangenen chronischen Grundbelastung (28-Tage-EWMA, entkoppelt nach Lolli et al.). Der ACWR macht plötzliche Lastsprünge sichtbar und unterstützt die Verletzungsprävention im Ausdauertraining.',
    formula: 'ACWR_uncoupled = EWMA_7(t) / EWMA_28(t − 7)   mit λ = 2 / (N + 1)',
    unit: 'Ratio (dimensionslos)',
    origin: 'Gabbett (2016), Williams et al. (2017) & Lolli et al. (2019)',
    interpretation: {
      good: 'Zwischen 0,80 und 1,30 liegt der belastungsverträgliche „Sweet Spot“ für nachhaltigen Aufbau.',
      warning: 'Werte über 1,50 deuten auf einen abrupten Lastsprung mit erhöhtem Überlastungsrisiko hin.',
      pro: 'Durch die entkoppelte Berechnung verfälscht eine extrem harte Woche nicht gleichzeitig den eigenen chronischen Nenner.'
    },
    benchmarks: [
      { label: 'Unterforderung / Tapering', value: '< 0,80', desc: 'Deutliche Entlastung, sinnvoll vor Wettkämpfen oder nach Krankheit' },
      { label: 'Optimaler Aufbau (Sweet Spot)', value: '0,80 – 1,30', desc: 'Sicherer Progressionskorridor mit geringstem Verletzungsrisiko' },
      { label: 'Erhöhte Vorsicht', value: '1,31 – 1,50', desc: 'Spürbare Steigerung; Schlaf, HRV und Erholung eng beobachten' },
      { label: 'Überlastungsrisiko', value: '> 1,50', desc: 'Akuter Lastsprung; Umfang zeitnah drosseln oder Ruhetag einplanen' }
    ],
    practicalTips: [
      'Nach einer Trainingspause steigt der ACWR wegen der niedrigen chronischen Basis schnell an – steigere den Umfang in den ersten 2–3 Wochen konservativ.',
      'Beurteile den ACWR immer zusammen mit der absoluten chronischen Last (CTL) und deinen Vitaldaten (HRV, Schlaf, Ruhepuls).'
    ],
    tags: ['ACWR', 'EWMA', 'Uncoupled', 'Gabbett', 'Lolli', 'Verletzungsprävention', 'Lastsprung'],
    paperIds: ['gabbett_2016', 'williams_2017', 'lolli_2019']
  },
  {
    id: 'monotony_strain',
    name: 'Trainingsmonotonie & Training Strain',
    shortName: 'Monotonie & Strain',
    category: 'training_load',
    badgeColor: 'amber',
    definition:
      'Von Carl Foster entwickelte Kennzahlen zur Bewertung der wöchentlichen Belastungsvariation. Trainingsmonotonie misst, wie gleichförmig die täglichen Lasten einer Woche sind; Strain verknüpft die gesamte Wochenlast mit dieser Monotonie, um eintönige Überlastung frühzeitig zu erkennen.',
    formula: 'Monotonie = Ø Tages-TSS(7d) / SD(Tages-TSS, 7d)   |   Strain = Wochen-TSS × Monotonie',
    unit: 'Index (Monotonie) · Punkte (Strain)',
    origin: 'Prof. Carl Foster (1998)',
    interpretation: {
      good: 'Monotonie unter 1,5 zeigt einen gesunden Wechsel aus Reiztagen, lockeren Tagen und Ruhetagen.',
      warning: 'Monotonie > 2,0 über mehrere Wochen (bei gleichzeitig hohem Wochen-TSS) korreliert mit Infekten und Übertraining.',
      pro: 'Ein einziger geplanter Ruhetag pro Woche senkt die Monotonie deutlich und verbessert die Anpassung.'
    },
    benchmarks: [
      { label: 'Gut variiert', value: 'Monotonie < 1,5', desc: 'Klarer Wechsel aus intensiven Tagen und Erholung' },
      { label: 'Moderater Bereich', value: 'Monotonie 1,5 – 2,0', desc: 'Gleichförmige Trainingswoche, auf Regeneration achten' },
      { label: 'Hohe Monotonie', value: 'Monotonie > 2,0', desc: 'Fehlende Ruhetage; erhöhtes Infekt- und Ermüdungsrisiko' }
    ],
    practicalTips: [
      'Vermeide sieben mittelharte Tage hintereinander – mache harte Tage bewusst hart und lockere Tage wirklich leicht.',
      'Wenn Strain plötzlich stark ansteigt, baue 1–2 konsequente Entlastungstage ein, bevor die Leistung einbricht.'
    ],
    tags: ['Monotonie', 'Strain', 'Foster', 'Übertraining', 'Variation', 'Ruhetag'],
    paperIds: ['foster_1998']
  },
  {
    id: 'polarization_index',
    name: 'Polarization-Index & 80/20-Verteilung',
    shortName: 'Polarization-Index',
    category: 'efficiency',
    badgeColor: 'indigo',
    definition:
      'Kennzahl zur objektiven Bewertung der Trainingsintensitätsverteilung im physiologischen 3-Zonen-Modell (Z1 locker unter VT1, Z2 mittel zwischen VT1 und VT2, Z3 hochintensiv über VT2). Sie zeigt, ob dein Training klar polarisiert, pyramidal oder in der ermüdenden Mitte („Grauzone“) konzentriert ist.',
    formula: 'PI = log10( Z1 / Z2 × Z3 × 100 )   (bei Z1 > Z3 > Z2 gilt PI > 2,0 als polarisiert)',
    unit: 'Index (PI) · Prozent (Z1 / Z2 / Z3)',
    origin: 'Prof. Stephen Seiler (2010) & Dr. Gunnar Treff et al. (2019)',
    interpretation: {
      good: 'Rund 75–85 % in Z1 und gezielte 10–20 % in Z3 (PI > 2,0) liefern nachhaltigen Ausdaueraufbau bei moderater Ermüdung.',
      warning: 'Ein hoher Z2-Anteil (> 30 %) ohne klares Ziel führt oft zu chronischer Grundmüdigkeit („Schwellen-Falle“).',
      pro: 'Vor spezifischen Wettkämpfen (z.B. Marathon oder Zeitfahren) ist eine bewusste pyramidale Verschiebung Richtung Z2 sinnvoll.'
    },
    benchmarks: [
      { label: 'Polarisiert (80/20)', value: 'PI > 2,00', desc: 'Viel lockere Basis (Z1), wenig Mitte (Z2), gezielte Spitzen (Z3)' },
      { label: 'Pyramidal', value: 'PI 1,00 – 2,00', desc: 'Abnehmende Anteile von Z1 über Z2 zu Z3 – sehr praxistauglich' },
      { label: 'Schwellen- / Grauzonenlastig', value: 'PI < 1,00', desc: 'Hoher Z2-Anteil; Regenerationsbedarf genau beobachten' }
    ],
    practicalTips: [
      'Halte Grundlageneinheiten konsequent ruhig (Nasenatmung / Gesprächstempo), damit du an Intervalltagen echte Z3-Qualität abrufen kannst.',
      'Bewerte die Intensitätsverteilung immer über mindestens 2–4 Wochen statt über eine einzelne Ausfahrt.'
    ],
    tags: ['Polarization-Index', 'PI', 'Seiler', 'Treff', '80/20', 'Polarisiert', 'TID', 'Zonenverteilung'],
    paperIds: ['seiler_2010', 'treff_2019']
  },

  // --- CARDIOVASCULAR & PHYSIOLOGY ---
  {
    id: 'vo2max',
    name: 'Maximale Sauerstoffaufnahme',
    shortName: 'VO2max',
    category: 'cardio',
    badgeColor: 'rose',
    definition:
      'Das maximale Volumen an Sauerstoff in Millilitern, das der Körper während maximaler Ausbelastung pro Minute und pro Kilogramm Körpergewicht aufnehmen und in den Muskelzellen verwerten kann. Das "Bruttokriterium" für Ausdauerleistungsfähigkeit.',
    formula: 'VO2max = (Sauerstoffverbrauch V_O2 in ml/min) / Körpergewicht in kg',
    unit: 'ml/kg/min',
    origin: 'A.V. Hill (Nobelpreisträger) & David B. Dill',
    interpretation: {
      good: '45 – 55 ml/kg/min für sportlich aktive Personen.',
      warning: '< 35 ml/kg/min im jungen Erwachsenenalter deutet auf geringe kardiovaskuläre Fitness hin.',
      pro: '80 – 95 ml/kg/min bei Skilanglauf- und Radsport-Weltmeistern.'
    },
    benchmarks: [
      { label: 'Durchschnitt / Untrainiert', value: '35 – 42 ml/kg/min', desc: 'Gesunder Bevölkerungsdurchschnitt' },
      { label: 'Gut Trainiert', value: '50 – 60 ml/kg/min', desc: 'Regelmäßiger Ausdauersportler' },
      { label: 'Amateur-Rennfahrer', value: '62 – 72 ml/kg/min', desc: 'Top-Amateur / Lizenzfahrer' },
      { label: 'WorldTour Spitzenklasse', value: '82 – 92+ ml/kg/min', desc: 'Absolute physiologische Ausnahmeathleten' }
    ],
    practicalTips: [
      'VO2max-Intervalle (z.B. 4×4 Minuten oder 30/15s Mikro-Intervalle bei 110–120 % FTP) setzen den stärksten Reiz zur Erweiterung des Herzschlagvolumens.',
      'Die VO2max ist zu ca. 50 % genetisch determiniert, lässt sich aber durch gezieltes Training um 15–30 % steigern.'
    ],
    tags: ['VO2max', 'Sauerstoffaufnahme', 'Kardiovaskulär', 'Ausdauer', 'Spiroergometrie'],
    paperIds: ['daniels_1979', 'ronnestad_2020']
  },
  {
    id: 'hr_zones',
    name: 'Herzfrequenz-Trainingsbereiche (Z1–Z5)',
    shortName: 'Pulszonen (Z1–Z5)',
    category: 'cardio',
    badgeColor: 'rose',
    definition:
      'Physiologisch definierte Zonen basierend auf der maximalen Herzfrequenz (HFmax) oder der Herzfrequenz an der anaeroben Schwelle (LTHR / FTHR). Jede Zone stimuliert spezifische metabolische Anpassungen (Fettstoffwechsel, Kapillarisierung, Laktattoleranz).',
    formula: 'Karvonen-Formel: Ziel-HF = Ruhepuls + (HFmax - Ruhepuls) × Intensität%',
    unit: 'Schläge pro Minute (bpm)',
    origin: 'Dr. Martti Karvonen / Coggan LTHR Modell',
    interpretation: {
      good: '80 % des gesamten Trainingsvolumens sollten in Zone 1 & 2 (polarisierter Ansatz) absolviert werden.',
      warning: 'Ständiges Fahren in Zone 3 ("Graue Zone") erzeugt hohe Ermüdung bei suboptimalem Anpassungsreiz.',
      pro: 'Profis nutzen LTHR (Lactate Threshold Heart Rate) für exakte Schwellenbestimmung.'
    },
    benchmarks: [
      { label: 'Z1 Aktive Regeneration', value: '< 65 % HFmax', desc: 'Erholungsfahrten, Durchblutung der Muskulatur' },
      { label: 'Z2 Grundlagenausdauer 1', value: '65 – 75 % HFmax', desc: 'Maximaler Fettstoffwechsel, Mitochondrien-Aufbau' },
      { label: 'Z3 Tempo / GA2', value: '76 – 85 % HFmax', desc: 'Flotter Rhythmus, Kohlenhydratanteil steigt' },
      { label: 'Z4 Entwicklungsbereich / Schwelle', value: '86 – 92 % HFmax', desc: 'Laktat-Gleichgewicht, Schwellenintervalle' },
      { label: 'Z5 Spitzenbereich / VO2max', value: '> 92 % HFmax', desc: 'Maximale Sauerstoffaufnahme, anaerobe Kapazität' }
    ],
    practicalTips: [
      'Herzfrequenz unterliegt Drift durch Hitze, Dehydration und Koffein (Herz-Kreislauf-Drift).',
      'Kombiniere Wattmesser und Herzfrequenzgurt für die Berechnung des Efficiency Factors (EF).'
    ],
    tags: ['Pulszonen', 'HFmax', 'Herzfrequenz', 'Karvonen', 'Grundlagentraining'],
    paperIds: ['karvonen_1957', 'seiler_2010']
  },
  {
    id: 'hrv',
    name: 'Herzfrequenzvariabilität (HRV / RMSSD)',
    shortName: 'HRV',
    category: 'cardio',
    badgeColor: 'violet',
    definition:
      'Die zeitliche Schwankung der Abstände zwischen aufeinanderfolgenden Herzschlägen in Millisekunden (RMSSD). HRV spiegelt die Aktivität des autonomen Nervensystems (Parasympathikus vs. Sympathikus) und damit die Regenerationsbereitschaft wider.',
    formula: 'RMSSD = √[ Mittelwert( (RR_{i+1} - RR_i)² ) ] in ms',
    unit: 'Millisekunden (ms)',
    origin: 'Klinische Kardiologie & Sportmedizin',
    interpretation: {
      good: 'Höhere Werte oder Werte im persönlichen 7-Tage-Durchschnitt zeigen gute Erholung an.',
      warning: 'Ein plötzlicher starker Abfall der HRV signalisiert beginnenden Infekt, Schlafmangel oder Übertraining.',
      pro: 'Profis steuern harte Trainingstage strikt nach dem morgendlichen HRV-Status.'
    },
    benchmarks: [
      { label: 'Niedrig / Erschöpft', value: '< 30 ms', desc: 'Hohe Sympathikus-Aktivität, Ruhetag empfohlen' },
      { label: 'Normal / Ausgeglichen', value: '45 – 85 ms', desc: 'Guter Erholungsstatus, normales Training möglich' },
      { label: 'Sehr hoch / Ausdauersportler', value: '> 100 ms', desc: 'Hoher Parasympathikus-Tonus, maximale Belastbarkeit' }
    ],
    practicalTips: [
      'Vergleiche HRV-Werte immer nur mit deiner eigenen individuellen Baseline, nie mit anderen Personen.',
      'Miss die HRV immer morgens direkt nach dem Aufwachen unter identischen Bedingungen.'
    ],
    tags: ['HRV', 'RMSSD', 'Herzfrequenzvariabilität', 'Regeneration', 'Autonomes Nervensystem'],
    paperIds: ['plews_2013']
  },

  // --- EFFICIENCY & PACING DYNAMICS ---
  {
    id: 'ef',
    name: 'Efficiency Factor (Aerobe Effizienz)',
    shortName: 'EF',
    category: 'efficiency',
    badgeColor: 'emerald',
    definition:
      'Das Verhältnis der erbrachten Normalized Power (NP) zur durchschnittlichen Herzfrequenz in Zone 2. Der EF misst, wie viele Watt der Körper pro Herzschlag erzeugt. Ein steigender EF über die Saison beweist eine verbesserte aerobe Kondition.',
    formula: 'EF = Normalized Power (NP in Watt) / Durchschnittspuls (Avg HR in bpm)',
    unit: 'W/bpm (Watt pro Herzschlag)',
    origin: 'Joe Friel & Dr. Andrew Coggan',
    interpretation: {
      good: 'Ein Anstieg von z.B. 1,65 auf 1,85 W/bpm über Wochen zeigt echten Formaufbau.',
      warning: 'Sinkender EF bei gleichem Tempo deutet auf Müdigkeit, Hitze oder Dehydration hin.',
      pro: 'WorldTour-Profis erreichen im Grundlagenausdauerbereich EF-Werte von über 2,2 – 2,6 W/bpm.'
    },
    benchmarks: [
      { label: 'Einsteiger', value: '1,1 – 1,4 W/bpm', desc: '150 W bei 130 bpm' },
      { label: 'Gut trainiert', value: '1,6 – 1,9 W/bpm', desc: '230 W bei 135 bpm' },
      { label: 'Amateur-Spitze', value: '1,9 – 2,2 W/bpm', desc: '280 W bei 135 bpm' },
      { label: 'Profi', value: '> 2,3 W/bpm', desc: '320 W bei 130 bpm' }
    ],
    practicalTips: [
      'Vergleiche den EF nur auf ähnlichen Streckenprofilen unter vergleichbaren Außentemperaturen.',
      'Wenn dein EF ansteigt, während deine Ruheherzfrequenz stabil bleibt, arbeitet dein Herzmuskel ökonomischer.'
    ],
    tags: ['EF', 'Efficiency Factor', 'Aerobe Effizienz', 'Watt pro Puls', 'Joe Friel'],
    paperIds: ['coggan_allen_2010', 'plews_2013']
  },
  {
    id: 'decoupling',
    name: 'Aerobic Decoupling (Pw:HR Entkopplung)',
    shortName: 'Decoupling (Pw:HR)',
    category: 'efficiency',
    badgeColor: 'amber',
    definition:
      'Die prozentuale Veränderung des Verhältnisses von Leistung (Power) zu Herzfrequenz (HR) zwischen der ersten und der zweiten Hälfte einer gleichmäßigen Ausdauerfahrt. Sie misst den "kardiovaskulären Drift".',
    formula: 'Decoupling (%) = [ (EF_erste_Hälfte - EF_zweite_Hälfte) / EF_erste_Hälfte ] × 100',
    unit: '% (Prozent Drift)',
    origin: 'Joe Friel (The Cyclist\'s Training Bible)',
    interpretation: {
      good: '< 5,0 % aerobe Entkopplung bei 2- bis 4-stündigen Grundlagenfahrten.',
      warning: '> 7,5 % deutet auf unzureichende Grundlagenausdauer, Kohlenhydratmangel oder Überhitzung hin.',
      pro: 'Profis halten Decoupling bei 5-stündigen Trainings unter 2,5 %.'
    },
    benchmarks: [
      { label: 'Exzellente Grundlagenausdauer', value: '< 3,0 %', desc: 'Kaum Pulsdrift, hervorragende Fettverbrennung' },
      { label: 'Gute Ausdauerbasis', value: '3,0 – 5,0 %', desc: 'Zielbereich für solide Grundlageneinheiten' },
      { label: 'Grenzbereich / Erschöpfung', value: '5,1 – 8,0 %', desc: 'Spürbarer Leistungsabfall oder Hitzestau' },
      { label: 'Starke Entkopplung', value: '> 8,0 %', desc: 'Ausdauerbasis für diese Distanz noch nicht ausreichend' }
    ],
    practicalTips: [
      'Wenn das Decoupling bei 3 Stunden unter 5 % bleibt, ist deine aerobe Basis bereit für Intervalle oder längere Umfänge.',
      'Trinke ausreichend Elektrolyte: Dehydration von nur 2 % des Körpergewichts lässt den Puls um 5–10 bpm driften.'
    ],
    tags: ['Decoupling', 'Pw:HR', 'Pulsdrift', 'Kardiovaskulärer Drift', 'Joe Friel'],
    paperIds: ['coggan_allen_2010', 'plews_2013']
  },

  // --- METABOLISM & NUTRITION ---
  {
    id: 'kj_vs_kcal',
    name: 'Mechanische Arbeit (kJ) vs. Kalorien (kcal)',
    shortName: 'kJ & kcal',
    category: 'nutrition',
    badgeColor: 'amber',
    definition:
      'Kilojoules (kJ) messen die reine physikalische Arbeit, die am Pedal geleistet wurde. Da der menschliche Wirkungsgrad auf dem Rad bei ca. 22–24 % liegt (4,184 kJ pro kcal), entspricht 1 kJ mechanische Arbeit am Pedal nahezu 1:1 einer verbrannten Kilokalorie (kcal) Stoffwechselenergie.',
    formula: 'Arbeit (kJ) = (Durchschnittsleistung in Watt × Belastungszeit in Sekunden) / 1000 ≈ Verbrauch in kcal',
    unit: 'kJ (Arbeit) / kcal (Stoffwechselenergie)',
    origin: 'Thermodynamik & Arbeitsphysiologie',
    interpretation: {
      good: 'Ein Leistungsmesser liefert die mit Abstand präziseste Kalorienberechnung im Sport.',
      warning: 'Rein pulsbasierte Kalorienrechner überschätzen den Verbrauch oft um 20–40 %.',
      pro: 'Bei 300 Watt Durchschnittsleistung verbrennt ein Radsportler ca. 1.080 kcal pro Stunde.'
    },
    benchmarks: [
      { label: '2-Stunden-Grundlagenfahrt (180 W)', value: '≈ 1.300 kJ / 1.350 kcal', desc: 'Moderater Energiebedarf' },
      { label: '4-Stunden-Bergetappe (230 W)', value: '≈ 3.300 kJ / 3.450 kcal', desc: 'Sehr hoher Kohlenhydratbedarf' },
      { label: 'Ötztaler Radmarathon / Alpen', value: '≈ 5.500 – 7.000 kJ', desc: 'Extremer Gesamtenergiebedarf' }
    ],
    practicalTips: [
      'Führe bei Fahrten über 90 Minuten 50–70 % der verbrauchten Kohlenhydrate bereits auf dem Rad zu.',
      'Nutze die kJ-Zahl direkt zur Planung deiner Mahlzeiten nach dem Training.'
    ],
    tags: ['Kalorien', 'Kilojoules', 'kJ', 'kcal', 'Energieverbrauch', 'Wirkungsgrad'],
    paperIds: ['martin_1998', 'jeukendrup_2014']
  },
  {
    id: 'carbs_intake',
    name: 'Kohlenhydrataufnahme & Pacing-Ernährung',
    shortName: 'Carbs (g/h)',
    category: 'nutrition',
    badgeColor: 'amber',
    definition:
      'Die stündlich über Sportgetränke, Gels und Riegel aufgenommene Menge an Kohlenhydraten in Gramm. Kohlenhydrate sind der limitierende Treibstoff für Schwellen- und Kletterleistungen über 75 % FTP.',
    formula: 'Bedarf (g/h) = 30 – 60 g/h (Glukose) oder bis 90 – 120 g/h (2:1 / 1:0.8 Glukose-Fruktose-Mix)',
    unit: 'g/h (Gramm pro Stunde)',
    origin: 'Prof. Asker Jeukendrup (GSSI / Maurten & Wissenschaft)',
    interpretation: {
      good: '60 – 90 g/h bei Ausfahrten über 2,5 Stunden verhindert Leistungseinbrüche ("Hungerast").',
      warning: '> 60 g/h reiner Glukose überlastet den SGLT1-Transporter und führt zu Magenproblemen.',
      pro: 'Moderne WorldTour-Teams trainieren den Magen ("Gut Training") auf 100 – 120 g/h.'
    },
    benchmarks: [
      { label: 'Fahrten < 60 Min', value: '0 – 30 g/h', desc: 'Wasser oder Mundspülung ausreichend' },
      { label: 'Fahrten 1 – 2,5 Std.', value: '30 – 60 g/h', desc: 'Klassische Sportgetränke / Riegel' },
      { label: 'Rennen / Marathons > 2,5 Std.', value: '60 – 90 g/h', desc: 'Glukose-Fruktose-Mischung (2:1)' },
      { label: 'Profi-Bergetappen', value: '90 – 120 g/h', desc: 'Hydrogel-Technologie, gezieltes Darmtraining' }
    ],
    practicalTips: [
      'Beginne bereits in den ersten 15 Minuten der Fahrt mit kleinen Schlucken Kohlenhydratgetränk, nicht erst wenn das Hungergefühl einsetzt.',
      'Trainiere deine Rennverpflegung immer vorab im Training unter vollem Renntempo.'
    ],
    tags: ['Kohlenhydrate', 'Carbs', 'Ernährung', 'Hungerast', 'Gels', 'Magen-Darm'],
    paperIds: ['jeukendrup_2014']
  },

  // --- RUNNING & TRAIL ---
  {
    id: 'gap',
    name: 'Grade Adjusted Pace & Normalized Graded Pace',
    shortName: 'GAP / NGP',
    category: 'running',
    badgeColor: 'emerald',
    definition:
      'Die auf ebenes Gelände normierte Lauf-Pace (Grade Adjusted Pace). Steigungen erhöhen den metabolischen Energiebedarf deutlich stärker als ihn Bergab-Passagen einsparen – die GAP rechnet jeden Abschnitt über die biomechanische Minetti-Kurve in eine äquivalente Flachland-Pace um (Pausen werden zuvor herausgerechnet). Die NGP gewichtet diese intensitätsmäßig über die gesamte Aktivität.',
    formula: 'GAP-Geschwindigkeit = Laufgeschwindigkeit × Minetti-Kostenfaktor(Steigung) / Kosten(0 %)',
    unit: 'min/km (Pace)',
    origin: 'Prof. Alberto Minetti (2002) / Strava & TrainingPeaks Standard',
    interpretation: {
      good: 'Eine konstante GAP über flache und hügelige Abschnitte hinweg zeigt exaktes, energieschonendes Pacing.',
      warning: 'Starke Einbrüche der GAP bergab (durch Bremsbelastung auf den Quadrizeps) kosten im Wettkampf oft mehr Zeit als der Anstieg.',
      pro: 'Eliteläufer im Trailrunning steuern Steigungen strikt nach GAP und NGP statt nach der reinen Tacho-Pace.'
    },
    benchmarks: [
      { label: '+10 % Anstieg', value: '≈ 1,56× flach', desc: 'Eine reale 6:15/km am 10%-Berg entspricht ca. 4:00 min/km im Flachen' },
      { label: '0 % Flachebene', value: '1,00× Basis', desc: 'GAP entspricht exakt der aktuellen Bewegungs-Pace (ohne Pausen)' },
      { label: '-10 % Gefälle', value: '≈ 0,80× flach', desc: 'Optimale Entlastung; noch steilere Gefälle (< -15 %) bremsen exzentrisch' }
    ],
    practicalTips: [
      'Steuere Bergläufe nach GAP statt nach Ist-Pace, damit du am Fuß des Anstiegs nicht überziehst.',
      'Standzeiten und Aufzeichnungs-Pausen fließen nicht in die Durchschnitts-GAP oder NGP ein.'
    ],
    tags: ['Laufen', 'Trail', 'GAP', 'NGP', 'Steigung', 'Minetti', 'Pace'],
    paperIds: ['minetti_2002'],
    calculatorId: 'running_gap'
  },
  {
    id: 'rtss',
    name: 'Running Training Stress Score',
    shortName: 'rTSS',
    category: 'running',
    badgeColor: 'indigo',
    definition:
      'Das Lauf-Äquivalent zum Training Stress Score (TSS). Während beim Radfahren Wattwerte genutzt werden, quantifiziert rTSS die objektive Laufbelastung aus pausenfreier Bewegungsdauer, der steigungsbereinigten Normalized Graded Pace (NGP) und deiner persönlichen Critical Speed / Laktatschwellen-Pace.',
    formula: 'rTSS = (Bewegungszeit_s × NGP_m/s × IF) / (CS_m/s × 3600) × 100   mit IF = NGP / CS',
    unit: 'Punkte (100 = 1 Std. bei Critical Speed)',
    origin: 'TrainingPeaks / Dr. Phil Skiba',
    interpretation: {
      good: '30 – 70 rTSS für lockere Grundlagenläufe; 80 – 130 rTSS für intensive Longruns oder Tempoläufe.',
      warning: 'Da Laufen eine hohe exzentrische Aufprall-Belastung besitzt, entspricht 100 rTSS muskulär oft ca. 130–150 Rad-TSS.',
      pro: 'Steigere deine wöchentliche rTSS-Summe um maximal 5–10 %, um Überlastungsverletzungen vorzubeugen.'
    },
    benchmarks: [
      { label: 'Regenerationslauf', value: '< 45 rTSS', desc: 'Vollständige Erholung innerhalb von 12 Stunden' },
      { label: 'Solider Ausdauerlauf', value: '60 – 110 rTSS', desc: 'Kernreiz für aerobe Basis ohne Überlastung' },
      { label: 'Halbmarathon / Harter Longrun', value: '120 – 190 rTSS', desc: 'Erhöhter Regenerationsbedarf (24–48 Std.)' },
      { label: 'Marathon / Berglauf-Wettkampf', value: '220 – 350+ rTSS', desc: 'Mehrere Tage aktive Regeneration nötig' }
    ],
    practicalTips: [
      'Prüfe dein NGP-zu-CS-Verhältnis (IF): Ein Wert > 0,95 über > 60 Min spricht für eine sehr hohe Schwellendichte.',
      'Aufzeichnungs- und Standpausen werden aus der Bewegungszeit entfernt, sodass Pausen den rTSS nicht verfälschen.'
    ],
    tags: ['rTSS', 'Laufen', 'Belastung', 'NGP', 'Intensity Factor', 'Training Stress'],
    paperIds: ['coggan_allen_2010', 'minetti_2002', 'morton_1990'],
    calculatorId: 'running_gap'
  },
  {
    id: 'critical_speed_dbal',
    name: 'Critical Speed & D\'-Balance (Laufen)',
    shortName: 'CS & D\'bal',
    category: 'running',
    badgeColor: 'cyan',
    definition:
      'Critical Speed (CS) ist die höchste nachhaltig aerob aufrechterhaltbare Laufgeschwindigkeit (vergleichbar mit CP/FTP beim Radfahren). D\' ("D-Prime", Einheit Meter) ist dein begrenzter anaerober Distanzspeicher oberhalb von CS. Das D\'bal-Modell verfolgt – analog zu W\'bal beim Radfahren – wie viel deiner anaeroben Reserve an Anstiegen oder in Intervallen verbraucht wird und wie schnell sie in Erholungspassagen oder Pausen regeneriert.',
    formula: 'Verbrauch (dt): ΔD\' = -(v_GAP - CS) · dt   |   Erholung (dt, inkl. Pausen mit v=0): Skiba-Exponentialkurve gegen D\'₀',
    unit: 'CS in min/km (m/s) · D\'bal in m & %',
    origin: 'Skiba, Jones & Vanhatalo (Critical-Speed-Modell)',
    interpretation: {
      good: 'D\'bal bleibt an Hügeln im grünen/blauen Bereich (> 35 %) – du läufst kontrolliert und ohne Laktat-Überlauf.',
      warning: 'Fällt D\'bal gegen 0 m (< 10 %), droht unmittelbares Verlangsamen an der nächsten Rampe.',
      pro: 'Beim Radfahren kommt statt CS/D\'bal das Leistungsmodell CP & W\'bal (Watt & kJ) zum Einsatz.'
    },
    benchmarks: [
      { label: 'Freizeitläufer', value: 'CS 5:15–6:00/km · D\' 150–200 m', desc: 'Grundlagenbereich & Einstieg' },
      { label: 'Ambitionierter Läufer', value: 'CS 3:55–4:35/km · D\' 200–280 m', desc: 'Starke Tempohärte über 10 km bis Marathon' },
      { label: 'Elite / Bahnläufer', value: 'CS < 3:15/km · D\' 250–380 m', desc: 'Extreme Spurt- und Hügelreserve' }
    ],
    practicalTips: [
      'Nutze die GAP-Geschwindigkeit für CS & D\'bal, weil steile Trail-Anstiege sonst durch langsame km/h falsch als Erholung gewertet würden.',
      'Während Standpausen erholt sich D\'bal mit maximalem Erholungsgradienten (v = 0 m/s).'
    ],
    tags: ['D\'bal', 'D-bal', 'Critical Speed', 'CS', 'Anaerob', 'Laufen', 'Skiba', 'Match'],
    paperIds: ['skiba_2012', 'daniels_1979']
  },
  {
    id: 'pa_hr',
    name: 'Pace-to-Heart-Rate & Aerobe Entkopplung',
    shortName: 'Pa:HR (EF & Drift)',
    category: 'running',
    badgeColor: 'rose',
    definition:
      'Pa:HR kombiniert zwei zentrale Herzfrequenz-Laufmetriken: Den Efficiency Factor (EF = GAP-Geschwindigkeit in m/min geteilt durch die Ø Herzfrequenz) sowie die Aerobe Entkopplung ("Cardiac Drift", Vergleich von EF in der 1. vs. 2. Laufhälfte). Beides misst, wie ökonomisch dein Herz-Kreislauf-System arbeitet.',
    formula: 'EF = v_GAP (m/min) / HF (bpm)   |   Drift (%) = ((EF₁ - EF₂) / EF₁) × 100',
    unit: 'EF in m/min/bpm · Entkopplung in %',
    origin: 'Joe Friel (Training Bible / Endurance Metrics)',
    interpretation: {
      good: 'Ein Drift von < 5 % bei langen Dauerläufen (> 60 Min) bestätigt eine sehr stabile aerobe Grundlagenausdauer.',
      warning: 'Werte > 8–10 % deuten auf unzureichende Grundlagenausdauer, Hitze-Belastung oder Flüssigkeitsmangel hin.',
      pro: 'Steigt dein EF über mehrere Trainingswochen bei konstanter Herzfrequenz an, wirst du bei gleichem Puls messbar schneller.'
    },
    benchmarks: [
      { label: 'Sehr stabil (Aerob stark)', value: 'Drift < 3,5 %', desc: 'Hervorragende Ermüdungsresistenz im Grundlagenbereich' },
      { label: 'Normal / Solide', value: 'Drift 3,5 – 5,5 %', desc: 'Gutes Verhältnis von Tempohärte und Ausdauer' },
      { label: 'Ausbaufähig / Ermüdung', value: 'Drift > 7,5 %', desc: 'Mehr lange, ruhige Einheiten (Zone 2) und bessere Hydration empfohlen' }
    ],
    practicalTips: [
      'Wird nur berechnet, wenn sowohl Lauf-Pace/GAP als auch echte Herzfrequenzdaten vorliegen (mind. 20 Min aktive Laufzeit für stabilen Drift).',
      'Durch pausenfreie Auswertung verfälschen Trink- oder Ampelstopps den Durchschnittspuls nicht.'
    ],
    tags: ['Pa:HR', 'EF', 'Efficiency Factor', 'Drift', 'Entkopplung', 'Herzfrequenz', 'Laufen'],
    paperIds: ['coggan_allen_2010', 'daniels_1979']
  },
  {
    id: 'running_cadence',
    name: 'Schrittfrequenz im Laufen (Normalisiert)',
    shortName: 'Cadence (spm)',
    category: 'running',
    badgeColor: 'violet',
    definition:
      'Die Anzahl der Bodenkontakte beider Füße pro Minute (Steps per Minute, spm). Viele Laufuhren und FIT-Dateien speichern technisch nur ganze Schrittzyklen eines Beines (z.B. 85–95 Zyklen/min); diese App erkennt Einbein-Werte (< 110) automatisch und normalisiert sie konsistent auf volle spm (170–190 spm), jeweils getrennt für Flachland, Anstieg und Gefälle (ohne Pausen).',
    formula: 'spm = Rohwert < 110 ? Rohwert × 2 : Rohwert   (nur aktive Laufsegmente)',
    unit: 'spm (Schritte pro Minute)',
    origin: 'Laufbiomechanik (Jack Daniels / Sports Biomechanics)',
    interpretation: {
      good: '170 – 188 spm minimieren Bremskräfte ("Overstriding") und reduzieren Stoßbelastungen auf Knie und Hüfte.',
      warning: 'Unter 160 spm bei schneller Pace deutet meist auf zu lange Schritte mit Fersenauftritt vor dem Körperschwerpunkt hin.',
      pro: 'Im steilen Berglauf und Trail sinkt die Schrittfrequenz physiologisch etwas ab oder passt sich dem Gelände über kurze Trippelschritte an.'
    },
    benchmarks: [
      { label: 'Niedrig (lange Schritte)', value: '< 162 spm', desc: 'Höhere Bodenkontaktzeit und Bremsimpuls' },
      { label: 'Ökonomisch / Empfohlen', value: '170 – 184 spm', desc: 'Effiziente Laufökonomie und geringeres Verletzungsrisiko' },
      { label: 'Hoch / Wettkampf', value: '185 – 200+ spm', desc: 'Typisch bei hohem Tempo oder technischen Trail-Passagen' }
    ],
    practicalTips: [
      'Erhöhe deine Schrittfrequenz behutsam in 2–3 %-Schritten, statt abrupt auf 180 spm umzustellen.',
      'Bergab helfen etwas kürzere, schnellere Schritte (höhere spm), um die Aufprallkräfte abzufedern.'
    ],
    tags: ['Cadence', 'Schrittfrequenz', 'spm', 'Lauftechnik', 'Laufen', 'Biomechanik'],
    paperIds: ['daniels_1979']
  },
  {
    id: 'wbal',
    name: 'W\'-Balance (Anaerobe Arbeitskapazität · Radsport)',
    shortName: 'W\'bal',
    category: 'power',
    badgeColor: 'cyan',
    definition:
      'Die verbleibende anaerobe Arbeitskapazität (Batterieladung) oberhalb der Critical Power (CP) beim Radfahren. Jeder Antritt und jeder steile Anstieg über CP entlädt den Speicher W\' (gemessen in Kilojoule, kJ); in lockeren Abfahrten und während Pausen (P = 0 W) füllt sich der Speicher nach Dr. Phil Skibas Exponentialmodell wieder auf. Für Lauftracks verwendet diese App stattdessen Critical Speed (CS) & D\'bal.',
    formula: 'W\'bal(t) = W\' - ∫ (W_exp(u)) · e^(-(t-u)/τ) du   mit τ = 546 · e^(-0.01·(CP - P)) + 316',
    unit: 'kJ & % Reserve (Radsport)',
    origin: 'Dr. Philip F. Skiba (2012, W\'bal-Differentialmodell)',
    interpretation: {
      good: 'W\'bal zwischen 30 % und 100 % erlaubt noch wiederholte harte Antritte am Berg oder im Sprint.',
      warning: 'Unter 10 % droht akuter Leistungseinbruch ("Match verbrannt"). Plane gezielte Entlastung unterhalb CP ein.',
      pro: 'Hinweis: Ausschließlich für Radsport mit Leistungs- oder Pausenzeiten relevant; beim Laufen ersetzt D\'bal (in Metern) diese Metrik.'
    },
    benchmarks: [
      { label: 'Ausdauer-Typ / Bergfahrer', value: 'W\' ≈ 15 – 20 kJ', desc: 'Kleine anaerobe Spitze, sehr effiziente Regeneration' },
      { label: 'Allrounder / Klassiker', value: 'W\' ≈ 20 – 25 kJ', desc: 'Solide Attacken über 1–3 Minuten am Anstieg' },
      { label: 'Sprinter / Bahn', value: 'W\' ≈ 25 – 35+ kJ', desc: 'Massive Kurzzeit-Kapazität über FTP' }
    ],
    practicalTips: [
      'Achte auf Standzeiten und Rollpassagen: Die Zeitachse rechnet reale Erholung (0 W) korrekt in die W\'bal-Regeneration ein.',
      'Nutze die Split-Matches-Analyse im Cockpit, um deine härtesten Belastungsspitzen ("Matches") auf der Strecke zu identifizieren.'
    ],
    tags: ['W\'bal', 'Wbal', 'W-Prime', 'CP', 'Skiba', 'Anaerob', 'Radsport', 'Matches'],
    paperIds: ['skiba_2012']
  }
];

const METRIC_CATEGORIES: { id: MetricCategory; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'all', label: 'Alle', icon: BookOpen },
  { id: 'training_load', label: 'Belastung', icon: TrendingUp },
  { id: 'power', label: 'Watt', icon: Zap },
  { id: 'running', label: 'Laufen', icon: Footprints },
  { id: 'climbing', label: 'Klettern', icon: Mountain },
  { id: 'cardio', label: 'Physiologie', icon: Heart },
  { id: 'efficiency', label: 'Effizienz', icon: Activity },
  { id: 'nutrition', label: 'Ernährung', icon: Flame }
];

const CATEGORY_LABEL_MAP: Record<Exclude<MetricCategory, 'all'>, string> = {
  training_load: 'Belastung & Form',
  power: 'Watt & Leistung',
  running: 'Laufen & Trail',
  climbing: 'Klettern & Pässe',
  cardio: 'Puls & Physiologie',
  efficiency: 'Effizienz & Verteilung',
  nutrition: 'Energie & Ernährung'
};

const CALCULATOR_ITEMS: {
  id: CalculatorType;
  title: string;
  subtitle: string;
  metricIds: string[];
  paperIds: string[];
}[] = [
  {
    id: 'vam',
    title: 'VAM-Kletterrechner',
    subtitle: 'Vertikale Steigrate (m/h)',
    metricIds: ['vam'],
    paperIds: ['martin_1998']
  },
  {
    id: 'tss',
    title: 'TSS & Belastung',
    subtitle: 'Training Stress aus NP & FTP',
    metricIds: ['tss', 'ftp'],
    paperIds: ['coggan_allen_2010', 'foster_1998']
  },
  {
    id: 'if_vi',
    title: 'IF & Pacing (VI)',
    subtitle: 'Intensität & Gleichmäßigkeit',
    metricIds: ['if', 'vi', 'np'],
    paperIds: ['coggan_allen_2010']
  },
  {
    id: 'climb_score',
    title: 'Bergwertungs-Score',
    subtitle: 'Anstiegskategorie HC bis Kat 4',
    metricIds: ['climb_category', 'gradient'],
    paperIds: ['martin_1998']
  },
  {
    id: 'running_gap',
    title: 'Lauf-GAP & rTSS',
    subtitle: 'Steigungskorrektur nach Minetti',
    metricIds: ['gap', 'rtss'],
    paperIds: ['minetti_2002', 'coggan_allen_2010']
  }
];

interface SportMetricsGlossaryModalProps {
  onClose: () => void;
  initialMetricId?: string;
  initialTab?: 'glossary' | 'library' | 'calculator';
  initialPaperId?: string;
  isDark?: boolean;
}

export const SportMetricsGlossaryModal: React.FC<SportMetricsGlossaryModalProps> = ({
  onClose,
  initialMetricId,
  initialTab = 'glossary',
  initialPaperId
}) => {
  const resolvedInitialMetric = useMemo(() => {
    const alias = resolveMetricIdAlias(initialMetricId);
    if (alias && GLOSSARY_METRICS.some((m) => m.id === alias)) {
      return alias;
    }
    return GLOSSARY_METRICS[0].id;
  }, [initialMetricId]);

  const [activeTab, setActiveTab] = useState<'glossary' | 'library' | 'calculator'>(initialTab);
  const [mobileDetailOpen, setMobileDetailOpen] = useState<boolean>(Boolean(initialMetricId || initialPaperId));

  // Glossary state
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<MetricCategory>('all');
  const [selectedMetricId, setSelectedMetricId] = useState<string>(resolvedInitialMetric);

  // Library state
  const [paperSearchQuery, setPaperSearchQuery] = useState('');
  const [selectedPaperTopic, setSelectedPaperTopic] = useState<PaperTopic>('all');
  const [selectedPaperId, setSelectedPaperId] = useState<string>(
    initialPaperId && getPaperById(initialPaperId) ? initialPaperId : SCIENTIFIC_PAPERS[0].id
  );
  const [copiedPaperId, setCopiedPaperId] = useState<string | null>(null);

  // Calculator state
  const [calcType, setCalcType] = useState<CalculatorType>('vam');
  const [calcEleGain, setCalcEleGain] = useState(650);
  const [calcTimeMin, setCalcTimeMin] = useState(38);
  const [calcDurationMin, setCalcDurationMin] = useState(120);
  const [calcNp, setCalcNp] = useState(230);
  const [calcFtp, setCalcFtp] = useState(260);
  const [calcAvgPower, setCalcAvgPower] = useState(210);
  const [calcRunPaceSecKm, setCalcRunPaceSecKm] = useState(315);
  const [calcRunGradePct, setCalcRunGradePct] = useState(6);
  const [calcRunCsSecKm, setCalcRunCsSecKm] = useState(270);
  const [calcRunDurationMin, setCalcRunDurationMin] = useState(60);
  const [calcClimbEle, setCalcClimbEle] = useState(900);
  const [calcClimbDist, setCalcClimbDist] = useState(12.5);

  useEffect(() => {
    if (initialMetricId) {
      const resolved = resolveMetricIdAlias(initialMetricId);
      if (resolved && GLOSSARY_METRICS.some((m) => m.id === resolved)) {
        setSelectedMetricId(resolved);
        setActiveTab('glossary');
        setMobileDetailOpen(true);
      }
    }
  }, [initialMetricId]);

  useEffect(() => {
    if (initialPaperId && getPaperById(initialPaperId)) {
      setSelectedPaperId(initialPaperId);
      setActiveTab('library');
      setMobileDetailOpen(true);
    }
  }, [initialPaperId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const filteredMetrics = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return GLOSSARY_METRICS.filter((metric) => {
      const matchesCategory = selectedCategory === 'all' || metric.category === selectedCategory;
      if (!matchesCategory) return false;
      if (!q) return true;
      return (
        metric.name.toLowerCase().includes(q) ||
        metric.shortName.toLowerCase().includes(q) ||
        metric.definition.toLowerCase().includes(q) ||
        metric.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [searchQuery, selectedCategory]);

  const activeMetric = useMemo(() => {
    return GLOSSARY_METRICS.find((m) => m.id === selectedMetricId) || GLOSSARY_METRICS[0];
  }, [selectedMetricId]);

  const activeMetricPapers = useMemo(() => {
    const fromIds = activeMetric.paperIds
      .map((id) => getPaperById(id))
      .filter((p): p is ScientificPaper => Boolean(p));
    if (fromIds.length > 0) return fromIds;
    return getPapersForMetric(activeMetric.id);
  }, [activeMetric]);

  const filteredPapers = useMemo(() => {
    const q = paperSearchQuery.toLowerCase().trim();
    return SCIENTIFIC_PAPERS.filter((paper) => {
      const matchesTopic = selectedPaperTopic === 'all' || paper.topic === selectedPaperTopic;
      if (!matchesTopic) return false;
      if (!q) return true;
      return (
        paper.title.toLowerCase().includes(q) ||
        paper.authors.toLowerCase().includes(q) ||
        paper.shortCitation.toLowerCase().includes(q) ||
        String(paper.year).includes(q) ||
        paper.methodName.toLowerCase().includes(q) ||
        paper.journal.toLowerCase().includes(q) ||
        paper.abstractDe.toLowerCase().includes(q) ||
        paper.keyFindings.some((f) => f.toLowerCase().includes(q)) ||
        paper.appUsage.some((u) => u.toLowerCase().includes(q))
      );
    });
  }, [paperSearchQuery, selectedPaperTopic]);

  const activePaper = useMemo(() => {
    return getPaperById(selectedPaperId) || SCIENTIFIC_PAPERS[0];
  }, [selectedPaperId]);

  const activePaperMetrics = useMemo(() => {
    return activePaper.relatedMetricIds
      .map((id) => GLOSSARY_METRICS.find((m) => m.id === id))
      .filter((m): m is GlossaryMetric => Boolean(m));
  }, [activePaper]);

  // Calculations
  const calculatedVam = useMemo(() => {
    if (calcTimeMin <= 0) return 0;
    return Math.round((calcEleGain / (calcTimeMin * 60)) * 3600);
  }, [calcEleGain, calcTimeMin]);

  const calculatedTss = useMemo(() => {
    if (calcFtp <= 0 || calcDurationMin <= 0) return 0;
    const ifVal = calcNp / calcFtp;
    const durationSec = calcDurationMin * 60;
    return Math.round(((durationSec * calcNp * ifVal) / (calcFtp * 3600)) * 100);
  }, [calcDurationMin, calcNp, calcFtp]);

  const calculatedIf = useMemo(() => {
    if (calcFtp <= 0) return 0;
    return Number((calcNp / calcFtp).toFixed(2));
  }, [calcNp, calcFtp]);

  const calculatedVi = useMemo(() => {
    if (calcAvgPower <= 0) return 0;
    return Number((calcNp / calcAvgPower).toFixed(2));
  }, [calcNp, calcAvgPower]);

  const calculatedClimbScore = useMemo(() => {
    if (calcClimbDist <= 0) return { score: 0, grade: 0, cat: 'Kategorie 4' };
    const grade = (calcClimbEle / (calcClimbDist * 1000)) * 100;
    const score = Math.round(calcClimbEle * (grade / 100) * Math.sqrt(calcClimbDist));
    let cat = 'Kategorie 4';
    if (score >= 200) cat = 'Hors Catégorie (HC)';
    else if (score >= 120) cat = 'Kategorie 1';
    else if (score >= 50) cat = 'Kategorie 2';
    else if (score >= 20) cat = 'Kategorie 3';
    return { score, grade: Number(grade.toFixed(1)), cat };
  }, [calcClimbEle, calcClimbDist]);

  const calculatedRunningGap = useMemo(() => {
    const factor = minettiGapFactor(calcRunGradePct);
    const actualSpeedMs = 1000 / Math.max(120, calcRunPaceSecKm);
    const gapSpeedMs = actualSpeedMs * factor;
    const gapPaceSecKm = 1000 / Math.max(0.5, gapSpeedMs);
    const csSpeedMs = 1000 / Math.max(120, calcRunCsSecKm);
    const ifVal = gapSpeedMs / csSpeedMs;
    const rTss = Math.round(((calcRunDurationMin * 60 * gapSpeedMs * ifVal) / (csSpeedMs * 3600)) * 100);
    return {
      factor: Number(factor.toFixed(2)),
      gapPaceFormatted: formatPaceSeconds(gapPaceSecKm),
      actualPaceFormatted: formatPaceSeconds(calcRunPaceSecKm),
      csPaceFormatted: formatPaceSeconds(calcRunCsSecKm),
      ifVal: Number(ifVal.toFixed(2)),
      rTss
    };
  }, [calcRunPaceSecKm, calcRunGradePct, calcRunCsSecKm, calcRunDurationMin]);

  const activeCalculatorMeta = useMemo(
    () => CALCULATOR_ITEMS.find((item) => item.id === calcType) || CALCULATOR_ITEMS[0],
    [calcType]
  );

  const openMetricInGlossary = (metricId: string) => {
    const resolved = resolveMetricIdAlias(metricId) ?? metricId;
    if (!GLOSSARY_METRICS.some((m) => m.id === resolved)) return;
    triggerHaptic('light');
    setSelectedCategory('all');
    setSearchQuery('');
    setSelectedMetricId(resolved);
    setActiveTab('glossary');
    setMobileDetailOpen(true);
  };

  const openPaperInLibrary = (paperId: string) => {
    if (!getPaperById(paperId)) return;
    triggerHaptic('light');
    setSelectedPaperTopic('all');
    setPaperSearchQuery('');
    setSelectedPaperId(paperId);
    setActiveTab('library');
    setMobileDetailOpen(true);
  };

  const openCalculator = (calculatorId: CalculatorType) => {
    triggerHaptic('light');
    setCalcType(calculatorId);
    setActiveTab('calculator');
    setMobileDetailOpen(true);
  };

  const handleCopyCitation = (paper: ScientificPaper) => {
    const doiSuffix = paper.links.doiUrl ? ` ${paper.links.doiUrl}` : '';
    const citationText = `${paper.authors} (${paper.year}). ${paper.title}. ${paper.journal}.${doiSuffix}`;
    navigator.clipboard?.writeText(citationText).catch(() => {});
    setCopiedPaperId(paper.id);
    triggerHaptic('light');
    window.setTimeout(() => {
      setCopiedPaperId((prev) => (prev === paper.id ? null : prev));
    }, 1800);
  };

  const resetActiveCalculator = () => {
    triggerHaptic('light');
    if (calcType === 'vam') {
      setCalcEleGain(650);
      setCalcTimeMin(38);
    } else if (calcType === 'tss') {
      setCalcDurationMin(120);
      setCalcNp(230);
      setCalcFtp(260);
    } else if (calcType === 'if_vi') {
      setCalcNp(230);
      setCalcFtp(260);
      setCalcAvgPower(210);
    } else if (calcType === 'climb_score') {
      setCalcClimbEle(900);
      setCalcClimbDist(12.5);
    } else if (calcType === 'running_gap') {
      setCalcRunPaceSecKm(315);
      setCalcRunGradePct(6);
      setCalcRunCsSecKm(270);
      setCalcRunDurationMin(60);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/60 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Sport-Metriken & Wissenschaftliche Bibliothek"
    >
      <div
        className="w-full max-w-6xl h-[92vh] sm:h-[88vh] flex flex-col overflow-hidden rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl text-slate-900 dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Unified Adaptive Header */}
        <header className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200/80 dark:border-indigo-500/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
              <BookOpen className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-semibold tracking-tight text-slate-900 dark:text-white truncate">
                Sport-Metriken &amp; Wissenschaft
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {GLOSSARY_METRICS.length} Metriken · {SCIENTIFIC_PAPERS.length} Primärstudien · 5 Praxisrechner
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 ml-auto">
            <nav
              aria-label="Glossar-Bereiche"
              className="flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800"
            >
              <button
                type="button"
                onClick={() => {
                  setActiveTab('glossary');
                  triggerHaptic('light');
                }}
                className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'glossary'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5 shrink-0" />
                <span>Glossar</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('library');
                  triggerHaptic('light');
                }}
                className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'library'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Library className="w-3.5 h-3.5 shrink-0" />
                <span>Bibliothek</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('calculator');
                  triggerHaptic('light');
                }}
                className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === 'calculator'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Calculator className="w-3.5 h-3.5 shrink-0" />
                <span>Rechner</span>
              </button>
            </nav>

            <button
              type="button"
              onClick={onClose}
              aria-label="Glossar schließen"
              className="w-10 h-10 min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* TAB 1: GLOSSAR */}
        {activeTab === 'glossary' && (
          <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
            {/* Left Navigation Rail */}
            <aside
              className={`${
                mobileDetailOpen ? 'hidden md:flex' : 'flex'
              } w-full md:w-80 lg:w-88 shrink-0 flex-col min-h-0 bg-slate-50/70 dark:bg-slate-950/50 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800`}
            >
              <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-3 shrink-0">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Metrik suchen (z.B. ACWR, GAP, TSS)…"
                    className="w-full pl-9 pr-8 py-2 text-sm rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Suche leeren"
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {METRIC_CATEGORIES.map((cat) => {
                    const Icon = cat.icon;
                    const isSelected = selectedCategory === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => {
                          setSelectedCategory(cat.id);
                          triggerHaptic('light');
                        }}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                          isSelected
                            ? 'bg-indigo-600 text-white'
                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        <Icon className="w-3 h-3 shrink-0" />
                        <span>{cat.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800/70">
                {filteredMetrics.length === 0 ? (
                  <div className="p-6 text-center space-y-2.5">
                    <p className="text-sm text-slate-600 dark:text-slate-400">
                      Keine Metrik für „{searchQuery}“ gefunden.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSelectedCategory('all');
                      }}
                      className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      Filter zurücksetzen
                    </button>
                  </div>
                ) : (
                  filteredMetrics.map((metric) => {
                    const isSelected = activeMetric.id === metric.id;
                    return (
                      <button
                        key={metric.id}
                        type="button"
                        onClick={() => {
                          setSelectedMetricId(metric.id);
                          setMobileDetailOpen(true);
                          triggerHaptic('light');
                        }}
                        className={`w-full text-left px-4 py-3 transition-colors flex items-center justify-between gap-3 cursor-pointer ${
                          isSelected
                            ? 'bg-indigo-50/80 dark:bg-indigo-500/10'
                            : 'hover:bg-slate-100/80 dark:hover:bg-slate-900/70'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-baseline gap-2">
                            <span
                              className={`text-sm font-semibold truncate ${
                                isSelected
                                  ? 'text-indigo-700 dark:text-indigo-300'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {metric.shortName}
                            </span>
                            <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
                              {metric.paperIds.length} {metric.paperIds.length === 1 ? 'Studie' : 'Studien'}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            {metric.name}
                          </p>
                        </div>
                        <ChevronRight
                          className={`w-4 h-4 shrink-0 ${
                            isSelected ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-300 dark:text-slate-700'
                          }`}
                        />
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Right Reading Pane */}
            <main
              className={`${
                mobileDetailOpen ? 'flex' : 'hidden md:flex'
              } flex-1 flex-col min-h-0 overflow-y-auto bg-white dark:bg-slate-900`}
            >
              <div className="md:hidden px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 shrink-0">
                <button
                  type="button"
                  onClick={() => setMobileDetailOpen(false)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>Zur Metrik-Übersicht</span>
                </button>
              </div>

              <div className="w-full max-w-3xl mx-auto px-5 sm:px-8 py-6 sm:py-7 space-y-6">
                {/* Metric Heading */}
                <div className="border-b border-slate-200 dark:border-slate-800 pb-5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      <span className="text-indigo-600 dark:text-indigo-400 font-semibold">
                        {CATEGORY_LABEL_MAP[activeMetric.category]}
                      </span>
                      <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                      <span>Einheit: {activeMetric.unit}</span>
                      {activeMetric.origin && (
                        <>
                          <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                          <span>{activeMetric.origin}</span>
                        </>
                      )}
                    </p>
                    {activeMetric.calculatorId && (
                      <button
                        type="button"
                        onClick={() => openCalculator(activeMetric.calculatorId!)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/10 hover:bg-indigo-100 dark:hover:bg-indigo-500/20 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Calculator className="w-3.5 h-3.5" />
                        <span>Im Rechner öffnen</span>
                      </button>
                    )}
                  </div>

                  <h3 className="text-xl sm:text-2xl font-semibold tracking-tight text-slate-900 dark:text-white [text-wrap:balance]">
                    {activeMetric.name}
                    <span className="ml-2 text-base font-mono font-medium text-slate-400 dark:text-slate-500">
                      ({activeMetric.shortName})
                    </span>
                  </h3>
                </div>

                {/* Definition */}
                <section className="space-y-2">
                  <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Definition
                  </h4>
                  <p className="text-sm sm:text-[15px] leading-relaxed text-slate-700 dark:text-slate-300">
                    {activeMetric.definition}
                  </p>
                </section>

                {/* Formula */}
                {activeMetric.formula && (
                  <section className="space-y-2">
                    <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      Berechnungsformel
                    </h4>
                    <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 px-4 py-3.5 overflow-x-auto">
                      <code className="font-mono text-xs sm:text-sm text-slate-800 dark:text-indigo-300 tabular-nums whitespace-pre-wrap">
                        {activeMetric.formula}
                      </code>
                    </div>
                  </section>
                )}

                {/* Benchmarks */}
                <section className="space-y-2.5">
                  <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Referenzwerte &amp; Einordnung
                  </h4>
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden">
                    {activeMetric.benchmarks.map((bm) => (
                      <div
                        key={bm.label}
                        className="px-4 py-3 bg-white dark:bg-slate-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-4"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                            {bm.label}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400">
                            {bm.desc}
                          </div>
                        </div>
                        <div className="font-mono text-xs sm:text-sm font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums shrink-0">
                          {bm.value}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                {/* Interpretation */}
                <section className="space-y-2.5">
                  <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Praxis-Bewertung
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Zielbereich</span>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                        {activeMetric.interpretation.good}
                      </p>
                    </div>

                    {activeMetric.interpretation.warning && (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 space-y-1.5">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>Hinweis</span>
                        </div>
                        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                          {activeMetric.interpretation.warning}
                        </p>
                      </div>
                    )}

                    {activeMetric.interpretation.pro && (
                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 space-y-1.5">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-400">
                          <Award className="w-3.5 h-3.5 shrink-0" />
                          <span>Leistungsreferenz</span>
                        </div>
                        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                          {activeMetric.interpretation.pro}
                        </p>
                      </div>
                    )}
                  </div>
                </section>

                {/* Practical Tips */}
                <section className="space-y-2.5">
                  <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Anwendung im Training
                  </h4>
                  <ul className="space-y-2">
                    {activeMetric.practicalTips.map((tip, idx) => (
                      <li
                        key={idx}
                        className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-300 leading-relaxed"
                      >
                        <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0" />
                        <span>{tip}</span>
                      </li>
                    ))}
                  </ul>
                </section>

                {/* Scientific Foundations Cross-Links */}
                <section className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <Library className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      <span>Wissenschaftliche Grundlagen ({activeMetricPapers.length})</span>
                    </h4>
                  </div>

                  <div className="space-y-2.5">
                    {activeMetricPapers.map((paper) => (
                      <div
                        key={paper.id}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                            {paper.shortCitation} · {paper.methodName}
                          </p>
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100 leading-snug">
                            {paper.title}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            {paper.journal}
                          </p>
                        </div>

                        <div className="flex items-center flex-wrap gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => openPaperInLibrary(paper.id)}
                            className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:border-indigo-400 dark:hover:border-indigo-500 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            Abstract lesen
                          </button>

                          {paper.links.doiUrl ? (
                            <a
                              href={paper.links.doiUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 transition-colors whitespace-nowrap"
                            >
                              <span>DOI</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ) : paper.links.pubmedUrl ? (
                            <a
                              href={paper.links.pubmedUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 transition-colors whitespace-nowrap"
                            >
                              <span>PubMed</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ) : (
                            <a
                              href={paper.links.scholarUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 transition-colors whitespace-nowrap"
                            >
                              <span>Scholar</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </main>
          </div>
        )}

        {/* TAB 2: WISSENSCHAFTLICHE BIBLIOTHEK */}
        {activeTab === 'library' && (
          <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
            {/* Left Library Rail */}
            <aside
              className={`${
                mobileDetailOpen ? 'hidden md:flex' : 'flex'
              } w-full md:w-80 lg:w-88 shrink-0 flex-col min-h-0 bg-slate-50/70 dark:bg-slate-950/50 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800`}
            >
              <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-3 shrink-0">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={paperSearchQuery}
                    onChange={(e) => setPaperSearchQuery(e.target.value)}
                    placeholder="Autor, Methode, Jahr oder Stichwort…"
                    className="w-full pl-9 pr-8 py-2 text-sm rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                  />
                  {paperSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setPaperSearchQuery('')}
                      aria-label="Literatursuche leeren"
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {PAPER_TOPICS.map((topic) => {
                    const isSelected = selectedPaperTopic === topic.id;
                    return (
                      <button
                        key={topic.id}
                        type="button"
                        onClick={() => {
                          setSelectedPaperTopic(topic.id);
                          triggerHaptic('light');
                        }}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                          isSelected
                            ? 'bg-indigo-600 text-white'
                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        {topic.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800/70">
                {filteredPapers.length === 0 ? (
                  <div className="p-6 text-center space-y-2.5">
                    <p className="text-sm text-slate-600 dark:text-slate-400">
                      Keine Studie für „{paperSearchQuery}“ gefunden.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setPaperSearchQuery('');
                        setSelectedPaperTopic('all');
                      }}
                      className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      Filter zurücksetzen
                    </button>
                  </div>
                ) : (
                  filteredPapers.map((paper) => {
                    const isSelected = activePaper.id === paper.id;
                    return (
                      <button
                        key={paper.id}
                        type="button"
                        onClick={() => {
                          setSelectedPaperId(paper.id);
                          setMobileDetailOpen(true);
                          triggerHaptic('light');
                        }}
                        className={`w-full text-left px-4 py-3 transition-colors flex items-center justify-between gap-3 cursor-pointer ${
                          isSelected
                            ? 'bg-indigo-50/80 dark:bg-indigo-500/10'
                            : 'hover:bg-slate-100/80 dark:hover:bg-slate-900/70'
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`text-sm font-semibold truncate ${
                                isSelected
                                  ? 'text-indigo-700 dark:text-indigo-300'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {paper.shortCitation}
                            </span>
                            <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                              {paper.year}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-400 truncate">
                            {paper.methodName}
                          </p>
                        </div>
                        <ChevronRight
                          className={`w-4 h-4 shrink-0 ${
                            isSelected ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-300 dark:text-slate-700'
                          }`}
                        />
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Right Paper Detail Reading Pane */}
            <main
              className={`${
                mobileDetailOpen ? 'flex' : 'hidden md:flex'
              } flex-1 flex-col min-h-0 overflow-y-auto bg-white dark:bg-slate-900`}
            >
              <div className="md:hidden px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 shrink-0">
                <button
                  type="button"
                  onClick={() => setMobileDetailOpen(false)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>Zur Studien-Übersicht</span>
                </button>
              </div>

              <div className="w-full max-w-3xl mx-auto px-5 sm:px-8 py-6 sm:py-7 space-y-6">
                {/* Bibliographic Header */}
                <div className="border-b border-slate-200 dark:border-slate-800 pb-5 space-y-2.5">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    <span className="text-indigo-600 dark:text-indigo-400 font-semibold">
                      {activePaper.methodName}
                    </span>
                    <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                    <span>{activePaper.publicationType}</span>
                    <span className="mx-1.5 text-slate-300 dark:text-slate-700">·</span>
                    <span className="font-mono tabular-nums">{activePaper.year}</span>
                  </p>

                  <h3 className="text-xl sm:text-2xl font-semibold tracking-tight text-slate-900 dark:text-white leading-snug [text-wrap:balance]">
                    {activePaper.title}
                  </h3>

                  <div className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 space-y-0.5">
                    <p>{activePaper.authors}</p>
                    <p className="italic text-slate-500 dark:text-slate-400">{activePaper.journal}</p>
                  </div>

                  {/* Direct Source Links */}
                  <div className="pt-2 flex flex-wrap items-center gap-2">
                    {activePaper.links.doiUrl && (
                      <a
                        href={activePaper.links.doiUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white transition-colors"
                      >
                        <span>DOI öffnen</span>
                        {activePaper.links.doiLabel && (
                          <span className="font-mono text-[11px] opacity-85 hidden sm:inline">
                            ({activePaper.links.doiLabel})
                          </span>
                        )}
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      </a>
                    )}

                    {activePaper.links.pubmedUrl && (
                      <a
                        href={activePaper.links.pubmedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 transition-colors"
                      >
                        <span>PubMed</span>
                        {activePaper.links.pmid && (
                          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            PMID {activePaper.links.pmid}
                          </span>
                        )}
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      </a>
                    )}

                    <a
                      href={activePaper.links.scholarUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 text-slate-700 dark:text-slate-300 transition-colors"
                    >
                      <span>Google Scholar</span>
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    </a>

                    <button
                      type="button"
                      onClick={() => handleCopyCitation(activePaper)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
                    >
                      {copiedPaperId === activePaper.id ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          <span>Zitat kopiert</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Zitat kopieren</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* German Abstract */}
                <section className="space-y-2">
                  <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Abstract (Deutsch)</span>
                  </h4>
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-4 sm:p-5">
                    <p className="text-sm sm:text-[15px] leading-relaxed text-slate-700 dark:text-slate-300">
                      {activePaper.abstractDe}
                    </p>
                  </div>
                </section>

                {/* Key Findings */}
                <section className="space-y-2.5">
                  <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Zentrale Erkenntnisse
                  </h4>
                  <ul className="space-y-2.5">
                    {activePaper.keyFindings.map((finding, idx) => (
                      <li
                        key={idx}
                        className="flex items-start gap-2.5 text-sm leading-relaxed text-slate-700 dark:text-slate-300"
                      >
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                        <span>{finding}</span>
                      </li>
                    ))}
                  </ul>
                </section>

                {/* Concrete App Usage */}
                <section className="space-y-2.5">
                  <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Einsatz in dieser Anwendung</span>
                  </h4>
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden">
                    {activePaper.appUsage.map((usage, idx) => (
                      <div
                        key={idx}
                        className="px-4 py-3 text-sm text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900"
                      >
                        {usage}
                      </div>
                    ))}
                  </div>
                </section>

                {/* Linked Glossary Metrics */}
                <section className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-3">
                  <h4 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Verknüpfte Metriken im Glossar ({activePaperMetrics.length})
                  </h4>
                  <div className="flex flex-wrap gap-2">
                    {activePaperMetrics.map((metric) => (
                      <button
                        key={metric.id}
                        type="button"
                        onClick={() => openMetricInGlossary(metric.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 hover:border-indigo-400 dark:hover:border-indigo-500 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer"
                      >
                        <span className="font-semibold">{metric.shortName}</span>
                        <span className="text-slate-400 dark:text-slate-500 hidden sm:inline">
                          · {metric.name}
                        </span>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            </main>
          </div>
        )}

        {/* TAB 3: HARMONISIERTER RECHNER */}
        {activeTab === 'calculator' && (
          <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
            {/* Left Calculator Rail */}
            <aside className="w-full md:w-80 lg:w-88 shrink-0 flex flex-col bg-slate-50/70 dark:bg-slate-950/50 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 overflow-x-auto md:overflow-y-auto">
              <div className="flex md:flex-col divide-x md:divide-x-0 md:divide-y divide-slate-200/70 dark:divide-slate-800/70">
                {CALCULATOR_ITEMS.map((item) => {
                  const isSelected = calcType === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setCalcType(item.id);
                        triggerHaptic('light');
                      }}
                      className={`text-left px-4 py-3 transition-colors flex items-center justify-between gap-3 shrink-0 md:shrink cursor-pointer ${
                        isSelected
                          ? 'bg-indigo-50/80 dark:bg-indigo-500/10'
                          : 'hover:bg-slate-100/80 dark:hover:bg-slate-900/70'
                      }`}
                    >
                      <div className="min-w-0">
                        <div
                          className={`text-sm font-semibold whitespace-nowrap md:whitespace-normal ${
                            isSelected
                              ? 'text-indigo-700 dark:text-indigo-300'
                              : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {item.title}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 hidden md:block mt-0.5">
                          {item.subtitle}
                        </p>
                      </div>
                      <ChevronRight
                        className={`w-4 h-4 shrink-0 hidden md:block ${
                          isSelected ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-300 dark:text-slate-700'
                        }`}
                      />
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Calculator Workspace */}
            <main className="flex-1 overflow-y-auto bg-white dark:bg-slate-900">
              <div className="w-full max-w-3xl mx-auto px-5 sm:px-8 py-6 sm:py-7 space-y-6">
                <div className="border-b border-slate-200 dark:border-slate-800 pb-4 flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
                      {activeCalculatorMeta.title}
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                      {activeCalculatorMeta.subtitle}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={resetActiveCalculator}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Zurücksetzen</span>
                  </button>
                </div>

                {/* VAM Calculator */}
                {calcType === 'vam' && (
                  <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
                    <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-5 space-y-5">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-vam-ele" className="font-medium text-slate-700 dark:text-slate-300">
                            Höhengewinn (Hm)
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcEleGain} m
                          </span>
                        </div>
                        <input
                          id="calc-vam-ele"
                          type="range"
                          min={100}
                          max={2500}
                          step={50}
                          value={calcEleGain}
                          onChange={(e) => setCalcEleGain(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-vam-time" className="font-medium text-slate-700 dark:text-slate-300">
                            Kletterzeit (Minuten)
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcTimeMin} min
                          </span>
                        </div>
                        <input
                          id="calc-vam-time"
                          type="range"
                          min={5}
                          max={180}
                          step={1}
                          value={calcTimeMin}
                          onChange={(e) => setCalcTimeMin(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>
                    </div>

                    <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/70 p-5 flex flex-col justify-between gap-4">
                      <div>
                        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                          Berechnete Steigrate
                        </p>
                        <div className="mt-2 flex items-baseline gap-1.5">
                          <span className="text-4xl font-mono font-bold tracking-tight text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calculatedVam}
                          </span>
                          <span className="text-sm font-medium text-slate-500 dark:text-slate-400">m/h</span>
                        </div>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 pt-3 border-t border-slate-200 dark:border-slate-800">
                        {calculatedVam >= 1500
                          ? 'WorldTour-Profiniveau an steilen Alpenpässen.'
                          : calculatedVam >= 1000
                            ? 'Sehr starkes Amateurniveau (Gran-Fondo-Spitzengruppe).'
                            : calculatedVam >= 700
                              ? 'Solide sportliche Kletterleistung.'
                              : 'Gemütliche oder technisch anspruchsvolle Kletterfahrt.'}
                      </p>
                    </div>
                  </div>
                )}

                {/* TSS Calculator */}
                {calcType === 'tss' && (
                  <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
                    <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-5 space-y-4">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-tss-dur" className="font-medium text-slate-700 dark:text-slate-300">
                            Fahrtdauer
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcDurationMin} min ({(calcDurationMin / 60).toFixed(1)} h)
                          </span>
                        </div>
                        <input
                          id="calc-tss-dur"
                          type="range"
                          min={20}
                          max={480}
                          step={5}
                          value={calcDurationMin}
                          onChange={(e) => setCalcDurationMin(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-tss-np" className="font-medium text-slate-700 dark:text-slate-300">
                            Normalized Power (NP)
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcNp} W
                          </span>
                        </div>
                        <input
                          id="calc-tss-np"
                          type="range"
                          min={100}
                          max={450}
                          step={5}
                          value={calcNp}
                          onChange={(e) => setCalcNp(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-tss-ftp" className="font-medium text-slate-700 dark:text-slate-300">
                            Deine FTP
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcFtp} W
                          </span>
                        </div>
                        <input
                          id="calc-tss-ftp"
                          type="range"
                          min={120}
                          max={450}
                          step={5}
                          value={calcFtp}
                          onChange={(e) => setCalcFtp(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>
                    </div>

                    <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/70 p-5 flex flex-col justify-between gap-4">
                      <div>
                        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                          Training Stress Score
                        </p>
                        <div className="mt-2 flex items-baseline gap-1.5">
                          <span className="text-4xl font-mono font-bold tracking-tight text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calculatedTss}
                          </span>
                          <span className="text-sm font-medium text-slate-500 dark:text-slate-400">TSS</span>
                        </div>
                        <p className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                          IF = {calculatedIf.toFixed(2)}
                        </p>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 pt-3 border-t border-slate-200 dark:border-slate-800">
                        {calculatedTss < 150
                          ? 'Leichte Einheit – meist am Folgetag vollständig erholt.'
                          : calculatedTss < 300
                            ? 'Mittlere bis hohe Belastung – 1–2 Tage Erholung einplanen.'
                            : 'Sehr hohe Belastung – 2–3 Tage aktive Regeneration empfohlen.'}
                      </p>
                    </div>
                  </div>
                )}

                {/* IF & VI Calculator */}
                {calcType === 'if_vi' && (
                  <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
                    <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-5 space-y-4">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-vi-np" className="font-medium text-slate-700 dark:text-slate-300">
                            Normalized Power (NP)
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcNp} W
                          </span>
                        </div>
                        <input
                          id="calc-vi-np"
                          type="range"
                          min={100}
                          max={420}
                          step={5}
                          value={calcNp}
                          onChange={(e) => setCalcNp(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-vi-avg" className="font-medium text-slate-700 dark:text-slate-300">
                            Durchschnittsleistung (Avg Power)
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcAvgPower} W
                          </span>
                        </div>
                        <input
                          id="calc-vi-avg"
                          type="range"
                          min={80}
                          max={400}
                          step={5}
                          value={calcAvgPower}
                          onChange={(e) => setCalcAvgPower(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-vi-ftp" className="font-medium text-slate-700 dark:text-slate-300">
                            Deine FTP
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcFtp} W
                          </span>
                        </div>
                        <input
                          id="calc-vi-ftp"
                          type="range"
                          min={120}
                          max={450}
                          step={5}
                          value={calcFtp}
                          onChange={(e) => setCalcFtp(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>
                    </div>

                    <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/70 p-5 flex flex-col justify-between gap-4">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">IF</p>
                          <p className="mt-1 text-3xl font-mono font-bold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calculatedIf.toFixed(2)}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">VI</p>
                          <p className="mt-1 text-3xl font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                            {calculatedVi.toFixed(2)}
                          </p>
                        </div>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 pt-3 border-t border-slate-200 dark:border-slate-800">
                        {calculatedVi <= 1.05
                          ? 'Sehr gleichmäßiges Pacing (ideal für Zeitfahren & Langdistanz).'
                          : calculatedVi <= 1.12
                            ? 'Typische Schwankung für hügelige Ausfahrten.'
                            : 'Unruhiges Pacing mit vielen Lastspitzen (Kriterium oder steile Wellen).'}
                      </p>
                    </div>
                  </div>
                )}

                {/* Climb Score Calculator */}
                {calcType === 'climb_score' && (
                  <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
                    <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-5 space-y-5">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-climb-ele" className="font-medium text-slate-700 dark:text-slate-300">
                            Höhenmeter des Anstiegs
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcClimbEle} m
                          </span>
                        </div>
                        <input
                          id="calc-climb-ele"
                          type="range"
                          min={50}
                          max={2200}
                          step={25}
                          value={calcClimbEle}
                          onChange={(e) => setCalcClimbEle(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-climb-dist" className="font-medium text-slate-700 dark:text-slate-300">
                            Länge des Anstiegs
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcClimbDist.toFixed(1)} km
                          </span>
                        </div>
                        <input
                          id="calc-climb-dist"
                          type="range"
                          min={0.8}
                          max={35}
                          step={0.1}
                          value={calcClimbDist}
                          onChange={(e) => setCalcClimbDist(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>
                    </div>

                    <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/70 p-5 flex flex-col justify-between gap-4">
                      <div>
                        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                          Bergwertung
                        </p>
                        <p className="mt-1.5 text-xl font-semibold text-indigo-600 dark:text-indigo-400">
                          {calculatedClimbScore.cat}
                        </p>
                        <p className="mt-2 text-xs font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                          Score: {calculatedClimbScore.score} · Ø Steigung: {calculatedClimbScore.grade} %
                        </p>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400 pt-3 border-t border-slate-200 dark:border-slate-800">
                        Klassifikation nach Höhengewinn, mittlerer Steigung und Distanzwurzel.
                      </p>
                    </div>
                  </div>
                )}

                {/* Running GAP & rTSS Calculator */}
                {calcType === 'running_gap' && (
                  <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
                    <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-5 space-y-4">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-run-pace" className="font-medium text-slate-700 dark:text-slate-300">
                            Aktuelle Lauf-Pace
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calculatedRunningGap.actualPaceFormatted} min/km
                          </span>
                        </div>
                        <input
                          id="calc-run-pace"
                          type="range"
                          min={180}
                          max={540}
                          step={5}
                          value={calcRunPaceSecKm}
                          onChange={(e) => setCalcRunPaceSecKm(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-run-grade" className="font-medium text-slate-700 dark:text-slate-300">
                            Steigung / Gefälle
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcRunGradePct > 0 ? `+${calcRunGradePct}` : calcRunGradePct} %
                          </span>
                        </div>
                        <input
                          id="calc-run-grade"
                          type="range"
                          min={-20}
                          max={25}
                          step={1}
                          value={calcRunGradePct}
                          onChange={(e) => setCalcRunGradePct(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-run-cs" className="font-medium text-slate-700 dark:text-slate-300">
                            Critical Speed (Schwellen-Pace)
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calculatedRunningGap.csPaceFormatted} min/km
                          </span>
                        </div>
                        <input
                          id="calc-run-cs"
                          type="range"
                          min={180}
                          max={420}
                          step={5}
                          value={calcRunCsSecKm}
                          onChange={(e) => setCalcRunCsSecKm(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label htmlFor="calc-run-dur" className="font-medium text-slate-700 dark:text-slate-300">
                            Bewegungsdauer
                          </label>
                          <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {calcRunDurationMin} min
                          </span>
                        </div>
                        <input
                          id="calc-run-dur"
                          type="range"
                          min={15}
                          max={240}
                          step={5}
                          value={calcRunDurationMin}
                          onChange={(e) => setCalcRunDurationMin(Number(e.target.value))}
                          className="w-full accent-indigo-600 dark:accent-indigo-400 cursor-pointer"
                        />
                      </div>
                    </div>

                    <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/70 p-5 flex flex-col justify-between gap-4">
                      <div className="space-y-3">
                        <div>
                          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            Grade Adjusted Pace (GAP)
                          </p>
                          <div className="mt-1 flex items-baseline gap-1.5">
                            <span className="text-3xl font-mono font-bold text-indigo-600 dark:text-indigo-400 tabular-nums">
                              {calculatedRunningGap.gapPaceFormatted}
                            </span>
                            <span className="text-xs text-slate-500 dark:text-slate-400">min/km</span>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                          <div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">rTSS</p>
                            <p className="font-mono text-lg font-semibold text-slate-900 dark:text-white tabular-nums">
                              {calculatedRunningGap.rTss}
                            </p>
                          </div>
                          <div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">Minetti-Faktor</p>
                            <p className="font-mono text-lg font-semibold text-slate-900 dark:text-white tabular-nums">
                              {calculatedRunningGap.factor.toFixed(2)}×
                            </p>
                          </div>
                        </div>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400 pt-3 border-t border-slate-200 dark:border-slate-800">
                        Intensitätsfaktor (IF) ={' '}
                        <span className="font-mono tabular-nums font-medium text-slate-700 dark:text-slate-200">
                          {calculatedRunningGap.ifVal.toFixed(2)}
                        </span>
                      </p>
                    </div>
                  </div>
                )}

                {/* Related Glossary & Paper Reference Strip */}
                <section className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-slate-500 dark:text-slate-400">Glossar:</span>
                    {activeCalculatorMeta.metricIds.map((mId) => {
                      const m = GLOSSARY_METRICS.find((item) => item.id === mId);
                      if (!m) return null;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => openMetricInGlossary(m.id)}
                          className="px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer"
                        >
                          {m.shortName}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-slate-500 dark:text-slate-400">Literatur:</span>
                    {activeCalculatorMeta.paperIds.map((pId) => {
                      const p = getPaperById(pId);
                      if (!p) return null;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => openPaperInLibrary(p.id)}
                          className="px-2.5 py-1 rounded-lg text-xs font-medium text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/10 hover:bg-indigo-100 dark:hover:bg-indigo-500/20 transition-colors cursor-pointer"
                        >
                          {p.shortCitation}
                        </button>
                      );
                    })}
                  </div>
                </section>
              </div>
            </main>
          </div>
        )}
      </div>
    </div>
  );
};
