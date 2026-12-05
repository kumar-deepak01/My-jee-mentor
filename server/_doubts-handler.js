import fs from 'node:fs';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { hasFinanceSession, verifyFinancePassword } from './admin-auth.js';
import {
  ALLOWED_VIDEO_MIME_TYPES,
  MAX_VIDEO_BYTES,
  createDoubt,
  createFaculty,
  deleteDoubt,
  extractVideoKey,
  getDoubtsSnapshot,
  getFacultyById,
  getKolkataYmd,
  getRateSettings,
  getVideoDownloadTarget,
  isValidBlobVideoKey,
  isValidLocalVideoKey,
  listActiveFaculty,
  prepareBlobVideoUpload,
  saveLocalVideoBuffer,
  toKolkataYmd,
  updateFaculty,
  updateRatePerQuestion,
  verifyPin
} from './doubts-db.js';

export const DOUBT_SUBJECTS = ['Physics', 'Chemistry', 'Mathematics', 'Biology', 'Science', 'Other'];
export const FACULTY_DOUBT_COOKIE = 'mjm_doubt_faculty';
export const ADMIN_DOUBT_COOKIE = 'mjm_doubt_admin';

const FACULTY_SESSION_SECONDS = 12 * 60 * 60;
const ADMIN_SESSION_SECONDS = 4 * 60 * 60;
const SUBMIT_WINDOW_MS = 15 * 60 * 1000;
const SUBMIT_MAX_REQUESTS = 20;
const PIN_LOCK_WINDOW_MS = 15 * 60 * 1000;
const PIN_MAX_FAILURES = 5;
const ADMIN_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const ADMIN_LOGIN_MAX_ATTEMPTS = 10;

const submitRateMap = new Map();
const pinAttemptMap = new Map();
const adminLoginAttemptMap = new Map();

export class DoubtsError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const json = (body, status = 200, headers = {}) =>
  Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      ...headers
    }
  });

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
}

function cleanSingleLine(value, max) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
}

export function sanitizedDoubtsMessage(error) {
  let msg = String(error?.message || error || 'Unknown error');
  for (const key of ['DOUBTS_FACULTY_TOKEN', 'DOUBTS_SESSION_SECRET', 'DOUBTS_ADMIN_PASSWORD', 'ADMIN_PASSWORD', 'Finance_PASSWORDS', 'FACULTY_SESSION_SECRET', 'BLOB_READ_WRITE_TOKEN']) {
    const val = process.env[key];
    if (val) msg = msg.split(val).join('[redacted]');
  }
  return msg.slice(0, 500);
}

export function logDoubtsError(label, error) {
  console.error(label, {
    name: String(error?.name || 'Error'),
    message: sanitizedDoubtsMessage(error),
    ...(error?.code ? { code: String(error.code) } : {}),
    ...(error?.status ? { status: Number(error.status) } : {})
  });
}

function safeDigestEqual(left, right) {
  const a = createHash('sha256').update(String(left ?? '')).digest();
  const b = createHash('sha256').update(String(right ?? '')).digest();
  return timingSafeEqual(a, b) && String(left ?? '').length === String(right ?? '').length;
}

export function getConfiguredFacultyToken() {
  const raw = process.env.DOUBTS_FACULTY_TOKEN;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!/^[A-Za-z0-9_-]{24,}$/.test(trimmed)) return '';
  return trimmed;
}

export function verifyFacultyRouteToken(candidate) {
  const expected = getConfiguredFacultyToken();
  if (!expected || typeof candidate !== 'string') return false;
  return safeDigestEqual(candidate.trim(), expected);
}

function getDoubtsAdminPassword() {
  for (const name of ['DOUBTS_ADMIN_PASSWORD', 'ADMIN_PASSWORD', 'Finance_PASSWORDS']) {
    const raw = process.env[name];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return '';
}

function getDoubtsSessionSecret() {
  for (const name of ['DOUBTS_SESSION_SECRET', 'FACULTY_SESSION_SECRET', 'DOUBTS_ADMIN_PASSWORD', 'ADMIN_PASSWORD', 'Finance_PASSWORDS']) {
    const raw = process.env[name];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return '';
}

function signPayload(payload) {
  const secret = getDoubtsSessionSecret();
  if (!secret) return '';
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

function makeSignedCookie(name, data, maxAgeSeconds) {
  const payload = Buffer.from(JSON.stringify({ ...data, exp: Math.floor(Date.now() / 1000) + maxAgeSeconds })).toString('base64url');
  const sig = signPayload(payload);
  const isProd = process.env.NODE_ENV === 'production';
  return `${name}=${encodeURIComponent(`${payload}.${sig}`)}; Path=/; HttpOnly; ${isProd ? 'Secure; ' : ''}SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

function clearCookie(name) {
  const isProd = process.env.NODE_ENV === 'production';
  return `${name}=; Path=/; HttpOnly; ${isProd ? 'Secure; ' : ''}SameSite=Lax; Max-Age=0`;
}

function readSignedCookie(request, name, expectedRole) {
  const secret = getDoubtsSessionSecret();
  if (!secret) return null;
  const rawCookie = (request.headers.get('cookie') || '')
    .split(';')
    .map(p => p.trim())
    .find(p => p.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  if (!rawCookie) return null;
  try {
    const [payload, sig, ...rest] = decodeURIComponent(rawCookie).split('.');
    if (!payload || !sig || rest.length) return null;
    const expected = Buffer.from(signPayload(payload));
    const actual = Buffer.from(sig);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!decoded || decoded.role !== expectedRole || Number(decoded.exp) <= Date.now() / 1000) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function hasAdminDoubtsSession(request) {
  if (readSignedCookie(request, ADMIN_DOUBT_COOKIE, 'admin')) return true;
  if (hasFinanceSession(request)) return true;
  return false;
}

export function verifyAdminPasswordForDoubts(candidate) {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  const envPass = getDoubtsAdminPassword();
  if (envPass) {
    return safeDigestEqual(trimmed, envPass);
  }
  return verifyFinancePassword(trimmed);
}

function checkOrigin(request) {
  const origin = request.headers.get('origin');
  if (origin && new URL(origin).origin !== new URL(request.url).origin) {
    throw new DoubtsError(403, 'ORIGIN_DENIED', 'This request origin is not allowed.');
  }
}

function requesterKey(request) {
  return (request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || 'unknown')
    .split(',')[0]
    .trim()
    .slice(0, 100);
}

function pruneMap(map, now) {
  if (map.size <= 5000) return;
  for (const [k, entry] of map.entries()) {
    if (!entry || entry.until <= now) map.delete(k);
  }
}

export function checkSlidingRateLimit(map, key, maxRequests, windowMs, now = Date.now()) {
  const entry = map.get(key);
  if (entry && entry.until > now) {
    if (entry.count >= maxRequests) return { allowed: false, retryAfterMs: entry.until - now };
    entry.count++;
    return { allowed: true, remaining: maxRequests - entry.count };
  }
  map.set(key, { count: 1, until: now + windowMs });
  pruneMap(map, now);
  return { allowed: true, remaining: maxRequests - 1 };
}

export function resetDoubtsRateLimits() {
  submitRateMap.clear();
  pinAttemptMap.clear();
  adminLoginAttemptMap.clear();
}

export function validateHttpsVideoUrl(rawUrl) {
  if (rawUrl == null || String(rawUrl).trim() === '') return '';
  if (typeof rawUrl !== 'string' || rawUrl.length > 2048) {
    throw new DoubtsError(400, 'INVALID_VIDEO_URL', 'Video link must be a valid https:// URL under 2048 characters.');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new DoubtsError(400, 'INVALID_VIDEO_URL', 'Enter a valid https:// video link.');
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
    throw new DoubtsError(400, 'INVALID_VIDEO_URL', 'Only https:// video links without credentials are allowed.');
  }
  return parsed.toString();
}

export function validateVideoFileUrl(rawFileUrl) {
  if (rawFileUrl == null || String(rawFileUrl).trim() === '') return '';
  const key = extractVideoKey(String(rawFileUrl).trim());
  if (!key || (!isValidBlobVideoKey(key) && !isValidLocalVideoKey(key))) {
    throw new DoubtsError(400, 'INVALID_VIDEO_FILE', 'Uploaded video reference is invalid.');
  }
  return `/api/doubts?action=video&key=${encodeURIComponent(key)}`;
}

export function validateDoubtSubmission(body) {
  const subject = cleanSingleLine(body?.subject, 60);
  if (!DOUBT_SUBJECTS.includes(subject)) {
    throw new DoubtsError(400, 'INVALID_SUBJECT', 'Please select a valid subject.');
  }
  const question = cleanText(body?.question, 2000);
  if (!question) {
    throw new DoubtsError(400, 'QUESTION_REQUIRED', 'Please enter the doubt question.');
  }
  const videoUrl = validateHttpsVideoUrl(body?.videoUrl ?? body?.video_url);
  const videoFileUrl = validateVideoFileUrl(body?.videoFileUrl ?? body?.video_file_url);

  if (!videoUrl && !videoFileUrl) {
    throw new DoubtsError(400, 'VIDEO_REQUIRED', 'Provide an https:// video link and/or upload a video file.');
  }

  return { subject, question, videoUrl, videoFileUrl };
}

/**
 * Escapes a single CSV cell and prefixes formula-trigger characters (=, +, -, @, tab, CR)
 * with a single quote (') to prevent spreadsheet formula injection.
 */
export function formatCsvCell(value) {
  let str = String(value ?? '').replace(/\r?\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return `"${str}"`;
}

export function buildDoubtsCsv(doubts = [], facultyMap = new Map()) {
  const headers = [
    'Doubt ID',
    'Date (IST)',
    'Submitted At (ISO)',
    'Faculty Name',
    'Subject',
    'Question',
    'Video Link',
    'Uploaded Video',
    'Rate (INR)'
  ];
  const rows = [headers.map(formatCsvCell).join(',')];
  for (const d of doubts) {
    const facultyName = facultyMap.get(d.faculty_id)?.name || 'Unknown Faculty';
    rows.push(
      [
        d.id,
        toKolkataYmd(d.created_at),
        d.created_at,
        facultyName,
        d.subject,
        d.question,
        d.video_url || '',
        d.video_file_url || '',
        Number(d.rate_at_submit || 0).toFixed(2)
      ]
        .map(formatCsvCell)
        .join(',')
    );
  }
  return '\uFEFF' + rows.join('\r\n');
}

export function computeAdminDashboardData(snapshot, filters = {}) {
  const todayYmd = getKolkataYmd();
  const monthStartYmd = `${todayYmd.slice(0, 7)}-01`;

  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(filters.from || '')) ? String(filters.from) : todayYmd;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(filters.to || '')) ? String(filters.to) : todayYmd;
  const facultyIdFilter = cleanSingleLine(filters.facultyId || '', 80);
  const subjectFilter = cleanSingleLine(filters.subject || '', 60);
  const searchFilter = cleanSingleLine(filters.search || '', 100).toLowerCase();

  const facultyMap = new Map();
  const facultyList = (snapshot.faculty || [])
    .map(f => {
      const item = {
        id: f.id,
        name: f.name,
        active: Boolean(Number(f.active)),
        created_at: f.created_at,
        updated_at: f.updated_at
      };
      facultyMap.set(item.id, item);
      return item;
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const filteredDoubts = (snapshot.doubts || [])
    .filter(d => {
      const ymd = toKolkataYmd(d.created_at);
      if (from && ymd < from) return false;
      if (to && ymd > to) return false;
      if (facultyIdFilter && d.faculty_id !== facultyIdFilter) return false;
      if (subjectFilter && d.subject !== subjectFilter) return false;
      if (searchFilter) {
        const facName = facultyMap.get(d.faculty_id)?.name || '';
        const haystack = [d.subject, d.question, facName, d.video_url].join(' ').toLowerCase();
        if (!haystack.includes(searchFilter)) return false;
      }
      return true;
    })
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .map(d => ({
      ...d,
      faculty_name: facultyMap.get(d.faculty_id)?.name || 'Unknown Faculty',
      ist_date: toKolkataYmd(d.created_at)
    }));

  const breakdownMap = new Map();
  for (const fac of facultyList) {
    breakdownMap.set(fac.id, {
      facultyId: fac.id,
      facultyName: fac.name,
      active: fac.active,
      count: 0,
      amount: 0
    });
  }

  let totalPayout = 0;
  for (const d of filteredDoubts) {
    const rate = Number(d.rate_at_submit) || 0;
    totalPayout += rate;
    if (!breakdownMap.has(d.faculty_id)) {
      breakdownMap.set(d.faculty_id, {
        facultyId: d.faculty_id,
        facultyName: d.faculty_name,
        active: false,
        count: 0,
        amount: 0
      });
    }
    const bucket = breakdownMap.get(d.faculty_id);
    bucket.count += 1;
    bucket.amount = Number((bucket.amount + rate).toFixed(2));
  }

  const facultyBreakdown = Array.from(breakdownMap.values()).sort(
    (a, b) => b.amount - a.amount || b.count - a.count || a.facultyName.localeCompare(b.facultyName)
  );

  return {
    todayYmd,
    monthStartYmd,
    range: { from, to },
    settings: {
      rate_per_question: Number(snapshot.settings?.rate_per_question) || 25,
      updated_at: snapshot.settings?.updated_at || new Date().toISOString()
    },
    summary: {
      totalPayout: Number(totalPayout.toFixed(2)),
      totalDoubts: filteredDoubts.length,
      activeFacultyCount: facultyList.filter(f => f.active).length,
      totalFacultyCount: facultyList.length
    },
    faculty: facultyList,
    facultyBreakdown,
    doubts: filteredDoubts,
    subjects: DOUBT_SUBJECTS
  };
}

async function buildFacultyDashboardPayload(faculty) {
  const snapshot = await getDoubtsSnapshot();
  const todayYmd = getKolkataYmd();
  const mine = (snapshot.doubts || [])
    .filter(d => d.faculty_id === faculty.id)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

  const todayEntries = mine.filter(d => toKolkataYmd(d.created_at) === todayYmd);
  const todayEarnings = todayEntries.reduce((sum, d) => sum + (Number(d.rate_at_submit) || 0), 0);

  return {
    faculty: { id: faculty.id, name: faculty.name },
    todayYmd,
    ratePerQuestion: Number(snapshot.settings?.rate_per_question) || 25,
    todayCount: todayEntries.length,
    todayEarnings: Number(todayEarnings.toFixed(2)),
    recentDoubts: mine.slice(0, 30).map(d => ({
      ...d,
      ist_date: toKolkataYmd(d.created_at)
    }))
  };
}

async function requireActiveFacultySession(request) {
  const session = readSignedCookie(request, FACULTY_DOUBT_COOKIE, 'faculty');
  if (!session?.facultyId) {
    throw new DoubtsError(401, 'FACULTY_LOGIN_REQUIRED', 'Enter your faculty PIN to continue.');
  }
  const fac = await getFacultyById(session.facultyId);
  if (!fac || Number(fac.active) !== 1) {
    throw new DoubtsError(401, 'FACULTY_INACTIVE', 'Your faculty profile is inactive. Contact admin.');
  }
  return fac;
}

export async function handleDoubtsRequest(request) {
  try {
    const url = new URL(request.url);
    const method = request.method;
    const action = url.searchParams.get('action') || '';

    // -------- Video Playback (Admin OR owning Faculty) --------
    if (method === 'GET' && action === 'video') {
      const isAdmin = hasAdminDoubtsSession(request);
      let faculty = null;
      if (!isAdmin) {
        faculty = await requireActiveFacultySession(request).catch(() => null);
      }
      if (!isAdmin && !faculty) {
        throw new DoubtsError(401, 'LOGIN_REQUIRED', 'Sign in to view this video.');
      }

      let videoFileUrl = '';
      const doubtId = cleanSingleLine(url.searchParams.get('id') || '', 80);
      const rawKey = url.searchParams.get('key') || '';
      const snapshot = await getDoubtsSnapshot();

      if (doubtId) {
        const doubt = (snapshot.doubts || []).find(d => d.id === doubtId);
        if (!doubt || !doubt.video_file_url) {
          throw new DoubtsError(404, 'VIDEO_NOT_FOUND', 'Video not found.');
        }
        if (!isAdmin && doubt.faculty_id !== faculty.id) {
          throw new DoubtsError(403, 'FORBIDDEN', 'You can only view your own uploaded videos.');
        }
        videoFileUrl = doubt.video_file_url;
      } else if (rawKey) {
        videoFileUrl = validateVideoFileUrl(`/api/doubts?action=video&key=${encodeURIComponent(rawKey)}`);
        if (!isAdmin) {
          const ownsDoubt = (snapshot.doubts || []).some(
            d => d.faculty_id === faculty.id && d.video_file_url === videoFileUrl
          );
          if (!ownsDoubt) {
            throw new DoubtsError(403, 'FORBIDDEN', 'You can only view your own uploaded videos.');
          }
        }
      } else {
        throw new DoubtsError(400, 'VIDEO_KEY_REQUIRED', 'Video reference is required.');
      }

      const target = await getVideoDownloadTarget(videoFileUrl);
      if (!target) {
        throw new DoubtsError(404, 'VIDEO_NOT_FOUND', 'Uploaded video file was not found.');
      }
      if (target.kind === 'redirect') {
        return new Response(null, {
          status: 302,
          headers: {
            location: target.url,
            'cache-control': 'no-store',
            'x-robots-tag': 'noindex, nofollow'
          }
        });
      }

      const stat = fs.statSync(target.filePath);
      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
        if (match) {
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
          if (start >= 0 && start <= end && end < stat.size) {
            const chunk = fs.readFileSync(target.filePath).subarray(start, end + 1);
            return new Response(chunk, {
              status: 206,
              headers: {
                'content-type': target.contentType,
                'content-range': `bytes ${start}-${end}/${stat.size}`,
                'accept-ranges': 'bytes',
                'content-length': String(chunk.length),
                'cache-control': 'no-store',
                'x-robots-tag': 'noindex, nofollow'
              }
            });
          }
        }
      }

      const data = fs.readFileSync(target.filePath);
      return new Response(data, {
        status: 200,
        headers: {
          'content-type': target.contentType,
          'accept-ranges': 'bytes',
          'content-length': String(data.length),
          'cache-control': 'no-store',
          'x-robots-tag': 'noindex, nofollow'
        }
      });
    }

    // -------- Faculty Bootstrap (requires valid unlisted token) --------
    if (method === 'GET' && action === 'faculty-bootstrap') {
      const token = url.searchParams.get('token') || '';
      if (!verifyFacultyRouteToken(token)) {
        throw new DoubtsError(404, 'NOT_FOUND', 'Page not found.');
      }
      const activeFaculty = await listActiveFaculty();
      const settings = await getRateSettings();
      const session = readSignedCookie(request, FACULTY_DOUBT_COOKIE, 'faculty');
      let dashboard = null;
      if (session?.facultyId) {
        const fac = await getFacultyById(session.facultyId);
        if (fac && Number(fac.active) === 1) {
          dashboard = await buildFacultyDashboardPayload(fac);
        }
      }
      return json({
        ok: true,
        facultyList: activeFaculty,
        subjects: DOUBT_SUBJECTS,
        maxVideoBytes: MAX_VIDEO_BYTES,
        ratePerQuestion: Number(settings?.rate_per_question) || 25,
        loggedIn: Boolean(dashboard),
        dashboard
      });
    }

    // -------- Admin Session & Data --------
    if (method === 'GET' && action === 'admin-session') {
      return json({ ok: hasAdminDoubtsSession(request) });
    }

    if (method === 'GET' && action === 'admin-data') {
      if (!hasAdminDoubtsSession(request)) {
        throw new DoubtsError(401, 'LOGIN_REQUIRED', 'Sign in as admin to view Doubt Tracker.');
      }
      const snapshot = await getDoubtsSnapshot();
      const data = computeAdminDashboardData(snapshot, {
        from: url.searchParams.get('from') || '',
        to: url.searchParams.get('to') || '',
        facultyId: url.searchParams.get('facultyId') || '',
        subject: url.searchParams.get('subject') || '',
        search: url.searchParams.get('search') || ''
      });
      return json({ ok: true, ...data });
    }

    if (method === 'GET' && action === 'admin-export') {
      if (!hasAdminDoubtsSession(request)) {
        throw new DoubtsError(401, 'LOGIN_REQUIRED', 'Sign in as admin to export doubts.');
      }
      const snapshot = await getDoubtsSnapshot();
      const data = computeAdminDashboardData(snapshot, {
        from: url.searchParams.get('from') || '',
        to: url.searchParams.get('to') || '',
        facultyId: url.searchParams.get('facultyId') || '',
        subject: url.searchParams.get('subject') || '',
        search: url.searchParams.get('search') || ''
      });
      const facMap = new Map(data.faculty.map(f => [f.id, f]));
      const csv = buildDoubtsCsv(data.doubts, facMap);
      const stamp = data.range.from === data.range.to ? data.range.from : `${data.range.from}_to_${data.range.to}`;
      return new Response(csv, {
        status: 200,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="doubts-payout-${stamp}.csv"`,
          'cache-control': 'no-store',
          'x-robots-tag': 'noindex, nofollow'
        }
      });
    }

    // -------- Write Methods --------
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      throw new DoubtsError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    checkOrigin(request);

    // Raw binary video upload (local / Express fallback or <= 4MB)
    if (method === 'POST' && action === 'upload-video') {
      const faculty = await requireActiveFacultySession(request);
      const ip = requesterKey(request);
      const rlIp = checkSlidingRateLimit(submitRateMap, `upload-ip:${ip}`, SUBMIT_MAX_REQUESTS, SUBMIT_WINDOW_MS);
      if (!rlIp.allowed) {
        throw new DoubtsError(429, 'RATE_LIMITED', 'Too many upload requests. Please wait a few minutes.');
      }

      const contentType = String(request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_VIDEO_MIME_TYPES.has(contentType)) {
        throw new DoubtsError(400, 'INVALID_VIDEO_TYPE', 'Only standard video files (MP4, WebM, MOV, M4V, MKV) are allowed.');
      }
      const declaredLength = Number(request.headers.get('content-length') || 0);
      if (declaredLength > MAX_VIDEO_BYTES) {
        throw new DoubtsError(413, 'VIDEO_TOO_LARGE', 'Video file must be 20 MB or smaller.');
      }

      const buffer = Buffer.from(await request.arrayBuffer());
      if (!buffer.length) {
        throw new DoubtsError(400, 'EMPTY_VIDEO', 'Uploaded video file is empty.');
      }
      if (buffer.length > MAX_VIDEO_BYTES) {
        throw new DoubtsError(413, 'VIDEO_TOO_LARGE', 'Video file must be 20 MB or smaller.');
      }

      const rawName = request.headers.get('x-file-name') || 'doubt-video.mp4';
      const saved = await saveLocalVideoBuffer(buffer, contentType, rawName);
      return json({ ok: true, facultyId: faculty.id, ...saved }, 201);
    }

    const body = await request.json().catch(() => {
      throw new DoubtsError(400, 'INVALID_JSON', 'The submitted request is invalid.');
    });

    // -------- Faculty Auth & Submission --------
    if (method === 'POST' && action === 'faculty-login') {
      const token = body?.token || '';
      if (!verifyFacultyRouteToken(token)) {
        throw new DoubtsError(404, 'NOT_FOUND', 'Page not found.');
      }
      const facultyId = cleanSingleLine(body?.facultyId, 80);
      const pin = typeof body?.pin === 'string' ? body.pin.trim() : '';
      if (!facultyId || !pin) {
        throw new DoubtsError(400, 'CREDENTIALS_REQUIRED', 'Select your name and enter your PIN.');
      }

      const ip = requesterKey(request);
      const lockKey = `pin:${ip}:${facultyId}`;
      const existingAttempt = pinAttemptMap.get(lockKey);
      const now = Date.now();
      if (existingAttempt && existingAttempt.until > now && existingAttempt.count >= PIN_MAX_FAILURES) {
        throw new DoubtsError(429, 'PIN_LOCKED', 'Too many wrong PIN attempts. Wait 15 minutes and try again.');
      }

      const fac = await getFacultyById(facultyId);
      const valid = Boolean(fac && Number(fac.active) === 1 && verifyPin(pin, fac.pin_hash));
      if (!valid) {
        const next = existingAttempt && existingAttempt.until > now
          ? { count: existingAttempt.count + 1, until: existingAttempt.until }
          : { count: 1, until: now + PIN_LOCK_WINDOW_MS };
        pinAttemptMap.set(lockKey, next);
        pruneMap(pinAttemptMap, now);
        throw new DoubtsError(401, 'INVALID_PIN', 'Invalid faculty selection or PIN.');
      }

      pinAttemptMap.delete(lockKey);
      const dashboard = await buildFacultyDashboardPayload(fac);
      return json(
        { ok: true, dashboard },
        200,
        { 'set-cookie': makeSignedCookie(FACULTY_DOUBT_COOKIE, { role: 'faculty', facultyId: fac.id }, FACULTY_SESSION_SECONDS) }
      );
    }

    if (method === 'POST' && action === 'faculty-logout') {
      return json({ ok: true }, 200, { 'set-cookie': clearCookie(FACULTY_DOUBT_COOKIE) });
    }

    if (method === 'POST' && action === 'prepare-upload') {
      await requireActiveFacultySession(request);
      const ip = requesterKey(request);
      const rl = checkSlidingRateLimit(submitRateMap, `upload-ip:${ip}`, SUBMIT_MAX_REQUESTS, SUBMIT_WINDOW_MS);
      if (!rl.allowed) {
        throw new DoubtsError(429, 'RATE_LIMITED', 'Too many upload requests. Please wait a few minutes.');
      }

      const contentType = String(body?.contentType || '').split(';')[0].trim().toLowerCase();
      const size = Number(body?.size || 0);
      const filename = cleanSingleLine(body?.filename || 'doubt-video.mp4', 120);

      if (!ALLOWED_VIDEO_MIME_TYPES.has(contentType)) {
        throw new DoubtsError(400, 'INVALID_VIDEO_TYPE', 'Only video files (MP4, WebM, MOV, M4V, MKV) are allowed.');
      }
      if (!Number.isFinite(size) || size <= 0 || size > MAX_VIDEO_BYTES) {
        throw new DoubtsError(400, 'VIDEO_TOO_LARGE', 'Video file size must be between 1 byte and 20 MB.');
      }

      const blobUpload = await prepareBlobVideoUpload({ contentType, filename, size });
      if (blobUpload) {
        return json({ ok: true, ...blobUpload });
      }
      return json({
        ok: true,
        mode: 'direct',
        uploadUrl: '/api/doubts?action=upload-video'
      });
    }

    if (method === 'POST' && action === 'submit') {
      const faculty = await requireActiveFacultySession(request);
      const ip = requesterKey(request);
      const rlIp = checkSlidingRateLimit(submitRateMap, `submit-ip:${ip}`, SUBMIT_MAX_REQUESTS, SUBMIT_WINDOW_MS);
      const rlFac = checkSlidingRateLimit(submitRateMap, `submit-fac:${faculty.id}`, SUBMIT_MAX_REQUESTS, SUBMIT_WINDOW_MS);
      if (!rlIp.allowed || !rlFac.allowed) {
        throw new DoubtsError(429, 'RATE_LIMITED', 'Submission rate limit reached. Please wait a few minutes before submitting again.');
      }

      const validated = validateDoubtSubmission(body);
      const doubt = await createDoubt({
        facultyId: faculty.id,
        subject: validated.subject,
        question: validated.question,
        videoUrl: validated.videoUrl,
        videoFileUrl: validated.videoFileUrl
      });
      const dashboard = await buildFacultyDashboardPayload(faculty);
      return json({ ok: true, doubt, dashboard }, 201);
    }

    // -------- Admin Auth & Management --------
    if (method === 'POST' && action === 'admin-login') {
      const ip = requesterKey(request);
      const rl = checkSlidingRateLimit(adminLoginAttemptMap, `admin-ip:${ip}`, ADMIN_LOGIN_MAX_ATTEMPTS, ADMIN_LOGIN_WINDOW_MS);
      if (!rl.allowed) {
        throw new DoubtsError(429, 'LOGIN_RATE_LIMIT', 'Too many login attempts. Wait 15 minutes and try again.');
      }
      if (!getDoubtsAdminPassword() && !verifyAdminPasswordForDoubts(body?.password)) {
        // Distinguish unconfigured password from wrong password only when neither env nor DB hash exists
        if (!process.env.ADMIN_PASSWORD && !process.env.Finance_PASSWORDS && !process.env.DOUBTS_ADMIN_PASSWORD) {
          throw new DoubtsError(503, 'ADMIN_CONFIG_MISSING', 'Configure ADMIN_PASSWORD on the server.');
        }
      }
      if (!verifyAdminPasswordForDoubts(body?.password)) {
        throw new DoubtsError(401, 'LOGIN_FAILED', 'Password does not match.');
      }
      adminLoginAttemptMap.delete(`admin-ip:${ip}`);
      return json(
        { ok: true },
        200,
        { 'set-cookie': makeSignedCookie(ADMIN_DOUBT_COOKIE, { role: 'admin' }, ADMIN_SESSION_SECONDS) }
      );
    }

    if (method === 'POST' && action === 'admin-logout') {
      return json({ ok: true }, 200, { 'set-cookie': clearCookie(ADMIN_DOUBT_COOKIE) });
    }

    if (!hasAdminDoubtsSession(request)) {
      throw new DoubtsError(401, 'LOGIN_REQUIRED', 'Please sign in as admin.');
    }

    if (method === 'POST' && action === 'admin-rate') {
      const rate = Number(body?.rate);
      if (!Number.isFinite(rate) || rate <= 0 || rate > 100000) {
        throw new DoubtsError(400, 'INVALID_RATE', 'Enter a valid rate per doubt between ₹1 and ₹1,00,000.');
      }
      const settings = await updateRatePerQuestion(rate);
      return json({ ok: true, settings });
    }

    if (method === 'POST' && action === 'admin-faculty-create') {
      const name = cleanSingleLine(body?.name, 80);
      const pin = typeof body?.pin === 'string' ? body.pin.trim() : '';
      if (name.length < 2) {
        throw new DoubtsError(400, 'INVALID_NAME', 'Faculty name must be at least 2 characters.');
      }
      if (pin.length < 4 || pin.length > 32) {
        throw new DoubtsError(400, 'INVALID_PIN', 'PIN must be 4 to 32 characters.');
      }
      const created = await createFaculty({ name, pin });
      return json({ ok: true, faculty: created }, 201);
    }

    if ((method === 'POST' || method === 'PATCH' || method === 'PUT') && action === 'admin-faculty-update') {
      const id = cleanSingleLine(body?.id, 80);
      if (!id) throw new DoubtsError(400, 'FACULTY_ID_REQUIRED', 'Faculty ID is required.');
      const payload = { id };
      if (body?.name !== undefined) {
        const name = cleanSingleLine(body.name, 80);
        if (name.length < 2) throw new DoubtsError(400, 'INVALID_NAME', 'Faculty name must be at least 2 characters.');
        payload.name = name;
      }
      if (body?.pin !== undefined && String(body.pin).trim() !== '') {
        const pin = String(body.pin).trim();
        if (pin.length < 4 || pin.length > 32) {
          throw new DoubtsError(400, 'INVALID_PIN', 'PIN must be 4 to 32 characters.');
        }
        payload.pin = pin;
      }
      if (body?.active !== undefined) {
        payload.active = Boolean(body.active);
      }
      const updated = await updateFaculty(payload);
      return json({ ok: true, faculty: updated });
    }

    if ((method === 'DELETE' || method === 'POST') && action === 'admin-doubt-delete') {
      const id = cleanSingleLine(body?.id || url.searchParams.get('id') || '', 80);
      if (!id) throw new DoubtsError(400, 'DOUBT_ID_REQUIRED', 'Doubt ID is required.');
      await deleteDoubt(id);
      return json({ ok: true, deletedId: id });
    }

    throw new DoubtsError(404, 'ACTION_NOT_FOUND', 'This Doubt Tracker action is not available.');
  } catch (error) {
    if (error instanceof DoubtsError) {
      return json({ ok: false, code: error.code, message: error.message }, error.status);
    }
    if (error?.status && error?.code) {
      return json({ ok: false, code: error.code, message: error.message }, error.status);
    }
    logDoubtsError('Doubts API error:', error);
    return json({ ok: false, code: 'DOUBTS_SERVICE_ERROR', message: 'The doubt tracker service is temporarily unavailable.' }, 500);
  }
}
