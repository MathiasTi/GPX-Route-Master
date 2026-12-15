import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X,
  Calendar,
  GitCommit,
  Check,
  Save,
  Sparkles,
  RefreshCw,
  Layers,
  Terminal,
  Wifi,
  WifiOff,
  HardDrive,
  Trash2,
  Command,
  Server,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock,
  Copy
} from 'lucide-react';
import { getApiUrl, apiFetch } from '../utils/api';
import { getSWCacheStats, clearSWTileCache, SWCacheStats } from '../utils/serviceWorker';
import { BrandLogo } from './BrandLogo';

interface AppVersion {
  id: number;
  version: string;
  updated_at: string;
  changelog: string;
}

interface LiveBuildInfo {
  version?: string;
  buildNumber?: number | null;
  commit?: string;
  branch?: string;
  buildTime?: string;
  startedAt?: string;
  runtimeMode?: 'docker' | 'native';
}

interface DeployStatusInfo {
  lastRunAt: string | null;
  outcome: 'deployed' | 'up-to-date' | 'skipped' | 'failed' | 'unknown';
  reason: string;
  detectedMode: string;
  branch: string;
  localCommit: string;
  remoteCommit: string;
  buildNumber: number | null;
  version: string;
  liveVerified: boolean;
  stashedLocalChanges: boolean;
  selfUpdated: boolean;
}

interface AboutModalProps {
  onClose: () => void;
  onVersionUpdated?: (newVersion: string) => void;
}

export const AboutModal: React.FC<AboutModalProps> = ({ onClose, onVersionUpdated }) => {
  const [versions, setVersions] = useState<AppVersion[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Form states
  const [newVersion, setNewVersion] = useState('');
  const [newChangelog, setNewChangelog] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [swStats, setSwStats] = useState<SWCacheStats>({ tileCount: 0, shellCount: 0 });
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [liveBuildInfo, setLiveBuildInfo] = useState<LiveBuildInfo | null>(null);
  const [deployStatus, setDeployStatus] = useState<DeployStatusInfo | null>(null);
  const [isRefreshingBuild, setIsRefreshingBuild] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const fetchSWStats = async () => {
    const stats = await getSWCacheStats();
    setSwStats(stats);
  };

  const handleClearTileCache = async () => {
    setIsClearingCache(true);
    await clearSWTileCache();
    await fetchSWStats();
    setIsClearingCache(false);
  };

  // Fetch versions
  const fetchVersions = async () => {
    setIsLoading(true);
    try {
      const response = await apiFetch(getApiUrl('/api/versions'));
      const data = await response.json();
      if (data.success) {
        setVersions(data.versions);
        if (data.versions.length > 0 && onVersionUpdated) {
          onVersionUpdated(data.versions[0].version);
        }
      } else {
        setError(data.error || 'Fehler beim Laden des Versionsverlaufs.');
      }
    } catch (err: any) {
      setError(err.message || 'Netzwerkfehler beim Abrufen der Versionsdaten.');
    } finally {
      setIsLoading(false);
    }
  };

  const fetchBuildAndDeployDiagnostics = useCallback(async () => {
    setIsRefreshingBuild(true);
    try {
      const [healthRes, deployRes] = await Promise.all([
        apiFetch(getApiUrl('/api/health'), { cache: 'no-store' }).catch(() => null),
        apiFetch(getApiUrl('/api/deploy-status'), { cache: 'no-store' }).catch(() => null)
      ]);

      if (healthRes && healthRes.ok) {
        const data = await healthRes.json();
        if (data && data.status === 'ok') {
          setLiveBuildInfo({
            version: data.version,
            buildNumber: typeof data.buildNumber === 'number' ? data.buildNumber : null,
            commit: data.commit,
            branch: data.branch,
            buildTime: data.buildTime,
            startedAt: data.startedAt,
            runtimeMode: data.runtimeMode === 'docker' ? 'docker' : 'native'
          });
        }
      }

      if (deployRes && deployRes.ok) {
        const deployData = await deployRes.json();
        if (deployData?.success) {
          if (deployData.build) {
            setLiveBuildInfo({
              version: deployData.build.version,
              buildNumber: typeof deployData.build.buildNumber === 'number' ? deployData.build.buildNumber : null,
              commit: deployData.build.commit,
              branch: deployData.build.branch,
              buildTime: deployData.build.buildTime,
              startedAt: deployData.build.startedAt,
              runtimeMode: deployData.build.runtimeMode === 'docker' ? 'docker' : 'native'
            });
          }
          setDeployStatus(deployData.deployStatus || null);
        }
      }
    } catch {
      // keep existing state on transient errors
    } finally {
      setIsRefreshingBuild(false);
    }
  }, []);

  const handleCopyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      setTimeout(() => setCopiedCmd((prev) => (prev === cmd ? null : prev)), 2000);
    } catch {
      // clipboard unavailable in restricted contexts
    }
  };

  useEffect(() => {
    fetchVersions();
    fetchSWStats();
    fetchBuildAndDeployDiagnostics();

    const updateOnline = () => setIsOnline(navigator.onLine);
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    return () => {
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
    };
  }, [fetchBuildAndDeployDiagnostics]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setSuccessMsg(null);

    if (!newVersion.trim()) {
      setSubmitError('Bitte geben Sie eine gültige Versionsnummer ein (z.B. v1.3.1).');
      return;
    }
    if (!newChangelog.trim()) {
      setSubmitError('Bitte geben Sie ein detailliertes Changelog für dieses Update ein.');
      return;
    }

    // Basic semver or format validation helper
    const cleanedVersion = newVersion.replace(/^v/i, '').trim();
    if (!/^\d+\.\d+\.\d+$/.test(cleanedVersion)) {
      setSubmitError('Die Version muss dem Format MAJOR.MINOR.PATCH entsprechen (z.B. 1.3.1).');
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await apiFetch(getApiUrl('/api/versions'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: cleanedVersion, changelog: newChangelog.trim() })
      });
      const data = await response.json();
      if (data.success) {
        setSuccessMsg(`Version v${cleanedVersion} wurde erfolgreich in der SQLite-Datenbank persistiert!`);
        setNewVersion('');
        setNewChangelog('');
        setShowForm(false);
        await fetchVersions();
      } else {
        setSubmitError(data.error || 'Fehler beim Speichern der neuen Version.');
      }
    } catch (err: any) {
      setSubmitError(err.message || 'Verbindung zum Server fehlgeschlagen.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Format timestamp helper
  const formatDate = (dateStr: string) => {
    try {
      const d = new Date(dateStr);
      return d.toLocaleDateString('de-DE', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch (e) {
      return dateStr;
    }
  };

  useEffect(() => {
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
  }, [onClose]);

  return (
    <div 
      className="fixed inset-0 z-[9999] flex items-center justify-center p-2 sm:p-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] bg-slate-950/60 backdrop-blur-xs cursor-pointer" 
      onClick={onClose}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Über GPX Route Master"
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.95 }}
        className="relative w-full max-w-2xl bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 flex flex-col max-h-[calc(100dvh-1rem)] sm:max-h-[85vh] overflow-hidden cursor-default"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/25 gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <BrandLogo size={34} variant="badge" />
            <div className="min-w-0 flex-1">
              <h2 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100 uppercase tracking-wider truncate">
                Über GPX Route Master
              </h2>
              <p className="text-[10px] text-slate-400 dark:text-slate-500 font-bold uppercase tracking-widest truncate">
                System-Versionsverlauf &amp; Updates
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            title="Schließen"
            aria-label="Schließen"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Live Build & Auto-Deploy Diagnostics */}
          <div className="bg-slate-50 dark:bg-slate-950/40 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="p-2 rounded-lg bg-slate-900/5 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-slate-700/70 shrink-0">
                  <Server className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-xs font-black text-slate-900 dark:text-slate-100 uppercase tracking-wider">
                    Live Build &amp; Auto-Deploy Diagnose
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Aktiver Server-Build, erkannte Laufzeitumgebung und Protokoll des letzten Upgrade-Laufs.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={fetchBuildAndDeployDiagnostics}
                disabled={isRefreshingBuild}
                className="p-2 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                title="Live-Build & Deploy-Status neu laden"
                aria-label="Live-Build und Deploy-Status aktualisieren"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingBuild ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* Running build 4-metric hairline grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-slate-200/80 dark:border-slate-800">
                <div className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Version &amp; Build
                </div>
                <div className="mt-1 text-xs font-mono tabular-nums font-black text-slate-900 dark:text-slate-100 truncate">
                  {liveBuildInfo?.version ? `v${liveBuildInfo.version}` : '—'}
                  {typeof liveBuildInfo?.buildNumber === 'number' ? ` · #${liveBuildInfo.buildNumber}` : ''}
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-slate-200/80 dark:border-slate-800">
                <div className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Git Commit
                </div>
                <div className="mt-1 text-xs font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1 truncate">
                  <GitCommit className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">
                    {liveBuildInfo?.commit && liveBuildInfo.commit !== 'unknown' ? liveBuildInfo.commit : '—'}
                  </span>
                </div>
                {liveBuildInfo?.branch && liveBuildInfo.branch !== 'unknown' && (
                  <div className="text-[10px] font-mono text-slate-400 dark:text-slate-500 truncate">
                    {liveBuildInfo.branch}
                  </div>
                )}
              </div>

              <div className="bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-slate-200/80 dark:border-slate-800">
                <div className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Server-Modus
                </div>
                <div className="mt-1 text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                  {liveBuildInfo?.runtimeMode === 'docker' ? 'Docker Container' : 'Native Node'}
                </div>
                <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate">
                  {liveBuildInfo?.runtimeMode === 'docker' ? 'compose / image' : 'systemd / direkt'}
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-slate-200/80 dark:border-slate-800">
                <div className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Build-Zeit
                </div>
                <div className="mt-1 text-[11px] font-mono tabular-nums font-bold text-slate-800 dark:text-slate-200 truncate">
                  {liveBuildInfo?.buildTime
                    ? new Date(liveBuildInfo.buildTime).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })
                    : '—'}
                </div>
                {liveBuildInfo?.startedAt && (
                  <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate">
                    Start: {new Date(liveBuildInfo.startedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}
                  </div>
                )}
              </div>
            </div>

            {/* Last Auto-Deploy Status Block */}
            <div className="bg-white dark:bg-slate-900 rounded-lg border border-slate-200/80 dark:border-slate-800 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold">
                  {deployStatus?.outcome === 'deployed' && (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span className="text-emerald-700 dark:text-emerald-300">Auto-Deploy: Erfolgreich aktualisiert</span>
                    </>
                  )}
                  {deployStatus?.outcome === 'up-to-date' && (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                      <span className="text-slate-800 dark:text-slate-200">Auto-Deploy: Bereits aktuell</span>
                    </>
                  )}
                  {deployStatus?.outcome === 'skipped' && (
                    <>
                      <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span className="text-amber-700 dark:text-amber-300">Auto-Deploy: Übersprungen</span>
                    </>
                  )}
                  {deployStatus?.outcome === 'failed' && (
                    <>
                      <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                      <span className="text-rose-700 dark:text-rose-300">Auto-Deploy: Fehlgeschlagen</span>
                    </>
                  )}
                  {(!deployStatus || deployStatus.outcome === 'unknown') && (
                    <>
                      <Clock className="w-4 h-4 text-slate-400 shrink-0" />
                      <span className="text-slate-600 dark:text-slate-300">Auto-Deploy: Noch kein Lauf protokolliert</span>
                    </>
                  )}
                </div>

                {deployStatus?.lastRunAt && (
                  <span className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                    {new Date(deployStatus.lastRunAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}
                  </span>
                )}
              </div>

              {deployStatus ? (
                <div className="space-y-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                  {deployStatus.reason && (
                    <p className="leading-relaxed">{deployStatus.reason}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                    <span>Modus: {deployStatus.detectedMode}</span>
                    <span>
                      Git: {deployStatus.localCommit}
                      {deployStatus.remoteCommit && deployStatus.remoteCommit !== 'unknown' && deployStatus.remoteCommit !== deployStatus.localCommit
                        ? ` → ${deployStatus.remoteCommit}`
                        : ''}
                    </span>
                    {deployStatus.buildNumber !== null && <span>Build: #{deployStatus.buildNumber}</span>}
                    {deployStatus.stashedLocalChanges && <span>Lokale Änderungen zwischengespeichert</span>}
                    {deployStatus.selfUpdated && <span>Skript selbst aktualisiert</span>}
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Sobald <code className="font-mono text-[10px] text-slate-700 dark:text-slate-300">scripts/auto-deploy.sh</code> auf dem Server läuft (per 05:00-Timer oder manuell), erscheint hier das Ergebnis inklusive eventueller Fehlerursachen.
                </p>
              )}

              {/* Copyable CLI diagnostic commands */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 space-y-1.5">
                <div className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 flex items-center gap-1.5">
                  <Terminal className="w-3 h-3" />
                  <span>Server-Diagnose &amp; manuelles Upgrade (SSH)</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {[
                    { label: 'Diagnose prüfen', cmd: './scripts/auto-deploy.sh --diagnose' },
                    { label: 'Upgrade erzwingen', cmd: './scripts/auto-deploy.sh --force --no-cache' }
                  ].map((item) => {
                    const isCopied = copiedCmd === item.cmd;
                    return (
                      <button
                        key={item.cmd}
                        type="button"
                        onClick={() => handleCopyCommand(item.cmd)}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-slate-50 dark:bg-slate-950/60 hover:bg-slate-100 dark:hover:bg-slate-800/80 border border-slate-200/80 dark:border-slate-800 text-left transition-colors cursor-pointer group"
                        title={`${item.label}: Befehl kopieren`}
                      >
                        <code className="text-[10px] font-mono text-slate-700 dark:text-slate-300 truncate">
                          {item.cmd}
                        </code>
                        {isCopied ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : (
                          <Copy className="w-3 h-3 text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-200 shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Service Worker & Offline Cache Status Card */}
          <div className="bg-slate-50 dark:bg-slate-950/40 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className={`p-2 rounded-lg ${isOnline ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600 dark:text-emerald-400 border border-emerald-200/50 dark:border-emerald-900/40' : 'bg-amber-50 dark:bg-amber-950/30 text-amber-600 dark:text-amber-400 border border-amber-200/50 dark:border-amber-900/40'}`}>
                  {isOnline ? <Wifi className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
                </div>
                <div>
                  <h4 className="text-xs font-black text-slate-800 dark:text-slate-200 uppercase tracking-wider flex items-center gap-2">
                    <span>Offline-Modus & Service Worker</span>
                    <span className={`text-[9px] font-extrabold px-1.5 py-0.5 rounded ${isOnline ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300' : 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'}`}>
                      {isOnline ? 'Online' : 'Offline'}
                    </span>
                  </h4>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400">
                    Kartenkacheln & App-Shell werden automatisch im Browser zwischengespeichert.
                  </p>
                </div>
              </div>
              <button
                onClick={fetchSWStats}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 rounded-lg hover:bg-slate-200/50 dark:hover:bg-slate-800 transition-colors"
                title="Cache-Statistik aktualisieren"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <div className="bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-slate-200/70 dark:border-slate-800 flex items-center gap-2.5">
                <HardDrive className="w-4 h-4 text-blue-500 shrink-0" />
                <div>
                  <div className="text-[10px] text-slate-400 font-bold uppercase">Kartenkacheln Cache</div>
                  <div className="text-xs font-black text-slate-800 dark:text-slate-200">
                    {swStats.tileCount} Kacheln gespeichert
                  </div>
                </div>
              </div>
              <div className="bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-slate-200/70 dark:border-slate-800 flex items-center gap-2.5">
                <Layers className="w-4 h-4 text-indigo-500 shrink-0" />
                <div>
                  <div className="text-[10px] text-slate-400 font-bold uppercase">App Shell Cache</div>
                  <div className="text-xs font-black text-slate-800 dark:text-slate-200">
                    {swStats.shellCount > 0 ? 'Aktiv (Precached)' : 'Bereit'}
                  </div>
                </div>
              </div>
            </div>

            {swStats.tileCount > 0 && (
              <div className="flex justify-end pt-1">
                <button
                  onClick={handleClearTileCache}
                  disabled={isClearingCache}
                  className="px-3 py-1.5 bg-slate-200/70 dark:bg-slate-800 hover:bg-rose-100 dark:hover:bg-rose-950/40 text-slate-700 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 rounded-lg text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Kachelspeicher leeren</span>
                </button>
              </div>
            )}
          </div>

          {/* Keyboard Shortcuts Reference */}
          <div className="bg-slate-50 dark:bg-slate-950/40 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 border border-indigo-200/50 dark:border-indigo-900/40">
                <Command className="w-4 h-4" />
              </div>
              <div>
                <h4 className="text-xs font-black text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                  Tastaturkürzel & Schnelle Navigation
                </h4>
                <p className="text-[10px] text-slate-500 dark:text-slate-400">
                  Effiziente Steuerung für Kartenansichten, Streckenwechsel und Analyse.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-xs">
              <div className="flex items-center justify-between p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-slate-800">
                <span className="text-slate-600 dark:text-slate-300 text-[11px] font-medium">Punkt fokussieren (Pan-to)</span>
                <kbd className="px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded font-mono text-[10px] font-bold shadow-2xs">M</kbd>
              </div>

              <div className="flex items-center justify-between p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-slate-800">
                <span className="text-slate-600 dark:text-slate-300 text-[11px] font-medium">Sichtbare Strecken durchschalten</span>
                <kbd className="px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded font-mono text-[10px] font-bold shadow-2xs">C</kbd>
              </div>

              <div className="flex items-center justify-between p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-slate-800">
                <span className="text-slate-600 dark:text-slate-300 text-[11px] font-medium">Karten-Zoom vergrößern / verkleinern</span>
                <div className="flex items-center gap-1">
                  <kbd className="px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded font-mono text-[10px] font-bold shadow-2xs">+</kbd>
                  <span className="text-slate-400 text-[10px]">/</span>
                  <kbd className="px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded font-mono text-[10px] font-bold shadow-2xs">-</kbd>
                </div>
              </div>

              <div className="flex items-center justify-between p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-slate-800">
                <span className="text-slate-600 dark:text-slate-300 text-[11px] font-medium">Trackpunkte abfahren</span>
                <div className="flex items-center gap-1">
                  <kbd className="px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded font-mono text-[10px] font-bold shadow-2xs">←</kbd>
                  <kbd className="px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded font-mono text-[10px] font-bold shadow-2xs">→</kbd>
                </div>
              </div>

              <div className="flex items-center justify-between p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-slate-800">
                <span className="text-slate-600 dark:text-slate-300 text-[11px] font-medium">Rückgängig (Undo)</span>
                <kbd className="px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded font-mono text-[10px] font-bold shadow-2xs">Ctrl + Z</kbd>
              </div>

              <div className="flex items-center justify-between p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-slate-800">
                <span className="text-slate-600 dark:text-slate-300 text-[11px] font-medium">In Bibliothek speichern</span>
                <kbd className="px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded font-mono text-[10px] font-bold shadow-2xs">Ctrl + S</kbd>
              </div>
            </div>
          </div>

          {/* New version registration button / form */}
          <div className="border border-slate-200 dark:border-slate-800/80 rounded-xl overflow-hidden shadow-2xs">
            <button
              onClick={() => {
                setShowForm(!showForm);
                setSubmitError(null);
                setSuccessMsg(null);
              }}
              className="w-full flex items-center justify-between p-3.5 bg-slate-50 dark:bg-slate-950/25 hover:bg-slate-100 dark:hover:bg-slate-950/50 transition-colors font-semibold text-xs text-slate-700 dark:text-slate-300 uppercase tracking-wider border-b border-slate-100 dark:border-slate-800 cursor-pointer"
            >
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-500" />
                <span>Neue Systemversion persistieren</span>
              </div>
              <span className="text-[10px] bg-blue-50 dark:bg-blue-950/30 text-blue-600 dark:text-blue-400 font-extrabold px-2 py-0.5 rounded-full border border-blue-100 dark:border-blue-900/30">
                {showForm ? 'Schließen' : 'Öffnen'}
              </span>
            </button>

            <AnimatePresence>
              {showForm && (
                <motion.form
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  onSubmit={handleSubmit}
                  className="p-4 bg-white dark:bg-slate-900/60 space-y-4 border-t border-slate-100 dark:border-slate-800/40 overflow-hidden"
                >
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Versionsnummer *
                      </label>
                      <input
                        type="text"
                        value={newVersion}
                        onChange={(e) => setNewVersion(e.target.value)}
                        placeholder="z.B. 1.3.1"
                        className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950/50 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-hidden focus:border-blue-500 dark:focus:border-blue-400 font-semibold transition-all"
                      />
                    </div>
                    <div className="flex items-end text-[10px] text-slate-400 dark:text-slate-500 font-medium pb-2">
                      Verwenden Sie das semantische Versionierungsformat (MAJOR.MINOR.PATCH).
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Changelog / Release Notes *
                    </label>
                    <textarea
                      value={newChangelog}
                      onChange={(e) => setNewChangelog(e.target.value)}
                      placeholder="Tragen Sie hier ein, welche Features, Fehlerbehebungen oder Optimierungen in dieser Version implementiert wurden..."
                      rows={3}
                      className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950/50 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-800 rounded-lg focus:outline-hidden focus:border-blue-500 dark:focus:border-blue-400 leading-relaxed transition-all"
                    />
                  </div>

                  {submitError && (
                    <p className="text-[10px] text-red-600 dark:text-red-400 font-bold bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900/40 p-2.5 rounded-lg">
                      ⚠️ {submitError}
                    </p>
                  )}

                  <div className="flex justify-end pt-2">
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-black uppercase tracking-wider flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs disabled:opacity-50"
                    >
                      {isSubmitting ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      <span>In SQLite persistieren</span>
                    </button>
                  </div>
                </motion.form>
              )}
            </AnimatePresence>
          </div>

          {successMsg && (
            <div className="p-3 bg-green-50 dark:bg-emerald-950/20 border border-green-200 dark:border-green-900/40 text-green-700 dark:text-green-400 rounded-xl text-xs font-semibold flex items-center gap-2 shadow-2xs">
              <Check className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Version history list */}
          <div className="space-y-3.5">
            <h4 className="text-[10px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-widest flex items-center gap-1">
              <GitCommit className="w-4 h-4 text-blue-500" />
              <span>Datenbank-Versionsverlauf</span>
            </h4>

            {isLoading ? (
              <div className="flex flex-col items-center justify-center py-10 space-y-2">
                <RefreshCw className="w-6 h-6 text-blue-500 animate-spin" />
                <p className="text-[11px] text-slate-400 font-semibold">Lade Versionshistorie aus SQLite...</p>
              </div>
            ) : error ? (
              <p className="text-xs text-red-500 italic py-4">{error}</p>
            ) : versions.length === 0 ? (
              <p className="text-xs text-slate-400 italic py-4">Keine Versionsdaten gefunden.</p>
            ) : (
              <div className="relative border-l-2 border-slate-100 dark:border-slate-800 ml-2.5 pl-5 space-y-6 py-2">
                {versions.map((ver, idx) => (
                  <div key={ver.id || idx} className="relative">
                    {/* Circle bullet */}
                    <span className="absolute -left-[27px] top-0.5 w-3 h-3 rounded-full bg-blue-500 dark:bg-blue-400 border-2 border-white dark:border-slate-900 ring-4 ring-blue-500/10 shadow-sm" />

                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-black text-slate-900 dark:text-slate-100 font-mono">
                          v{ver.version}
                        </span>
                        {idx === 0 && (
                          <span className="text-[8px] bg-emerald-50 dark:bg-emerald-950/25 text-emerald-600 dark:text-emerald-400 font-extrabold px-1.5 py-0.5 rounded border border-emerald-200 dark:border-emerald-900/30 uppercase tracking-wider">
                            Aktuell aktiv
                          </span>
                        )}
                        <span className="text-[10px] text-slate-400 dark:text-slate-500 font-semibold flex items-center gap-1">
                          <Calendar className="w-3 h-3" />
                          {formatDate(ver.updated_at)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed font-medium">
                        {ver.changelog}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/20 flex flex-col sm:flex-row justify-between items-center text-[10px] text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wide gap-2">
          <span>Persistenz: SQLite (data/gpx_library.db)</span>
          {(() => {
            const bDate = (typeof process !== 'undefined' && process.env && (process.env as any).VITE_BUILD_DATE) || '';
            const buildTag = [
              liveBuildInfo?.version ? `v${liveBuildInfo.version}` : null,
              typeof liveBuildInfo?.buildNumber === 'number' ? `#${liveBuildInfo.buildNumber}` : null,
              liveBuildInfo?.commit && liveBuildInfo.commit !== 'unknown' ? liveBuildInfo.commit : null
            ].filter(Boolean).join(' · ');
            return buildTag || bDate ? (
              <span className="font-mono tabular-nums text-[9.5px] normal-case">
                {buildTag || `build: ${bDate}`}
              </span>
            ) : null;
          })()}
          <span>© 2026 GPX Route Master</span>
        </div>
      </motion.div>
    </div>
  );
};
