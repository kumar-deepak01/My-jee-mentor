import fs from 'node:fs';
import path from 'node:path';
import { pbkdf2Sync, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { BlobPreconditionFailedError, del, get, issueSignedToken, presignUrl, put } from '@vercel/blob';

export const DEFAULT_RATE_PER_QUESTION = 25;
export const MAX_VIDEO_BYTES = 20 * 1024 * 1024; // 20 MB
export const ALLOWED_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-m4v',
  'video/x-matroska',
  'video/ogg',
  'video/mpeg',
  'video/3gpp'
]);

const MIME_TO_EXT = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-m4v': '.m4v',
  'video/x-matroska': '.mkv',
  'video/ogg': '.ogv',
  'video/mpeg': '.mpeg',
  'video/3gpp': '.3gp'
};

const BLOB_STORE_PATH = 'mjm-data/doubts-store.json';
const BLOB_VIDEO_PREFIX = 'mjm-data/doubt-videos/';

/**
 * Returns current YYYY-MM-DD in Asia/Kolkata (IST).
 */
export function getKolkataYmd(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(date);
    const y = parts.find(p => p.type === 'year')?.value;
    const m = parts.find(p => p.type === 'month')?.value;
    const d = parts.find(p => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {}
  const utc = date.getTime() + date.getTimezoneOffset() * 60000;
  const ist = new Date(utc + 3600000 * 5.5);
  const y = ist.getFullYear();
  const m = String(ist.getMonth() + 1).padStart(2, '0');
  const d = String(ist.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Converts an ISO timestamp into YYYY-MM-DD in Asia/Kolkata (IST).
 */
export function toKolkataYmd(isoString) {
  if (!isoString) return '';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '';
  return getKolkataYmd(dt);
}

/**
 * Hashes a faculty PIN using PBKDF2-SHA512 with a random 16-byte salt.
 */
export function hashPin(pin) {
  const clean = String(pin ?? '').trim();
  const salt = randomBytes(16).toString('hex');
  const hash = pbkdf2Sync(clean, salt, 100000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

/**
 * Verifies a candidate PIN against a stored `salt:hash` value in constant time.
 */
export function verifyPin(pin, storedPinHash) {
  if (typeof pin !== 'string' || typeof storedPinHash !== 'string') return false;
  const clean = pin.trim();
  const parts = storedPinHash.split(':');
  if (!clean || parts.length !== 2) return false;
  const [salt, storedHex] = parts;
  if (!salt || !storedHex) return false;
  try {
    const derived = pbkdf2Sync(clean, salt, 100000, 64, 'sha512');
    const stored = Buffer.from(storedHex, 'hex');
    if (derived.length !== stored.length) return false;
    return timingSafeEqual(derived, stored);
  } catch {
    return false;
  }
}

export function getVideoExtension(contentType, filename = '') {
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (MIME_TO_EXT[mime]) return MIME_TO_EXT[mime];
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (/^\.(mp4|webm|mov|m4v|mkv|ogv|mpeg|3gp)$/.test(ext)) return ext;
  return '.mp4';
}

function useBlobStorage() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN && process.env.DOUBTS_FORCE_SQLITE !== '1');
}

function getLocalVideoDir() {
  return path.resolve(process.env.DOUBTS_VIDEO_DIR || (process.env.VERCEL ? '/tmp/doubt-videos' : './data/doubt-videos'));
}

// ---------------- SQLite + Local JSON Fallback Backend ----------------
const sqliteInstances = new Map();

function getResolvedDbPath() {
  return path.resolve(process.env.DOUBTS_DB_PATH || (process.env.VERCEL ? '/tmp/doubts.sqlite' : './data/doubts.sqlite'));
}

function getLocalJsonPath() {
  return `${getResolvedDbPath()}.json`;
}

function createEmptyStore() {
  const now = new Date().toISOString();
  return {
    faculty: [],
    doubts: [],
    settings: {
      rate_per_question: DEFAULT_RATE_PER_QUESTION,
      updated_at: now
    }
  };
}

function normalizeStoreDoc(parsed) {
  return {
    faculty: Array.isArray(parsed?.faculty) ? parsed.faculty : [],
    doubts: Array.isArray(parsed?.doubts) ? parsed.doubts : [],
    settings: {
      rate_per_question: Number(parsed?.settings?.rate_per_question) > 0
        ? Number(parsed.settings.rate_per_question)
        : DEFAULT_RATE_PER_QUESTION,
      updated_at: parsed?.settings?.updated_at || new Date().toISOString()
    }
  };
}

function readLocalJsonStore() {
  const jsonPath = getLocalJsonPath();
  if (!fs.existsSync(jsonPath)) return createEmptyStore();
  try {
    return normalizeStoreDoc(JSON.parse(fs.readFileSync(jsonPath, 'utf8')));
  } catch {
    return createEmptyStore();
  }
}

function writeLocalJsonStore(data) {
  const jsonPath = getLocalJsonPath();
  fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
  fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2), 'utf8');
}

async function getSqliteDb() {
  const dbPath = getResolvedDbPath();
  if (sqliteInstances.has(dbPath)) return sqliteInstances.get(dbPath);

  try {
    const { default: Database } = await import('better-sqlite3');
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE IF NOT EXISTS faculty (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        pin_hash TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS doubts (
        id TEXT PRIMARY KEY,
        faculty_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        question TEXT NOT NULL,
        video_url TEXT NOT NULL DEFAULT '',
        video_file_url TEXT NOT NULL DEFAULT '',
        rate_at_submit REAL NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (faculty_id) REFERENCES faculty(id)
      );
      CREATE INDEX IF NOT EXISTS idx_doubts_created_at ON doubts(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_doubts_faculty_id ON doubts(faculty_id);
      CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        rate_per_question REAL NOT NULL DEFAULT 25,
        updated_at TEXT NOT NULL
      );
    `);

    const existingSettings = db.prepare('SELECT rate_per_question, updated_at FROM settings WHERE id = 1').get();
    if (!existingSettings) {
      db.prepare('INSERT INTO settings (id, rate_per_question, updated_at) VALUES (1, ?, ?)').run(
        DEFAULT_RATE_PER_QUESTION,
        new Date().toISOString()
      );
    }

    sqliteInstances.set(dbPath, db);
    return db;
  } catch {
    return null;
  }
}

function readSqliteSnapshot(db) {
  if (!db) return readLocalJsonStore();
  const faculty = db.prepare('SELECT id, name, pin_hash, active, created_at, updated_at FROM faculty ORDER BY name COLLATE NOCASE ASC').all();
  const doubts = db.prepare('SELECT id, faculty_id, subject, question, video_url, video_file_url, rate_at_submit, created_at FROM doubts ORDER BY created_at DESC').all();
  const settings = db.prepare('SELECT rate_per_question, updated_at FROM settings WHERE id = 1').get() || {
    rate_per_question: DEFAULT_RATE_PER_QUESTION,
    updated_at: new Date().toISOString()
  };
  return { faculty, doubts, settings };
}

// ---------------- Blob Backend ----------------
async function readBlobStore() {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const stored = await get(BLOB_STORE_PATH, { access: 'private', token, useCache: false });
  if (!stored) {
    return { data: createEmptyStore(), etag: null };
  }
  if (stored.statusCode !== 200 || !stored.stream) {
    throw new Error('Could not read doubts store from Vercel Blob.');
  }
  const parsed = JSON.parse(await new Response(stored.stream).text());
  return { data: normalizeStoreDoc(parsed), etag: stored.blob.etag };
}

async function mutateBlobStore(mutator) {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, etag } = await readBlobStore();
    const copy = structuredClone(data);
    const result = mutator(copy);
    try {
      await put(BLOB_STORE_PATH, JSON.stringify(copy), {
        access: 'private',
        token,
        contentType: 'application/json; charset=utf-8',
        cacheControlMaxAge: 0,
        allowOverwrite: Boolean(etag),
        ...(etag ? { ifMatch: etag } : {})
      });
      return { data: copy, result };
    } catch (error) {
      const collision = !etag && /already.?exists|precondition/i.test(String(error?.name || error?.message));
      if ((error instanceof BlobPreconditionFailedError || collision) && attempt < 4) continue;
      throw error;
    }
  }
  const conflict = new Error('Doubt tracker data changed concurrently. Please try again.');
  conflict.status = 409;
  conflict.code = 'STORE_CONFLICT';
  throw conflict;
}

async function mutateDocumentStore(mutator) {
  if (useBlobStorage()) {
    return mutateBlobStore(mutator);
  }
  const data = readLocalJsonStore();
  const result = mutator(data);
  writeLocalJsonStore(data);
  return { data, result };
}

// ---------------- Unified Data Operations ----------------

export async function getDoubtsSnapshot() {
  if (useBlobStorage()) {
    const { data } = await readBlobStore();
    return data;
  }
  const db = await getSqliteDb();
  return readSqliteSnapshot(db);
}

export async function listActiveFaculty() {
  const snapshot = await getDoubtsSnapshot();
  return snapshot.faculty
    .filter(f => Number(f.active) === 1 || f.active === true)
    .map(f => ({ id: f.id, name: f.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getFacultyById(facultyId) {
  const snapshot = await getDoubtsSnapshot();
  return snapshot.faculty.find(f => f.id === facultyId) || null;
}

export async function createFaculty({ name, pin }) {
  const cleanName = String(name || '').trim();
  const now = new Date().toISOString();
  const id = `fac_${randomUUID()}`;
  const pinHash = hashPin(pin);

  const db = useBlobStorage() ? null : await getSqliteDb();
  if (!db) {
    const { result } = await mutateDocumentStore(store => {
      const duplicate = store.faculty.some(f => f.name.trim().toLowerCase() === cleanName.toLowerCase());
      if (duplicate) {
        const err = new Error('A faculty member with this name already exists.');
        err.status = 409;
        err.code = 'DUPLICATE_FACULTY';
        throw err;
      }
      const record = { id, name: cleanName, pin_hash: pinHash, active: 1, created_at: now, updated_at: now };
      store.faculty.push(record);
      return record;
    });
    return { id: result.id, name: result.name, active: true, created_at: result.created_at };
  }

  const existing = db.prepare('SELECT id FROM faculty WHERE lower(trim(name)) = lower(trim(?))').get(cleanName);
  if (existing) {
    const err = new Error('A faculty member with this name already exists.');
    err.status = 409;
    err.code = 'DUPLICATE_FACULTY';
    throw err;
  }

  db.prepare(
    'INSERT INTO faculty (id, name, pin_hash, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)'
  ).run(id, cleanName, pinHash, now, now);

  return { id, name: cleanName, active: true, created_at: now };
}

export async function updateFaculty({ id, name, pin, active }) {
  const now = new Date().toISOString();
  const db = useBlobStorage() ? null : await getSqliteDb();

  if (!db) {
    const { result } = await mutateDocumentStore(store => {
      const idx = store.faculty.findIndex(f => f.id === id);
      if (idx === -1) {
        const err = new Error('Faculty member not found.');
        err.status = 404;
        err.code = 'FACULTY_NOT_FOUND';
        throw err;
      }
      const current = store.faculty[idx];
      const nextName = name !== undefined ? String(name).trim() : current.name;
      if (store.faculty.some(f => f.id !== id && f.name.trim().toLowerCase() === nextName.toLowerCase())) {
        const err = new Error('Another faculty member already uses this name.');
        err.status = 409;
        err.code = 'DUPLICATE_FACULTY';
        throw err;
      }
      const updated = {
        ...current,
        name: nextName,
        pin_hash: pin ? hashPin(pin) : current.pin_hash,
        active: active !== undefined ? (active ? 1 : 0) : current.active,
        updated_at: now
      };
      store.faculty[idx] = updated;
      return updated;
    });
    return { id: result.id, name: result.name, active: Boolean(Number(result.active)), updated_at: result.updated_at };
  }

  const current = db.prepare('SELECT * FROM faculty WHERE id = ?').get(id);
  if (!current) {
    const err = new Error('Faculty member not found.');
    err.status = 404;
    err.code = 'FACULTY_NOT_FOUND';
    throw err;
  }
  const nextName = name !== undefined ? String(name).trim() : current.name;
  const dup = db.prepare('SELECT id FROM faculty WHERE id != ? AND lower(trim(name)) = lower(trim(?))').get(id, nextName);
  if (dup) {
    const err = new Error('Another faculty member already uses this name.');
    err.status = 409;
    err.code = 'DUPLICATE_FACULTY';
    throw err;
  }
  const nextPinHash = pin ? hashPin(pin) : current.pin_hash;
  const nextActive = active !== undefined ? (active ? 1 : 0) : current.active;

  db.prepare('UPDATE faculty SET name = ?, pin_hash = ?, active = ?, updated_at = ? WHERE id = ?').run(
    nextName,
    nextPinHash,
    nextActive,
    now,
    id
  );

  return { id, name: nextName, active: Boolean(nextActive), updated_at: now };
}

export async function getRateSettings() {
  const snapshot = await getDoubtsSnapshot();
  return snapshot.settings;
}

export async function updateRatePerQuestion(rate) {
  const numRate = Number(Number(rate).toFixed(2));
  const now = new Date().toISOString();
  const db = useBlobStorage() ? null : await getSqliteDb();

  if (!db) {
    const { result } = await mutateDocumentStore(store => {
      store.settings = { rate_per_question: numRate, updated_at: now };
      return store.settings;
    });
    return result;
  }

  db.prepare('INSERT INTO settings (id, rate_per_question, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET rate_per_question = excluded.rate_per_question, updated_at = excluded.updated_at').run(
    numRate,
    now
  );
  return { rate_per_question: numRate, updated_at: now };
}

export async function createDoubt({ facultyId, subject, question, videoUrl = '', videoFileUrl = '' }) {
  const now = new Date().toISOString();
  const id = `dbt_${randomUUID()}`;
  const db = useBlobStorage() ? null : await getSqliteDb();

  if (!db) {
    const { result } = await mutateDocumentStore(store => {
      const fac = store.faculty.find(f => f.id === facultyId);
      if (!fac || Number(fac.active) !== 1) {
        const err = new Error('Faculty account is inactive or not found.');
        err.status = 403;
        err.code = 'FACULTY_INACTIVE';
        throw err;
      }
      const rateAtSubmit = Number(store.settings?.rate_per_question) || DEFAULT_RATE_PER_QUESTION;
      const doubt = {
        id,
        faculty_id: facultyId,
        subject,
        question,
        video_url: videoUrl,
        video_file_url: videoFileUrl,
        rate_at_submit: rateAtSubmit,
        created_at: now
      };
      store.doubts.unshift(doubt);
      return doubt;
    });
    return result;
  }

  const fac = db.prepare('SELECT id, active FROM faculty WHERE id = ?').get(facultyId);
  if (!fac || Number(fac.active) !== 1) {
    const err = new Error('Faculty account is inactive or not found.');
    err.status = 403;
    err.code = 'FACULTY_INACTIVE';
    throw err;
  }
  const settings = db.prepare('SELECT rate_per_question FROM settings WHERE id = 1').get();
  const rateAtSubmit = Number(settings?.rate_per_question) || DEFAULT_RATE_PER_QUESTION;

  db.prepare(
    'INSERT INTO doubts (id, faculty_id, subject, question, video_url, video_file_url, rate_at_submit, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, facultyId, subject, question, videoUrl, videoFileUrl, rateAtSubmit, now);

  return {
    id,
    faculty_id: facultyId,
    subject,
    question,
    video_url: videoUrl,
    video_file_url: videoFileUrl,
    rate_at_submit: rateAtSubmit,
    created_at: now
  };
}

export async function deleteDoubt(doubtId) {
  let deletedDoubt = null;
  const db = useBlobStorage() ? null : await getSqliteDb();

  if (!db) {
    const { result } = await mutateDocumentStore(store => {
      const idx = store.doubts.findIndex(d => d.id === doubtId);
      if (idx === -1) {
        const err = new Error('Doubt entry not found.');
        err.status = 404;
        err.code = 'DOUBT_NOT_FOUND';
        throw err;
      }
      const [removed] = store.doubts.splice(idx, 1);
      return removed;
    });
    deletedDoubt = result;
  } else {
    deletedDoubt = db.prepare('SELECT * FROM doubts WHERE id = ?').get(doubtId);
    if (!deletedDoubt) {
      const err = new Error('Doubt entry not found.');
      err.status = 404;
      err.code = 'DOUBT_NOT_FOUND';
      throw err;
    }
    db.prepare('DELETE FROM doubts WHERE id = ?').run(doubtId);
  }

  // Best-effort cleanup of uploaded video asset
  if (deletedDoubt?.video_file_url) {
    await deleteUploadedVideo(deletedDoubt.video_file_url).catch(() => {});
  }

  return deletedDoubt;
}

// ---------------- Video Storage Helpers ----------------

export function extractVideoKey(videoFileUrl) {
  if (!videoFileUrl || typeof videoFileUrl !== 'string') return '';
  try {
    const parsed = new URL(videoFileUrl, 'https://placeholder.local');
    return parsed.searchParams.get('key') || '';
  } catch {
    return '';
  }
}

export function isValidBlobVideoKey(key) {
  return typeof key === 'string' && key.startsWith(BLOB_VIDEO_PREFIX) && /^mjm-data\/doubt-videos\/[a-zA-Z0-9._-]+$/.test(key);
}

export function isValidLocalVideoKey(key) {
  return typeof key === 'string' && /^[a-zA-Z0-9_-]+\.(mp4|webm|mov|m4v|mkv|ogv|mpeg|3gp)$/.test(key);
}

export async function prepareBlobVideoUpload({ contentType, filename, size }) {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) return null;

  const cleanType = String(contentType || '').split(';')[0].trim().toLowerCase();
  const ext = getVideoExtension(cleanType, filename);
  const pathname = `${BLOB_VIDEO_PREFIX}${randomUUID()}${ext}`;
  const validUntil = Date.now() + 10 * 60 * 1000;

  const signedToken = await issueSignedToken({
    token,
    pathname,
    operations: ['put'],
    validUntil,
    allowedContentTypes: Array.from(ALLOWED_VIDEO_MIME_TYPES),
    maximumSizeInBytes: MAX_VIDEO_BYTES
  });

  const { presignedUrl } = await presignUrl(signedToken, {
    operation: 'put',
    access: 'private',
    pathname,
    validUntil,
    allowedContentTypes: Array.from(ALLOWED_VIDEO_MIME_TYPES),
    maximumSizeInBytes: MAX_VIDEO_BYTES,
    contentType: cleanType || 'video/mp4',
    addRandomSuffix: false,
    allowOverwrite: false
  });

  return {
    mode: 'presigned',
    presignedUrl,
    key: pathname,
    videoFileUrl: `/api/doubts?action=video&key=${encodeURIComponent(pathname)}`,
    headers: {
      'x-api-version': '12',
      'x-vercel-blob-access': 'private',
      'x-content-type': cleanType || 'video/mp4'
    }
  };
}

export async function saveLocalVideoBuffer(buffer, contentType, filename = '') {
  const ext = getVideoExtension(contentType, filename);
  const key = `${randomUUID()}${ext}`;

  if (useBlobStorage()) {
    const pathname = `${BLOB_VIDEO_PREFIX}${key}`;
    await put(pathname, buffer, {
      access: 'private',
      token: process.env.BLOB_READ_WRITE_TOKEN,
      contentType: String(contentType || 'video/mp4').split(';')[0].trim(),
      addRandomSuffix: false
    });
    return {
      key: pathname,
      videoFileUrl: `/api/doubts?action=video&key=${encodeURIComponent(pathname)}`
    };
  }

  const dir = getLocalVideoDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, key), buffer);
  return {
    key,
    videoFileUrl: `/api/doubts?action=video&key=${encodeURIComponent(key)}`
  };
}

export async function getVideoDownloadTarget(videoFileUrl) {
  const key = extractVideoKey(videoFileUrl);
  if (!key) return null;

  if (useBlobStorage() && isValidBlobVideoKey(key)) {
    const token = process.env.BLOB_READ_WRITE_TOKEN;
    const validUntil = Date.now() + 10 * 60 * 1000;
    const signedToken = await issueSignedToken({
      token,
      pathname: key,
      operations: ['get'],
      validUntil
    });
    const { presignedUrl } = await presignUrl(signedToken, {
      operation: 'get',
      access: 'private',
      pathname: key,
      validUntil
    });
    return { kind: 'redirect', url: presignedUrl };
  }

  if (isValidLocalVideoKey(key)) {
    const filePath = path.join(getLocalVideoDir(), key);
    if (!fs.existsSync(filePath)) return null;
    const ext = path.extname(key).toLowerCase();
    const contentType = Object.entries(MIME_TO_EXT).find(([, e]) => e === ext)?.[0] || 'video/mp4';
    return { kind: 'file', filePath, contentType };
  }

  return null;
}

export async function deleteUploadedVideo(videoFileUrl) {
  const key = extractVideoKey(videoFileUrl);
  if (!key) return;

  if (useBlobStorage() && isValidBlobVideoKey(key)) {
    await del(key, { token: process.env.BLOB_READ_WRITE_TOKEN });
    return;
  }

  if (isValidLocalVideoKey(key)) {
    const filePath = path.join(getLocalVideoDir(), key);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }
}
