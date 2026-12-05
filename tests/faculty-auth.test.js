import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mjm-faculty-auth-'));
process.env.DOUBTS_DB_PATH = path.join(tempDir, 'faculty.sqlite');
process.env.DOUBTS_FORCE_SQLITE = '1';
process.env.DOUBTS_VIDEO_DIR = path.join(tempDir, 'videos');
process.env.FACULTY_ID = 'resource.teacher';
process.env.FACULTY_PASSWORD = 'resource-password-8';
process.env.FACULTY_SESSION_SECRET = 'faculty-session-secret-for-test-only-0123456789';
process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';

const { handleFacultyRequest, getFacultySessionInfo } = await import('../server/_faculty-handler.js');
const { handleDoubtsRequest } = await import('../server/_doubts-handler.js');
const { createFaculty, updateFaculty, getFacultyById } = await import('../server/doubts-db.js');
const { renderFacultyDoubtsResponse } = await import('../server/doubts-pages.js');
const { default: facultyLoginPage } = await import('../api/faculty-login-page.js');

function request(pathAndQuery, { method = 'GET', cookie = '', body, ip = '203.0.113.40' } = {}) {
  const headers = new Headers({ origin: 'https://myjeementor.com', 'x-forwarded-for': ip });
  if (cookie) headers.set('cookie', cookie);
  const init = { method, headers };
  if (body !== undefined) {
    headers.set('content-type', 'application/json');
    init.body = JSON.stringify(body);
  }
  return new Request(`https://myjeementor.com${pathAndQuery}`, init);
}

function cookieFrom(response) {
  return (response.headers.get('set-cookie') || '').split(';')[0];
}

async function login(id, password, ip) {
  return handleFacultyRequest(request('/api/faculty?action=login', { method: 'POST', body: { id, password }, ip }));
}

test.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

test('GET /login.html serves status 200 with the faculty login form', async () => {
  const headers = {};
  let body = '';
  const response = {
    statusCode: 0,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    end(value = '') { body = String(value); }
  };
  await facultyLoginPage({
    headers: { host: 'myjeementor.com', cookie: 'mjm_faculty_session=invalid' }
  }, response);
  assert.equal(response.statusCode, 200);
  assert.match(headers['content-type'], /text\/html/);
  assert.match(body, /<form[ >]/i);
  assert.match(body, /name="id"/);
  assert.match(body, /name="password"/);
});

test('shared login shell does not load Doubt Tracker assets', () => {
  const loginHtml = fs.readFileSync(new URL('../server/templates/faculty-login-shell.html', import.meta.url), 'utf8');
  assert.ok(loginHtml.includes('/js/main.js'));
  assert.ok(!loginHtml.includes('doubt-faculty.js'));
  assert.ok(!loginHtml.includes('doubts.css'));
});

test('shared faculty login has generic errors, roles, secure eight-hour cookie and role isolation', async () => {
  const account = await createFaculty({ name: 'Doubt Teacher', loginId: 'doubt.teacher', password: 'doubt-password-8' });
  const wrongPassword = await login('doubt.teacher', 'wrong-password', '203.0.113.41');
  const unknownId = await login('nobody.here', 'wrong-password', '203.0.113.42');
  assert.equal(wrongPassword.status, 401);
  assert.equal(unknownId.status, 401);
  assert.equal((await wrongPassword.json()).message, 'Invalid ID or password.');
  assert.equal((await unknownId.json()).message, 'Invalid ID or password.');

  const doubtLogin = await login('DOUBT.TEACHER', 'doubt-password-8', '203.0.113.43');
  assert.equal(doubtLogin.status, 200);
  const doubtPayload = await doubtLogin.json();
  assert.equal(doubtPayload.role, 'doubts');
  assert.equal(doubtPayload.redirect, '/faculty/doubts');
  const doubtCookieHeader = doubtLogin.headers.get('set-cookie');
  assert.match(doubtCookieHeader, /HttpOnly/);
  assert.match(doubtCookieHeader, /Secure/);
  assert.match(doubtCookieHeader, /SameSite=Lax/);
  assert.match(doubtCookieHeader, /Max-Age=28800/);
  const doubtCookie = cookieFrom(doubtLogin);

  const noSession = await handleDoubtsRequest(request('/api/doubts?action=faculty-dashboard'));
  assert.equal(noSession.status, 401);
  const resourceSession = await login('RESOURCE.TEACHER', 'resource-password-8', '203.0.113.44');
  assert.equal((await resourceSession.json()).role, 'resource');
  const resourceCookie = cookieFrom(resourceSession);
  const doubtsToResourceApi = await handleFacultyRequest(request('/api/faculty?action=job-list', { cookie: doubtCookie }));
  assert.equal(doubtsToResourceApi.status, 403);
  const resourceToDoubtsApi = await handleDoubtsRequest(request('/api/doubts?action=faculty-dashboard', { cookie: resourceCookie }));
  assert.equal(resourceToDoubtsApi.status, 403);
  const pageWithoutSession = await renderFacultyDoubtsResponse(request('/faculty/doubts'));
  assert.equal(pageWithoutSession.status, 302);
  const resourcePage = await renderFacultyDoubtsResponse(request('/faculty/doubts', { cookie: resourceCookie }));
  assert.equal(resourcePage.status, 302);
  assert.equal(resourcePage.headers.get('location'), '/login.html');

  const dashboard = await handleDoubtsRequest(request('/api/doubts?action=faculty-dashboard', { cookie: doubtCookie }));
  assert.equal(dashboard.status, 200);
  const dashboardData = await dashboard.json();
  assert.equal(dashboardData.dashboard.faculty.id, account.id);
  assert.equal((await getFacultyById(account.id)).password_hash.includes('doubt-password-8'), false);
});

test('doubts faculty cannot spoof faculty_id; deactivation and logout invalidate sessions immediately', async () => {
  const first = await createFaculty({ name: 'First Teacher', loginId: 'first.teacher', password: 'first-password-8' });
  const second = await createFaculty({ name: 'Second Teacher', loginId: 'second.teacher', password: 'second-password-8' });
  const firstLogin = await login('first.teacher', 'first-password-8', '203.0.113.50');
  const firstCookie = cookieFrom(firstLogin);
  const submit = await handleDoubtsRequest(request('/api/doubts?action=submit', {
    method: 'POST', cookie: firstCookie,
    body: { faculty_id: second.id, subject: 'Physics', question: 'Who owns this entry?', videoUrl: 'https://youtu.be/example' }
  }));
  assert.equal(submit.status, 201);
  assert.equal((await submit.json()).doubt.faculty_id, first.id);

  await updateFaculty({ id: first.id, active: false });
  const blocked = await handleDoubtsRequest(request('/api/doubts?action=faculty-dashboard', { cookie: firstCookie }));
  assert.equal(blocked.status, 401);
  assert.equal(await getFacultySessionInfo(request('/api/faculty?action=me', { cookie: firstCookie })), null);
  const inactiveLogin = await login('first.teacher', 'first-password-8', '203.0.113.52');
  assert.equal(inactiveLogin.status, 401);
  assert.equal((await inactiveLogin.json()).message, 'Invalid ID or password.');

  const secondLogin = await login('second.teacher', 'second-password-8', '203.0.113.51');
  const secondCookie = cookieFrom(secondLogin);
  const logout = await handleFacultyRequest(request('/api/faculty?action=logout', { method: 'POST', cookie: secondCookie }));
  assert.equal(logout.status, 200);
  const revoked = await handleDoubtsRequest(request('/api/doubts?action=faculty-dashboard', { cookie: secondCookie }));
  assert.equal(revoked.status, 401);
});

test('shared lockout enforces five failures per login ID and IP', async () => {
  await createFaculty({ name: 'Lockout Teacher', loginId: 'lockout.teacher', password: 'lockout-password-8' });
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await login('lockout.teacher', 'wrong-password', '203.0.113.60')).status);
  assert.deepEqual(statuses, [401, 401, 401, 401, 429]);
  const sameId = await login('lockout.teacher', 'lockout-password-8', '203.0.113.61');
  assert.equal(sameId.status, 429);
  const sameIp = await login('another.id', 'whatever-password', '203.0.113.60');
  assert.equal(sameIp.status, 429);
});
