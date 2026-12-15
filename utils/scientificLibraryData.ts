export type PaperTopic =
    | 'all'
    | 'training_load'
    | 'cycling_physics'
    | 'running_gap'
    | 'polarization_intervals'
    | 'physiology_recovery'
    | 'nutrition';

export interface PaperTopicMeta {
    id: PaperTopic;
    label: string;
}

export const PAPER_TOPICS: PaperTopicMeta[] = [
    { id: 'all', label: 'Alle Themen' },
    { id: 'training_load', label: 'Last & Verletzungsprävention' },
    { id: 'cycling_physics', label: 'Rad-Physik & Watt' },
    { id: 'running_gap', label: 'Laufen & GAP' },
    { id: 'polarization_intervals', label: 'Polarisierung & Intervalle' },
    { id: 'physiology_recovery', label: 'Physiologie & Erholung' },
    { id: 'nutrition', label: 'Ernährung & Stoffwechsel' }
];

export interface ScientificPaperLinks {
    doiUrl?: string;
    doiLabel?: string;
    pubmedUrl?: string;
    pmid?: string;
    scholarUrl: string;
}

export interface ScientificPaper {
    id: string;
    shortCitation: string;
    authors: string;
    year: number;
    title: string;
    journal: string;
    topic: Exclude<PaperTopic, 'all'>;
    methodName: string;
    publicationType: 'Originalstudie' | 'Übersichtsarbeit' | 'Fachbuch / Standardwerk';
    abstractDe: string;
    keyFindings: string[];
    appUsage: string[];
    relatedMetricIds: string[];
    links: ScientificPaperLinks;
}

export const SCIENTIFIC_PAPERS: ScientificPaper[] = [
    {
        id: 'banister_1975',
        shortCitation: 'Banister et al. (1975)',
        authors: 'Banister, E. W., Calvert, T. W., Savage, M. V., & Bach, T.',
        year: 1975,
        title: 'A systems model of training for athletic performance',
        journal: 'Australian Journal of Sports Medicine, 7(3), 57–61',
        topic: 'training_load',
        methodName: 'Fitness-Fatigue-Impuls-Antwort-Modell',
        publicationType: 'Originalstudie',
        abstractDe:
            'Grundlegende Arbeit der Trainingswissenschaft, die sportliche Leistungsfähigkeit als Differenz zweier gegensätzlicher physiologischer Anpassungsprozesse beschreibt: einer langfristig wirkenden positiven Komponente (Fitness) und einer kurzfristig stärkeren negativen Komponente (Ermüdung). Beide reagieren zeitlich verzögert und exponentiell abklingend auf jeden Trainingsreiz.',
        keyFindings: [
            'Jede Trainingseinheit erzeugt gleichzeitig Fitnessaufbau (langsame Zeitkonstante, ca. 42 Tage) und akute Ermüdung (schnelle Zeitkonstante, ca. 7 Tage).',
            'Die unmittelbare Leistungsbereitschaft (Form) entsteht erst, wenn die akute Ermüdung schneller abklingt als die aufgebaute Fitness (Tapering-Effekt).',
            'Legt die mathematische Basis für das moderne Performance Management Chart (CTL, ATL, TSB).'
        ],
        appUsage: [
            'Performance Management Chart (CTL, ATL, TSB) im Fitness- & Analyse-Dashboard',
            'Tagesgenaue Berechnung der Ermüdungs- und Erholungskurve in der Trainingslast-Engine'
        ],
        relatedMetricIds: ['ctl', 'atl', 'tsb'],
        links: {
            scholarUrl: 'https://scholar.google.com/scholar?q=Banister+Calvert+Savage+Bach+1975+systems+model+of+training+for+athletic+performance'
        }
    },
    {
        id: 'morton_1990',
        shortCitation: 'Morton, Fitz-Clarke & Banister (1990)',
        authors: 'Morton, R. H., Fitz-Clarke, J. R., & Banister, E. W.',
        year: 1990,
        title: 'Modeling human performance in running',
        journal: 'Journal of Applied Physiology, 69(3), 1171–1177',
        topic: 'training_load',
        methodName: 'Mathematische Validierung des Impuls-Antwort-Modells & TRIMP',
        publicationType: 'Originalstudie',
        abstractDe:
            'Validiert und präzisiert das Banister-Systemmodell anhand realer Ausdauer- und Laufdaten. Die Autoren führen eine quantifizierbare Trainingsimpuls-Metrik (TRIMP) als Eingangsgröße ein und demonstrieren, wie exponentielle Filter die reale Leistungsentwicklung über Trainingszyklen und Tapering-Phasen vorhersagen können.',
        keyFindings: [
            'Quantifiziert Trainingsbelastung aus Dauer und nicht-linear gewichteter Intensität als Eingangsgröße für Fitness- und Ermüdungskurven.',
            'Bestätigt die typischen Abklingkonstanten (ca. 40–50 Tage für Fitness, ca. 5–15 Tage für Ermüdung) bei Ausdauerathleten.',
            'Zeigt, dass gezielte Lastreduktion vor Wettkämpfen die vorhergesagte und reale Leistung messbar steigert.'
        ],
        appUsage: [
            'Exponentiell gewichtete Zeitreihen für CTL (42 Tage) und ATL (7 Tage) über Rad- und Laufaktivitäten',
            'Herzfrequenz-basierte Belastungsschätzung (hrTSS/TRIMP) bei Einheiten ohne Powermeter'
        ],
        relatedMetricIds: ['ctl', 'atl', 'tsb', 'rtss'],
        links: {
            doiUrl: 'https://doi.org/10.1152/jappl.1990.69.3.1171',
            doiLabel: '10.1152/jappl.1990.69.3.1171',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/2246166/',
            pmid: '2246166',
            scholarUrl: 'https://scholar.google.com/scholar?q=Morton+Fitz-Clarke+Banister+1990+Modeling+human+performance+in+running'
        }
    },
    {
        id: 'coggan_allen_2010',
        shortCitation: 'Allen & Coggan (2010)',
        authors: 'Allen, H., & Coggan, A.',
        year: 2010,
        title: 'Training and Racing with a Power Meter (2nd Edition)',
        journal: 'VeloPress, Boulder, CO (Standardwerk der Leistungsdiagnostik)',
        topic: 'cycling_physics',
        methodName: 'FTP, Normalized Power (NP), IF, VI, TSS & Aerobe Entkopplung',
        publicationType: 'Fachbuch / Standardwerk',
        abstractDe:
            'Das maßgebliche Praxiskonzept der modernen Watt- und Ausdaueranalyse. Es definiert die funktionelle Schwellenleistung (FTP) als Referenzanker, führt die 4.-Potenz-Gewichtung der Normalized Power (NP) zur Abbildung metabolischer Lastspitzen ein und verbindet einzelne Einheiten über TSS, Intensity Factor (IF) sowie Effizienz- und Drift-Kennzahlen (EF, Pw:Hr / Pa:Hr) mit dem Langzeit-PMC.',
        keyFindings: [
            'Normalized Power (NP) gewichtet 30-Sekunden-Leistungsblöcke zur 4. Potenz, um die überproportionale Laktat- und Glykogenlast von Lastspitzen abzubilden.',
            'Training Stress Score (TSS) normiert Dauer und quadratische relative Intensität (IF²) auf 100 Punkte pro Stunde an der Schwelle.',
            'Efficiency Factor (EF) und Aerobic Decoupling (< 5 % Drift) liefern praxistaugliche Marker für die aerobe Grundlagenstabilität.'
        ],
        appUsage: [
            'Einheitliche Berechnung von NP, IF, VI, TSS, rTSS, CTL, ATL und TSB in der gesamten App',
            'Einzelaktivitäts-Analyse (Leistungsverteilung, Effizienzfaktor, Pw:Hr- & Pa:Hr-Drift)',
            'Interaktive TSS-, IF- und VI-Rechner direkt im Glossar'
        ],
        relatedMetricIds: ['ftp', 'np', 'if', 'vi', 'tss', 'w_kg', 'ctl', 'atl', 'tsb', 'ef', 'decoupling', 'pa_hr', 'rtss'],
        links: {
            scholarUrl: 'https://scholar.google.com/scholar?q=Allen+Coggan+Training+and+Racing+with+a+Power+Meter'
        }
    },
    {
        id: 'martin_1998',
        shortCitation: 'Martin et al. (1998)',
        authors: 'Martin, J. C., Milliken, D. L., Cobb, J. E., McFadden, K. L., & Coggan, A. R.',
        year: 1998,
        title: 'Validation of a mathematical model for road cycling power',
        journal: 'Journal of Applied Biomechanics, 14(3), 276–291',
        topic: 'cycling_physics',
        methodName: 'Physikalisches Radleistungsmodell (Aerodynamik, Rollwiderstand, Steigung)',
        publicationType: 'Originalstudie',
        abstractDe:
            'Validiert ein geschlossenes physikalisches Leistungsmodell für das Straßenradfahren gegen direkte Powermeter-Messungen. Die benötigte mechanische Leistung wird in Luftwiderstand (CdA, Luftdichte, Wind), Rollwiderstand (Crr), Hubarbeit gegen die Schwerkraft (Masse, Steigung, VAM), Beschleunigungsarbeit und Antriebsverluste zerlegt (R² = 0,97).',
        keyFindings: [
            'Erklärt rund 97 % der Varianz realer Radleistung durch physikalische Kräfte aus Aerodynamik, Rollwiderstand und Gravitation.',
            'Am Berg (> 6 % Steigung) dominiert die Hubarbeit proportional zu Gesamtmasse, Steigung und Steiggeschwindigkeit (VAM), wodurch W/kg entscheidend wird.',
            'Ermöglicht realistische Leistungsschätzungen und Fahrzeit-Simulationen aus GPX-Höhenprofilen und Witterungsdaten.'
        ],
        appUsage: [
            'Physikalische Fahrzeit-, Watt- und Energie-Simulation im Routen-Planer und Analyse-Modus',
            'Berechnung von VAM, Steigungsprofilen, Anstiegskategorien und kJ-Arbeit aus GPX-Tracks'
        ],
        relatedMetricIds: ['vam', 'gradient', 'climb_category', 'w_kg', 'kj_vs_kcal'],
        links: {
            doiUrl: 'https://doi.org/10.1123/jab.14.3.276',
            doiLabel: '10.1123/jab.14.3.276',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/28121252/',
            pmid: '28121252',
            scholarUrl: 'https://scholar.google.com/scholar?q=Martin+Milliken+Cobb+McFadden+Coggan+1998+Validation+mathematical+model+road+cycling+power'
        }
    },
    {
        id: 'skiba_2012',
        shortCitation: 'Skiba et al. (2012)',
        authors: 'Skiba, P. F., Chidnok, W., Vanhatalo, A., & Jones, A. M.',
        year: 2012,
        title: 'Modeling the expenditure and reconstitution of work capacity above critical power',
        journal: 'Medicine & Science in Sports & Exercise, 44(8), 1526–1532',
        topic: 'cycling_physics',
        methodName: "W'bal- & D'bal-Modell (Anaerobe Batterie)",
        publicationType: 'Originalstudie',
        abstractDe:
            'Entwickelt das dynamische W\'bal-Modell, das den Verbrauch und die exponentielle Erholung der endlichen anaeroben Arbeitskapazität oberhalb der Critical Power (W\') während intermittierender Belastungen berechnet. Die Erholungszeitkonstante (τ) hängt dabei direkt davon ab, wie weit die Leistung in den Pausen unterhalb der Critical Power liegt.',
        keyFindings: [
            'Oberhalb der Critical Power (CP) entleert sich der anaerobe Speicher W\' linear mit der erbrachten Mehrarbeit in Joule.',
            'Unterhalb von CP regeneriert sich W\' exponentiell; je größer die Leistungsdifferenz DCP = CP − P, desto schneller die Erholung (kürzeres τ).',
            'Lässt sich analog über Critical Speed (CS) und Distanzspeicher (D\') auf Laufintervalle und Bergsprints übertragen.'
        ],
        appUsage: [
            "W'bal-Verlaufskurve („Anaerobe Batterie“) in der Einzelaktivitäts-Analyse für Radfahrten",
            "D'bal- und Critical-Speed-Auswertung für intensive Lauf- und Intervall-Einheiten"
        ],
        relatedMetricIds: ['wbal', 'critical_speed_dbal'],
        links: {
            doiUrl: 'https://doi.org/10.1249/MSS.0b013e3182517a80',
            doiLabel: '10.1249/MSS.0b013e3182517a80',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/22382171/',
            pmid: '22382171',
            scholarUrl: 'https://scholar.google.com/scholar?q=Skiba+Chidnok+Vanhatalo+Jones+2012+expenditure+and+reconstitution+of+work+capacity+above+critical+power'
        }
    },
    {
        id: 'minetti_2002',
        shortCitation: 'Minetti et al. (2002)',
        authors: 'Minetti, A. E., Moia, C., Roi, G. S., Susta, D., & Ferretti, G.',
        year: 2002,
        title: 'Energy cost of walking and running at extreme uphill and downhill slopes',
        journal: 'Journal of Applied Physiology, 93(3), 1039–1046',
        topic: 'running_gap',
        methodName: 'Minetti-Polynom & Grade Adjusted Pace (GAP)',
        publicationType: 'Originalstudie',
        abstractDe:
            'Untersucht die metabolischen Energiekosten des Gehens und Laufens über extreme Steigungen und Gefälle von −45 % bis +45 % auf dem Laufband. Das daraus abgeleitete Polynom 5. Grades beschreibt präzise, wie der Energiebedarf pro Meter bergauf stark ansteigt und bergab bis zu einem energetischen Optimum bei etwa −10 % bis −20 % sinkt, bevor exzentrische Bremsarbeit die Kosten wieder erhöht.',
        keyFindings: [
            'Formuliert die universelle Energiekosten-Funktion Cr(i) in J/(kg·m) als Polynom 5. Grades der Steigung i.',
            'Flaches Laufen kostet rund 3,6 J/(kg·m); moderate Gefälle reduzieren die metabolische Last, steiles Bergablaufen erhöht sie durch Bremsarbeit wieder.',
            'Ermöglicht die faire Umrechnung hügeliger Trail- und Bergläufe in eine flachäquivalente Geschwindigkeit (GAP) und steigungskorrigierten rTSS.'
        ],
        appUsage: [
            'Grade Adjusted Pace (GAP) und Kilometer-Splits in der Lauf-Einzelanalyse',
            'Interaktiver GAP-Rechner direkt im Glossar sowie rTSS-Berechnung auf hügeligen Routen'
        ],
        relatedMetricIds: ['gap', 'gradient', 'rtss'],
        links: {
            doiUrl: 'https://doi.org/10.1152/japplphysiol.01177.2001',
            doiLabel: '10.1152/japplphysiol.01177.2001',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/12183501/',
            pmid: '12183501',
            scholarUrl: 'https://scholar.google.com/scholar?q=Minetti+Moia+Roi+Susta+Ferretti+2002+Energy+cost+of+walking+and+running+at+extreme+uphill+and+downhill+slopes'
        }
    },
    {
        id: 'gabbett_2016',
        shortCitation: 'Gabbett (2016)',
        authors: 'Gabbett, T. J.',
        year: 2016,
        title: 'The training-injury prevention paradox: should athletes be training smarter and harder?',
        journal: 'British Journal of Sports Medicine, 50(5), 273–280',
        topic: 'training_load',
        methodName: 'Acute:Chronic Workload Ratio (ACWR) & Verletzungsprävention',
        publicationType: 'Übersichtsarbeit',
        abstractDe:
            'Präsentiert das Trainings-Verletzungs-Paradoxon: Nicht hohe chronische Belastung allein verursacht Überlastungsverletzungen, sondern vor allem plötzliche Lastsprünge im Verhältnis zur gewohnten Grundbelastung. Eine schrittweise aufgebaute hohe chronische Fitness wirkt vielmehr als Schutzfaktor gegen Verletzungen.',
        keyFindings: [
            'Ein ausgewogenes Verhältnis von akuter zu chronischer Last („Sweet Spot“ ca. 0,8–1,3) ist mit dem geringsten Verletzungsrisiko verbunden.',
            'Schnelle Lastsprünge (ACWR > 1,5) erhöhen das Risiko für Überlastungsschäden signifikant.',
            'Konstant hohe chronische Trainingsumfänge schützen Athleten besser vor Wettkampfspitzen als chronische Unterbelastung.'
        ],
        appUsage: [
            'Risiko-Zonen-Einstufung (Unterforderung, Sweet Spot, Vorsicht, Überlastungsrisiko) im Last- & Sicherheitsprofil',
            'Frühwarnhinweise bei zu schnellem Trainingsumfangs-Aufbau'
        ],
        relatedMetricIds: ['acwr', 'ctl', 'atl'],
        links: {
            doiUrl: 'https://doi.org/10.1136/bjsports-2015-095788',
            doiLabel: '10.1136/bjsports-2015-095788',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/26758673/',
            pmid: '26758673',
            scholarUrl: 'https://scholar.google.com/scholar?q=Gabbett+2016+training-injury+prevention+paradox'
        }
    },
    {
        id: 'williams_2017',
        shortCitation: 'Williams et al. (2017)',
        authors: 'Williams, S., West, S., Cross, M. J., & Stokes, K. A.',
        year: 2017,
        title: 'Better way to determine the acute:chronic workload ratio?',
        journal: 'British Journal of Sports Medicine, 51(3), 209–210',
        topic: 'training_load',
        methodName: 'Exponentiell gewichteter ACWR (EWMA)',
        publicationType: 'Originalstudie',
        abstractDe:
            'Schlägt vor, den Acute:Chronic Workload Ratio nicht mit einfachen gleitenden Mittelwerten (Rolling Averages), sondern mit exponentiell gewichteten gleitenden Durchschnitten (EWMA) zu berechnen. Dadurch werden jüngere Trainingseinheiten realistischer stärker gewichtet und abrupte „Klippen-Effekte“ beim Herausfallen alter Tage aus dem 7- oder 28-Tage-Fenster vermieden.',
        keyFindings: [
            'EWMA-basierte Belastungsmodelle bilden den physiologischen Abbau von Fitness und Ermüdung deutlich realistischer ab als starre 7/28-Tage-Durchschnitte.',
            'Verhindert künstliche Sprünge der Ratio, wenn eine harte Trainingseinheit genau 7 oder 28 Tage zurückliegt.',
            'Reagiert sensibler auf aktuelle Belastungsspitzen im Verletzungs-Monitoring.'
        ],
        appUsage: [
            'EWMA-Glättung mit Zerfallsfaktoren λ = 2/(N+1) für akute (7 Tage) und chronische (28 Tage) Last in der Trainingslast-Engine'
        ],
        relatedMetricIds: ['acwr', 'ctl', 'atl'],
        links: {
            doiUrl: 'https://doi.org/10.1136/bjsports-2016-096589',
            doiLabel: '10.1136/bjsports-2016-096589',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/27650255/',
            pmid: '27650255',
            scholarUrl: 'https://scholar.google.com/scholar?q=Williams+West+Cross+Stokes+2017+Better+way+to+determine+the+acute+chronic+workload+ratio'
        }
    },
    {
        id: 'lolli_2019',
        shortCitation: 'Lolli et al. (2019)',
        authors: 'Lolli, L., Batterham, A. M., Hawkins, R., Kelly, D. M., Strudwick, A. J., Thorpe, R., Gregson, W., & Atkinson, G.',
        year: 2019,
        title: 'Mathematical coupling causes spurious correlation within the conventional acute-to-chronic workload ratio calculations',
        journal: 'British Journal of Sports Medicine, 53(15), 921–922',
        topic: 'training_load',
        methodName: 'Entkoppelter ACWR (Uncoupled ACWR)',
        publicationType: 'Originalstudie',
        abstractDe:
            'Weist nach, dass der klassische ACWR mathematisch gekoppelt ist, weil die aktuelle akute Woche zugleich Bestandteil des chronischen 28-Tage-Nenners ist. Diese Selbstkopplung dämpft reale Lastspitzen künstlich und verzerrt statistische Zusammenhänge. Als methodische Korrektur empfehlen die Autoren die entkoppelte Berechnung, bei der die akute Last gegen die vorangegangene chronische Basis gestellt wird.',
        keyFindings: [
            'Beim gekoppelten ACWR zieht ein extremer Belastungstag Zähler und Nenner gleichzeitig nach oben und verschleiert reale Spitzen.',
            'Die entkoppelte Ratio vergleicht die akute Last mit der chronischen Basis bis vor dem akuten Fenster und trennt beide Größen sauber.',
            'Reduziert mathematische Artefakte in der Last- und Risikobewertung.'
        ],
        appUsage: [
            'Entkoppelte, bias-korrigierte EWMA-ACWR-Berechnung in der Trainingslast-Engine und im Sicherheitsprofil'
        ],
        relatedMetricIds: ['acwr'],
        links: {
            doiUrl: 'https://doi.org/10.1136/bjsports-2017-098110',
            doiLabel: '10.1136/bjsports-2017-098110',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/29101104/',
            pmid: '29101104',
            scholarUrl: 'https://scholar.google.com/scholar?q=Lolli+Batterham+Hawkins+2019+Mathematical+coupling+causes+spurious+correlation+acute-to-chronic+workload+ratio'
        }
    },
    {
        id: 'foster_1998',
        shortCitation: 'Foster (1998)',
        authors: 'Foster, C.',
        year: 1998,
        title: 'Monitoring training in athletes with reference to overtraining syndrome',
        journal: 'Medicine & Science in Sports & Exercise, 30(7), 1164–1168',
        topic: 'training_load',
        methodName: 'Trainingsmonotonie & Strain (Übertrainings-Monitoring)',
        publicationType: 'Originalstudie',
        abstractDe:
            'Untersucht einfache, alltagstaugliche Lastkennzahlen zur Früherkennung von Übertraining und Infektanfälligkeit bei Ausdauerathleten. Neben der wöchentlichen Gesamtlast werden Trainingsmonotonie (Wochendurchschnitt geteilt durch die Standardabweichung) und Strain (Wochenlast mal Monotonie) eingeführt, um eintönige Dauerbelastung ohne Erholungstage sichtbar zu machen.',
        keyFindings: [
            'Hohe Trainingsmonotonie (> 2,0) – also tägliche ähnliche Belastung ohne lockere oder Ruhe-Tage – erhöht das Risiko für Infekte und Leistungsabfall deutlich.',
            'Training Strain verknüpft Gesamtumfang und Monotonie; hohe Strain-Werte korrelierten in der Studie stark mit negativen Anpassungen und Erkrankungen.',
            'Gezielter Wechsel aus intensiven Reizen und echten Ruhetagen senkt Monotonie und stabilisiert die Anpassung.'
        ],
        appUsage: [
            'Wöchentliche Berechnung von Trainingsmonotonie und Strain im Last- & Sicherheitsprofil',
            'Warnhinweise bei fehlender Belastungsvariation über mehrere Tage'
        ],
        relatedMetricIds: ['monotony_strain', 'tss'],
        links: {
            doiUrl: 'https://doi.org/10.1097/00005768-199807000-00023',
            doiLabel: '10.1097/00005768-199807000-00023',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/9662690/',
            pmid: '9662690',
            scholarUrl: 'https://scholar.google.com/scholar?q=Foster+1998+Monitoring+training+in+athletes+with+reference+to+overtraining+syndrome'
        }
    },
    {
        id: 'seiler_2010',
        shortCitation: 'Seiler (2010)',
        authors: 'Seiler, S.',
        year: 2010,
        title: 'What is best practice for training intensity and duration distribution in endurance athletes?',
        journal: 'International Journal of Sports Physiology and Performance, 5(3), 276–291',
        topic: 'polarization_intervals',
        methodName: 'Polarisiertes Training (80/20-Verteilung & 3-Zonen-Modell)',
        publicationType: 'Übersichtsarbeit',
        abstractDe:
            'Analysiert die Trainingsintensitätsverteilung erfolgreicher Weltklasse-Ausdauerathleten (Rudern, Langlauf, Laufen, Radsport) im physiologischen 3-Zonen-Modell anhand der beiden ventilatorischen Schwellen (VT1 und VT2). Die Auswertung zeigt konsistent, dass rund 80 % der Einheiten bzw. des Umfangs klar unterhalb von VT1 (niedrige Intensität) und gezielt ~15–20 % hochintensiv oberhalb von VT2 absolviert werden.',
        keyFindings: [
            'Etwa 80 % lockere aerobe Basisarbeit (Zone 1 unter VT1) maximieren mitochondriale Anpassung bei geringer autonomer Ermüdung.',
            'Zu viel Training in der mittleren „Grauzone“ (Zone 2 zwischen VT1 und VT2) erzeugt hohe Ermüdung bei begrenztem Zusatznutzen.',
            'Die Kombination aus hohem niedrigintensivem Umfang und klar gesetzten hochintensiven Reizen liefert die stabilsten Ausdauerfortschritte.'
        ],
        appUsage: [
            '3-Zonen-Intensitätsverteilung (Niedrig / Schwelle / Hochintensiv) in der Trainingsanalyse',
            'Bewertung der Wochenverteilung und Vermeidung der mittleren Ermüdungs-Grauzone'
        ],
        relatedMetricIds: ['polarization_index', 'hr_zones'],
        links: {
            doiUrl: 'https://doi.org/10.1123/ijspp.5.3.276',
            doiLabel: '10.1123/ijspp.5.3.276',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/20861519/',
            pmid: '20861519',
            scholarUrl: 'https://scholar.google.com/scholar?q=Seiler+2010+What+is+best+practice+for+training+intensity+and+duration+distribution'
        }
    },
    {
        id: 'treff_2019',
        shortCitation: 'Treff et al. (2019)',
        authors: 'Treff, G., Winkert, K., Sareban, M., Steinacker, J. M., & Sperlich, B.',
        year: 2019,
        title: 'The Polarization-Index: A Simple Calculation to Distinguish Polarized From Non-polarized Training Intensity Distributions',
        journal: 'Frontiers in Physiology, 10:707',
        topic: 'polarization_intervals',
        methodName: 'Polarization-Index (PI)',
        publicationType: 'Originalstudie',
        abstractDe:
            'Führt den Polarization-Index (PI) als eindeutige, logarithmische Kennzahl ein, um polarisierte von pyramidalen oder schwellenlastigen Trainingsverteilungen objektiv abzugrenzen. Mit PI = log10(Z1 / Z2 × Z3 × 100) wird ein Trainingszeitraum ab PI > 2,0 klar als polarisiert klassifiziert, sofern Z1 > Z3 > Z2 erfüllt ist.',
        keyFindings: [
            'Ersetzt subjektive Bezeichnungen („gefühlt polarisiert“) durch einen reproduzierbaren Schwellenwert (PI > 2,00 = polarisiert).',
            'Berücksichtigt das Verhältnis aus niedriger (Z1), mittlerer (Z2) und hoher Intensität (Z3) in einer einzigen Kennzahl.',
            'Ermöglicht objektive Vergleiche von Trainingsblöcken über verschiedene Sportarten und Saisonphasen hinweg.'
        ],
        appUsage: [
            'Berechnung und Klassifikation des Polarization-Index (Polarisiert, Pyramidal, Schwellenlastig) im Analyse-Dashboard'
        ],
        relatedMetricIds: ['polarization_index'],
        links: {
            doiUrl: 'https://doi.org/10.3389/fphys.2019.00707',
            doiLabel: '10.3389/fphys.2019.00707',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/31249533/',
            pmid: '31249533',
            scholarUrl: 'https://scholar.google.com/scholar?q=Treff+Winkert+Sareban+Steinacker+Sperlich+2019+Polarization-Index'
        }
    },
    {
        id: 'ronnestad_2020',
        shortCitation: 'Rønnestad et al. (2020)',
        authors: 'Rønnestad, B. R., Hansen, J., Nygaard, H., & Lundby, C.',
        year: 2020,
        title: 'Superior performance improvements in elite cyclists following short-interval vs effort-matched long-interval training',
        journal: 'Scandinavian Journal of Medicine & Science in Sports, 30(5), 849–857',
        topic: 'polarization_intervals',
        methodName: 'Kurzintervalle (30/15s) zur VO2max- & Leistungssteigerung',
        publicationType: 'Originalstudie',
        abstractDe:
            'Vergleicht bei hochtrainierten Radsportlern über drei Wochen ein Kurzintervall-Protokoll (3 × 13 × 30 s Belastung / 15 s aktive Pause) mit anstrengungs- und umfangsgleichen klassischen 4 × 5-Minuten-Intervallen. Die Kurzintervall-Gruppe erreichte bei identischem subjektivem Empfinden deutlich größere Zuwächse bei VO2max, maximaler aerober Leistung und 20-Minuten-Zeitfahrleistung.',
        keyFindings: [
            'Kurzintervalle (30/15 s) halten die Sauerstoffaufnahme über lange Zeiträume nahe VO2max bei geringerer peripherer Laktatakkumulation.',
            'Verbesserte die 20-Minuten-Schwellenleistung (FTP-Proxy) und die relative Leistung (W/kg) signifikant stärker als lange Intervalle.',
            'Belegt den hohen Trainingswert strukturierter HIIT-Reize innerhalb einer polarisierten Wochenstruktur.'
        ],
        appUsage: [
            'Bewertung hochintensiver Trainingsreize und Zeit nahe VO2max in der Leistungs- und Trainingsanalyse'
        ],
        relatedMetricIds: ['vo2max', 'ftp', 'w_kg'],
        links: {
            doiUrl: 'https://doi.org/10.1111/sms.13627',
            doiLabel: '10.1111/sms.13627',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/31977120/',
            pmid: '31977120',
            scholarUrl: 'https://scholar.google.com/scholar?q=Ronnestad+Hansen+Nygaard+Lundby+2020+Superior+performance+improvements+short-interval'
        }
    },
    {
        id: 'karvonen_1957',
        shortCitation: 'Karvonen, Kentala & Mustala (1957)',
        authors: 'Karvonen, M. J., Kentala, E., & Mustala, O.',
        year: 1957,
        title: 'The effects of training on heart rate: a longitudinal study',
        journal: 'Annales Medicinae Experimentalis et Biologiae Fenniae, 35(3), 307–315',
        topic: 'physiology_recovery',
        methodName: 'Herzfrequenzreserve (HRR / Karvonen-Methode)',
        publicationType: 'Originalstudie',
        abstractDe:
            'Klassische Längsschnittstudie zur Herzfrequenzsteuerung im Ausdauertraining. Die Autoren zeigten, dass Trainingsintensitäten präziser über die individuelle Herzfrequenzreserve (Differenz zwischen Maximal- und Ruheherzfrequenz) gesteuert werden als über einen pauschalen Prozentsatz der maximalen Herzfrequenz.',
        keyFindings: [
            'Die Ziel-Herzfrequenz ergibt sich aus HF_Ruhe + Intensität × (HF_Max − HF_Ruhe).',
            'Berücksichtigt den individuellen Fitnesszustand über die Ruheherzfrequenz und korreliert eng mit der Sauerstoffaufnahmereserve (%VO2R).',
            'Vermeidet systematische Unter- oder Übersteuerung bei Athleten mit besonders niedriger Ruheherzfrequenz.'
        ],
        appUsage: [
            'Herzfrequenz-Zonenmodell und Herzfrequenz-basierte Belastungsgewichtung (hrTSS) bei Aktivitäten ohne Powermeter'
        ],
        relatedMetricIds: ['hr_zones'],
        links: {
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/13470504/',
            pmid: '13470504',
            scholarUrl: 'https://scholar.google.com/scholar?q=Karvonen+Kentala+Mustala+1957+effects+of+training+on+heart+rate'
        }
    },
    {
        id: 'plews_2013',
        shortCitation: 'Plews et al. (2013)',
        authors: 'Plews, D. J., Laursen, P. B., Stanley, J., Kilding, A. E., & Buchheit, M.',
        year: 2013,
        title: 'Training adaptation and heart rate variability in elite endurance athletes: opening the door to effective monitoring',
        journal: 'Sports Medicine, 43(9), 773–781',
        topic: 'physiology_recovery',
        methodName: 'HRV-Monitoring (rMSSD-Baseline & Erholungsstatus)',
        publicationType: 'Übersichtsarbeit',
        abstractDe:
            'Zeigt, wie die Herzfrequenzvariabilität (insbesondere der vagale Marker rMSSD) im Alltag von Ausdauerathleten sinnvoll interpretiert wird. Entscheidend ist nicht der isolierte Einzeltag, sondern der mehrtägige gleitende Durchschnitt (7-Tage-Trend) im Vergleich zum individuellen Normalbereich (Baseline) sowie der Abgleich mit Ruheherzfrequenz und Trainingslast.',
        keyFindings: [
            'Ein stabiler oder leicht ansteigender 7-Tage-rMSSD-Trend signalisiert gute parasympathische Erholung und positive Trainingsanpassung.',
            'Ein anhaltender Abfall der HRV unter die persönliche Baseline – oft begleitet von erhöhter Ruheherzfrequenz – warnt frühzeitig vor Überlastung oder Infekten.',
            'Kombiniert mit Trainingslast und Schlaf/Vitaldaten entsteht ein verlässlicher Indikator für die tägliche Belastbarkeit.'
        ],
        appUsage: [
            'Kombinierter Erholungs- und Trainingsstatus aus HRV, Ruheherzfrequenz, Schlaf, Body Battery und TSB im Sicherheits- & Erholungsprofil'
        ],
        relatedMetricIds: ['hrv', 'decoupling', 'ef'],
        links: {
            doiUrl: 'https://doi.org/10.1007/s40279-013-0071-8',
            doiLabel: '10.1007/s40279-013-0071-8',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/23852425/',
            pmid: '23852425',
            scholarUrl: 'https://scholar.google.com/scholar?q=Plews+Laursen+Stanley+Kilding+Buchheit+2013+Training+adaptation+and+heart+rate+variability'
        }
    },
    {
        id: 'daniels_1979',
        shortCitation: 'Daniels & Gilbert (1979)',
        authors: 'Daniels, J., & Gilbert, J.',
        year: 1979,
        title: 'Oxygen Power: Performance Tables for Distance Runners',
        journal: 'Oxygen Power, Tempe, AZ (Standardwerk der Laufleistungsdiagnostik)',
        topic: 'running_gap',
        methodName: 'VDOT-Modell, Laufökonomie & Schrittfrequenz',
        publicationType: 'Fachbuch / Standardwerk',
        abstractDe:
            'Verbindet Sauerstoffaufnahme (VO2max), fraktionelle Ausschöpfung über die Wettkampfdauer und Laufökonomie in einem einheitlichen Leistungsmodell (VDOT). Die Arbeit bildet zudem die Grundlage für moderne Lauf-Tempobereiche, effiziente Schrittfrequenz-Richtwerte (~180 spm als Orientierung für geringe vertikale Oszillation) und Schwellen-Pace-Ableitungen.',
        keyFindings: [
            'Laufleistung hängt nicht allein von der maximalen Sauerstoffaufnahme (VO2max) ab, sondern ebenso von Laufökonomie und Schwellennutzung.',
            'Erlaubt die präzise Ableitung von Trainings-Paces (Easy, Marathon, Threshold, Interval) aus realen Wettkampf- oder Zeitfahrdauer-Leistungen.',
            'Eine aktive, kompakte Schrittfrequenz reduziert Bremskräfte beim Fußaufsatz und verbessert die Effizienz.'
        ],
        appUsage: [
            'Einordnung von VO2max, Lauf-Effizienz (Pa:Hr), Critical Speed und Schrittfrequenz in der Laufanalyse'
        ],
        relatedMetricIds: ['vo2max', 'running_cadence', 'critical_speed_dbal', 'pa_hr'],
        links: {
            scholarUrl: 'https://scholar.google.com/scholar?q=Daniels+Gilbert+1979+Oxygen+Power+Performance+Tables+for+Distance+Runners'
        }
    },
    {
        id: 'jeukendrup_2014',
        shortCitation: 'Jeukendrup (2014)',
        authors: 'Jeukendrup, A.',
        year: 2014,
        title: 'A step towards personalized sports nutrition: carbohydrate intake during exercise',
        journal: 'Sports Medicine, 44(Suppl 1), S25–S33',
        topic: 'nutrition',
        methodName: 'Dauerabhängige Kohlenhydrat-Zufuhr & Multi-Transporter-Aufnahme',
        publicationType: 'Übersichtsarbeit',
        abstractDe:
            'Fasst die evidenzbasierten Empfehlungen zur Kohlenhydrataufnahme während Ausdauerbelastungen zusammen. Die optimale Zufuhrmenge richtet sich primär nach der Belastungsdauer und den intestinalen Transportkapazitäten: Bis 60 g/h über Glukose (SGLT1), und bis 90 g/h (bei trainiertem Magen auch darüber) durch kombinierte Glukose-Fruktose-Quellen (SGLT1 + GLUT5).',
        keyFindings: [
            'Belastungen von 1–2 Stunden profitieren von ca. 30–60 g Kohlenhydraten pro Stunde.',
            'Ab 2,5 Stunden Ausdauerbelastung sind 60–90 g/h über mehrfach transportierbare Kohlenhydrate (Glukose + Fruktose) leistungsentscheidend.',
            'Der Darm ist trainierbar: Regelmäßige Verpflegung im Training erhöht die Magenverträglichkeit im Wettkampf deutlich.'
        ],
        appUsage: [
            'Verpflegungs- und Energiebedarfsschätzung (kJ, kcal und g Kohlenhydrate/Stunde) für Routen und lange Ausfahrten'
        ],
        relatedMetricIds: ['carbs_intake', 'kj_vs_kcal'],
        links: {
            doiUrl: 'https://doi.org/10.1007/s40279-014-0148-z',
            doiLabel: '10.1007/s40279-014-0148-z',
            pubmedUrl: 'https://pubmed.ncbi.nlm.nih.gov/24791914/',
            pmid: '24791914',
            scholarUrl: 'https://scholar.google.com/scholar?q=Jeukendrup+2014+step+towards+personalized+sports+nutrition+carbohydrate+intake'
        }
    }
];

const METRIC_ID_ALIASES: Record<string, string> = {
    efficiency: 'ef',
    efficiency_factor: 'ef',
    aerobic_decoupling: 'decoupling',
    pwhr: 'decoupling',
    pahr: 'pa_hr',
    monotony: 'monotony_strain',
    strain: 'monotony_strain',
    polarization: 'polarization_index',
    pi: 'polarization_index',
    w_bal: 'wbal',
    dbal: 'critical_speed_dbal',
    critical_speed: 'critical_speed_dbal',
    cadence: 'running_cadence',
    carbs: 'carbs_intake',
    calories: 'kj_vs_kcal'
};

export function resolveMetricIdAlias(rawId?: string | null): string | undefined {
    if (!rawId) return undefined;
    const normalized = rawId.trim().toLowerCase();
    return METRIC_ID_ALIASES[normalized] ?? normalized;
}

export function getPaperById(paperId: string): ScientificPaper | undefined {
    return SCIENTIFIC_PAPERS.find((paper) => paper.id === paperId);
}

export function getPapersForMetric(metricId: string): ScientificPaper[] {
    const resolvedId = resolveMetricIdAlias(metricId) ?? metricId;
    return SCIENTIFIC_PAPERS.filter((paper) => paper.relatedMetricIds.includes(resolvedId));
}
