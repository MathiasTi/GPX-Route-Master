import React from 'react';
import {
  Keyboard,
  Magnet,
  Maximize2,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  X
} from 'lucide-react';

export interface CutterMapFloatingToolsProps {
  language: 'de' | 'en';
  hintText: string;
  isDrawerOpen: boolean;
  autoSnapEnabled: boolean;
  showAutoSnapToggle: boolean;
  showShortcutHelp: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitRoute: () => void;
  onToggleAutoSnap: () => void;
  onToggleDrawer: () => void;
  onToggleShortcutHelp: () => void;
}

export const CutterMapFloatingTools: React.FC<CutterMapFloatingToolsProps> = React.memo(
  ({
    language,
    hintText,
    isDrawerOpen,
    autoSnapEnabled,
    showAutoSnapToggle,
    showShortcutHelp,
    onZoomIn,
    onZoomOut,
    onFitRoute,
    onToggleAutoSnap,
    onToggleDrawer,
    onToggleShortcutHelp
  }) => {
    const t = (de: string, en: string) => (language === 'en' ? en : de);

    const shortcuts: Array<{ keys: string; desc: string }> = [
      { keys: '⌘/Ctrl + Z', desc: t('Rückgängig', 'Undo') },
      { keys: '⌘/Ctrl + ⇧ + Z', desc: t('Wiederholen', 'Redo') },
      { keys: 'S', desc: t('Schnittpunkt am Cursor setzen', 'Drop split at hovered point') },
      { keys: 'F', desc: t('Gesamte Route einpassen', 'Fit full route') },
      { keys: '+ / −', desc: t('Karte hinein- / herauszoomen', 'Zoom map in / out') },
      { keys: '1 – 4', desc: t('Werkzeug-Modus wechseln', 'Switch tool mode') },
      { keys: 'Esc', desc: t('Vorschau / Auswahl abbrechen', 'Cancel preview / focus') },
      { keys: '?', desc: t('Tastenkürzel anzeigen', 'Toggle shortcuts help') }
    ];

    return (
      <>
        {/* Top-Left Contextual Hint Strip */}
        <div className="pointer-events-none absolute top-3 left-3 z-[400] max-w-[calc(100%-9.5rem)] rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 shadow-xs truncate">
          {hintText}
        </div>

        {/* Top-Right Compact Floating Map Studio Controls */}
        <div
          id="cutter-floating-map-tools"
          className="absolute top-3 right-3 z-[400] flex items-center gap-1.5"
        >
          {showAutoSnapToggle && (
            <button
              type="button"
              id="btn-cutter-toggle-autosnap"
              onClick={onToggleAutoSnap}
              aria-pressed={autoSnapEnabled}
              title={t(
                'Automatisches Straßen-Snapping bei Kartenklick',
                'Automatic road snapping on map click'
              )}
              className={`h-9 px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer whitespace-nowrap transition-colors ${
                autoSnapEnabled
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Magnet className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">{t('Auto-Snap', 'Auto-Snap')}</span>
            </button>
          )}

          <div className="flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 shadow-xs divide-x divide-slate-200 dark:divide-slate-700 overflow-hidden">
            <button
              type="button"
              id="btn-cutter-zoom-in"
              onClick={onZoomIn}
              aria-label={t('Hineinzoomen', 'Zoom in')}
              title={`${t('Hineinzoomen', 'Zoom in')} (+)`}
              className="w-9 h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              id="btn-cutter-zoom-out"
              onClick={onZoomOut}
              aria-label={t('Herauszoomen', 'Zoom out')}
              title={`${t('Herauszoomen', 'Zoom out')} (-)`}
              className="w-9 h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Minus className="w-4 h-4" />
            </button>
            <button
              type="button"
              id="btn-cutter-fit-route"
              onClick={onFitRoute}
              aria-label={t('Route einpassen', 'Fit full route')}
              title={`${t('Gesamte Route einpassen', 'Fit full route')} (F)`}
              className="w-9 h-9 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              id="btn-cutter-shortcuts-help"
              onClick={onToggleShortcutHelp}
              aria-expanded={showShortcutHelp}
              aria-label={t('Tastenkürzel anzeigen', 'Keyboard shortcuts')}
              title={`${t('Tastenkürzel', 'Keyboard shortcuts')} (?)`}
              className={`w-9 h-9 flex items-center justify-center cursor-pointer transition-colors ${
                showShortcutHelp
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Keyboard className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Collapsible Inspector Drawer Toggle (Desktop) */}
          <button
            type="button"
            id="btn-cutter-toggle-drawer"
            onClick={onToggleDrawer}
            aria-expanded={isDrawerOpen}
            aria-label={
              isDrawerOpen
                ? t('Werkzeugleiste einklappen', 'Collapse inspector drawer')
                : t('Werkzeugleiste öffnen', 'Open inspector drawer')
            }
            title={
              isDrawerOpen
                ? t('Panel einklappen', 'Collapse drawer')
                : t('Panel öffnen', 'Open drawer')
            }
            className="hidden lg:flex h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold items-center gap-1.5 shadow-xs cursor-pointer whitespace-nowrap"
          >
            {isDrawerOpen ? (
              <PanelRightClose className="w-4 h-4" />
            ) : (
              <>
                <PanelRightOpen className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>{t('Studio', 'Inspector')}</span>
              </>
            )}
          </button>
        </div>

        {/* Keyboard Shortcuts Popover */}
        {showShortcutHelp && (
          <div
            id="cutter-shortcuts-popover"
            role="dialog"
            aria-label={t('Tastenkürzel im Route Cutter', 'Route Cutter keyboard shortcuts')}
            className="absolute top-14 right-3 z-[450] w-72 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/98 dark:bg-slate-900/98 p-3.5 shadow-lg space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                {t('Tastenkürzel', 'Keyboard Shortcuts')}
              </span>
              <button
                type="button"
                onClick={onToggleShortcutHelp}
                aria-label={t('Schließen', 'Close')}
                className="w-6 h-6 rounded-md flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {shortcuts.map((row) => (
                <div
                  key={row.keys}
                  className="py-1.5 flex items-center justify-between gap-3 text-[11px]"
                >
                  <span className="text-slate-600 dark:text-slate-300">{row.desc}</span>
                  <kbd className="font-mono tabular-nums text-[10px] font-bold px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0">
                    {row.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        )}
      </>
    );
  }
);

CutterMapFloatingTools.displayName = 'CutterMapFloatingTools';
