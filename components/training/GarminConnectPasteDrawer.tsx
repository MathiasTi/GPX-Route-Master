import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Code2,
  Download,
  ExternalLink,
  Terminal,
  X,
} from 'lucide-react';
import {
  GarminConnectPasteBundle,
  copyTextToClipboard,
  formatGermanShortDate,
  generateGarminConnectBookmarkletHref,
  generateGarminConnectConsoleSnippet,
  sanitizeGarminJsonFilename,
} from '../../utils/garminConnectPasteKit';

export interface ActiveGarminPasteNotice {
  id: number;
  label: string;
  bundle: GarminConnectPasteBundle;
  copiedMode: 'json' | 'console';
}

export interface GarminConnectPasteDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  activeNotice: ActiveGarminPasteNotice | null;
  onDismissNotice: () => void;
  onCopyConsoleSnippet: (bundle: GarminConnectPasteBundle, label: string) => void;
  onCopyJsonBundle: (bundle: GarminConnectPasteBundle, label: string) => void;
}

export const GarminConnectPasteDrawer: React.FC<GarminConnectPasteDrawerProps> = ({
  isOpen,
  onClose,
  activeNotice,
  onDismissNotice,
  onCopyConsoleSnippet,
  onCopyJsonBundle,
}) => {
  const bookmarkletHref = useMemo(() => generateGarminConnectBookmarkletHref(), []);
  const bookmarkAnchorRef = useRef<HTMLAnchorElement | null>(null);
  const [copiedBookmarklet, setCopiedBookmarklet] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [previewKind, setPreviewKind] = useState<'json' | 'console'>('json');

  useEffect(() => {
    if (bookmarkAnchorRef.current) {
      bookmarkAnchorRef.current.setAttribute('href', bookmarkletHref);
    }
  }, [bookmarkletHref, isOpen]);

  const handleCopyBookmarkletCode = async () => {
    const ok = await copyTextToClipboard(bookmarkletHref);
    if (ok) {
      setCopiedBookmarklet(true);
      window.setTimeout(() => setCopiedBookmarklet(false), 2200);
    }
  };

  const handleDownloadActiveJson = () => {
    if (!activeNotice) return;
    const { bundle } = activeNotice;
    const isSingle = bundle.items.length === 1;
    const payload = isSingle ? bundle.items[0].workout : bundle;
    const filename = isSingle
      ? sanitizeGarminJsonFilename(bundle.items[0].workout.workoutName)
      : `Garmin_Plan_${bundle.items[0]?.date || 'Woche'}.json`;
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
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
  };

  const previewText = useMemo(() => {
    if (!activeNotice) return '';
    if (previewKind === 'console') {
      return generateGarminConnectConsoleSnippet(activeNotice.bundle);
    }
    return JSON.stringify(
      activeNotice.bundle.items.length === 1 ? activeNotice.bundle.items[0].workout : activeNotice.bundle,
      null,
      2
    );
  }, [activeNotice, previewKind]);

  if (!isOpen && !activeNotice) return null;

  const dateSummary = activeNotice
    ? activeNotice.bundle.items.length === 1
      ? formatGermanShortDate(activeNotice.bundle.items[0].date)
      : `${formatGermanShortDate(activeNotice.bundle.items[0].date)}–${formatGermanShortDate(
          activeNotice.bundle.items[activeNotice.bundle.items.length - 1].date
        )}`
    : '';

  return (
    <div className="space-y-3">
      {/* Compact Inline Copy Confirmation Strip */}
      {activeNotice && (
        <section
          aria-live="polite"
          className="bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-800/80 rounded-xl px-4 py-3 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {activeNotice.copiedMode === 'console'
                  ? 'Console-Befehl (F12) kopiert:'
                  : 'Für Garmin Connect kopiert:'}
              </span>
              <span className="text-slate-700 dark:text-slate-300 truncate">{activeNotice.label}</span>
              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                · {activeNotice.bundle.items.length}{' '}
                {activeNotice.bundle.items.length === 1 ? 'Einheit' : 'Einheiten'} ({dateSummary})
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <a
                href="https://connect.garmin.com/modern/calendar"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 h-8 px-2.5 font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-white transition-colors whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                connect.garmin.com öffnen
              </a>

              {activeNotice.copiedMode === 'json' ? (
                <button
                  type="button"
                  onClick={() => onCopyConsoleSnippet(activeNotice.bundle, activeNotice.label)}
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                  title="Alternativ ohne Lesezeichen direkt in der Browser-Konsole (F12) einfügen"
                >
                  <Terminal className="w-3.5 h-3.5" />
                  F12-Befehl kopieren
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onCopyJsonBundle(activeNotice.bundle, activeNotice.label)}
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <ClipboardCopy className="w-3.5 h-3.5" />
                  JSON-Paket kopieren
                </button>
              )}

              <button
                type="button"
                onClick={handleDownloadActiveJson}
                className="inline-flex items-center gap-1 h-8 px-2.5 font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                title="Garmin Workout JSON-Datei herunterladen"
              >
                <Download className="w-3.5 h-3.5" />
                .json
              </button>

              <button
                type="button"
                onClick={() => setShowPreview((v) => !v)}
                className="inline-flex items-center gap-1 h-8 px-2 font-medium rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5" />
                Vorschau
                {showPreview ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>

              <button
                type="button"
                onClick={onDismissNotice}
                aria-label="Hinweis schließen"
                className="min-w-[36px] min-h-[36px] sm:min-w-[32px] sm:min-h-[32px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {activeNotice.copiedMode === 'console'
              ? 'Auf connect.garmin.com F12 → Konsole öffnen, Strg+V / Cmd+V einfügen und Enter drücken — alle Einheiten werden angelegt & direkt im Kalender geplant.'
              : 'Auf connect.garmin.com dein Lesezeichen „Garmin Import“ anklicken und einfügen — oder per Chrome-Extension als .json importieren.'}
          </p>

          {showPreview && (
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-950">
                  <button
                    type="button"
                    onClick={() => setPreviewKind('json')}
                    className={`px-2 py-0.5 rounded font-medium ${
                      previewKind === 'json'
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    Garmin JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewKind('console')}
                    className={`px-2 py-0.5 rounded font-medium ${
                      previewKind === 'console'
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    Console-Befehl (F12)
                  </button>
                </div>
                <span className="font-mono text-slate-500 dark:text-slate-400">
                  Nur auf connect.garmin.com aktiv · Keine Passwörter
                </span>
              </div>
              <pre className="max-h-56 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 text-[11px] font-mono text-slate-800 dark:text-slate-200 leading-relaxed">
                {previewText}
              </pre>
            </div>
          )}
        </section>
      )}

      {/* Collapsible Garmin Connect Paste-Kit Setup Drawer */}
      {isOpen && (
        <section
          aria-label="Garmin Connect Paste-Kit Einrichtung"
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 space-y-4 text-xs"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Garmin Connect Paste-Kit (ohne Intervals.icu &amp; ohne Passwort)
              </h2>
              <p className="text-slate-600 dark:text-slate-400 max-w-3xl leading-relaxed">
                Garmin Connect bietet kein eigenes Textfeld zum Einfügen geplanter Trainings. Mit dem einmaligen
                Lesezeichen fügst du einzelne Trainings oder ganze Wochen direkt auf deiner eingeloggten{' '}
                <span className="font-mono text-slate-800 dark:text-slate-200">connect.garmin.com</span>-Seite ein —
                sie erscheinen sofort im Garmin-Kalender und synchronisieren kabellos auf Uhr oder Edge.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Paste-Kit schließen"
              className="min-w-[36px] min-h-[36px] sm:min-w-[32px] sm:min-h-[32px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* 3-Column Flat Setup Steps */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-slate-200 dark:border-slate-800">
            <div className="space-y-2">
              <div className="font-semibold text-slate-900 dark:text-slate-100 font-mono">
                1. Lesezeichen einmal speichern
              </div>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                Ziehe diesen Button per Drag &amp; Drop in deine Browser-Lesezeichenleiste (oder kopiere den Code als
                neue Lesezeichen-URL):
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <a
                  ref={bookmarkAnchorRef}
                  href="#garmin-import-bookmarklet"
                  onClick={(e) => e.preventDefault()}
                  draggable
                  title="In die Lesezeichenleiste ziehen"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white cursor-grab active:cursor-grabbing transition-colors"
                >
                  <Bookmark className="w-3.5 h-3.5" />
                  Garmin Import
                </a>
                <button
                  type="button"
                  onClick={handleCopyBookmarkletCode}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  {copiedBookmarklet ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                      URL kopiert
                    </>
                  ) : (
                    <>
                      <ClipboardCopy className="w-3.5 h-3.5" />
                      URL kopieren
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-semibold text-slate-900 dark:text-slate-100 font-mono">
                2. Training oder Woche kopieren
              </div>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                Wähle unten unter <strong>Heute</strong>, <strong>Wochenplan</strong> oder <strong>Baukasten</strong>{' '}
                dein Wunschdatum (bzw. Start-Montag) und klicke auf <strong>Für Garmin kopieren</strong>. Alle
                Intervalle, Watt-/Puls-/Pace-Ziele und Kalendertage werden automatisch im nativen Garmin-Format
                aufbereitet.
              </p>
            </div>

            <div className="space-y-2">
              <div className="font-semibold text-slate-900 dark:text-slate-100 font-mono">
                3. Auf Garmin Connect einfügen
              </div>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                Öffne dein eingeloggtes Garmin Connect, klicke auf dein Lesezeichen <strong>Garmin Import</strong> und
                bestätige mit einem Klick. Alternativ funktioniert jedes kopierte Training auch per{' '}
                <strong>F12-Konsole</strong> oder als <strong>.json</strong>-Download für Garmin-Chrome-Extensions.
              </p>
              <div className="pt-0.5">
                <a
                  href="https://connect.garmin.com/modern/calendar"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  connect.garmin.com/modern/calendar öffnen
                </a>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};

export default GarminConnectPasteDrawer;
