import Database from 'better-sqlite3';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { calculateDistance, calculateSurfaceStatsFromPoints, hydratePointsWithSurface } from './gpxUtils';
import { resolveActivityCountry, normalizeCountryLabel } from './countryLookup';

// Store the SQLite database file in a data directory for clean docker volume persistence
const dbDir = path.join(process.cwd(), 'data');
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}
const dbPath = path.join(dbDir, 'gpx_library.db');

export let db: Database.Database;

export function getDb(): Database.Database {
  return db;
}

function configureDbPragmas(database: Database.Database): void {
  try {
    database.pragma('journal_mode = WAL');
    database.pragma('synchronous = NORMAL');
    database.pragma('busy_timeout = 5000');
    database.pragma('temp_store = MEMORY');
    database.pragma('cache_size = -64000');
    database.pragma('mmap_size = 268435456');
  } catch (err: any) {
    console.warn('[SQLite PRAGMA] Warning configuring performance pragmas:', err.message);
  }
}

function purgeDatabaseFiles(): void {
  const exts = ['', '-wal', '-shm'];
  const timestamp = Date.now();
  for (const ext of exts) {
    const p = dbPath + ext;
    if (fs.existsSync(p)) {
      const backupPath = `${dbPath}.corrupt_${timestamp}${ext}`;
      try {
        fs.renameSync(p, backupPath);
        console.warn(`[Self-Healing] Archived corrupted SQLite file: ${p} -> ${backupPath}`);
      } catch {
        try {
          fs.unlinkSync(p);
          console.warn(`[Self-Healing] Deleted corrupted SQLite file: ${p}`);
        } catch (e: any) {
          console.error(`[Self-Healing] Failed to remove corrupt file ${p}:`, e.message);
        }
      }
    }
  }
}

export function verifyDatabaseIntegrity(database: Database.Database): boolean {
  try {
    const res = database.pragma('quick_check') as Array<{ quick_check: string }>;
    if (!res || res.length === 0 || res[0].quick_check !== 'ok') {
      console.warn('[SQLite Integrity] quick_check detected database corruption:', res);
      return false;
    }
    const hasTracks = database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tracks'").get();
    if (hasTracks) {
      database.prepare("SELECT COUNT(*) FROM tracks").get();
    }
    return true;
  } catch (err: any) {
    console.warn('[SQLite Integrity] Database integrity check failed:', err.message);
    return false;
  }
}

export function recoverCorruptDatabase(): Database.Database {
  console.warn('[Self-Healing] Recovering corrupt SQLite database...');
  try {
    if (db && db.open) {
      db.close();
    }
  } catch {}

  purgeDatabaseFiles();

  db = new Database(dbPath);
  configureDbPragmas(db);
  runInitDbStatements();
  console.log('[Self-Healing] Database recovery complete and verified healthy.');
  return db;
}

export function executeWithCorruptionRecovery<T>(operation: () => T): T {
  try {
    return operation();
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    const isCorrupt = msg.includes('malformed') || msg.includes('corrupt') || err?.code === 'SQLITE_CORRUPT';
    if (isCorrupt) {
      console.error('[Self-Healing] SQLite corruption detected during operation. Triggering auto-recovery:', err.message);
      recoverCorruptDatabase();
      return operation();
    }
    throw err;
  }
}

function openAndVerifyDb(): Database.Database {
  let tempDb: Database.Database | null = null;
  try {
    if (fs.existsSync(dbPath)) {
      tempDb = new Database(dbPath);
      configureDbPragmas(tempDb);
      if (!verifyDatabaseIntegrity(tempDb)) {
        throw new Error('Database file is corrupt according to integrity verification.');
      }
      return tempDb;
    }
  } catch (err: any) {
    console.error("CRITICAL DATABASE CORRUPTION DETECTED during opening/verification:", err.message);
    if (tempDb) {
      try {
        tempDb.close();
      } catch {}
      tempDb = null;
    }
    purgeDatabaseFiles();
  }

  const freshDb = new Database(dbPath);
  configureDbPragmas(freshDb);
  return freshDb;
}

db = openAndVerifyDb();
try {
  ensureCoreSchema();
} catch {}

export function closeDb(): void {
  try {
    if (db && db.open) {
      db.close();
      console.log('[SQLite] Connection cleanly closed.');
    }
  } catch (e: any) {
    console.error('[SQLite] Error during closeDb:', e.message);
  }
}

export interface DbTrackRecord {
  id: string;
  name: string;
  distance: number;
  ascent: number;
  descent: number;
  duration?: number;
  activity_type?: string;
  description?: string;
  tags?: string;
  date_created?: string;
  original_filename?: string;
  points_json: string;
  power_stats_json?: string;
  surface_stats_json?: string;
  climbs_json?: string;
  max_slope?: number;
  color?: string;
  has_timestamps?: number;
  raw_file_json?: string;
  country?: string;
  tour_group?: string;
  added_at?: number;
}

export function initDb() {
  try {
    if (!verifyDatabaseIntegrity(db)) {
      throw new Error("Database failed integrity check during initDb.");
    }
    runInitDbStatements();
  } catch (err: any) {
    console.error("CRITICAL DATABASE CORRUPTION DETECTED during execution/init:", err.message);
    recoverCorruptDatabase();
  }
}

function ensureCoreSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tracks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      distance REAL NOT NULL,
      ascent REAL NOT NULL,
      descent REAL NOT NULL,
      duration REAL,
      activity_type TEXT,
      description TEXT,
      tags TEXT,
      date_created TEXT,
      points_json TEXT NOT NULL,
      power_stats_json TEXT,
      surface_stats_json TEXT,
      climbs_json TEXT,
      original_filename TEXT,
      max_slope REAL,
      color TEXT,
      has_timestamps INTEGER,
      raw_file_json TEXT,
      user_id TEXT DEFAULT 'default'
    )
  `);

  // Create tables for Garmin Health Data
  db.exec(`
    CREATE TABLE IF NOT EXISTS garmin_sleep (
      date TEXT PRIMARY KEY,
      duration REAL,
      deep REAL,
      light REAL,
      rem REAL,
      awake REAL
    );
    CREATE TABLE IF NOT EXISTS garmin_weight (
      date TEXT PRIMARY KEY,
      weight REAL,
      bmi REAL,
      body_fat REAL
    );
    CREATE TABLE IF NOT EXISTS garmin_stress (
      date TEXT PRIMARY KEY,
      avg_stress REAL
    );
    CREATE TABLE IF NOT EXISTS garmin_rhr (
      date TEXT PRIMARY KEY,
      rhr REAL
    );
    CREATE TABLE IF NOT EXISTS garmin_steps (
      date TEXT PRIMARY KEY,
      steps INTEGER,
      calories REAL,
      distance REAL
    );
    CREATE TABLE IF NOT EXISTS garmin_activities (
      id TEXT PRIMARY KEY,
      name TEXT,
      type TEXT,
      date TEXT,
      distance REAL,
      duration REAL,
      ascent REAL,
      descent REAL,
      calories REAL,
      avg_hr REAL,
      description TEXT,
      location TEXT,
      points_json TEXT,
      user_id TEXT
    );

    CREATE TABLE IF NOT EXISTS app_version (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version TEXT NOT NULL UNIQUE,
      updated_at TEXT NOT NULL,
      changelog TEXT
    );
    CREATE TABLE IF NOT EXISTS user_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_settings_scoped (
      user_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
      PRIMARY KEY (user_id, key)
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      email TEXT NOT NULL,
      name TEXT NOT NULL,
      avatar_url TEXT,
      created_at TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
      last_login_at TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
      UNIQUE(provider, provider_id)
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS surface_analysis_cache (
      route_hash TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      coverage_pct INTEGER NOT NULL,
      surfaces_json TEXT NOT NULL,
      stats_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);

  // Run graceful schema migrations on existing database tables
  try {
    db.exec(`ALTER TABLE tracks ADD COLUMN max_slope REAL`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE tracks ADD COLUMN color TEXT`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE tracks ADD COLUMN has_timestamps INTEGER`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE tracks ADD COLUMN raw_file_json TEXT`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE tracks ADD COLUMN user_id TEXT DEFAULT 'default'`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE tracks ADD COLUMN country TEXT DEFAULT ''`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE tracks ADD COLUMN tour_group TEXT DEFAULT ''`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE tracks ADD COLUMN added_at INTEGER`);
  } catch (e) {}
  try {
    db.exec(`UPDATE tracks SET added_at = rowid * 1000 WHERE added_at IS NULL OR added_at <= 0`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE garmin_activities ADD COLUMN description TEXT`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE garmin_activities ADD COLUMN location TEXT`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE garmin_activities ADD COLUMN points_json TEXT`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE garmin_activities ADD COLUMN user_id TEXT DEFAULT 'default'`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE garmin_activities ADD COLUMN country TEXT DEFAULT ''`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE garmin_sleep ADD COLUMN user_id TEXT DEFAULT 'default'`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE garmin_weight ADD COLUMN user_id TEXT DEFAULT 'default'`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE garmin_stress ADD COLUMN user_id TEXT DEFAULT 'default'`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE garmin_rhr ADD COLUMN user_id TEXT DEFAULT 'default'`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE garmin_steps ADD COLUMN user_id TEXT DEFAULT 'default'`);
  } catch (e) {}

  // Backfill NULL user_id values to 'default'
  try {
    db.exec(`UPDATE tracks SET user_id = 'default' WHERE user_id IS NULL OR user_id = ''`);
    db.exec(`UPDATE garmin_activities SET user_id = 'default' WHERE user_id IS NULL OR user_id = ''`);
    db.exec(`UPDATE garmin_sleep SET user_id = 'default' WHERE user_id IS NULL OR user_id = ''`);
    db.exec(`UPDATE garmin_weight SET user_id = 'default' WHERE user_id IS NULL OR user_id = ''`);
    db.exec(`UPDATE garmin_stress SET user_id = 'default' WHERE user_id IS NULL OR user_id = ''`);
    db.exec(`UPDATE garmin_rhr SET user_id = 'default' WHERE user_id IS NULL OR user_id = ''`);
    db.exec(`UPDATE garmin_steps SET user_id = 'default' WHERE user_id IS NULL OR user_id = ''`);
  } catch (e) {}

  // Materialized metadata-only catalog table + FTS5 full-text index for sub-millisecond queries
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS activities_catalog (
        key TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        raw_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        raw_type TEXT NOT NULL,
        activity_category TEXT NOT NULL,
        timestamp_iso TEXT NOT NULL,
        timestamp_sort TEXT NOT NULL,
        month_key TEXT NOT NULL,
        country TEXT NOT NULL DEFAULT '',
        distance_km REAL NOT NULL DEFAULT 0,
        ascent_m REAL NOT NULL DEFAULT 0,
        descent_m REAL NOT NULL DEFAULT 0,
        duration_sec REAL NOT NULL DEFAULT 0,
        avg_hr REAL,
        calories REAL,
        location TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '',
        original_filename TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT '#3b82f6',
        has_gps INTEGER NOT NULL DEFAULT 0
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS activities_catalog_fts USING fts5(
        key UNINDEXED,
        user_id UNINDEXED,
        name,
        location,
        country,
        description,
        tags,
        original_filename,
        raw_type,
        tokenize='trigram case_sensitive 0'
      );
    `);
  } catch (e) {
    console.error('Failed to create activities_catalog / FTS5 schema:', e);
  }

  // Create performance indexes to speed up name, description, location, country, month, and catalog searches
  try {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_garmin_activities_name ON garmin_activities(name)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_garmin_activities_description ON garmin_activities(description)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_garmin_activities_location ON garmin_activities(location)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_garmin_activities_country ON garmin_activities(country)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_garmin_activities_date ON garmin_activities(date)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_garmin_activities_type ON garmin_activities(type)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_garmin_activities_user_id ON garmin_activities(user_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_garmin_activities_user_date ON garmin_activities(user_id, date DESC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_garmin_activities_user_type_dist ON garmin_activities(user_id, type, distance)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_tracks_name ON tracks(name)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_tracks_description ON tracks(description)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_tracks_country ON tracks(country)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_tracks_user_id ON tracks(user_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_tracks_user_date ON tracks(user_id, date_created DESC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_tracks_user_type_dist ON tracks(user_id, activity_type, distance)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_ac_user_sort ON activities_catalog(user_id, timestamp_sort DESC, name COLLATE NOCASE ASC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_ac_user_country_sort ON activities_catalog(user_id, country, timestamp_sort DESC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_ac_user_month_sort ON activities_catalog(user_id, month_key, timestamp_sort DESC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_ac_user_source_sort ON activities_catalog(user_id, source, timestamp_sort DESC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_ac_user_cat_dist ON activities_catalog(user_id, activity_category, distance_km)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_ac_user_gps_sort ON activities_catalog(user_id, has_gps, timestamp_sort DESC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_ac_source_raw ON activities_catalog(source, raw_id, user_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id ON auth_sessions(user_id)`);
  } catch (e) {
    console.error('Failed to create database indexes:', e);
  }
}

function runInitDbStatements() {
  ensureCoreSchema();

  // Seed with initial versions if empty
  try {
    const row = db.prepare('SELECT COUNT(*) as count FROM app_version').get() as { count: number };
    if (row.count === 0) {
      const stmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      stmt.run('1.0.0', '2026-05-15T10:00:00.000Z', 'Initial release of GPX Route Master featuring GPX parsing, route metrics visualization, elevation profiling, and Leaflet interactive maps.');
      stmt.run('1.1.0', '2026-06-10T14:30:00.000Z', 'Added Garmin SQLite health database imports, including sleep, weight, stress levels, resting heart rate, and step tracking metrics.');
      stmt.run('1.2.0', '2026-06-28T09:15:00.000Z', 'Integrated smart fallback engine to auto-generate virtual routes for activities lacking native GPS coordinates, maintaining beautiful layout continuity.');
      stmt.run('1.3.0', '2026-07-02T12:00:00.000Z', 'Added SQLite path query extraction for activity_path tables containing JSON path_json fields, preventing circular rendering and standardizing coordinates.');
    }

    // Always ensure the latest minor version representing this update (v1.3.2) is present
    const checkStmt = db.prepare('SELECT COUNT(*) as count FROM app_version WHERE version = ?');
    const hasV131 = (checkStmt.get('1.3.1') as { count: number }).count > 0;
    if (!hasV131) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('1.3.1', '2026-07-12T00:00:00.000Z', 'Added dynamic build date and time tracking with automatic versioning for continuous deployment transparency.');
    }
    const hasV132 = (checkStmt.get('1.3.2') as { count: number }).count > 0;
    if (!hasV132) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('1.3.2', new Date().toISOString(), 'Performance-Optimierung: Automatische adaptive GPS-Punkt-Downsampling-Technik für extrem große SQLite-Datenbanken integriert, um V8-Limitierungen ("Invalid string length") vollständig zu verhindern und RAM-Auslastung um bis zu 90% zu reduzieren.');
    }
    
    const hasV244 = (checkStmt.get('2.4.4') as { count: number }).count > 0;
    if (!hasV244) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.4.4', '2026-08-14T00:00:00.000Z', 'Startup Track Framing & Weather Engine: Added automatic camera focus to first workspace track on app startup; built multi-point route weather forecasting (Start, Summit, End) with Open-Meteo live API integration, quick date presets, and offline climate simulation fallback.');
    }

    const hasV261 = (checkStmt.get('2.6.1') as { count: number }).count > 0;
    if (!hasV261) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.6.1', '2026-08-16T00:00:00.000Z', 'Intensive Analysis Modal Lifecycle & AnimatePresence Fix: Standardized motion container animation, resolved React 19 dispatcher hook issue, added Escape shortcut and body scroll locking, and corrected marker label schema.');
    }

    const hasV271 = (checkStmt.get('2.7.1') as { count: number }).count > 0;
    if (!hasV271) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.7.1', '2026-08-17T00:00:00.000Z', 'Steigungs- & Gipfel-Anomalieerkennung: Visuelle Warnungen und Diagnose-Overlays für physikalisch unmögliche Steigungssprünge, barometrische Höhenfehler und fehlerhafte Gipfelkraxler direkt im Höhenprofil.');
    }

    const hasV272 = (checkStmt.get('2.7.2') as { count: number }).count > 0;
    if (!hasV272) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.7.2', '2026-08-18T00:00:00.000Z', 'Elevation Anomaly Auto-Repair & Savitzky-Golay Filtering: 1-Click-Korrektur für Steigungsklippen und falsche Gipfelnadeln sowie konfigurierbare gipfelerhaltende Höhenfilterung (Leicht/Mittel/Alpin).');
    }

    const hasV273 = (checkStmt.get('2.7.3') as { count: number }).count > 0;
    if (!hasV273) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.7.3', '2026-08-18T00:00:00.000Z', 'Intensive Streckenanalyse: Vollständige Anstiegs- & Bergwertungs-Integration (Kategorien, VAM, Watt- & Zeitprognosen, interaktiver Kartenzentrierung) und Behebung des Z-Index-Overlays.');
    }

    const hasV274 = (checkStmt.get('2.7.4') as { count: number }).count > 0;
    if (!hasV274) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.7.4', '2026-08-18T00:00:00.000Z', 'Farbige Anstiegsmarkierung im Höhenprofil: Visuelle Hervorhebung identifizierter Bergwertungen mittels farbkodierter ReferenceAreas (HC/Kat 1-4), synchronisiertem Hover-Tooltip, Schnellwahl-Chips und interaktivem Climb-Highlighting.');
    }

    const hasV275 = (checkStmt.get('2.7.5') as { count: number }).count > 0;
    if (!hasV275) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.7.5', '2026-08-18T00:00:00.000Z', 'Real-World Reference Benchmark Test Suite & Scientific Validation: Umfassende automatisierte Testabdeckung für weltbekannte Monumentalanstiege (Alpe d\'Huez, Passo dello Stelvio, Col de la Madeleine), standardisierte Bergpass-Kategorisierungen (HC / Kat 1–4), geodätische Haversine-Distanzen und aerodynamische Leistungsmodelle.');
    }

    const hasV276 = (checkStmt.get('2.7.6') as { count: number }).count > 0;
    if (!hasV276) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.7.6', '2026-08-18T00:00:00.000Z', 'Security Hardening & Comprehensive Vulnerability Audit: Umfassende Absicherung aller REST-Endpunkte, Dateipfad-Validierung (Path Traversal & Whitelist), Prototype Pollution Schutz in Settings & SQLite-Queries, bereinigte CORS- und Security-Header (X-Content-Type-Options, Referrer-Policy, Permissions-Policy), JSON-Fehler-Handler und dedizierte Sicherheits-Regressionstests.');
    }

    const hasV277 = (checkStmt.get('2.7.7') as { count: number }).count > 0;
    if (!hasV277) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.7.7', '2026-08-18T00:00:00.000Z', '3D-Terrain Hover-Preview & Instantaneous Slope HUD: Nahtlos in die Seitenleiste integrierte 3D-Relief-Vorschau mit MapLibre GL Raster-DEM, die synchron beim Überfahren des Höhenprofils mit der Maus aktualisiert wird, inklusive Echtzeit-Anzeige von momentaner Steigung (farbkodiert), Höhe ü.NN, Kompass-Richtung, Distanz und Sensor-Telemetrie.');
    }

    const hasV278 = (checkStmt.get('2.7.8') as { count: number }).count > 0;
    if (!hasV278) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.7.8', '2026-08-20T00:00:00.000Z', 'Sport-Metriken & Trainingswissenschaftliches Glossar: Umfassendes Nachschlagewerk für Leistungs- und Physiologiemetriken (VAM, TSS, FTP, NP, IF, VI, CTL/ATL/TSB, VO2max, EF, Pw:HR Decoupling, Climb Categories HC-4, kJ/kcal) mit mathematischen Formeln, Referenz-Skalen, Praxistipps und 4 interaktiven Simulatoren (VAM-, TSS-, Pacing- und Bergwertungs-Rechner).');
    }

    const hasV279 = (checkStmt.get('2.7.9') as { count: number }).count > 0;
    if (!hasV279) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.7.9', '2026-08-22T00:00:00.000Z', 'Tastaturkürzel-Übersicht & Accessibility-Modal: Interaktives Shortcuts-Modal (Taste ? oder F1) mit Kategoriefilterung und Schnellsuche zur einfachen Entdeckung von Tastenkombinationen wie C (Strecken durchwechseln), M (auf Punkt zentrieren), 3 (3D-Gelände), F (Flugmodus), G (Glossar), Pfeiltasten zur Punktnavigation und Schnellzugriff-Buttons in Sidebar und Karte.');
    }

    const hasV280 = (checkStmt.get('2.8.0') as { count: number }).count > 0;
    if (!hasV280) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.8.0', new Date().toISOString(), 'Workspace Summary Dashboard & Multi-Track Aggregation: Interaktive Gesamtübersicht aller im Workspace sichtbaren Strecken mit kumulierter Gesamtdistanz, Gesamtaufstieg/-abstieg, Netto-Höhenmeter, berechneter Gesamtdauer, Kalorienverbrauch, Min/Max-Gipfelhöhe, 1-Click Bounding-Box Kamera-Fokus (Fit to View), globaler Strecken-Sichtbarkeitsschaltung (Alle Ein/Aus) und interaktivem HUD-Karten-Overlay (Taste D).');
    }

    const hasV281 = (checkStmt.get('2.8.1') as { count: number }).count > 0;
    if (!hasV281) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.8.1', new Date().toISOString(), 'GPX-Touren-Bibliothek & Touren-Seeding: Integrierte Sammlung kuratierter GPX-Referenzrouten (Alpe d’Huez, Stilfser Joch, Col du Tourmalet, Isar-Radweg, Feldberg-Gravel, Berlin Marathon, Sa Calobra, Eibsee-Trailrun) mit detaillierten Höhenprofilen, Anstiegssegmenten, Telemetrie und Untergrundanalysen. 1-Klick Workspace-zu-Bibliothek Sicherung und Touren-Wiederherstellung.');
    }

    const hasV290 = (checkStmt.get('2.9.0') as { count: number }).count > 0;
    if (!hasV290) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.9.0', '2026-09-01T00:00:00.000Z', 'Zugangsschutz & Mandantentrennung: Passwortgeschützte Sitzungen, CSRF-Absicherung und isolierte Speicherung für GPX-Bibliothek, Garmin-Aktivitäten, Gesundheitsdaten und Nutzereinstellungen.');
    }

    const hasV2100 = (checkStmt.get('2.10.0') as { count: number }).count > 0;
    if (!hasV2100) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.10.0', '2026-11-15T00:00:00.000Z', 'Dual-Sport Trainingsberatung (Laufen & Radfahren) & UI-Optimierung: Getrennte Running- und Cycling-Coach-Karten, 7/14-Tage Belastungs- und Erholungsanalyse, Aero-Decoupling, konkrete Pace-/Watt-/HF-Ziele sowie verbesserte mobile Navigation.');
    }

    const hasV2110 = (checkStmt.get('2.11.0') as { count: number }).count > 0;
    if (!hasV2110) {
      const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
      insertStmt.run('2.11.0', new Date().toISOString(), 'Auto-Deploy Härtung, automatische Build-Nummer & Upgrade-Diagnose: Automatisch hochzählende Git-Build-Nummer (#N) und Live-Commit in Sidebar & Über-Dialog, sichere Selbst-Updates und Auto-Stash im Deploy-Skript, intelligente Docker/Native-Erkennung sowie persistierter Auto-Deploy-Status.');
    }

    // Auto-record current package.json version once if a newer release is deployed
    try {
      const pkgPath = path.join(process.cwd(), 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const pkgVer = typeof pkg?.version === 'string' ? pkg.version.trim() : '';
        if (/^\d+\.\d+\.\d+$/.test(pkgVer)) {
          const hasCurrent = (checkStmt.get(pkgVer) as { count: number }).count > 0;
          if (!hasCurrent) {
            const insertStmt = db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
            insertStmt.run(pkgVer, new Date().toISOString(), `Automatisch registriertes Release v${pkgVer}.`);
          }
        }
      }
    } catch {
      // ignore package.json read errors
    }
  } catch (e) {
    console.error('Failed to seed app versions:', e);
  }

  // Ensure surface stats and point surfaces for ALL tracks in database
  try {
    const allTracks = db.prepare(`SELECT id, name, distance, activity_type, points_json, surface_stats_json FROM tracks`).all() as any[];
    for (const rt of allTracks) {
      let pts: any[] = [];
      try {
        pts = JSON.parse(rt.points_json || '[]');
      } catch (e) {
        continue;
      }
      if (!pts || pts.length === 0) continue;

      let surfaceStats: any[] = [];
      try {
        if (rt.surface_stats_json) surfaceStats = JSON.parse(rt.surface_stats_json);
      } catch (e) {}

      let needsUpdate = false;
      const calculated = calculateSurfaceStatsFromPoints(pts);

      if (calculated.length > 0) {
        if (JSON.stringify(calculated) !== JSON.stringify(surfaceStats)) {
          surfaceStats = calculated;
          needsUpdate = true;
        }
      }

      // Check if any point lacks surface property
      const missingPointSurface = pts.some((p: any) => !p.surface);
      if (missingPointSurface && surfaceStats && surfaceStats.length > 0) {
        hydratePointsWithSurface(pts, surfaceStats, rt.distance);
        needsUpdate = true;
      }

      if (needsUpdate) {
        db.prepare(`UPDATE tracks SET surface_stats_json = ?, points_json = ? WHERE id = ?`).run(JSON.stringify(surfaceStats), JSON.stringify(pts), rt.id);
      }
    }
  } catch (e) {
    console.error('Error auto-sanitizing road track surface stats:', e);
  }

  // Purge legacy predefined/curated alpine sample tours without touching user GPX uploads or Garmin activities
  try {
    const purgedCount = purgeCuratedSampleTours();
    if (purgedCount > 0) {
      console.log(`[DB Migration] Purged ${purgedCount} predefined sample tour record(s) from database.`);
    }
  } catch (e) {
    console.error('Error purging predefined sample tours:', e);
  }

  // One-time backfill migration (2.9.2): Remove 2-point Garmin seed stubs so straight-line stubs are not treated as GPS tracks
  try {
    const checkMigration = db.prepare('SELECT COUNT(*) as count FROM app_version WHERE version = ?');
    const hasV292 = (checkMigration.get('2.9.2') as { count: number }).count > 0;
    if (!hasV292) {
      const repairedStubs = repairGarminSeedPointStubs();
      if (repairedStubs > 0) {
        console.log(
          `[DB Migration 2.9.2] Cleared ${repairedStubs} 2-point Garmin GPS seed stub(s) so full FIT routes can be synced cleanly.`
        );
      }
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.9.2',
        new Date().toISOString(),
        'Cleared 2-point Garmin seed stubs from points_json so straight-line endpoint stubs are never rendered as GPS tracks.'
      );
    }

    const hasV293 = (checkMigration.get('2.9.3') as { count: number }).count > 0;
    if (!hasV293) {
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.9.3',
        new Date().toISOString(),
        'Eigene Fitness & Gesundheit Seite, Git-Schutz für lokale SQLite-Datenbanken (.gitignore + Auto-Erstellung), Garmin 2-Punkte-Stub-Fix & lokales Start-Skript (start-local.sh).'
      );
    }

    const hasV294 = (checkMigration.get('2.9.4') as { count: number }).count > 0;
    if (!hasV294) {
      const repairedStubs = repairGarminSeedPointStubs();
      if (repairedStubs > 0) {
        console.log(
          `[DB Migration 2.9.4] Cleared ${repairedStubs} timestamped 2-point Garmin GPS seed stub(s) so straight-line stubs are never rendered on the map.`
        );
      }
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.9.4',
        new Date().toISOString(),
        'Fix map polyline oversimplification on dense FIT tracks, reject timestamped 2-point straight-line stubs & GPS spikes, and honor FIT sport metadata.'
      );
    }

    const hasV2100 = (checkMigration.get('2.10.0') as { count: number }).count > 0;
    if (!hasV2100) {
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.10.0',
        new Date().toISOString(),
        'Multi-Methoden FTP-Berechnung & Feldtest-Rechner, Garmin-Athletenwerte-Download, ganzheitlicher adaptiver Trainingsplan (Athlet, Last & Vitaldaten), tägliche Trainingsempfehlung mit Intensitätssteuerung, nativer binärer Garmin .FIT-Workout-Export & verifizierbares Auto-Deploy.'
      );
    }
  } catch (e) {
    console.error('Failed to run 2.9.2 Garmin seed stub cleanup migration:', e);
  }

  // One-time backfill migration (2.9.1): Repair stored import-date fallbacks (e.g. Pottrunde) from GPS/metadata timestamps
  try {
    const checkMigration = db.prepare('SELECT COUNT(*) as count FROM app_version WHERE version = ?');
    const hasV291 = (checkMigration.get('2.9.1') as { count: number }).count > 0;
    if (!hasV291) {
      const repairResult = repairStoredActivityDates();
      if (repairResult.repairedTracks > 0 || repairResult.repairedGarmin > 0) {
        console.log(
          `[DB Migration 2.9.1] Repaired stored activity dates: ${repairResult.repairedTracks} library track(s), ${repairResult.repairedGarmin} Garmin activity(s).`
        );
      }
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.9.1',
        new Date().toISOString(),
        'Authentic Activity Timestamp Preservation & DB Date Repair: Preserves original GPX/FIT timestamps on import, backfills historical import-date rows from GPS/metadata timestamps, and isolates GPS-less tracks from 2D/3D maps.'
      );
    }
  } catch (e) {
    console.error('Failed to run 2.9.1 activity date repair migration:', e);
  }

  // One-time backfill migration (2.9.2): Backfill offline countries, build materialized activities_catalog + FTS5 index, and optimize SQLite
  try {
    const checkMigration = db.prepare('SELECT COUNT(*) as count FROM app_version WHERE version = ?');
    const hasV292 = (checkMigration.get('2.9.2') as { count: number }).count > 0;
    if (!hasV292) {
      const rebuilt = rebuildActivitiesCatalog();
      console.log(
        `[DB Migration 2.9.2] Built indexed activities_catalog + FTS5 (${rebuilt.indexedCount} entries, ${rebuilt.countriesResolved} countries resolved).`
      );
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.9.2',
        new Date().toISOString(),
        'SQLite Speed Engine & Country/Month Querying: Added materialized activities_catalog index table, FTS5 full-text search, memory-mapped PRAGMAs, and fast offline Country resolution.'
      );
    }
  } catch (e) {
    console.error('Failed to run 2.9.2 catalog/FTS5 migration:', e);
  }

  // One-time country-refresh migration (2.9.4-country-refresh): Re-resolve GPS countries with refined Alpine/border polygons & multi-point sampling
  try {
    const checkCountryRefresh = db.prepare('SELECT COUNT(*) as count FROM app_version WHERE version = ?');
    const hasCountryRefresh = (checkCountryRefresh.get('2.9.4-country-refresh') as { count: number }).count > 0;
    if (!hasCountryRefresh) {
      const rebuilt = rebuildActivitiesCatalog(undefined, { recomputeFromGps: true });
      console.log(
        `[DB Migration 2.9.4] Refreshed catalog countries (${rebuilt.indexedCount} entries, ${rebuilt.countriesResolved} countries updated).`
      );
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.9.4-country-refresh',
        new Date().toISOString(),
        'Refined Austria/Alpine border polygons and multi-point GPS sampling for accurate country detection.'
      );
    }
  } catch (e) {
    console.error('Failed to run 2.9.4 country-refresh migration:', e);
  }

  // One-time deduplication migration (2.9.5-dedup-garmin-tracks): Remove redundant garmin-fit-* entries in tracks that duplicate garmin_activities
  try {
    const checkDedup = db.prepare('SELECT COUNT(*) as count FROM app_version WHERE version = ?');
    const hasDedup = (checkDedup.get('2.9.5-dedup-garmin-tracks') as { count: number }).count > 0;
    if (!hasDedup) {
      const dupTracks = db
        .prepare(`SELECT id, user_id FROM tracks WHERE id LIKE 'garmin-fit-%' OR id LIKE '%::garmin-fit-%'`)
        .all() as Array<{ id: string; user_id: string }>;
      let removedCount = 0;
      const trx = db.transaction(() => {
        for (const t of dupTracks) {
          const uid = normalizeUserId(t.user_id);
          const rawTrackId = stripScopedKey(t.id, uid);
          const garminId = rawTrackId.replace(/^garmin-fit-/, '');
          const scopedGarminId = toScopedKey(garminId, uid);
          const existsInGarmin = db
            .prepare(`SELECT 1 FROM garmin_activities WHERE id = ? OR id = ? LIMIT 1`)
            .get(scopedGarminId, garminId);
          if (existsInGarmin) {
            db.prepare(`DELETE FROM tracks WHERE id = ?`).run(t.id);
            db.prepare(`DELETE FROM activities_catalog_fts WHERE key = ?`).run(`library:${t.id}`);
            db.prepare(`DELETE FROM activities_catalog WHERE key = ?`).run(`library:${t.id}`);
            removedCount++;
          }
        }
      });
      trx();
      if (removedCount > 0) {
        console.log(`[DB Migration 2.9.5] Removed ${removedCount} duplicate garmin-fit-* track entries.`);
      }
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.9.5-dedup-garmin-tracks',
        new Date().toISOString(),
        'Removed redundant garmin-fit-* workspace track duplicates when already present in garmin_activities.'
      );
    }
  } catch (e) {
    console.error('Failed to run 2.9.5 dedup migration:', e);
  }

  // One-time deduplication migration (2.9.6-dedup-library-garmin): Remove redundant tracks ("Bibliothek") entries that duplicate garmin_activities
  try {
    const checkDedupLib = db.prepare('SELECT COUNT(*) as count FROM app_version WHERE version = ?');
    const hasDedupLib = (checkDedupLib.get('2.9.6-dedup-library-garmin') as { count: number }).count > 0;
    if (!hasDedupLib) {
      const res = deduplicateGarminAndLibraryTracks();
      if (res.removedCount > 0 || res.gpsMergedCount > 0) {
        console.log(
          `[DB Migration 2.9.6] Removed ${res.removedCount} duplicate library track(s) matching garmin_activities (merged GPS into ${res.gpsMergedCount}).`
        );
      }
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.9.6-dedup-library-garmin',
        new Date().toISOString(),
        'Deduplicated library tracks against garmin_activities while preserving GPS data.'
      );
    }
  } catch (e) {
    console.error('Failed to run 2.9.6 library/garmin dedup migration:', e);
  }

  // One-time data healing migration (2.9.7-heal-metrics-and-catalog): Reset synthetic stationary/stub distances,
  // fix garmin_steps.distance polluted by cycling km, and rebuild activities_catalog classification.
  try {
    const checkHeal = db.prepare('SELECT COUNT(*) as count FROM app_version WHERE version = ?');
    const hasHeal = (checkHeal.get('2.9.7-heal-metrics-and-catalog') as { count: number }).count > 0;
    if (!hasHeal) {
      const healRes = healCorruptedHealthAndActivityMetrics();
      if (
        healRes.stationaryResetCount > 0 ||
        healRes.virtualStubResetCount > 0 ||
        healRes.stepsDistanceHealedCount > 0
      ) {
        console.log(
          `[DB Migration 2.9.7] Stationary reset: ${healRes.stationaryResetCount}, stub reset: ${healRes.virtualStubResetCount}, steps healed: ${healRes.stepsDistanceHealedCount}.`
        );
      }
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.9.7-heal-metrics-and-catalog',
        new Date().toISOString(),
        'Reset synthetic distances on stationary/virtual-stub workouts, healed garmin_steps.distance, and rebuilt activities_catalog classification.'
      );
    }
  } catch (e) {
    console.error('Failed to run 2.9.7 health & activity metric healing migration:', e);
  }

  // One-time data cleanup migration (2.9.8-purge-synthetic-health-metrics): Remove previously auto-synthesized fake steps/calories/health rows
  try {
    const checkPurge = db.prepare('SELECT COUNT(*) as count FROM app_version WHERE version = ?');
    const hasPurge = (checkPurge.get('2.9.8-purge-synthetic-health-metrics') as { count: number }).count > 0;
    if (!hasPurge) {
      const purgeRes = purgeSyntheticHealthMetricRows();
      if (purgeRes.stepsRemoved > 0) {
        console.log(
          `[DB Migration 2.9.8] Purged ${purgeRes.stepsRemoved} synthetic fake steps/calories row(s).`
        );
      }
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.9.8-purge-synthetic-health-metrics',
        new Date().toISOString(),
        'Purged legacy auto-synthesized fake steps/calories rows and disabled synthetic health metric generation.'
      );
    }
  } catch (e) {
    console.error('Failed to run 2.9.8 synthetic health cleanup migration:', e);
  }

  // Follow-up cleanup migration (2.9.9-purge-synthetic-steps-v2): Catch legacy synthetic step/calorie rows regardless of distance factor or later activities
  try {
    const checkPurgeV2 = db.prepare('SELECT COUNT(*) as count FROM app_version WHERE version = ?');
    const hasPurgeV2 = (checkPurgeV2.get('2.9.9-purge-synthetic-steps-v2') as { count: number }).count > 0;
    if (!hasPurgeV2) {
      const purgeRes = purgeSyntheticHealthMetricRows();
      if (purgeRes.stepsRemoved > 0) {
        console.log(
          `[DB Migration 2.9.9] Purged ${purgeRes.stepsRemoved} remaining synthetic fake steps/calories row(s).`
        );
      }
      db.prepare('INSERT INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)').run(
        '2.9.9-purge-synthetic-steps-v2',
        new Date().toISOString(),
        'Purged remaining legacy synthetic steps/calories rows across all distance factors and user scopes.'
      );
    }
  } catch (e) {
    console.error('Failed to run 2.9.9 synthetic health cleanup migration:', e);
  }

  try {
    db.pragma('optimize');
  } catch {}

  console.log('SQLite database initialized successfully at', dbPath);
}

function parsePlausibleIsoDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    const y = value.getUTCFullYear();
    return !isNaN(value.getTime()) && y >= 1995 && y <= 2100 ? value : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Handle Unix epoch ms vs s
    const ms = value > 1e12 ? value : value > 1e9 ? value * 1000 : NaN;
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    const y = d.getUTCFullYear();
    return !isNaN(d.getTime()) && y >= 1995 && y <= 2100 ? d : null;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) return null;
  const y = parsed.getUTCFullYear();
  return y >= 1995 && y <= 2100 ? parsed : null;
}

export function extractAuthenticTimestampFromTrackData(
  points: any[] | undefined,
  rawFileDetails: any,
  isVirtualHint: boolean = false
): string | undefined {
  // 1. Prefer raw metadata timestamps (GPX <metadata><time>, FIT session/activity/file_id)
  // because they remain authentic even if point timestamps were previously shifted during legacy imports.
  const rawRecords = rawFileDetails?.metadata?.rawRecords;
  if (Array.isArray(rawRecords)) {
    const priorityTypes = ['metadata_time', 'session', 'activity', 'file_id'];
    for (const pType of priorityTypes) {
      for (const rec of rawRecords) {
        if (!rec || rec.type !== pType || !rec.data || typeof rec.data !== 'object') continue;
        const candidate =
          parsePlausibleIsoDate(rec.data.start_time) ||
          parsePlausibleIsoDate(rec.data.timestamp) ||
          parsePlausibleIsoDate(rec.data.time_created) ||
          parsePlausibleIsoDate(rec.data.local_timestamp);
        if (candidate) {
          return candidate.toISOString();
        }
      }
    }
  }

  // 2. Otherwise inspect earliest valid point timestamp (skip synthetic virtual routes unless they carry genuine times)
  if (!isVirtualHint && Array.isArray(points) && points.length > 0) {
    for (let i = 0; i < Math.min(points.length, 50); i++) {
      const pt = points[i];
      if (!pt) continue;
      const candidate = parsePlausibleIsoDate(pt.time) || parsePlausibleIsoDate(pt.timestamp);
      if (candidate) {
        return candidate.toISOString();
      }
    }
  }

  return undefined;
}

export function repairStoredActivityDates(): { repairedTracks: number; repairedGarmin: number } {
  return executeWithCorruptionRecovery(() => {
    let repairedTracks = 0;
    let repairedGarmin = 0;

    const rows = db
      .prepare('SELECT id, name, date_created, tags, points_json, raw_file_json FROM tracks')
      .all() as {
      id: string;
      name: string;
      date_created: string | null;
      tags: string | null;
      points_json: string | null;
      raw_file_json: string | null;
    }[];

    const updateTrackDateStmt = db.prepare('UPDATE tracks SET date_created = ? WHERE id = ?');

    const repairTrx = db.transaction(() => {
      for (const row of rows) {
        const cleanId = stripScopedKey(row.id);
        // Preserve curated multi-stage Alpentour sequential dates intentionally assigned by seedTours
        if (cleanId.startsWith('gpx-alpentour-tag-')) continue;

        let pts: any[] = [];
        let rawDetails: any = undefined;
        try {
          if (row.points_json) pts = JSON.parse(row.points_json);
        } catch {}
        try {
          if (row.raw_file_json) rawDetails = JSON.parse(row.raw_file_json);
        } catch {}

        const isVirtualRow =
          (row.tags || '').toLowerCase().includes('indoor/virtuell') ||
          rawDetails?.metadata?.isVirtual === true;

        const authenticIso = extractAuthenticTimestampFromTrackData(pts, rawDetails, isVirtualRow);
        if (!authenticIso) continue;

        const stored = (row.date_created || '').trim();
        const isDateOnlyFallback = /^\d{4}-\d{2}-\d{2}$/.test(stored);
        const storedDatePart = stored.slice(0, 10);
        const authenticDatePart = authenticIso.slice(0, 10);

        // Repair if date_created was missing, stored as date-only fallback YYYY-MM-DD (previous saveTrack bug),
        // or its calendar date differs from the authentic recorded timestamp.
        if (!stored || isDateOnlyFallback || storedDatePart !== authenticDatePart) {
          updateTrackDateStmt.run(authenticIso, row.id);
          repairedTracks++;
        }
      }

      const garminRows = db
        .prepare('SELECT id, date, points_json FROM garmin_activities WHERE points_json IS NOT NULL')
        .all() as { id: string; date: string | null; points_json: string | null }[];
      const updateGarminDateStmt = db.prepare('UPDATE garmin_activities SET date = ? WHERE id = ?');

      for (const g of garminRows) {
        let pts: any[] = [];
        try {
          if (g.points_json) pts = JSON.parse(g.points_json);
        } catch {}
        if (!Array.isArray(pts) || pts.length < 2) continue;

        const firstPtDate = parsePlausibleIsoDate(pts[0]?.time) || parsePlausibleIsoDate(pts[0]?.timestamp);
        if (!firstPtDate) continue;

        const storedDate = parsePlausibleIsoDate(g.date);
        // Only overwrite Garmin local date if stored date is missing or > 24h newer than GPS points (import-date fallback)
        if (!storedDate || storedDate.getTime() - firstPtDate.getTime() > 24 * 3600 * 1000) {
          updateGarminDateStmt.run(firstPtDate.toISOString(), g.id);
          repairedGarmin++;
        }
      }
    });

    repairTrx();
    if (repairedTracks > 0 || repairedGarmin > 0) {
      rebuildActivitiesCatalog();
    }
    return { repairedTracks, repairedGarmin };
  });
}

export function repairGarminSeedPointStubs(): number {
  return executeWithCorruptionRecovery(() => {
    const rows = db
      .prepare('SELECT id, distance, points_json FROM garmin_activities WHERE points_json IS NOT NULL AND length(points_json) < 1000')
      .all() as { id: string; distance: number; points_json: string }[];

    const clearStmt = db.prepare('UPDATE garmin_activities SET points_json = NULL WHERE id = ?');
    let cleared = 0;

    for (const row of rows) {
      try {
        const pts = JSON.parse(row.points_json);
        if (!Array.isArray(pts) || pts.length === 0 || pts.length > 2) {
          continue;
        }

        if (pts.length === 1) {
          clearStmt.run(row.id);
          cleared++;
          continue;
        }

        const lat0 = Number(pts[0]?.lat);
        const lng0 = Number(pts[0]?.lng);
        const lat1 = Number(pts[1]?.lat);
        const lng1 = Number(pts[1]?.lng);
        if (
          Number.isFinite(lat0) &&
          Number.isFinite(lng0) &&
          Number.isFinite(lat1) &&
          Number.isFinite(lng1) &&
          calculateDistance({ lat: lat0, lng: lng0 }, { lat: lat1, lng: lng1 }) > 1.0
        ) {
          clearStmt.run(row.id);
          cleared++;
        }
      } catch {
        // Ignore invalid JSON
      }
    }

    if (cleared > 0) {
      rebuildActivitiesCatalog();
    }
    return cleared;
  });
}

export function normalizeUserId(userId?: string): string {
  const clean = typeof userId === 'string' ? userId.trim() : '';
  return clean || 'default';
}

export function toScopedKey(rawKey: string, userId?: string): string {
  const uid = normalizeUserId(userId);
  if (uid === 'default') return rawKey;
  const prefix = `${uid}::`;
  return rawKey.startsWith(prefix) ? rawKey : `${prefix}${rawKey}`;
}

export function stripScopedKey(scopedKey: string, userId?: string): string {
  if (!scopedKey || typeof scopedKey !== 'string') return '';
  const uid = normalizeUserId(userId);
  if (uid !== 'default') {
    const prefix = `${uid}::`;
    if (scopedKey.startsWith(prefix)) {
      return scopedKey.slice(prefix.length);
    }
  }
  const sepIdx = scopedKey.indexOf('::');
  if (sepIdx > 0 && scopedKey.startsWith('usr_')) {
    return scopedKey.slice(sepIdx + 2);
  }
  return scopedKey;
}

export interface DbUserRecord {
  id: string;
  provider?: string;
  provider_id: string;
  email: string;
  name: string;
  avatar_url?: string | null;
  created_at?: string;
  last_login_at?: string;
}

export function upsertOAuthUser(profile: {
  provider?: string;
  providerId: string;
  email: string;
  name: string;
  avatarUrl?: string;
}): DbUserRecord {
  return executeWithCorruptionRecovery(() => {
    const provider = profile.provider || 'local';
    const providerId = String(profile.providerId).trim().slice(0, 255);
    const email = String(profile.email || '').trim().toLowerCase().slice(0, 255);
    const name = String(profile.name || email.split('@')[0] || 'Nutzer').trim().slice(0, 255);
    const avatarUrl = profile.avatarUrl ? String(profile.avatarUrl).trim().slice(0, 1024) : null;

    const existing = db.prepare(
      'SELECT * FROM users WHERE provider = ? AND provider_id = ?'
    ).get(provider, providerId) as DbUserRecord | undefined;

    if (existing) {
      db.prepare(`
        UPDATE users
        SET email = ?, name = ?, avatar_url = COALESCE(?, avatar_url), last_login_at = strftime('%Y-%m-%d %H:%M:%f', 'now')
        WHERE id = ?
      `).run(email, name, avatarUrl, existing.id);

      ensureUserCuratedTours(existing.id);
      return db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id) as DbUserRecord;
    }

    const digest = crypto.createHash('sha256').update(`${provider}:${providerId}`).digest('hex').slice(0, 20);
    const newId = `usr_${digest}`;

    db.prepare(`
      INSERT INTO users (id, provider, provider_id, email, name, avatar_url)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(newId, provider, providerId, email, name, avatarUrl);

    ensureUserCuratedTours(newId);
    return db.prepare('SELECT * FROM users WHERE id = ?').get(newId) as DbUserRecord;
  });
}

const APP_PASSWORD_HASH_SETTING_KEY = 'app_password_hash';
export const MIN_APP_PASSWORD_LENGTH = 10;

function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPasswordScrypt(candidate: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || expectedHex.length !== 128) return false;
  try {
    const derived = crypto.scryptSync(candidate, salt, 64);
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derived, expectedBuf);
  } catch {
    return false;
  }
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function getStoredAppPasswordHash(): string | null {
  try {
    const row = db
      .prepare('SELECT value FROM user_settings WHERE key = ?')
      .get(APP_PASSWORD_HASH_SETTING_KEY) as { value?: string } | undefined;
    if (row?.value && row.value.startsWith('scrypt$')) {
      return row.value;
    }
    return null;
  } catch {
    return null;
  }
}

export function isAppPasswordConfigured(): boolean {
  const envPassword = (process.env.APP_PASSWORD || '').trim();
  if (envPassword.length > 0) return true;
  return getStoredAppPasswordHash() !== null;
}

export function claimInitialAppPassword(candidate: unknown): {
  ok: boolean;
  alreadyConfigured?: boolean;
  error?: string;
} {
  if (typeof candidate !== 'string') {
    return { ok: false, error: 'Bitte gib ein gültiges Passwort ein.' };
  }
  const trimmed = candidate.trim();
  if (trimmed.length < MIN_APP_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Das Passwort muss mindestens ${MIN_APP_PASSWORD_LENGTH} Zeichen lang sein.`
    };
  }
  if (trimmed.length > 128) {
    return { ok: false, error: 'Das Passwort darf maximal 128 Zeichen lang sein.' };
  }

  return executeWithCorruptionRecovery(() => {
    if ((process.env.APP_PASSWORD || '').trim().length > 0) {
      return {
        ok: false,
        alreadyConfigured: true,
        error: 'Zugangspasswort ist bereits über die Server-Konfiguration festgelegt.'
      };
    }

    const tx = db.transaction(() => {
      const existing = db
        .prepare('SELECT value FROM user_settings WHERE key = ?')
        .get(APP_PASSWORD_HASH_SETTING_KEY) as { value?: string } | undefined;
      if (existing?.value && existing.value.startsWith('scrypt$')) {
        return {
          ok: false,
          alreadyConfigured: true,
          error: 'Zugangspasswort wurde bereits eingerichtet.'
        };
      }

      const hashed = hashPasswordScrypt(trimmed);
      db.prepare('INSERT OR REPLACE INTO user_settings (key, value) VALUES (?, ?)').run(
        APP_PASSWORD_HASH_SETTING_KEY,
        hashed
      );
      return { ok: true };
    });

    return tx();
  });
}

export function verifyAppPassword(candidate: unknown): boolean {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.length > 128) return false;

  // Configured APP_PASSWORD environment variable always overrides any claimed fallback hash
  const envPassword = (process.env.APP_PASSWORD || '').trim();
  if (envPassword.length > 0) {
    const candidateHash = crypto.createHash('sha256').update(trimmed, 'utf8').digest();
    const expectedHash = crypto.createHash('sha256').update(envPassword, 'utf8').digest();
    return crypto.timingSafeEqual(candidateHash, expectedHash);
  }

  const storedHash = getStoredAppPasswordHash();
  if (!storedHash) {
    return false;
  }
  return verifyPasswordScrypt(trimmed, storedHash);
}

export function createAuthSession(userId: string = 'default', ttlMs: number = 30 * 24 * 60 * 60 * 1000): {
  token: string;
  expiresAt: number;
} {
  return executeWithCorruptionRecovery(() => {
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashSessionToken(token);
    const expiresAt = Date.now() + ttlMs;
    const uid = normalizeUserId(userId);

    try {
      db.prepare('DELETE FROM auth_sessions WHERE expires_at < ?').run(Date.now());
    } catch {}

    db.prepare(`
      INSERT OR IGNORE INTO users (id, provider, provider_id, email, name)
      VALUES (?, 'password', ?, 'admin@local', 'Workspace Admin')
    `).run(uid, uid);

    db.prepare(`
      INSERT INTO auth_sessions (token, user_id, expires_at)
      VALUES (?, ?, ?)
    `).run(tokenHash, uid, expiresAt);

    return { token, expiresAt };
  });
}

export function verifyAuthSessionToken(token?: string | null): { valid: boolean; expiresAt?: number } {
  if (!token || typeof token !== 'string' || token.trim().length < 16) {
    return { valid: false };
  }
  return executeWithCorruptionRecovery(() => {
    const cleanToken = token.trim();
    const tokenHash = hashSessionToken(cleanToken);
    const row = db.prepare(`
      SELECT token, expires_at
      FROM auth_sessions
      WHERE token = ? AND expires_at > ?
    `).get(tokenHash, Date.now()) as { token: string; expires_at: number } | undefined;

    if (!row) {
      return { valid: false };
    }
    return { valid: true, expiresAt: row.expires_at };
  });
}

export function getUserBySessionToken(token?: string | null): DbUserRecord | null {
  if (!token || typeof token !== 'string' || token.trim().length < 16) {
    return null;
  }
  return executeWithCorruptionRecovery(() => {
    const cleanToken = token.trim();
    const tokenHash = hashSessionToken(cleanToken);
    const row = db.prepare(`
      SELECT u.*
      FROM auth_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND s.expires_at > ?
    `).get(tokenHash, Date.now()) as DbUserRecord | undefined;

    return row || null;
  });
}

export function deleteAuthSession(token?: string | null): boolean {
  if (!token || typeof token !== 'string' || !token.trim()) {
    return false;
  }
  return executeWithCorruptionRecovery(() => {
    const cleanToken = token.trim();
    const tokenHash = hashSessionToken(cleanToken);
    const res = db
      .prepare('DELETE FROM auth_sessions WHERE token = ?')
      .run(tokenHash);
    return res.changes > 0;
  });
}

export function purgeCuratedSampleTours(): number {
  const sampleFilter = `
    id LIKE 'tour-%'
    OR id LIKE 'curated-%'
    OR id LIKE 'gpx-alpentour-tag-%'
    OR id LIKE 'gpx-2026-%'
    OR id LIKE '%::tour-%'
    OR id LIKE '%::curated-%'
    OR id LIKE '%::gpx-alpentour-tag-%'
    OR id LIKE '%::gpx-2026-%'
    OR description LIKE 'Original GPX-Tour aus /gpx:%'
  `;

  const rows = db
    .prepare(`SELECT id FROM tracks WHERE ${sampleFilter}`)
    .all() as Array<{ id: string }>;

  if (rows.length === 0) return 0;

  const delTrack = db.prepare('DELETE FROM tracks WHERE id = ?');
  const delCatalog = db.prepare('DELETE FROM activities_catalog WHERE key = ?');
  const delFts = db.prepare('DELETE FROM activities_catalog_fts WHERE key = ?');

  const trx = db.transaction(() => {
    for (const r of rows) {
      const catKey = `library:${r.id}`;
      delTrack.run(r.id);
      try {
        delCatalog.run(catKey);
      } catch {}
      try {
        delFts.run(catKey);
      } catch {}
    }
  });
  trx();
  return rows.length;
}

export function ensureUserCuratedTours(_userId: string): void {
  // Predefined alpine reference tour seeding has been disabled.
}

export function seedCuratedTours(_force: boolean = false, _userId: string = 'default'): { seeded: number; total: number } {
  return { seeded: 0, total: 0 };
}

export function downsamplePoints(points: any[], maxPoints: number = 1000): any[] {
  if (!points || !Array.isArray(points) || points.length <= maxPoints) {
    return points;
  }
  
  const len = points.length;
  const keep: any[] = [];
  const factor = (len - 1) / (maxPoints - 1);
  
  keep.push(points[0]);
  for (let i = 1; i < maxPoints - 1; i++) {
    const idx = Math.round(i * factor);
    if (idx > 0 && idx < len - 1) {
      keep.push(points[idx]);
    }
  }
  keep.push(points[len - 1]);
  return keep;
}

export function saveTrack(track: {
  id: string;
  name: string;
  distance: number;
  ascent: number;
  descent: number;
  duration?: number;
  activityType?: string;
  description?: string;
  tags?: string;
  dateCreated?: string;
  originalFilename?: string;
  points: any[];
  powerStats?: any;
  surfaceStats?: any[];
  climbs?: any[];
  maxSlope?: number;
  color?: string;
  hasTimestamps?: boolean;
  rawFileDetails?: any;
  country?: string;
  tourGroup?: string;
  addedAt?: number;
}, userId: string = 'default') {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    const cleanRawId = stripScopedKey(track.id, uid);
    const scopedId = toScopedKey(cleanRawId, uid);

    const existingRow = db
      .prepare('SELECT tour_group, added_at FROM tracks WHERE (id = ? OR id = ?) AND user_id = ?')
      .get(scopedId, cleanRawId, uid) as { tour_group?: string; added_at?: number } | undefined;

    const resolvedTourGroup =
      track.tourGroup !== undefined
        ? String(track.tourGroup || '').trim().slice(0, 120)
        : String(existingRow?.tour_group || '').trim().slice(0, 120);
    const resolvedAddedAt =
      typeof track.addedAt === 'number' && Number.isFinite(track.addedAt) && track.addedAt > 0
        ? Math.round(track.addedAt)
        : typeof existingRow?.added_at === 'number' && existingRow.added_at > 0
        ? existingRow.added_at
        : Date.now();

    const statement = db.prepare(`
      INSERT OR REPLACE INTO tracks (
        id, name, distance, ascent, descent, duration, activity_type,
        description, tags, date_created, points_json, power_stats_json,
        surface_stats_json, climbs_json, original_filename, max_slope,
        color, has_timestamps, raw_file_json, user_id, country,
        tour_group, added_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `);

    const tagsStr = track.tags || '';
    const isVirtualHint =
      tagsStr.toLowerCase().includes('indoor/virtuell') ||
      track.rawFileDetails?.metadata?.isVirtual === true;
    const explicitDate =
      typeof track.dateCreated === 'string' && track.dateCreated.trim().length >= 8
        ? track.dateCreated.trim()
        : undefined;
    const inferredDate = extractAuthenticTimestampFromTrackData(
      track.points,
      track.rawFileDetails,
      isVirtualHint
    );
    const dateStr = explicitDate || inferredDate || new Date().toISOString().split('T')[0];

    const resolvedCountry = resolveActivityCountry({
      explicitCountry: track.country,
      points: track.points,
      name: track.name,
      tags: tagsStr,
      isVirtual: isVirtualHint
    });

    statement.run(
      scopedId,
      track.name,
      track.distance,
      track.ascent,
      track.descent,
      track.duration || null,
      track.activityType || 'cycling',
      track.description || '',
      tagsStr,
      dateStr,
      JSON.stringify(track.points),
      track.powerStats ? JSON.stringify(track.powerStats) : null,
      track.surfaceStats ? JSON.stringify(track.surfaceStats) : null,
      track.climbs ? JSON.stringify(track.climbs) : null,
      track.originalFilename || null,
      track.maxSlope !== undefined && track.maxSlope !== null ? parseFloat(String(track.maxSlope)) : null,
      track.color || null,
      track.hasTimestamps ? 1 : 0,
      track.rawFileDetails ? JSON.stringify(track.rawFileDetails) : null,
      uid,
      resolvedCountry,
      resolvedTourGroup,
      resolvedAddedAt
    );

    syncCatalogEntryForLibraryTrack(scopedId, uid);

    return cleanRawId;
  });
}

export function searchTracks(queryText: string = '', activityType?: string, userId: string = 'default'): DbTrackRecord[] {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    if (uid !== 'default') {
      ensureUserCuratedTours(uid);
    }

    let sql = `SELECT id, name, distance, ascent, descent, duration, activity_type, description, tags, date_created, original_filename, max_slope, color, has_timestamps, surface_stats_json, raw_file_json, tour_group, added_at FROM tracks`;
    const conditions: string[] = [`user_id = ?`];
    const params: any[] = [uid];

    const cleanActivity = activityType && typeof activityType === 'string' ? activityType.slice(0, 50) : undefined;
    if (cleanActivity && cleanActivity !== 'all') {
      conditions.push(`activity_type = ?`);
      params.push(cleanActivity);
    }

    const cleanQuery = typeof queryText === 'string' ? queryText.trim().slice(0, 128) : '';
    if (cleanQuery) {
      const term = `%${cleanQuery}%`;
      conditions.push(`(name LIKE ? OR description LIKE ? OR tags LIKE ? OR original_filename LIKE ? OR tour_group LIKE ?)`);
      params.push(term, term, term, term, term);
    }

    if (conditions.length > 0) {
      sql += ` WHERE ` + conditions.join(' AND ');
    }

    sql += ` ORDER BY COALESCE(added_at, 0) DESC, date_created DESC, name ASC`;

    const rows = db.prepare(sql).all(...params) as DbTrackRecord[];
    return rows.map(r => ({
      ...r,
      id: stripScopedKey(r.id, uid)
    }));
  });
}

export function getAllTracksFull(limit: number = 20, userId: string = 'default'): DbTrackRecord[] {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    if (uid !== 'default') {
      ensureUserCuratedTours(uid);
    }
    const statement = db.prepare('SELECT * FROM tracks WHERE user_id = ? AND points_json IS NOT NULL ORDER BY COALESCE(added_at, 0) DESC, date_created DESC, name ASC LIMIT ?');
    const rows = statement.all(uid, limit) as DbTrackRecord[];
    return rows.map(r => ({
      ...r,
      id: stripScopedKey(r.id, uid)
    }));
  });
}

export function getTrackDetails(id: string, userId: string = 'default'): DbTrackRecord | null {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    const cleanId = stripScopedKey(id, uid);
    const scopedId = toScopedKey(cleanId, uid);
    const statement = db.prepare('SELECT * FROM tracks WHERE (id = ? OR id = ?) AND user_id = ?');
    const record = statement.get(scopedId, cleanId, uid) as DbTrackRecord | undefined;
    if (!record) return null;
    return {
      ...record,
      id: stripScopedKey(record.id, uid)
    };
  });
}

export function updateTrackMetadata(id: string, metadata: {
  name: string;
  description?: string;
  tags?: string;
  activityType?: string;
  dateCreated?: string;
  country?: string;
  tourGroup?: string;
}, userId: string = 'default') {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    const cleanId = stripScopedKey(id, uid);
    const scopedId = toScopedKey(cleanId, uid);

    const fields = [
      'name = ?',
      'description = ?',
      'tags = ?',
      'activity_type = ?',
      'date_created = ?'
    ];
    const params: any[] = [
      metadata.name,
      metadata.description || '',
      metadata.tags || '',
      metadata.activityType || 'cycling',
      metadata.dateCreated || new Date().toISOString().split('T')[0]
    ];

    if (metadata.country !== undefined) {
      fields.push('country = ?');
      params.push(normalizeCountryLabel(metadata.country));
    }
    if (metadata.tourGroup !== undefined) {
      fields.push('tour_group = ?');
      params.push(String(metadata.tourGroup || '').trim().slice(0, 120));
    }

    params.push(scopedId, cleanId, uid);
    db.prepare(`UPDATE tracks SET ${fields.join(', ')} WHERE (id = ? OR id = ?) AND user_id = ?`).run(...params);

    syncCatalogEntryForLibraryTrack(scopedId, uid);
    syncCatalogEntryForLibraryTrack(cleanId, uid);
  });
}

export function renameTourGroup(oldName: string, newName: string, userId: string = 'default'): number {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    const cleanOld = String(oldName || '').trim().slice(0, 120);
    const cleanNew = String(newName || '').trim().slice(0, 120);
    if (!cleanOld || !cleanNew) return 0;
    const info = db
      .prepare(`UPDATE tracks SET tour_group = ? WHERE user_id = ? AND trim(COALESCE(tour_group, '')) = ?`)
      .run(cleanNew, uid, cleanOld);
    return info.changes;
  });
}

export function batchAssignTourGroup(trackIds: string[], groupName: string, userId: string = 'default'): number {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    const cleanGroup = String(groupName || '').trim().slice(0, 120);
    const uniqueIds = Array.from(new Set((trackIds || []).map((id) => String(id || '').trim()).filter(Boolean)));
    if (uniqueIds.length === 0) return 0;

    let updated = 0;
    const stmt = db.prepare(`UPDATE tracks SET tour_group = ? WHERE (id = ? OR id = ?) AND user_id = ?`);
    const trx = db.transaction((ids: string[]) => {
      for (const rawId of ids) {
        const cleanId = stripScopedKey(rawId, uid);
        const scopedId = toScopedKey(cleanId, uid);
        const info = stmt.run(cleanGroup, scopedId, cleanId, uid);
        updated += info.changes;
      }
    });
    trx(uniqueIds);
    return updated;
  });
}

export function deleteTrack(id: string, userId: string = 'default'): boolean {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    const cleanId = stripScopedKey(id, uid);
    const scopedId = toScopedKey(cleanId, uid);
    const statement = db.prepare('DELETE FROM tracks WHERE (id = ? OR id = ?) AND user_id = ?');
    const info = statement.run(scopedId, cleanId, uid);
    if (info.changes > 0) {
      deleteCatalogRow('library', scopedId, uid);
      deleteCatalogRow('library', cleanId, uid);
    }
    return info.changes > 0;
  });
}

export function clearAllTracks(userId: string = 'default'): number {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    const count = (db.prepare('SELECT COUNT(*) as count FROM tracks WHERE user_id = ?').get(uid) as { count: number }).count;
    db.prepare('DELETE FROM tracks WHERE user_id = ?').run(uid);
    db.prepare(`DELETE FROM activities_catalog_fts WHERE user_id = ? AND key LIKE 'library:%'`).run(uid);
    db.prepare(`DELETE FROM activities_catalog WHERE user_id = ? AND source = 'library'`).run(uid);
    return count;
  });
}

export function getTracksInBounds(minLat: number, maxLat: number, minLng: number, maxLng: number, userId: string = 'default'): DbTrackRecord[] {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    const statement = db.prepare('SELECT id, name, distance, ascent, descent, duration, activity_type, description, tags, date_created, original_filename, max_slope, color, has_timestamps, points_json, raw_file_json FROM tracks WHERE user_id = ?');
    const allTracks = statement.all(uid) as DbTrackRecord[];
    
    return allTracks.filter(track => {
      try {
        const points = JSON.parse(track.points_json);
        if (!Array.isArray(points)) return false;
        return points.some(pt => 
          pt.lat >= minLat && pt.lat <= maxLat && 
          pt.lng >= minLng && pt.lng <= maxLng
        );
      } catch (e) {
        return false;
      }
    }).map(r => ({
      ...r,
      id: stripScopedKey(r.id, uid)
    }));
  });
}

export function getGarminActivitiesInBounds(minLat: number, maxLat: number, minLng: number, maxLng: number, userId: string = 'default'): DbGarminActivityRecord[] {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    const statement = db.prepare('SELECT * FROM garmin_activities WHERE user_id = ?');
    const allActivities = statement.all(uid) as DbGarminActivityRecord[];
    
    return allActivities.filter(act => {
      try {
        if (!act.points_json) return false;
        const points = JSON.parse(act.points_json);
        if (!Array.isArray(points)) return false;
        return points.some(pt => {
          let lat: number | undefined;
          let lng: number | undefined;
          if (Array.isArray(pt)) {
            lat = pt[1] !== undefined ? parseFloat(pt[1]) : undefined;
            lng = pt[0] !== undefined ? parseFloat(pt[0]) : undefined;
          } else if (pt && typeof pt === 'object') {
            lat = pt.lat !== undefined ? parseFloat(pt.lat) : (pt.latitude !== undefined ? parseFloat(pt.latitude) : undefined);
            lng = pt.lng !== undefined ? parseFloat(pt.lng) : (pt.longitude !== undefined ? parseFloat(pt.longitude) : undefined);
          }
          if (lat === undefined || lng === undefined || isNaN(lat) || isNaN(lng)) return false;
          return lat >= minLat && lat <= maxLat && lng >= minLng && lng <= maxLng;
        });
      } catch (e) {
        return false;
      }
    }).map(act => ({
      ...act,
      id: stripScopedKey(act.id, uid)
    }));
  });
}

// Garmin Health Metrics storage operations
export function saveSleep(date: string, duration: number, deep?: number, light?: number, rem?: number, awake?: number, userId: string = 'default') {
  const uid = normalizeUserId(userId);
  const cleanDate = stripScopedKey(date, uid);
  const scopedDate = toScopedKey(cleanDate, uid);
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO garmin_sleep (date, duration, deep, light, rem, awake, user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(scopedDate, duration, deep || null, light || null, rem || null, awake || null, uid);
}

export function saveWeight(date: string, weight: number, bmi?: number, bodyFat?: number, userId: string = 'default') {
  const uid = normalizeUserId(userId);
  const cleanDate = stripScopedKey(date, uid);
  const scopedDate = toScopedKey(cleanDate, uid);
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO garmin_weight (date, weight, bmi, body_fat, user_id)
    VALUES (?, ?, ?, ?, ?)
  `);
  stmt.run(scopedDate, weight, bmi || null, bodyFat || null, uid);
}

export function saveStress(date: string, avgStress: number, userId: string = 'default') {
  const uid = normalizeUserId(userId);
  const cleanDate = stripScopedKey(date, uid);
  const scopedDate = toScopedKey(cleanDate, uid);
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO garmin_stress (date, avg_stress, user_id)
    VALUES (?, ?, ?)
  `);
  stmt.run(scopedDate, avgStress, uid);
}

export function saveRhr(date: string, rhr: number, userId: string = 'default') {
  const uid = normalizeUserId(userId);
  const cleanDate = stripScopedKey(date, uid);
  const scopedDate = toScopedKey(cleanDate, uid);
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO garmin_rhr (date, rhr, user_id)
    VALUES (?, ?, ?)
  `);
  stmt.run(scopedDate, rhr, uid);
}

export function saveSteps(date: string, steps: number, calories?: number, distance?: number, userId: string = 'default') {
  if (typeof date !== 'string' || !date.trim()) return;
  const numericSteps = Number(steps);
  if (!Number.isFinite(numericSteps) || numericSteps <= 0) return;
  const numericCalories = calories !== undefined && calories !== null && Number.isFinite(Number(calories)) && Number(calories) > 0
    ? Math.round(Number(calories))
    : null;
  const numericDistance = distance !== undefined && distance !== null && Number.isFinite(Number(distance)) && Number(distance) > 0
    ? Number(distance)
    : null;

  const uid = normalizeUserId(userId);
  const cleanDate = stripScopedKey(date.trim(), uid);
  if (!cleanDate) return;
  const scopedDate = toScopedKey(cleanDate, uid);
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO garmin_steps (date, steps, calories, distance, user_id)
    VALUES (?, ?, ?, ?, ?)
  `);
  stmt.run(scopedDate, Math.round(numericSteps), numericCalories, numericDistance, uid);
}

export function saveGarminActivity(
  id: string, name: string, type: string, date: string,
  distance: number, duration: number, ascent?: number, descent?: number,
  calories?: number, avgHr?: number, description?: string, location?: string,
  pointsJson?: string, userId: string = 'default', country?: string
) {
  const uid = normalizeUserId(userId);
  const cleanId = stripScopedKey(id, uid);
  const scopedId = toScopedKey(cleanId, uid);
  const finalPointsJson = pointsJson || null;
  const resolvedCountry = resolveActivityCountry({
    explicitCountry: country,
    pointsJson: finalPointsJson,
    location,
    name,
    isVirtual: !finalPointsJson || finalPointsJson.length <= 20
  });

  const stmt = db.prepare(`
    INSERT OR REPLACE INTO garmin_activities (id, name, type, date, distance, duration, ascent, descent, calories, avg_hr, description, location, points_json, user_id, country)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    scopedId, name, type, date, distance, duration, 
    ascent !== undefined ? ascent : null, 
    descent !== undefined ? descent : null, 
    calories !== undefined ? calories : null, 
    avgHr !== undefined ? avgHr : null, 
    description || null, 
    location || null,
    finalPointsJson,
    uid,
    resolvedCountry
  );

  syncCatalogEntryForGarminActivity(scopedId, uid);
}

export function claimUnassignedGarminDataForUser(userId?: string): void {
  const uid = normalizeUserId(userId);
  if (uid === 'default') return;

  executeWithCorruptionRecovery(() => {
    const trx = db.transaction(() => {
      const dateTables = ['garmin_sleep', 'garmin_weight', 'garmin_stress', 'garmin_rhr', 'garmin_steps'];
      for (const tbl of dateTables) {
        const rows = db.prepare(`SELECT * FROM ${tbl} WHERE user_id IS NULL OR user_id = 'default'`).all() as any[];
        for (const row of rows) {
          const rawDate = stripScopedKey(String(row.date || ''), uid);
          if (!rawDate) continue;
          const scopedDate = toScopedKey(rawDate, uid);
          db.prepare(`DELETE FROM ${tbl} WHERE date = ? AND user_id = ?`).run(scopedDate, uid);
          db.prepare(`UPDATE ${tbl} SET date = ?, user_id = ? WHERE date = ? AND (user_id IS NULL OR user_id = 'default')`).run(scopedDate, uid, row.date);
        }
      }

      const actRows = db.prepare(`SELECT id FROM garmin_activities WHERE user_id IS NULL OR user_id = 'default'`).all() as { id: string }[];
      for (const row of actRows) {
        const rawId = stripScopedKey(String(row.id || ''), uid);
        if (!rawId) continue;
        const scopedId = toScopedKey(rawId, uid);
        db.prepare(`DELETE FROM garmin_activities WHERE id = ? AND user_id = ?`).run(scopedId, uid);
        db.prepare(`UPDATE garmin_activities SET id = ?, user_id = ? WHERE id = ? AND (user_id IS NULL OR user_id = 'default')`).run(scopedId, uid, row.id);
      }
    });
    trx();
    rebuildActivitiesCatalog(uid);
    rebuildActivitiesCatalog('default');
  });
}

export interface ActivityDuplicateMatch {
  matched: boolean;
  source?: 'garmin' | 'tracks';
  existingId?: string;
  hasDetailedGps?: boolean;
}

export function findExistingActivityDuplicate(
  params: { id: string; date: string; distanceKm: number; durationSec: number; name?: string },
  userId: string = 'default'
): ActivityDuplicateMatch {
  const uid = normalizeUserId(userId);
  const cleanId = stripScopedKey(String(params.id || '').trim(), uid).replace(/^garmin-(act|fit)-/, '');
  if (!cleanId) return { matched: false };

  const scopedId = toScopedKey(cleanId, uid);
  const byId = db
    .prepare(`SELECT id, points_json FROM garmin_activities WHERE id = ? OR id = ? LIMIT 1`)
    .get(scopedId, cleanId) as { id: string; points_json?: string | null } | undefined;
  if (byId) {
    const hasGps = computeHasGpsFlag(byId.points_json, '', '') === 1;
    return { matched: true, source: 'garmin', existingId: stripScopedKey(byId.id, uid), hasDetailedGps: hasGps };
  }

  const targetTs = parsePlausibleIsoDate(params.date)?.getTime() ?? null;
  const targetDay = typeof params.date === 'string' ? params.date.slice(0, 10) : '';
  const distKm = Number(params.distanceKm || 0);
  const durSec = Number(params.durationSec || 0);

  if (targetDay && /^\d{4}-\d{2}-\d{2}$/.test(targetDay)) {
    const garminCandidates = db
      .prepare(
        `SELECT id, date, distance, duration, points_json
         FROM garmin_activities
         WHERE (user_id = ? OR (? = 'default' AND user_id IS NULL))
           AND substr(date, 1, 10) = ?`
      )
      .all(uid, uid, targetDay) as Array<{ id: string; date: string; distance: number; duration: number; points_json?: string | null }>;

    for (const c of garminCandidates) {
      const cDist = Number(c.distance || 0);
      const cDur = Number(c.duration || 0);
      const distMatch = distKm <= 0 || cDist <= 0 ? true : Math.abs(cDist - distKm) <= 0.15;
      const durMatch = durSec <= 0 || cDur <= 0 ? true : Math.abs(cDur - durSec) <= 60;
      const cTs = parsePlausibleIsoDate(c.date)?.getTime() ?? null;
      const tsClose = targetTs !== null && cTs !== null && Math.abs(cTs - targetTs) <= 120_000;
      if ((tsClose && distMatch) || (distMatch && durMatch && (distKm > 0 || durSec > 0))) {
        const hasGps = computeHasGpsFlag(c.points_json, '', '') === 1;
        return { matched: true, source: 'garmin', existingId: stripScopedKey(c.id, uid), hasDetailedGps: hasGps };
      }
    }

    const trackCandidates = db
      .prepare(
        `SELECT id, date_created, distance, duration, points_json, tags
         FROM tracks
         WHERE (user_id = ? OR (? = 'default' AND user_id IS NULL))
           AND substr(date_created, 1, 10) = ?`
      )
      .all(uid, uid, targetDay) as Array<{ id: string; date_created: string; distance: number; duration: number; points_json?: string | null; tags?: string | null }>;

    for (const t of trackCandidates) {
      const tDist = Number(t.distance || 0);
      const tDur = Number(t.duration || 0);
      const distMatch = distKm <= 0 || tDist <= 0 ? true : Math.abs(tDist - distKm) <= 0.15;
      const durMatch = durSec <= 0 || tDur <= 0 ? true : Math.abs(tDur - durSec) <= 60;
      const tTs = parsePlausibleIsoDate(t.date_created)?.getTime() ?? null;
      const tsClose = targetTs !== null && tTs !== null && Math.abs(tTs - targetTs) <= 120_000;
      if ((tsClose && distMatch) || (distMatch && durMatch && (distKm > 0 || durSec > 0))) {
        const hasGps = computeHasGpsFlag(t.points_json, t.tags || '', null) === 1;
        return { matched: true, source: 'tracks', existingId: stripScopedKey(t.id, uid), hasDetailedGps: hasGps };
      }
    }
  }

  return { matched: false };
}

export function deduplicateGarminAndLibraryTracks(
  targetUserId?: string
): { removedCount: number; gpsMergedCount: number } {
  return executeWithCorruptionRecovery(() => {
    const uidFilter = targetUserId ? normalizeUserId(targetUserId) : null;
    const trackRows = (uidFilter
      ? db
          .prepare(
            `SELECT id, name, distance, duration, date_created, original_filename, points_json, tags, user_id
             FROM tracks WHERE user_id = ?`
          )
          .all(uidFilter)
      : db
          .prepare(
            `SELECT id, name, distance, duration, date_created, original_filename, points_json, tags, user_id
             FROM tracks`
          )
          .all()) as Array<{
      id: string;
      name: string;
      distance: number;
      duration: number;
      date_created: string;
      original_filename: string;
      points_json: string;
      tags: string;
      user_id: string;
    }>;

    const garminRows = (uidFilter
      ? db
          .prepare(`SELECT id, name, date, distance, duration, points_json, user_id FROM garmin_activities WHERE user_id = ?`)
          .all(uidFilter)
      : db
          .prepare(`SELECT id, name, date, distance, duration, points_json, user_id FROM garmin_activities`)
          .all()) as Array<{
      id: string;
      name: string;
      date: string;
      distance: number;
      duration: number;
      points_json: string | null;
      user_id: string;
    }>;

    if (trackRows.length === 0 || garminRows.length === 0) {
      return { removedCount: 0, gpsMergedCount: 0 };
    }

    const garminByUser = new Map<string, typeof garminRows>();
    for (const g of garminRows) {
      const uid = normalizeUserId(g.user_id);
      const list = garminByUser.get(uid) || [];
      list.push(g);
      garminByUser.set(uid, list);
    }

    let removedCount = 0;
    let gpsMergedCount = 0;

    const updateGarminPointsStmt = db.prepare(`UPDATE garmin_activities SET points_json = ? WHERE id = ?`);
    const deleteTrackStmt = db.prepare(`DELETE FROM tracks WHERE id = ?`);
    const deleteCatalogFtsStmt = db.prepare(`DELETE FROM activities_catalog_fts WHERE key = ?`);
    const deleteCatalogStmt = db.prepare(`DELETE FROM activities_catalog WHERE key = ?`);

    const trx = db.transaction(() => {
      for (const t of trackRows) {
        const uid = normalizeUserId(t.user_id);
        const rawTrackId = stripScopedKey(String(t.id || ''), uid);
        // Never touch curated reference tours
        if (rawTrackId.startsWith('tour-') || rawTrackId.startsWith('curated-') || rawTrackId.startsWith('gpx-')) {
          continue;
        }

        const userGarminList = garminByUser.get(uid);
        if (!userGarminList || userGarminList.length === 0) continue;

        const origFile = String(t.original_filename || '').trim();
        const garminFileMatch = origFile.match(/^garmin_(.+)\.(fit|gpx)$/i);
        const explicitGarminId = rawTrackId.startsWith('garmin-fit-')
          ? rawTrackId.replace(/^garmin-fit-/, '')
          : garminFileMatch
          ? garminFileMatch[1]
          : null;

        const tDay = typeof t.date_created === 'string' ? t.date_created.slice(0, 10) : '';
        const tDist = Number(t.distance || 0);
        const tDur = Number(t.duration || 0);
        const tNameNorm = String(t.name || '').trim().toLowerCase();

        let matchedGarmin: (typeof garminRows)[number] | undefined;

        if (explicitGarminId) {
          const scopedExplicit = toScopedKey(explicitGarminId, uid);
          matchedGarmin = userGarminList.find((g) => g.id === scopedExplicit || g.id === explicitGarminId);
        }

        if (!matchedGarmin && tDay && /^\d{4}-\d{2}-\d{2}$/.test(tDay)) {
          matchedGarmin = userGarminList.find((g) => {
            const gDay = typeof g.date === 'string' ? g.date.slice(0, 10) : '';
            if (gDay !== tDay) return false;
            const gDist = Number(g.distance || 0);
            const gDur = Number(g.duration || 0);
            const distMatch = tDist > 0 && gDist > 0 && Math.abs(tDist - gDist) <= 0.15;
            const durMatch = tDur <= 0 || gDur <= 0 ? false : Math.abs(tDur - gDur) <= 60;
            const nameMatch = tNameNorm.length > 0 && tNameNorm === String(g.name || '').trim().toLowerCase();
            return (distMatch && (durMatch || nameMatch)) || (nameMatch && durMatch);
          });
        }

        if (!matchedGarmin) continue;

        const trackHasGps = computeHasGpsFlag(t.points_json, t.tags || '', null) === 1;
        const garminHasGps = computeHasGpsFlag(matchedGarmin.points_json, '', '') === 1;
        if (trackHasGps && !garminHasGps && t.points_json) {
          updateGarminPointsStmt.run(t.points_json, matchedGarmin.id);
          matchedGarmin.points_json = t.points_json;
          syncCatalogEntryForGarminActivity(matchedGarmin.id, uid);
          gpsMergedCount++;
        }

        deleteTrackStmt.run(t.id);
        deleteCatalogFtsStmt.run(`library:${t.id}`);
        deleteCatalogStmt.run(`library:${t.id}`);
        removedCount++;
      }
    });

    trx();
    return { removedCount, gpsMergedCount };
  });
}

export interface DbGarminActivityRecord {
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
  max_hr?: number;
  avg_temp?: number;
  description?: string;
  location?: string;
  max_slope?: number;
  points_json?: string;
  has_gps?: number | boolean;
  user_id?: string;
  country?: string;
}

export interface GarminSearchFilterOptions {
  queryText?: string;
  activityType?: string;
  startDate?: string;
  endDate?: string;
  minDistance?: number;
  maxDistance?: number;
  minAscent?: number;
  hasGps?: boolean;
}

export function searchGarminActivities(
  queryText: string = '',
  activityType?: string,
  extraFilters?: Omit<GarminSearchFilterOptions, 'queryText' | 'activityType'>,
  userId: string = 'default'
): DbGarminActivityRecord[] {
  const uid = normalizeUserId(userId);
  let sql = `SELECT * FROM garmin_activities`;
  const conditions: string[] = [`user_id = ?`];
  const params: any[] = [uid];

  const cleanActivity = activityType && typeof activityType === 'string' ? activityType.slice(0, 50) : undefined;
  if (cleanActivity && cleanActivity !== 'all') {
    if (cleanActivity === 'cycling') {
      conditions.push(`(LOWER(type) LIKE '%cycl%' OR LOWER(type) LIKE '%bike%' OR LOWER(type) LIKE '%rad%' OR LOWER(type) LIKE '%gravel%' OR LOWER(type) LIKE '%mtb%' OR LOWER(type) = 'cycling')`);
    } else if (cleanActivity === 'running') {
      conditions.push(`(LOWER(type) LIKE '%run%' OR LOWER(type) LIKE '%lauf%' OR LOWER(type) LIKE '%jog%' OR LOWER(type) = 'running')`);
    } else if (cleanActivity === 'hiking') {
      conditions.push(`(LOWER(type) LIKE '%hik%' OR LOWER(type) LIKE '%walk%' OR LOWER(type) LIKE '%wander%' OR LOWER(type) = 'hiking')`);
    } else {
      conditions.push(`LOWER(type) LIKE ?`);
      params.push(`%${cleanActivity.toLowerCase()}%`);
    }
  }

  const cleanQuery = typeof queryText === 'string' ? queryText.trim().slice(0, 128) : '';
  if (cleanQuery) {
    const term = `%${cleanQuery}%`;
    conditions.push(`(name LIKE ? OR description LIKE ? OR location LIKE ? OR type LIKE ?)`);
    params.push(term, term, term, term);
  }

  if (extraFilters) {
    if (extraFilters.startDate && /^\d{4}-\d{2}-\d{2}/.test(extraFilters.startDate)) {
      conditions.push(`substr(date, 1, 10) >= ?`);
      params.push(extraFilters.startDate.slice(0, 10));
    }
    if (extraFilters.endDate && /^\d{4}-\d{2}-\d{2}/.test(extraFilters.endDate)) {
      conditions.push(`substr(date, 1, 10) <= ?`);
      params.push(extraFilters.endDate.slice(0, 10));
    }
    if (typeof extraFilters.minDistance === 'number' && !isNaN(extraFilters.minDistance) && extraFilters.minDistance > 0) {
      conditions.push(`distance >= ?`);
      params.push(extraFilters.minDistance);
    }
    if (typeof extraFilters.maxDistance === 'number' && !isNaN(extraFilters.maxDistance) && extraFilters.maxDistance > 0) {
      conditions.push(`distance <= ?`);
      params.push(extraFilters.maxDistance);
    }
    if (typeof extraFilters.minAscent === 'number' && !isNaN(extraFilters.minAscent) && extraFilters.minAscent > 0) {
      conditions.push(`COALESCE(ascent, 0) >= ?`);
      params.push(extraFilters.minAscent);
    }
    if (extraFilters.hasGps === true) {
      conditions.push(`points_json IS NOT NULL AND length(points_json) > 10`);
    }
  }

  if (conditions.length > 0) {
    sql += ` WHERE ` + conditions.join(' AND ');
  }

  sql += ` ORDER BY date DESC`;

  const activities = db.prepare(sql).all(...params) as DbGarminActivityRecord[];
  return activities.map(act => ({
    ...act,
    id: stripScopedKey(act.id, uid)
  }));
}

export function searchGarminHealthMetrics(startDate?: string, endDate?: string, userId: string = 'default') {
  const uid = normalizeUserId(userId);
  const startFilter = startDate && /^\d{4}-\d{2}-\d{2}/.test(startDate) ? startDate.slice(0, 10) : null;
  const endFilter = endDate && /^\d{4}-\d{2}-\d{2}/.test(endDate) ? endDate.slice(0, 10) : null;

  const queryTable = (tableName: string) => {
    const rows = db.prepare(`SELECT * FROM ${tableName} WHERE user_id = ?`).all(uid) as any[];
    return rows
      .map(r => ({
        ...r,
        date: stripScopedKey(String(r.date || ''), uid)
      }))
      .filter(r => {
        const d = r.date.slice(0, 10);
        if (startFilter && d < startFilter) return false;
        if (endFilter && d > endFilter) return false;
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  };

  return {
    sleep: queryTable('garmin_sleep'),
    weight: queryTable('garmin_weight'),
    stress: queryTable('garmin_stress'),
    rhr: queryTable('garmin_rhr'),
    steps: queryTable('garmin_steps')
  };
}


export function getGarminActivityById(id: string, userId: string = 'default'): DbGarminActivityRecord | null {
  try {
    const uid = normalizeUserId(userId);
    const cleanId = stripScopedKey(typeof id === 'string' ? id.slice(0, 128) : '', uid);
    const scopedId = toScopedKey(cleanId, uid);
    const row = db.prepare('SELECT * FROM garmin_activities WHERE (id = ? OR id = ?) AND user_id = ?').get(scopedId, cleanId, uid) as DbGarminActivityRecord | undefined;
    if (!row) return null;
    return {
      ...row,
      id: stripScopedKey(row.id, uid)
    };
  } catch (e) {
    console.error('Failed to get Garmin activity by ID:', e);
    return null;
  }
}

/**
 * Removes legacy auto-synthesized fake `garmin_steps` (and matching fake calories) rows
 * created by an earlier backfill routine, while strictly preserving all real Garmin measurements.
 * When `userId` is omitted, scans and cleans all users in `garmin_steps`.
 */
export function purgeSyntheticHealthMetricRows(userId?: string): { stepsRemoved: number } {
  const targetUserIds: string[] = userId
    ? [normalizeUserId(userId)]
    : (
        db
          .prepare('SELECT DISTINCT user_id FROM garmin_steps')
          .all() as Array<{ user_id?: string }>
      )
        .map((r) => normalizeUserId(r.user_id))
        .filter((v, idx, arr) => arr.indexOf(v) === idx);

  if (targetUserIds.length === 0) {
    return { stepsRemoved: 0 };
  }

  const isSyntheticDistance = (steps: number, dist: number): boolean => {
    if (!Number.isFinite(dist) || dist <= 0) return true;
    const candidateFactors = [0.00075, 0.000762, 0.00078];
    return candidateFactors.some((f) => Math.abs(dist - Number((steps * f).toFixed(2))) <= 0.03);
  };

  const deleteStepStmt = db.prepare('DELETE FROM garmin_steps WHERE date = ? AND user_id = ?');
  let stepsRemoved = 0;

  const tx = db.transaction(() => {
    for (const uid of targetUserIds) {
      const stepRows = db
        .prepare('SELECT date, steps, calories, distance FROM garmin_steps WHERE user_id = ?')
        .all(uid) as Array<{ date?: string; steps?: number; calories?: number; distance?: number }>;

      if (stepRows.length === 0) continue;

      const actRows = (
        db
          .prepare('SELECT date, type, distance, duration, calories FROM garmin_activities WHERE user_id = ?')
          .all(uid) as DbGarminActivityRecord[]
      ).map((a) => ({
        ...a,
        datePrefix: String(a.date || '').trim().slice(0, 10)
      }));

      const actsByDate = new Map<string, DbGarminActivityRecord[]>();
      for (const a of actRows) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(a.datePrefix)) {
          const list = actsByDate.get(a.datePrefix) || [];
          list.push(a);
          actsByDate.set(a.datePrefix, list);
        }
      }

      for (const row of stepRows) {
        const rawDate = String(row.date || '');
        const dateStr = stripScopedKey(rawDate, uid).slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;

        const actualSteps = Number(row.steps || 0);
        const actualCalories = Number(row.calories || 0);
        const actualDist = Number(row.distance || 0);
        if (!Number.isFinite(actualSteps) || actualSteps <= 0) continue;

        const daySeed = dateStr.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
        const baseFakeSteps = 6200 + (daySeed % 9) * 420;
        const baseFakeCalories = 1850 + Math.round((baseFakeSteps - 6000) * 0.04);

        const dayActs = (actsByDate.get(dateStr) || []).filter((a) => {
          const t = String(a.type || '').toLowerCase();
          return !t.includes('stop_watch') && !t.includes('stopwatch');
        });
        const dayCalories = Math.round(dayActs.reduce((sum, a) => sum + Number(a.calories || 0), 0));
        const dayRunSteps = dayActs.reduce((sum, a) => {
          const t = String(a.type || '').toLowerCase();
          if (t.includes('run') || t.includes('walk') || t.includes('hik') || t.includes('soccer')) {
            return sum + Math.round(Number(a.distance || 0) * 1280);
          }
          return sum + Math.round(Number(a.duration || 0) * 0.15);
        }, 0);

        const actFakeSteps = baseFakeSteps + dayRunSteps;
        const actFakeCalories = 1850 + dayCalories + Math.round((actFakeSteps - 6000) * 0.04);

        // 1. Exact no-activity synthetic fingerprint (e.g. 2026-11-21 => 7460 steps & 1908 kcal)
        const matchesBaseFormula =
          actualSteps === baseFakeSteps &&
          actualCalories > 0 &&
          Math.abs(actualCalories - baseFakeCalories) <= 2;

        // 2. Exact activity-adjusted synthetic fingerprint
        const matchesActFormula =
          actualSteps === actFakeSteps &&
          actualCalories > 0 &&
          Math.abs(actualCalories - actFakeCalories) <= 2;

        // 3. Synthetic calorie formula with synthetic distance factor (catches rows whose activity list changed later)
        const expectedCalFromSteps = 1850 + Math.round((actualSteps - 6000) * 0.04);
        const matchesCalAndSyntheticDist =
          actualSteps >= baseFakeSteps &&
          actualCalories > 0 &&
          (Math.abs(actualCalories - expectedCalFromSteps) <= 1 ||
            (dayCalories > 0 && Math.abs(actualCalories - (expectedCalFromSteps + dayCalories)) <= 2)) &&
          isSyntheticDistance(actualSteps, actualDist);

        if (matchesBaseFormula || matchesActFormula || matchesCalAndSyntheticDist) {
          const info = deleteStepStmt.run(rawDate, uid);
          stepsRemoved += info.changes;
        }
      }
    }
  });

  tx();
  return { stepsRemoved };
}

/**
 * Only repairs unit anomalies on existing real sleep records (awake values saved in seconds instead of minutes).
 * Never synthesizes fake steps, calories, sleep, RHR, or stress rows.
 */
export function backfillMissingHealthMetricsFromExistingData(userId: string = 'default') {
  const uid = normalizeUserId(userId);

  const sleepRows = db
    .prepare('SELECT date, duration, awake FROM garmin_sleep WHERE user_id = ?')
    .all(uid) as Array<{ date?: string; duration?: number; awake?: number }>;

  const updates: Array<{ awake: number; rawDate: string }> = [];
  for (const s of sleepRows) {
    const rawDate = String(s.date || '');
    const duration = Math.max(0, Math.round(Number(s.duration || 0)));
    const awake = Math.max(0, Math.round(Number(s.awake || 0)));
    if (duration > 0 && awake >= 60 && awake <= 600 && awake % 60 === 0) {
      updates.push({ awake: Math.max(1, Math.round(awake / 60)), rawDate });
    }
  }

  if (updates.length === 0) return;

  const updateSleepStmt = db.prepare(
    'UPDATE garmin_sleep SET awake = ? WHERE date = ? AND user_id = ?'
  );
  const tx = db.transaction(() => {
    for (const h of updates) {
      updateSleepStmt.run(h.awake, h.rawDate, uid);
    }
  });
  tx();
}

export function getHealthMetrics(userId: string = 'default', options?: { includePoints?: boolean }) {
  const uid = normalizeUserId(userId);
  const includePoints = options?.includePoints !== false;
  const normalizeDateRows = (tableName: string) => {
    const rows = db.prepare(`SELECT * FROM ${tableName} WHERE user_id = ?`).all(uid) as any[];
    return rows
      .map(r => ({ ...r, date: stripScopedKey(String(r.date || ''), uid) }))
      .sort((a, b) => a.date.localeCompare(b.date));
  };

  const sleep = normalizeDateRows('garmin_sleep');
  const weight = normalizeDateRows('garmin_weight');
  const stress = normalizeDateRows('garmin_stress');
  const rhr = normalizeDateRows('garmin_rhr');
  const steps = normalizeDateRows('garmin_steps');
  const activityColumns = includePoints
    ? '*, CASE WHEN length(points_json) > 10 THEN 1 ELSE 0 END AS has_gps'
    : 'id, name, type, date, distance, duration, ascent, descent, calories, avg_hr, description, location, user_id, country, CASE WHEN length(points_json) > 10 THEN 1 ELSE 0 END AS has_gps';
  const activities = (
    db.prepare(`SELECT ${activityColumns} FROM garmin_activities WHERE user_id = ? ORDER BY date DESC`).all(uid) as DbGarminActivityRecord[]
  ).map(act => ({
    ...act,
    id: stripScopedKey(act.id, uid)
  }));

  return { sleep, weight, stress, rhr, steps, activities };
}

export function clearHealthMetrics(userId: string = 'default') {
  const uid = normalizeUserId(userId);
  db.prepare('DELETE FROM garmin_sleep WHERE user_id = ?').run(uid);
  db.prepare('DELETE FROM garmin_weight WHERE user_id = ?').run(uid);
  db.prepare('DELETE FROM garmin_stress WHERE user_id = ?').run(uid);
  db.prepare('DELETE FROM garmin_rhr WHERE user_id = ?').run(uid);
  db.prepare('DELETE FROM garmin_steps WHERE user_id = ?').run(uid);
  db.prepare('DELETE FROM garmin_activities WHERE user_id = ?').run(uid);
  db.prepare(`DELETE FROM activities_catalog_fts WHERE user_id = ? AND key LIKE 'garmin:%'`).run(uid);
  db.prepare(`DELETE FROM activities_catalog WHERE user_id = ? AND source = 'garmin'`).run(uid);
}

export function runInTransaction(fn: () => void) {
  const trx = db.transaction(fn);
  trx();
}

export interface AppVersionRecord {
  id: number;
  version: string;
  updated_at: string;
  changelog: string;
}

export function getAppVersions(): AppVersionRecord[] {
  try {
    return db.prepare('SELECT * FROM app_version ORDER BY id DESC').all() as AppVersionRecord[];
  } catch (e) {
    console.error('Failed to get app versions from DB:', e);
    return [];
  }
}

export function addAppVersion(version: string, changelog: string): boolean {
  try {
    const safeVer = String(version || '').slice(0, 32);
    const safeChangelog = String(changelog || '').slice(0, 50000);
    const stmt = db.prepare('INSERT OR REPLACE INTO app_version (version, updated_at, changelog) VALUES (?, ?, ?)');
    stmt.run(safeVer, new Date().toISOString(), safeChangelog);
    return true;
  } catch (e) {
    console.error('Failed to add/update app version in DB:', e);
    return false;
  }
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_SETTINGS_KEYS = new Set([
  'app_password_hash',
  'garmin_personal_api_key',
  'garmin_personal_api_key_enc',
  'garmin_personal_api_base_url',
  'garmin_personal_token_expires_at'
]);

export function getSetting(key: string, defaultValue: string, userId: string = 'default'): string {
  try {
    if (!key || typeof key !== 'string' || FORBIDDEN_KEYS.has(key)) {
      return defaultValue;
    }
    const uid = normalizeUserId(userId);
    const cleanKey = key.slice(0, 128);

    const scopedRow = db.prepare('SELECT value FROM user_settings_scoped WHERE user_id = ? AND key = ?').get(uid, cleanKey) as { value: string } | undefined;
    if (scopedRow) {
      return scopedRow.value;
    }

    if (uid === 'default') {
      const row = db.prepare('SELECT value FROM user_settings WHERE key = ?').get(cleanKey) as { value: string } | undefined;
      return row ? row.value : defaultValue;
    }

    return defaultValue;
  } catch (e) {
    return defaultValue;
  }
}

export function saveSetting(key: string, value: string, userId: string = 'default'): boolean {
  try {
    if (!key || typeof key !== 'string' || FORBIDDEN_KEYS.has(key)) {
      return false;
    }
    const uid = normalizeUserId(userId);
    const cleanKey = key.slice(0, 128);
    const cleanValue = typeof value === 'string' ? value.slice(0, 50000) : String(value ?? '').slice(0, 50000);

    db.prepare(`
      INSERT OR REPLACE INTO user_settings_scoped (user_id, key, value, updated_at)
      VALUES (?, ?, ?, strftime('%Y-%m-%d %H:%M:%f', 'now'))
    `).run(uid, cleanKey, cleanValue);

    if (uid === 'default') {
      db.prepare('INSERT OR REPLACE INTO user_settings (key, value) VALUES (?, ?)').run(cleanKey, cleanValue);
    }
    return true;
  } catch (e) {
    console.error(`Failed to save setting ${key}:`, e);
    return false;
  }
}

export function deleteSetting(key: string, userId: string = 'default'): boolean {
  try {
    if (!key || typeof key !== 'string' || FORBIDDEN_KEYS.has(key)) {
      return false;
    }
    const uid = normalizeUserId(userId);
    const cleanKey = key.slice(0, 128);
    const infoScoped = db.prepare('DELETE FROM user_settings_scoped WHERE user_id = ? AND key = ?').run(uid, cleanKey);
    let changes = infoScoped.changes;

    if (uid === 'default') {
      const infoLegacy = db.prepare('DELETE FROM user_settings WHERE key = ?').run(cleanKey);
      changes += infoLegacy.changes;
    }
    return changes > 0;
  } catch (e) {
    console.error(`Failed to delete setting ${key}:`, e);
    return false;
  }
}

export function getAllSettings(userId: string = 'default'): Record<string, string> {
  try {
    const uid = normalizeUserId(userId);
    const settings: Record<string, string> = Object.create(null);

    if (uid === 'default') {
      const legacyRows = db.prepare('SELECT key, value FROM user_settings').all() as { key: string; value: string }[];
      for (const row of legacyRows) {
        if (row.key && typeof row.key === 'string' && !FORBIDDEN_KEYS.has(row.key) && !SENSITIVE_SETTINGS_KEYS.has(row.key)) {
          settings[row.key] = row.value;
        }
      }
    }

    const scopedRows = db.prepare('SELECT key, value FROM user_settings_scoped WHERE user_id = ?').all(uid) as { key: string; value: string }[];
    for (const row of scopedRows) {
      if (row.key && typeof row.key === 'string' && !FORBIDDEN_KEYS.has(row.key) && !SENSITIVE_SETTINGS_KEYS.has(row.key)) {
        settings[row.key] = row.value;
      }
    }
    return settings;
  } catch (e) {
    return Object.create(null);
  }
}

// ============================================================================
// HIGH-SPEED UNIFIED ACTIVITIES CATALOG (INDEXED TABLE + FTS5 + BULK OPS)
// ============================================================================

export type CatalogSource = 'library' | 'garmin';
export type CatalogActivityCategory = 'cycling' | 'running' | 'hiking' | 'other';
export type CatalogSortBy =
  | 'date-desc'
  | 'date-asc'
  | 'distance-desc'
  | 'ascent-desc'
  | 'duration-desc'
  | 'name-asc';

export interface CatalogQueryOptions {
  q?: string;
  source?: 'all' | CatalogSource;
  activityType?: 'all' | CatalogActivityCategory;
  country?: string;
  month?: string;
  startDate?: string;
  endDate?: string;
  minDistance?: number;
  maxDistance?: number;
  minAscent?: number;
  hasGpsOnly?: boolean;
  sortBy?: CatalogSortBy;
  limit?: number;
  offset?: number;
}

export interface CatalogActivityItem {
  key: string; // `${source}:${id}`
  source: CatalogSource;
  id: string;
  workspaceTrackId: string;
  name: string;
  rawType: string;
  activityCategory: CatalogActivityCategory;
  timestampIso: string;
  monthKey: string;
  country: string;
  distanceKm: number;
  ascentM: number;
  descentM: number;
  durationSec: number;
  avgHr: number | null;
  calories: number | null;
  location: string;
  description: string;
  tags: string[];
  originalFilename: string;
  color: string;
  hasGps: boolean;
}

export interface CatalogMonthSummary {
  monthKey: string;
  count: number;
  totalDistanceKm: number;
  totalAscentM: number;
}

export interface CatalogCountrySummary {
  country: string;
  count: number;
  totalDistanceKm: number;
  totalAscentM: number;
}

export interface CatalogQueryResult {
  items: CatalogActivityItem[];
  totalCount: number;
  databaseTotalCount: number;
  hasMore: boolean;
  summaryStats: {
    totalDistanceKm: number;
    totalAscentM: number;
    totalDurationSec: number;
    garminCount: number;
    libraryCount: number;
  };
  monthSummaries: CatalogMonthSummary[];
  countrySummaries: CatalogCountrySummary[];
}

export interface CatalogActivityRef {
  source: CatalogSource;
  id: string;
}

export function classifyActivityCategory(rawType: string, name: string = ''): CatalogActivityCategory {
  const typeLower = (rawType || '').toLowerCase().trim();
  if (typeLower) {
    if (
      typeLower.includes('hik') ||
      typeLower.includes('walk') ||
      typeLower.includes('wander') ||
      typeLower.includes('mountaineer')
    ) {
      return 'hiking';
    }
    if (
      typeLower.includes('cycl') ||
      typeLower.includes('bike') ||
      typeLower.includes('biking') ||
      typeLower.includes('rad') ||
      typeLower.includes('gravel') ||
      typeLower.includes('mtb') ||
      typeLower.includes('virtual_ride') ||
      typeLower === 'ride'
    ) {
      return 'cycling';
    }
    if (
      typeLower.includes('run') ||
      typeLower.includes('lauf') ||
      typeLower.includes('jog') ||
      typeLower.includes('treadmill')
    ) {
      return 'running';
    }
    if (typeLower !== 'other' && typeLower !== 'unknown' && typeLower !== 'uncategorized') {
      return 'other';
    }
  }

  const sanitizedName = (name || '')
    .toLowerCase()
    .replace(/umrundung|rundkurs|rundfahrt|rundstrecke|rundwander|rund um|runde/g, ' ');
  if (sanitizedName.includes('hik') || sanitizedName.includes('walk') || sanitizedName.includes('wander')) {
    return 'hiking';
  }
  if (
    sanitizedName.includes('cycl') ||
    sanitizedName.includes('bike') ||
    sanitizedName.includes('biking') ||
    sanitizedName.includes('rad') ||
    sanitizedName.includes('gravel') ||
    sanitizedName.includes('mtb') ||
    sanitizedName.includes('rennrad')
  ) {
    return 'cycling';
  }
  if (sanitizedName.includes('run') || sanitizedName.includes('lauf') || sanitizedName.includes('jog')) {
    return 'running';
  }
  return 'other';
}

export function healCorruptedHealthAndActivityMetrics(): {
  stationaryResetCount: number;
  virtualStubResetCount: number;
  stepsDistanceHealedCount: number;
} {
  const tx = db.transaction(() => {
    const stationaryRes = db
      .prepare(
        `UPDATE garmin_activities
         SET distance = 0, ascent = 0, descent = 0
         WHERE LOWER(COALESCE(type, '')) IN (
           'stop_watch', 'stopwatch', 'strength_training', 'strength', 'krafttraining',
           'hiit', 'indoor_cardio', 'cardio', 'yoga', 'pilates', 'breathwork', 'meditation'
         )
           AND (COALESCE(distance, 0) > 0 OR COALESCE(ascent, 0) > 0 OR COALESCE(descent, 0) > 0)`
      )
      .run();

    const virtualStubRes = db
      .prepare(
        `UPDATE garmin_activities
         SET distance = 0
         WHERE (points_json IS NULL OR LENGTH(TRIM(points_json)) <= 2)
           AND COALESCE(duration, 0) > 0
           AND COALESCE(distance, 0) > 0
           AND ABS((distance / (duration / 3600.0)) - 21.6255) < 0.05`
      )
      .run();

    const stepsRes = db
      .prepare(
        `UPDATE garmin_steps
         SET distance = ROUND(steps * 0.000762, 2)
         WHERE COALESCE(steps, 0) > 0
           AND (distance IS NULL OR distance <= 0 OR distance > steps * 0.0013)`
      )
      .run();

    return {
      stationaryResetCount: stationaryRes.changes,
      virtualStubResetCount: virtualStubRes.changes,
      stepsDistanceHealedCount: stepsRes.changes,
    };
  });

  const result = tx();
  rebuildActivitiesCatalog();
  return result;
}

function computeTimestampFields(rawDate?: string | null): {
  timestampIso: string;
  timestampSort: string;
  monthKey: string;
} {
  const trimmed = typeof rawDate === 'string' ? rawDate.trim() : '';
  const timestampIso = trimmed || '';
  const sortBase = (trimmed || '1970-01-01 00:00:00').slice(0, 19).replace('T', ' ');
  const timestampSort = sortBase.length === 10 ? `${sortBase} 00:00:00` : sortBase;
  const monthKey =
    trimmed.length >= 7 && /^\d{4}-\d{2}/.test(trimmed) ? trimmed.slice(0, 7) : 'unknown';
  return { timestampIso, timestampSort, monthKey };
}

function computeHasGpsFlag(pointsJson?: string | null, tags?: string | null, rawFileJson?: string | null): number {
  if (!pointsJson || typeof pointsJson !== 'string' || pointsJson.length <= 20) return 0;
  if (tags && tags.toLowerCase().includes('indoor/virtuell')) return 0;
  if (rawFileJson && rawFileJson.toLowerCase().includes('"isvirtual":true')) return 0;
  try {
    const parsed = JSON.parse(pointsJson);
    if (Array.isArray(parsed)) {
      return parsed.length >= 2 ? 1 : 0;
    }
    if (parsed && typeof parsed === 'object') {
      const arrayKey = Object.keys(parsed).find((k) => Array.isArray((parsed as any)[k]));
      if (arrayKey) {
        return (parsed as any)[arrayKey].length >= 2 ? 1 : 0;
      }
    }
    return 0;
  } catch {
    return pointsJson.length > 20 ? 1 : 0;
  }
}

interface CatalogRowInsert {
  key: string;
  source: CatalogSource;
  rawId: string;
  userId: string;
  name: string;
  rawType: string;
  activityCategory: CatalogActivityCategory;
  timestampIso: string;
  timestampSort: string;
  monthKey: string;
  country: string;
  distanceKm: number;
  ascentM: number;
  descentM: number;
  durationSec: number;
  avgHr: number | null;
  calories: number | null;
  location: string;
  description: string;
  tags: string;
  originalFilename: string;
  color: string;
  hasGps: number;
}

function upsertCatalogRow(row: CatalogRowInsert): void {
  const catalogKey = `${row.source}:${row.rawId}`;
  db.prepare(`
    INSERT OR REPLACE INTO activities_catalog (
      key, source, raw_id, user_id, name, raw_type, activity_category,
      timestamp_iso, timestamp_sort, month_key, country, distance_km, ascent_m,
      descent_m, duration_sec, avg_hr, calories, location, description, tags,
      original_filename, color, has_gps
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    catalogKey,
    row.source,
    row.rawId,
    row.userId,
    row.name,
    row.rawType,
    row.activityCategory,
    row.timestampIso,
    row.timestampSort,
    row.monthKey,
    row.country,
    row.distanceKm,
    row.ascentM,
    row.descentM,
    row.durationSec,
    row.avgHr,
    row.calories,
    row.location,
    row.description,
    row.tags,
    row.originalFilename,
    row.color,
    row.hasGps
  );

  db.prepare(`DELETE FROM activities_catalog_fts WHERE key = ?`).run(catalogKey);
  db.prepare(`
    INSERT INTO activities_catalog_fts (
      key, user_id, name, location, country, description, tags, original_filename, raw_type
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    catalogKey,
    row.userId,
    row.name,
    row.location,
    row.country,
    row.description,
    row.tags,
    row.originalFilename,
    row.rawType
  );
}

function deleteCatalogRow(source: CatalogSource, rawId: string, uid: string): void {
  const key = `${source}:${rawId}`;
  db.prepare(`DELETE FROM activities_catalog_fts WHERE key = ? AND user_id = ?`).run(key, uid);
  db.prepare(`DELETE FROM activities_catalog WHERE key = ? AND user_id = ?`).run(key, uid);
}

function buildLibraryCatalogRow(r: any): CatalogRowInsert {
  const uid = normalizeUserId(r.user_id);
  const name = String(r.name || '').trim() || 'Unbenannte Route';
  const rawType = String(r.activity_type || 'cycling');
  const tags = String(r.tags || '');
  const hasGps = computeHasGpsFlag(r.points_json, tags, r.raw_file_json);
  const { timestampIso, timestampSort, monthKey } = computeTimestampFields(r.date_created);
  const country = resolveActivityCountry({
    explicitCountry: r.country,
    pointsJson: hasGps ? r.points_json : null,
    name,
    tags,
    isVirtual: hasGps === 0
  });

  return {
    key: `library:${r.id}`,
    source: 'library',
    rawId: r.id,
    userId: uid,
    name,
    rawType,
    activityCategory: classifyActivityCategory(rawType),
    timestampIso,
    timestampSort,
    monthKey,
    country,
    distanceKm: Number(r.distance || 0),
    ascentM: Number(r.ascent || 0),
    descentM: Number(r.descent || 0),
    durationSec: Number(r.duration || 0),
    avgHr: null,
    calories: null,
    location: '',
    description: String(r.description || ''),
    tags,
    originalFilename: String(r.original_filename || ''),
    color: String(r.color || '#3b82f6'),
    hasGps
  };
}

function buildGarminCatalogRow(r: any): CatalogRowInsert {
  const uid = normalizeUserId(r.user_id);
  const name = String(r.name || '').trim() || 'Garmin Aktivität';
  const rawType = String(r.type || 'cycling');
  const hasGps = computeHasGpsFlag(r.points_json, '', '');
  const { timestampIso, timestampSort, monthKey } = computeTimestampFields(r.date);
  const location = String(r.location || '');
  const country = resolveActivityCountry({
    explicitCountry: r.country,
    pointsJson: hasGps ? r.points_json : null,
    location,
    name,
    isVirtual: hasGps === 0
  });

  return {
    key: `garmin:${r.id}`,
    source: 'garmin',
    rawId: r.id,
    userId: uid,
    name,
    rawType,
    activityCategory: classifyActivityCategory(rawType, name),
    timestampIso,
    timestampSort,
    monthKey,
    country,
    distanceKm: Number(r.distance || 0),
    ascentM: Number(r.ascent || 0),
    descentM: Number(r.descent || 0),
    durationSec: Number(r.duration || 0),
    avgHr: r.avg_hr !== null && r.avg_hr !== undefined ? Number(r.avg_hr) : null,
    calories: r.calories !== null && r.calories !== undefined ? Number(r.calories) : null,
    location,
    description: String(r.description || ''),
    tags: '',
    originalFilename: '',
    color: '#f97316',
    hasGps
  };
}

export function syncCatalogEntryForLibraryTrack(rawId: string, userId: string = 'default'): void {
  const uid = normalizeUserId(userId);
  const row = db
    .prepare(
      `SELECT id, name, distance, ascent, descent, duration, activity_type, description, tags,
              date_created, original_filename, color, points_json, raw_file_json, user_id, country
       FROM tracks WHERE id = ? AND user_id = ?`
    )
    .get(rawId, uid) as any;
  if (!row) return;
  const catalogRow = buildLibraryCatalogRow(row);
  if ((!row.country || row.country === '') && catalogRow.country) {
    db.prepare(`UPDATE tracks SET country = ? WHERE id = ? AND user_id = ?`).run(catalogRow.country, rawId, uid);
  }
  upsertCatalogRow(catalogRow);
}

export function syncCatalogEntryForGarminActivity(rawId: string, userId: string = 'default'): void {
  const uid = normalizeUserId(userId);
  const row = db
    .prepare(
      `SELECT id, name, type, date, distance, duration, ascent, descent, calories, avg_hr,
              description, location, points_json, user_id, country
       FROM garmin_activities WHERE id = ? AND user_id = ?`
    )
    .get(rawId, uid) as any;
  if (!row) return;
  const catalogRow = buildGarminCatalogRow(row);
  if ((!row.country || row.country === '') && catalogRow.country) {
    db.prepare(`UPDATE garmin_activities SET country = ? WHERE id = ? AND user_id = ?`).run(catalogRow.country, rawId, uid);
  }
  upsertCatalogRow(catalogRow);
}

export function rebuildActivitiesCatalog(
  targetUserId?: string,
  options?: { recomputeFromGps?: boolean }
): { indexedCount: number; countriesResolved: number } {
  return executeWithCorruptionRecovery(() => {
    const uidFilter = targetUserId ? normalizeUserId(targetUserId) : null;
    const recomputeFromGps = Boolean(options?.recomputeFromGps);
    let indexedCount = 0;
    let countriesResolved = 0;

    const libRows = (uidFilter
      ? db
          .prepare(
            `SELECT id, name, distance, ascent, descent, duration, activity_type, description, tags,
                    date_created, original_filename, color, points_json, raw_file_json, user_id, country
             FROM tracks WHERE user_id = ?`
          )
          .all(uidFilter)
      : db
          .prepare(
            `SELECT id, name, distance, ascent, descent, duration, activity_type, description, tags,
                    date_created, original_filename, color, points_json, raw_file_json, user_id, country
             FROM tracks`
          )
          .all()) as any[];

    const garminRows = (uidFilter
      ? db
          .prepare(
            `SELECT id, name, type, date, distance, duration, ascent, descent, calories, avg_hr,
                    description, location, points_json, user_id, country
             FROM garmin_activities WHERE user_id = ?`
          )
          .all(uidFilter)
      : db
          .prepare(
            `SELECT id, name, type, date, distance, duration, ascent, descent, calories, avg_hr,
                    description, location, points_json, user_id, country
             FROM garmin_activities`
          )
          .all()) as any[];

    const trx = db.transaction(() => {
      if (uidFilter) {
        db.prepare(`DELETE FROM activities_catalog_fts WHERE user_id = ?`).run(uidFilter);
        db.prepare(`DELETE FROM activities_catalog WHERE user_id = ?`).run(uidFilter);
      } else {
        db.prepare(`DELETE FROM activities_catalog_fts`).run();
        db.prepare(`DELETE FROM activities_catalog`).run();
      }

      const insertCatalogStmt = db.prepare(`
        INSERT OR REPLACE INTO activities_catalog (
          key, source, raw_id, user_id, name, raw_type, activity_category,
          timestamp_iso, timestamp_sort, month_key, country, distance_km, ascent_m,
          descent_m, duration_sec, avg_hr, calories, location, description, tags,
          original_filename, color, has_gps
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertFtsStmt = db.prepare(`
        INSERT INTO activities_catalog_fts (
          key, user_id, name, location, country, description, tags, original_filename, raw_type
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const updateTrackCountryStmt = db.prepare(`UPDATE tracks SET country = ? WHERE id = ?`);
      const updateGarminCountryStmt = db.prepare(`UPDATE garmin_activities SET country = ? WHERE id = ?`);

      for (const r of libRows) {
        const rowInput =
          recomputeFromGps && typeof r.points_json === 'string' && r.points_json.length > 20
            ? { ...r, country: '' }
            : r;
        const cRow = buildLibraryCatalogRow(rowInput);
        if (cRow.country && cRow.country !== String(r.country || '')) {
          updateTrackCountryStmt.run(cRow.country, r.id);
          countriesResolved++;
        }
        insertCatalogStmt.run(
          cRow.key,
          cRow.source,
          cRow.rawId,
          cRow.userId,
          cRow.name,
          cRow.rawType,
          cRow.activityCategory,
          cRow.timestampIso,
          cRow.timestampSort,
          cRow.monthKey,
          cRow.country,
          cRow.distanceKm,
          cRow.ascentM,
          cRow.descentM,
          cRow.durationSec,
          cRow.avgHr,
          cRow.calories,
          cRow.location,
          cRow.description,
          cRow.tags,
          cRow.originalFilename,
          cRow.color,
          cRow.hasGps
        );
        insertFtsStmt.run(
          cRow.key,
          cRow.userId,
          cRow.name,
          cRow.location,
          cRow.country,
          cRow.description,
          cRow.tags,
          cRow.originalFilename,
          cRow.rawType
        );
        indexedCount++;
      }

      for (const r of garminRows) {
        const rowInput =
          recomputeFromGps && typeof r.points_json === 'string' && r.points_json.length > 20
            ? { ...r, country: '' }
            : r;
        const cRow = buildGarminCatalogRow(rowInput);
        if (cRow.country && cRow.country !== String(r.country || '')) {
          updateGarminCountryStmt.run(cRow.country, r.id);
          countriesResolved++;
        }
        insertCatalogStmt.run(
          cRow.key,
          cRow.source,
          cRow.rawId,
          cRow.userId,
          cRow.name,
          cRow.rawType,
          cRow.activityCategory,
          cRow.timestampIso,
          cRow.timestampSort,
          cRow.monthKey,
          cRow.country,
          cRow.distanceKm,
          cRow.ascentM,
          cRow.descentM,
          cRow.durationSec,
          cRow.avgHr,
          cRow.calories,
          cRow.location,
          cRow.description,
          cRow.tags,
          cRow.originalFilename,
          cRow.color,
          cRow.hasGps
        );
        insertFtsStmt.run(
          cRow.key,
          cRow.userId,
          cRow.name,
          cRow.location,
          cRow.country,
          cRow.description,
          cRow.tags,
          cRow.originalFilename,
          cRow.rawType
        );
        indexedCount++;
      }
    });

    trx();
    return { indexedCount, countriesResolved };
  });
}

function ensureCatalogForUser(uid: string): void {
  const catRow = db.prepare(`SELECT 1 FROM activities_catalog WHERE user_id = ? LIMIT 1`).get(uid);
  if (catRow) return;
  const hasTrack = db.prepare(`SELECT 1 FROM tracks WHERE user_id = ? LIMIT 1`).get(uid);
  const hasGarmin = db.prepare(`SELECT 1 FROM garmin_activities WHERE user_id = ? LIMIT 1`).get(uid);
  if (hasTrack || hasGarmin) {
    rebuildActivitiesCatalog(uid);
  }
}

function buildCatalogFtsTokens(rawQuery: string): { ftsQuery: string | null; shortTokens: string[] } {
  const tokens = rawQuery
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 8);
  const ftsTokens: string[] = [];
  const shortTokens: string[] = [];
  for (const t of tokens) {
    const cleaned = t.replace(/"/g, '');
    if (cleaned.length >= 3) {
      ftsTokens.push(`"${cleaned}"`);
    } else if (cleaned.length > 0) {
      shortTokens.push(cleaned);
    }
  }
  return {
    ftsQuery: ftsTokens.length > 0 ? ftsTokens.join(' ') : null,
    shortTokens
  };
}

function buildCatalogWhereClause(
  options: CatalogQueryOptions,
  uid: string,
  omitDimensions?: { country?: boolean; month?: boolean }
): { whereSql: string; params: any[] } {
  const conditions: string[] = [`user_id = ?`];
  const params: any[] = [uid];

  if (options.source === 'library' || options.source === 'garmin') {
    conditions.push(`source = ?`);
    params.push(options.source);
  }

  if (
    options.activityType === 'cycling' ||
    options.activityType === 'running' ||
    options.activityType === 'hiking' ||
    options.activityType === 'other'
  ) {
    conditions.push(`activity_category = ?`);
    params.push(options.activityType);
  }

  if (!omitDimensions?.country && typeof options.country === 'string' && options.country.trim().length > 0) {
    const cleanCountry = options.country.trim();
    if (cleanCountry === '__unknown__' || cleanCountry.toLowerCase() === 'unknown') {
      conditions.push(`country = ''`);
    } else {
      conditions.push(`country = ?`);
      params.push(normalizeCountryLabel(cleanCountry));
    }
  }

  if (!omitDimensions?.month && typeof options.month === 'string' && options.month.trim().length > 0) {
    const cleanMonth = options.month.trim();
    if (cleanMonth === 'unknown') {
      conditions.push(`month_key = 'unknown'`);
    } else if (/^\d{4}-\d{2}$/.test(cleanMonth)) {
      conditions.push(`month_key = ?`);
      params.push(cleanMonth);
    } else if (/^\d{4}$/.test(cleanMonth)) {
      conditions.push(`month_key LIKE ?`);
      params.push(`${cleanMonth}-%`);
    }
  }

  const rawQuery = typeof options.q === 'string' ? options.q.trim().slice(0, 160) : '';
  if (rawQuery) {
    const { ftsQuery, shortTokens } = buildCatalogFtsTokens(rawQuery);
    if (ftsQuery) {
      conditions.push(
        `key IN (SELECT key FROM activities_catalog_fts WHERE activities_catalog_fts MATCH ? AND user_id = ?)`
      );
      params.push(ftsQuery, uid);
    }
    for (const shortTok of shortTokens) {
      const pattern = `%${shortTok.toLowerCase()}%`;
      conditions.push(
        `(LOWER(name) LIKE ? OR LOWER(location) LIKE ? OR LOWER(country) LIKE ? OR LOWER(description) LIKE ? OR LOWER(tags) LIKE ? OR LOWER(original_filename) LIKE ? OR LOWER(raw_type) LIKE ?)`
      );
      params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern);
    }
  }

  if (options.startDate && /^\d{4}-\d{2}-\d{2}/.test(options.startDate)) {
    conditions.push(`SUBSTR(timestamp_sort, 1, 10) >= ?`);
    params.push(options.startDate.slice(0, 10));
  }

  if (options.endDate && /^\d{4}-\d{2}-\d{2}/.test(options.endDate)) {
    conditions.push(`SUBSTR(timestamp_sort, 1, 10) <= ?`);
    params.push(options.endDate.slice(0, 10));
  }

  if (typeof options.minDistance === 'number' && !isNaN(options.minDistance) && options.minDistance > 0) {
    conditions.push(`distance_km >= ?`);
    params.push(options.minDistance);
  }

  if (typeof options.maxDistance === 'number' && !isNaN(options.maxDistance) && options.maxDistance > 0) {
    conditions.push(`distance_km <= ?`);
    params.push(options.maxDistance);
  }

  if (typeof options.minAscent === 'number' && !isNaN(options.minAscent) && options.minAscent > 0) {
    conditions.push(`ascent_m >= ?`);
    params.push(options.minAscent);
  }

  if (options.hasGpsOnly === true) {
    conditions.push(`has_gps = 1`);
  }

  const whereSql = `WHERE ${conditions.join(' AND ')}`;
  return { whereSql, params };
}

function getCatalogOrderBySql(sortBy?: CatalogSortBy): string {
  switch (sortBy) {
    case 'date-asc':
      return `timestamp_sort ASC, name COLLATE NOCASE ASC`;
    case 'distance-desc':
      return `distance_km DESC, timestamp_sort DESC`;
    case 'ascent-desc':
      return `ascent_m DESC, timestamp_sort DESC`;
    case 'duration-desc':
      return `duration_sec DESC, timestamp_sort DESC`;
    case 'name-asc':
      return `name COLLATE NOCASE ASC, timestamp_sort DESC`;
    case 'date-desc':
    default:
      return `timestamp_sort DESC, name COLLATE NOCASE ASC`;
  }
}

export function getTotalCatalogCount(
  userId: string = 'default',
  source?: 'all' | CatalogSource
): number {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    ensureCatalogForUser(uid);
    if (source === 'garmin' || source === 'library') {
      const row = db
        .prepare(`SELECT COUNT(*) AS total FROM activities_catalog WHERE user_id = ? AND source = ?`)
        .get(uid, source) as { total: number } | undefined;
      return Number(row?.total || 0);
    }
    const row = db
      .prepare(`SELECT COUNT(*) AS total FROM activities_catalog WHERE user_id = ?`)
      .get(uid) as { total: number } | undefined;
    return Number(row?.total || 0);
  });
}

export function queryActivitiesCatalog(
  options: CatalogQueryOptions = {},
  userId: string = 'default'
): CatalogQueryResult {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    ensureCatalogForUser(uid);

    const limit = Math.min(10000, Math.max(10, Math.round(Number(options.limit || 150))));
    const offset = Math.max(0, Math.round(Number(options.offset || 0)));

    const { whereSql, params } = buildCatalogWhereClause(options, uid);
    const { whereSql: monthFacetWhere, params: monthFacetParams } = buildCatalogWhereClause(options, uid, { month: true });
    const { whereSql: countryFacetWhere, params: countryFacetParams } = buildCatalogWhereClause(options, uid, { country: true });
    const orderBySql = getCatalogOrderBySql(options.sortBy);

    const databaseTotalCount = getTotalCatalogCount(uid, options.source);

    const summaryRow = db
      .prepare(
        `SELECT
           COUNT(*) AS total_count,
           COALESCE(SUM(distance_km), 0) AS total_distance_km,
           COALESCE(SUM(ascent_m), 0) AS total_ascent_m,
           COALESCE(SUM(duration_sec), 0) AS total_duration_sec,
           COALESCE(SUM(CASE WHEN source = 'garmin' THEN 1 ELSE 0 END), 0) AS garmin_count,
           COALESCE(SUM(CASE WHEN source = 'library' THEN 1 ELSE 0 END), 0) AS library_count
         FROM activities_catalog
         ${whereSql}`
      )
      .get(...params) as any;

    const totalCount = Number(summaryRow?.total_count || 0);

    const monthRows = db
      .prepare(
        `SELECT
           month_key,
           COUNT(*) AS count,
           COALESCE(SUM(distance_km), 0) AS total_distance_km,
           COALESCE(SUM(ascent_m), 0) AS total_ascent_m
         FROM activities_catalog
         ${monthFacetWhere}
         GROUP BY month_key
         ORDER BY month_key DESC`
      )
      .all(...monthFacetParams) as any[];

    const countryRows = db
      .prepare(
        `SELECT
           CASE WHEN country = '' THEN '__unknown__' ELSE country END AS country_key,
           COUNT(*) AS count,
           COALESCE(SUM(distance_km), 0) AS total_distance_km,
           COALESCE(SUM(ascent_m), 0) AS total_ascent_m
         FROM activities_catalog
         ${countryFacetWhere}
         GROUP BY country_key
         ORDER BY count DESC, country_key ASC`
      )
      .all(...countryFacetParams) as any[];

    const rawItems = db
      .prepare(
        `SELECT
           source,
           raw_id,
           name,
           raw_type,
           activity_category,
           timestamp_iso,
           month_key,
           country,
           distance_km,
           ascent_m,
           descent_m,
           duration_sec,
           avg_hr,
           calories,
           location,
           description,
           tags,
           original_filename,
           color,
           has_gps
         FROM activities_catalog
         ${whereSql}
         ORDER BY ${orderBySql}
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as any[];

    const items: CatalogActivityItem[] = rawItems.map((r) => {
      const cleanId = stripScopedKey(String(r.raw_id || ''), uid);
      const source = r.source as CatalogSource;
      const tagsList =
        typeof r.tags === 'string' && r.tags.trim().length > 0
          ? r.tags
              .split(',')
              .map((t: string) => t.trim())
              .filter(Boolean)
          : [];

      return {
        key: `${source}:${cleanId}`,
        source,
        id: cleanId,
        workspaceTrackId: source === 'garmin' ? `garmin-act-${cleanId}` : cleanId,
        name: String(r.name || ''),
        rawType: String(r.raw_type || ''),
        activityCategory: (r.activity_category || 'other') as CatalogActivityCategory,
        timestampIso: String(r.timestamp_iso || ''),
        monthKey: String(r.month_key || 'unknown'),
        country: String(r.country || ''),
        distanceKm: Number(r.distance_km || 0),
        ascentM: Math.round(Number(r.ascent_m || 0)),
        descentM: Math.round(Number(r.descent_m || 0)),
        durationSec: Math.round(Number(r.duration_sec || 0)),
        avgHr: r.avg_hr !== null && r.avg_hr !== undefined ? Math.round(Number(r.avg_hr)) : null,
        calories: r.calories !== null && r.calories !== undefined ? Math.round(Number(r.calories)) : null,
        location: String(r.location || ''),
        description: String(r.description || ''),
        tags: tagsList,
        originalFilename: String(r.original_filename || ''),
        color: String(r.color || (source === 'garmin' ? '#f97316' : '#3b82f6')),
        hasGps: r.has_gps === 1
      };
    });

    return {
      items,
      totalCount,
      databaseTotalCount,
      hasMore: offset + items.length < totalCount,
      summaryStats: {
        totalDistanceKm: Number(summaryRow?.total_distance_km || 0),
        totalAscentM: Math.round(Number(summaryRow?.total_ascent_m || 0)),
        totalDurationSec: Math.round(Number(summaryRow?.total_duration_sec || 0)),
        garminCount: Number(summaryRow?.garmin_count || 0),
        libraryCount: Number(summaryRow?.library_count || 0)
      },
      monthSummaries: monthRows.map((m) => ({
        monthKey: String(m.month_key || 'unknown'),
        count: Number(m.count || 0),
        totalDistanceKm: Number(m.total_distance_km || 0),
        totalAscentM: Math.round(Number(m.total_ascent_m || 0))
      })),
      countrySummaries: countryRows.map((c) => ({
        country: String(c.country_key || '__unknown__'),
        count: Number(c.count || 0),
        totalDistanceKm: Number(c.total_distance_km || 0),
        totalAscentM: Math.round(Number(c.total_ascent_m || 0))
      }))
    };
  });
}

export function getFilteredActivityRefs(
  options: CatalogQueryOptions = {},
  maxLimit: number = 10000,
  userId: string = 'default'
): CatalogActivityRef[] {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    ensureCatalogForUser(uid);
    const { whereSql, params } = buildCatalogWhereClause(options, uid);
    const orderBySql = getCatalogOrderBySql(options.sortBy);
    const safeLimit = Math.min(20000, Math.max(1, Math.round(maxLimit)));

    const rows = db
      .prepare(
        `SELECT source, raw_id
         FROM activities_catalog
         ${whereSql}
         ORDER BY ${orderBySql}
         LIMIT ?`
      )
      .all(...params, safeLimit) as { source: CatalogSource; raw_id: string }[];

    return rows.map((r) => ({
      source: r.source,
      id: stripScopedKey(String(r.raw_id || ''), uid)
    }));
  });
}

export function getActivitiesBulkFull(
  refs: CatalogActivityRef[],
  userId: string = 'default'
): { libraryRecords: DbTrackRecord[]; garminRecords: DbGarminActivityRecord[] } {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    const libraryRecords: DbTrackRecord[] = [];
    const garminRecords: DbGarminActivityRecord[] = [];

    const libStmt = db.prepare('SELECT * FROM tracks WHERE (id = ? OR id = ?) AND user_id = ?');
    const garminStmt = db.prepare('SELECT * FROM garmin_activities WHERE (id = ? OR id = ?) AND user_id = ?');

    for (const ref of refs) {
      if (!ref || !ref.id) continue;
      const cleanId = stripScopedKey(String(ref.id).slice(0, 128), uid);
      const scopedId = toScopedKey(cleanId, uid);
      if (ref.source === 'library') {
        const rec = libStmt.get(scopedId, cleanId, uid) as DbTrackRecord | undefined;
        if (rec) {
          libraryRecords.push({
            ...rec,
            id: stripScopedKey(rec.id, uid)
          });
        }
      } else if (ref.source === 'garmin') {
        const rec = garminStmt.get(scopedId, cleanId, uid) as DbGarminActivityRecord | undefined;
        if (rec) {
          garminRecords.push({
            ...rec,
            id: stripScopedKey(rec.id, uid)
          });
        }
      }
    }

    return { libraryRecords, garminRecords };
  });
}

export function updateCatalogActivityMetadata(
  source: CatalogSource,
  id: string,
  metadata: {
    name: string;
    description?: string;
    tags?: string;
    activityType?: string;
    date?: string;
    location?: string;
    country?: string;
  },
  userId: string = 'default'
): boolean {
  return executeWithCorruptionRecovery(() => {
    const uid = normalizeUserId(userId);
    const cleanId = stripScopedKey(id, uid);
    const scopedId = toScopedKey(cleanId, uid);

    if (source === 'library') {
      const hasExplicitCountry = metadata.country !== undefined;
      const normalizedCountry = hasExplicitCountry ? normalizeCountryLabel(metadata.country) : undefined;
      const info = hasExplicitCountry
        ? db
            .prepare(
              `UPDATE tracks
               SET name = ?, description = ?, tags = ?, activity_type = ?, date_created = ?, country = ?
               WHERE (id = ? OR id = ?) AND user_id = ?`
            )
            .run(
              metadata.name,
              metadata.description ?? '',
              metadata.tags ?? '',
              metadata.activityType || 'cycling',
              metadata.date || new Date().toISOString().split('T')[0],
              normalizedCountry || '',
              scopedId,
              cleanId,
              uid
            )
        : db
            .prepare(
              `UPDATE tracks
               SET name = ?, description = ?, tags = ?, activity_type = ?, date_created = ?
               WHERE (id = ? OR id = ?) AND user_id = ?`
            )
            .run(
              metadata.name,
              metadata.description ?? '',
              metadata.tags ?? '',
              metadata.activityType || 'cycling',
              metadata.date || new Date().toISOString().split('T')[0],
              scopedId,
              cleanId,
              uid
            );
      if (info.changes > 0) {
        syncCatalogEntryForLibraryTrack(scopedId, uid);
        syncCatalogEntryForLibraryTrack(cleanId, uid);
      }
      return info.changes > 0;
    }

    const hasExplicitCountry = metadata.country !== undefined;
    const normalizedCountry = hasExplicitCountry ? normalizeCountryLabel(metadata.country) : undefined;
    const info = hasExplicitCountry
      ? db
          .prepare(
            `UPDATE garmin_activities
             SET name = ?, description = ?, type = ?, date = ?, location = ?, country = ?
             WHERE (id = ? OR id = ?) AND user_id = ?`
          )
          .run(
            metadata.name,
            metadata.description ?? null,
            metadata.activityType || 'cycling',
            metadata.date || new Date().toISOString().slice(0, 19).replace('T', ' '),
            metadata.location ?? null,
            normalizedCountry || '',
            scopedId,
            cleanId,
            uid
          )
      : db
          .prepare(
            `UPDATE garmin_activities
             SET name = ?, description = ?, type = ?, date = ?, location = ?
             WHERE (id = ? OR id = ?) AND user_id = ?`
          )
          .run(
            metadata.name,
            metadata.description ?? null,
            metadata.activityType || 'cycling',
            metadata.date || new Date().toISOString().slice(0, 19).replace('T', ' '),
            metadata.location ?? null,
            scopedId,
            cleanId,
            uid
          );
    if (info.changes > 0) {
      syncCatalogEntryForGarminActivity(scopedId, uid);
      syncCatalogEntryForGarminActivity(cleanId, uid);
    }
    return info.changes > 0;
  });
}

export function bulkDeleteCatalogActivities(
  refs: CatalogActivityRef[],
  userId: string = 'default'
): number {
  return executeWithCorruptionRecovery(() => {
    if (!Array.isArray(refs) || refs.length === 0) return 0;
    const uid = normalizeUserId(userId);
    let deletedCount = 0;

    const trx = db.transaction((items: CatalogActivityRef[]) => {
      const delLib = db.prepare('DELETE FROM tracks WHERE (id = ? OR id = ?) AND user_id = ?');
      const delGarmin = db.prepare('DELETE FROM garmin_activities WHERE (id = ? OR id = ?) AND user_id = ?');
      const delCat = db.prepare('DELETE FROM activities_catalog WHERE key = ? AND user_id = ?');
      const delFts = db.prepare('DELETE FROM activities_catalog_fts WHERE key = ? AND user_id = ?');

      for (const item of items) {
        if (!item || !item.id) continue;
        const cleanId = stripScopedKey(String(item.id).slice(0, 128), uid);
        const scopedId = toScopedKey(cleanId, uid);
        if (item.source === 'library') {
          deletedCount += delLib.run(scopedId, cleanId, uid).changes;
          delCat.run(`library:${scopedId}`, uid);
          delCat.run(`library:${cleanId}`, uid);
          delFts.run(`library:${scopedId}`, uid);
          delFts.run(`library:${cleanId}`, uid);
        } else if (item.source === 'garmin') {
          deletedCount += delGarmin.run(scopedId, cleanId, uid).changes;
          delCat.run(`garmin:${scopedId}`, uid);
          delCat.run(`garmin:${cleanId}`, uid);
          delFts.run(`garmin:${scopedId}`, uid);
          delFts.run(`garmin:${cleanId}`, uid);
        }
      }
    });

    trx(refs);
    return deletedCount;
  });
}

export interface SurfaceAnalysisCacheEntry {
  routeHash: string;
  source: string;
  coveragePct: number;
  surfaces: string[];
  surfaceStats: { type: string; distance: number }[];
  createdAt: number;
}

export function computeRouteSurfaceHash(
  points: { lat: number; lng: number }[],
  activityType?: string
): string {
  const total = points.length;
  const maxSamples = 64;
  const coords: string[] = [];
  if (total <= maxSamples) {
    for (let i = 0; i < total; i++) {
      coords.push(`${Number(points[i].lat).toFixed(4)},${Number(points[i].lng).toFixed(4)}`);
    }
  } else {
    const step = (total - 1) / (maxSamples - 1);
    for (let i = 0; i < maxSamples; i++) {
      const p = points[Math.min(total - 1, Math.round(i * step))];
      coords.push(`${Number(p.lat).toFixed(4)},${Number(p.lng).toFixed(4)}`);
    }
  }
  const payload = `v2|${total}|${(activityType || '').toLowerCase()}|${coords.join(';')}`;
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export interface SurfaceCacheConfig {
  enabled: boolean;
  ttlDays: number;
  maxEntries: number;
}

export interface SurfaceCacheStats extends SurfaceCacheConfig {
  entryCount: number;
  payloadBytes: number;
  oldestCreatedAt: number | null;
  newestCreatedAt: number | null;
}

export const DEFAULT_SURFACE_CACHE_CONFIG: SurfaceCacheConfig = {
  enabled: true,
  ttlDays: 30,
  maxEntries: 400,
};

function sanitizeSurfaceCacheConfig(raw: unknown): SurfaceCacheConfig {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const ttlNum = Number(input.ttlDays);
  const maxNum = Number(input.maxEntries);
  return {
    enabled:
      typeof input.enabled === 'boolean'
        ? input.enabled
        : DEFAULT_SURFACE_CACHE_CONFIG.enabled,
    ttlDays:
      Number.isFinite(ttlNum) && ttlNum >= 1 && ttlNum <= 365
        ? Math.round(ttlNum)
        : DEFAULT_SURFACE_CACHE_CONFIG.ttlDays,
    maxEntries:
      Number.isFinite(maxNum) && maxNum >= 50 && maxNum <= 5000
        ? Math.round(maxNum)
        : DEFAULT_SURFACE_CACHE_CONFIG.maxEntries,
  };
}

export function getSurfaceCacheConfig(): SurfaceCacheConfig {
  try {
    const raw = getSetting('surface_cache_config', '');
    if (!raw) return { ...DEFAULT_SURFACE_CACHE_CONFIG };
    return sanitizeSurfaceCacheConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SURFACE_CACHE_CONFIG };
  }
}

export function pruneSurfaceAnalysisCache(cfg?: SurfaceCacheConfig): number {
  return executeWithCorruptionRecovery(() => {
    const activeCfg = cfg || getSurfaceCacheConfig();
    const now = Date.now();
    const ttlCutoff = now - activeCfg.ttlDays * 24 * 60 * 60 * 1000;
    const expired = db
      .prepare(`DELETE FROM surface_analysis_cache WHERE created_at < ?`)
      .run(ttlCutoff);
    const overflow = db
      .prepare(
        `DELETE FROM surface_analysis_cache
         WHERE route_hash NOT IN (
           SELECT route_hash FROM surface_analysis_cache ORDER BY created_at DESC LIMIT ?
         )`
      )
      .run(activeCfg.maxEntries);
    return (expired.changes || 0) + (overflow.changes || 0);
  });
}

export function getSurfaceCacheStats(): SurfaceCacheStats {
  return executeWithCorruptionRecovery(() => {
    const cfg = getSurfaceCacheConfig();
    const row = db
      .prepare(
        `SELECT
           COUNT(*) as entry_count,
           COALESCE(SUM(LENGTH(surfaces_json) + LENGTH(stats_json) + LENGTH(route_hash)), 0) as payload_bytes,
           MIN(created_at) as oldest_created_at,
           MAX(created_at) as newest_created_at
         FROM surface_analysis_cache`
      )
      .get() as {
      entry_count: number;
      payload_bytes: number;
      oldest_created_at: number | null;
      newest_created_at: number | null;
    };

    return {
      ...cfg,
      entryCount: Number(row?.entry_count || 0),
      payloadBytes: Number(row?.payload_bytes || 0),
      oldestCreatedAt: row?.oldest_created_at ?? null,
      newestCreatedAt: row?.newest_created_at ?? null,
    };
  });
}

export function saveSurfaceCacheConfig(partial: Partial<SurfaceCacheConfig>): SurfaceCacheStats {
  const current = getSurfaceCacheConfig();
  const merged = sanitizeSurfaceCacheConfig({ ...current, ...partial });
  saveSetting('surface_cache_config', JSON.stringify(merged));
  pruneSurfaceAnalysisCache(merged);
  return getSurfaceCacheStats();
}

export function clearSurfaceAnalysisCache(): number {
  return executeWithCorruptionRecovery(() => {
    const info = db.prepare(`DELETE FROM surface_analysis_cache`).run();
    return info.changes || 0;
  });
}

export function getSurfaceAnalysisCache(routeHash: string): SurfaceAnalysisCacheEntry | null {
  return executeWithCorruptionRecovery(() => {
    const cfg = getSurfaceCacheConfig();
    if (!cfg.enabled) return null;

    const ttlMs = cfg.ttlDays * 24 * 60 * 60 * 1000;
    const minCreatedAt = Date.now() - ttlMs;
    const row = db
      .prepare(
        `SELECT route_hash, source, coverage_pct, surfaces_json, stats_json, created_at
         FROM surface_analysis_cache
         WHERE route_hash = ? AND created_at >= ?`
      )
      .get(routeHash, minCreatedAt) as
      | {
          route_hash: string;
          source: string;
          coverage_pct: number;
          surfaces_json: string;
          stats_json: string;
          created_at: number;
        }
      | undefined;
    if (!row) return null;
    try {
      const surfaces = JSON.parse(row.surfaces_json);
      const surfaceStats = JSON.parse(row.stats_json);
      if (!Array.isArray(surfaces) || !Array.isArray(surfaceStats)) return null;
      return {
        routeHash: row.route_hash,
        source: row.source,
        coveragePct: Number(row.coverage_pct) || 0,
        surfaces,
        surfaceStats,
        createdAt: Number(row.created_at) || Date.now(),
      };
    } catch {
      return null;
    }
  });
}

export function saveSurfaceAnalysisCache(entry: {
  routeHash: string;
  source: string;
  coveragePct: number;
  surfaces: string[];
  surfaceStats: { type: string; distance: number }[];
}): void {
  executeWithCorruptionRecovery(() => {
    const cfg = getSurfaceCacheConfig();
    if (!cfg.enabled) return;

    const now = Date.now();
    db.prepare(
      `INSERT OR REPLACE INTO surface_analysis_cache (route_hash, source, coverage_pct, surfaces_json, stats_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      entry.routeHash,
      entry.source,
      Math.max(0, Math.min(100, Math.round(entry.coveragePct))),
      JSON.stringify(entry.surfaces),
      JSON.stringify(entry.surfaceStats),
      now
    );

    pruneSurfaceAnalysisCache(cfg);
  });
}


