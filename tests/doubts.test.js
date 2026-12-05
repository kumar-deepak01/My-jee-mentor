import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mjm-doubts-test-'));
process.env.DOUBTS_DB_PATH = path.join(tempDir, 'doubts-test.sqlite');
process.env.DOUBTS_VIDEO_DIR = path.join(tempDir, 'videos');
process.env.DOUBTS_FORCE_SQLITE = '1';
process.env.Finance_PASSWORDS = 'test-finance-password';
process.env.FACULTY_ID = 'resource-faculty';
process.env.FACULTY_PASSWORD = 'resource-password';
process.env.FACULTY_SESSION_SECRET = 'test_faculty_session_secret_at_least_32_chars';
process.env.BLOB_READ_WRITE_TOKEN = 'test_blob_token';

const { handleDoubtsRequest, buildDoubtsCsv, formatCsvCell, resetDoubtsRateLimits } = await import('../server/_doubts-handler.js');
const { handleFacultyRequest } = await import('../server/_faculty-handler.js');
const { renderFacultyDoubtsResponse, renderAdminDoubtsResponse, renderLegacyFacultyDoubtsRedirect } = await import('../server/doubts-pages.js');
const { createFaculty } = await import('../server/doubts-db.js');
const { makeFinanceSessionCookie } = await import('../server/admin-auth.js');
const financeCookieHeader = makeFinanceSessionCookie();
const financeCookie = financeCookieHeader.split(';')[0];

function extractCookie(response, cookieName) {
  const raw = response.headers.get('set-cookie') || '';
  const match = raw.match(new RegExp(`${cookieName}=([^;]+)`));
  return match ? `${cookieName}=${match[1]}` : '';
}

function makeReq(pathAndQuery, { method = 'GET', cookie = '', body = undefined, headers = {} } = {}) {
  const allHeaders = new Headers({
    origin: 'https://myjeementor.com',
    'x-forwarded-for': '203.0.113.10',
    ...headers
  });
  if (cookie) allHeaders.set('cookie', cookie);
  const init = { method, headers: allHeaders };
  if (body !== undefined) {
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      init.body = body;
    } else {
      allHeaders.set('content-type', 'application/json');
      init.body = JSON.stringify(body);
    }
  }
  return new Request(`https://myjeementor.com${pathAndQuery}`, init);
}

async function loginFaculty(loginId, password, ip = '203.0.113.11') {
  return handleFacultyRequest(makeReq('/api/faculty?action=login', {
    method: 'POST', headers: { 'x-forwarded-for': ip }, body: { id: loginId, password }
  }));
}

test.after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('Faculty Doubt page requires a doubts session and carries private page headers', async () => {
  const denied = await renderFacultyDoubtsResponse(makeReq('/faculty/doubts'));
  assert.equal(denied.status, 302);
  assert.equal(denied.headers.get('location'), '/login.html');
  const legacy = renderLegacyFacultyDoubtsRedirect();
  assert.equal(legacy.status, 302);
  assert.equal(legacy.headers.get('location'), '/login.html');

  await createFaculty({ name: 'Page Faculty', loginId: 'page.faculty', password: 'page-password-8' });
  const login = await loginFaculty('PAGE.FACULTY', 'page-password-8');
  assert.equal(login.status, 200);
  const okRes = await renderFacultyDoubtsResponse(makeReq('/faculty/doubts', { cookie: extractCookie(login, 'mjm_faculty_session') }));
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(okRes.headers.get('cache-control'), 'no-store');
  const facultyHtml = await okRes.text();
  assert.ok(facultyHtml.includes('<meta name="robots" content="noindex, nofollow">'));
  assert.ok(facultyHtml.includes('/js/doubt-faculty.js'));
  assert.ok(!facultyHtml.includes('data-dt-login-form'));

  const deniedAdminRes = renderAdminDoubtsResponse(makeReq('/admin/doubts'));
  assert.equal(deniedAdminRes.status, 302);
  assert.equal(deniedAdminRes.headers.get('location'), '/finance');
  const adminRes = renderAdminDoubtsResponse(makeReq('/admin/doubts', { cookie: financeCookie }));
  assert.equal(adminRes.status, 200);
  assert.equal(adminRes.headers.get('x-robots-tag'), 'noindex, nofollow');
  const adminHtml = await adminRes.text();
  assert.ok(adminHtml.includes('<meta name="robots" content="noindex, nofollow">'));
  assert.ok(adminHtml.includes('/js/doubt-admin.js'));
});

test('End-to-end Doubt Tracker flow: admin faculty management, shared login, rate snapshot, video upload limits, delete, and CSV formula protection', async () => {
  resetDoubtsRateLimits();

  // 1. Unauthenticated admin request blocked
  const unauthRes = await handleDoubtsRequest(makeReq('/api/doubts?action=admin-data'));
  assert.equal(unauthRes.status, 401);
  const unauthSessionRes = await handleDoubtsRequest(makeReq('/api/doubts?action=admin-session'));
  assert.equal(unauthSessionRes.status, 401);
  const legacyLoginRes = await handleDoubtsRequest(makeReq('/api/doubts?action=admin-login', { method: 'POST', body: { password: 'test-finance-password' } }));
  assert.equal(legacyLoginRes.status, 401);

  // 2. Existing Finance session authorizes doubt admin endpoints.
  const authorizedSessionRes = await handleDoubtsRequest(makeReq('/api/doubts?action=admin-session', { cookie: financeCookie }));
  assert.equal(authorizedSessionRes.status, 200);
  assert.match(financeCookieHeader, /Path=\//);
  assert.match(financeCookieHeader, /SameSite=Lax/);
  const adminCookie = financeCookie;

  // 3. Create two faculty login accounts
  const fac1Res = await handleDoubtsRequest(
    makeReq('/api/doubts?action=admin-faculty-create', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'Anil Sharma', loginId: 'anil.sharma', password: 'anil-password-1' }
    })
  );
  assert.equal(fac1Res.status, 201);
  const fac1 = (await fac1Res.json()).faculty;
  assert.equal(fac1.name, 'Anil Sharma');

  const fac2Res = await handleDoubtsRequest(
    makeReq('/api/doubts?action=admin-faculty-create', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'Priya Nair', loginId: 'priya.nair', password: 'priya-password-1' }
    })
  );
  assert.equal(fac2Res.status, 201);
  const fac2 = (await fac2Res.json()).faculty;

  const duplicateDoubtLoginId = await handleDoubtsRequest(makeReq('/api/doubts?action=admin-faculty-create', {
    method: 'POST', cookie: adminCookie, body: { name: 'Duplicate Login', loginId: 'ANIL.SHARMA', password: 'duplicate-password-8' }
  }));
  assert.equal(duplicateDoubtLoginId.status, 409);
  const duplicateResourceLoginId = await handleDoubtsRequest(makeReq('/api/doubts?action=admin-faculty-create', {
    method: 'POST', cookie: adminCookie, body: { name: 'Resource Collision', loginId: 'RESOURCE-FACULTY', password: 'duplicate-password-8' }
  }));
  assert.equal(duplicateResourceLoginId.status, 409);

  // Admin data must never leak pin_hash
  const adminDataInitial = await (
    await handleDoubtsRequest(makeReq('/api/doubts?action=admin-data', { cookie: adminCookie }))
  ).json();
  assert.equal(adminDataInitial.settings.rate_per_question, 25);
  assert.equal(adminDataInitial.faculty.length, 3);
  assert.equal(adminDataInitial.faculty[0].pin_hash, undefined);

  // 4. The shared faculty login rejects wrong passwords and issues a doubts-role session.
  const badPinRes = await loginFaculty('anil.sharma', 'incorrect-pass-1', '203.0.113.12');
  assert.equal(badPinRes.status, 401);
  assert.equal((await badPinRes.json()).message, 'Invalid ID or password.');

  const facLoginRes = await loginFaculty('ANIL.SHARMA', 'anil-password-1');
  assert.equal(facLoginRes.status, 200);
  assert.equal((await facLoginRes.clone().json()).role, 'doubts');
  const facCookie = extractCookie(facLoginRes, 'mjm_faculty_session');
  assert.ok(facCookie);

  // 5. Submission validation: reject http:// and javascript: URLs, accept https://
  const httpLinkRes = await handleDoubtsRequest(
    makeReq('/api/doubts?action=submit', {
      method: 'POST',
      cookie: facCookie,
      body: {
        subject: 'Physics',
        question: 'Find electric flux through cube',
        videoUrl: 'http://example.com/video.mp4'
      }
    })
  );
  assert.equal(httpLinkRes.status, 400);

  const firstSubmitRes = await handleDoubtsRequest(
    makeReq('/api/doubts?action=submit', {
      method: 'POST',
      cookie: facCookie,
      body: {
        subject: 'Physics',
        question: '=CMD|calc!A0 Find electric flux through cube',
        videoUrl: 'https://drive.google.com/file/d/abc123/view'
      }
    })
  );
  assert.equal(firstSubmitRes.status, 201);
  const firstPayload = await firstSubmitRes.json();
  assert.equal(firstPayload.doubt.rate_at_submit, 25);
  assert.equal(firstPayload.dashboard.todayCount, 1);
  assert.equal(firstPayload.dashboard.todayEarnings, 25);

  // 6. Video upload validation: reject > 20MB and non-video MIME; accept valid mp4
  const badMimeRes = await handleDoubtsRequest(
    makeReq('/api/doubts?action=prepare-upload', {
      method: 'POST',
      cookie: facCookie,
      body: { filename: 'script.js', contentType: 'application/javascript', size: 1024 }
    })
  );
  assert.equal(badMimeRes.status, 400);

  const tooBigRes = await handleDoubtsRequest(
    makeReq('/api/doubts?action=prepare-upload', {
      method: 'POST',
      cookie: facCookie,
      body: { filename: 'huge.mp4', contentType: 'video/mp4', size: 21 * 1024 * 1024 }
    })
  );
  assert.equal(tooBigRes.status, 400);

  const uploadRes = await handleDoubtsRequest(
    makeReq('/api/doubts?action=upload-video', {
      method: 'POST',
      cookie: facCookie,
      headers: { 'content-type': 'video/mp4', 'x-file-name': 'solution.mp4' },
      body: Buffer.from('00000018ftypmp42', 'utf8')
    })
  );
  assert.equal(uploadRes.status, 201);
  const uploaded = await uploadRes.json();
  assert.ok(uploaded.videoFileUrl.startsWith('/api/doubts?action=video&key='));

  // 7. Admin changes rate from 25 -> 40; existing doubt stays 25, new doubt gets 40
  const rateUpdateRes = await handleDoubtsRequest(
    makeReq('/api/doubts?action=admin-rate', {
      method: 'POST',
      cookie: adminCookie,
      body: { rate: 40 }
    })
  );
  assert.equal(rateUpdateRes.status, 200);

  const secondSubmitRes = await handleDoubtsRequest(
    makeReq('/api/doubts?action=submit', {
      method: 'POST',
      cookie: facCookie,
      body: {
        subject: 'Mathematics',
        question: 'Evaluate definite integral from 0 to pi/2',
        videoFileUrl: uploaded.videoFileUrl
      }
    })
  );
  assert.equal(secondSubmitRes.status, 201);
  const secondPayload = await secondSubmitRes.json();
  assert.equal(secondPayload.doubt.rate_at_submit, 40);
  assert.equal(secondPayload.dashboard.todayCount, 2);
  assert.equal(secondPayload.dashboard.todayEarnings, 65);

  // Admin can stream the uploaded video; another faculty member cannot
  const fac2LoginRes = await loginFaculty('priya.nair', 'priya-password-1');
  const fac2Cookie = extractCookie(fac2LoginRes, 'mjm_faculty_session');
  const otherFacVideoRes = await handleDoubtsRequest(
    makeReq(`/api/doubts?action=video&id=${encodeURIComponent(secondPayload.doubt.id)}`, { cookie: fac2Cookie })
  );
  assert.equal(otherFacVideoRes.status, 403);

  const adminVideoRes = await handleDoubtsRequest(
    makeReq(`/api/doubts?action=video&id=${encodeURIComponent(secondPayload.doubt.id)}`, { cookie: adminCookie })
  );
  assert.equal(adminVideoRes.status, 200);

  // 8. Admin dashboard totals & CSV formula injection protection
  const adminDataAfter = await (
    await handleDoubtsRequest(makeReq('/api/doubts?action=admin-data', { cookie: adminCookie }))
  ).json();
  assert.equal(adminDataAfter.summary.totalDoubts, 2);
  assert.equal(adminDataAfter.summary.totalPayout, 65);
  const fac1Breakdown = adminDataAfter.facultyBreakdown.find(b => b.facultyId === fac1.id);
  assert.equal(fac1Breakdown.count, 2);
  assert.equal(fac1Breakdown.amount, 65);

  const csvRes = await handleDoubtsRequest(makeReq('/api/doubts?action=admin-export', { cookie: adminCookie }));
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  assert.ok(csvText.includes(`"'=CMD|calc!A0 Find electric flux through cube"`));

  // 9. Delete first doubt -> payout updates to 40
  const delRes = await handleDoubtsRequest(
    makeReq('/api/doubts?action=admin-doubt-delete', {
      method: 'DELETE',
      cookie: adminCookie,
      body: { id: firstPayload.doubt.id }
    })
  );
  assert.equal(delRes.status, 200);

  const adminAfterDelete = await (
    await handleDoubtsRequest(makeReq('/api/doubts?action=admin-data', { cookie: adminCookie }))
  ).json();
  assert.equal(adminAfterDelete.summary.totalDoubts, 1);
  assert.equal(adminAfterDelete.summary.totalPayout, 40);

  // 10. Deactivate faculty -> cannot log in or submit anymore
  await handleDoubtsRequest(
    makeReq('/api/doubts?action=admin-faculty-update', {
      method: 'POST',
      cookie: adminCookie,
      body: { id: fac1.id, active: false }
    })
  );
  const inactiveSubmit = await handleDoubtsRequest(
    makeReq('/api/doubts?action=submit', {
      method: 'POST',
      cookie: facCookie,
      body: { subject: 'Physics', question: 'Test', videoUrl: 'https://example.com/v.mp4' }
    })
  );
  assert.equal(inactiveSubmit.status, 401);
});

test('Faculty submit endpoint enforces rate limiting and CSV neutralizes = + - @ prefixes', async () => {
  resetDoubtsRateLimits();

  assert.equal(formatCsvCell('=1+1'), `"'=1+1"`);
  assert.equal(formatCsvCell('+SUM(A1:A2)'), `"'+SUM(A1:A2)"`);
  assert.equal(formatCsvCell('-2+3'), `"'-2+3"`);
  assert.equal(formatCsvCell('@HYPERLINK'), `"'@HYPERLINK"`);
  assert.equal(formatCsvCell('Normal text'), `"Normal text"`);

  const csv = buildDoubtsCsv(
    [{ id: 'd1', faculty_id: 'f1', subject: 'Physics', question: '+danger', video_url: 'https://x.com', video_file_url: '', rate_at_submit: 25, created_at: '2026-12-03T06:00:00.000Z' }],
    new Map([['f1', { name: 'Teacher' }]])
  );
  assert.ok(csv.includes(`"'+danger"`));

  // Verify submit rate limit trips on 21st request in 15-minute window
  const adminCookie = financeCookie;
  const facRes = await handleDoubtsRequest(
    makeReq('/api/doubts?action=admin-faculty-create', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'Rate Limit Tester', loginId: 'rate.tester', password: 'rate-password-1' }
    })
  );
  const fac = (await facRes.json()).faculty;
  const facLoginRes = await loginFaculty('rate.tester', 'rate-password-1');
  const facCookie = extractCookie(facLoginRes, 'mjm_faculty_session');

  for (let i = 0; i < 20; i++) {
    const r = await handleDoubtsRequest(
      makeReq('/api/doubts?action=submit', {
        method: 'POST',
        cookie: facCookie,
        body: { subject: 'Chemistry', question: `Q${i}`, videoUrl: 'https://example.com/v.mp4' }
      })
    );
    assert.equal(r.status, 201);
  }
  const blocked = await handleDoubtsRequest(
    makeReq('/api/doubts?action=submit', {
      method: 'POST',
      cookie: facCookie,
      body: { subject: 'Chemistry', question: 'Q21', videoUrl: 'https://example.com/v.mp4' }
    })
  );
  assert.equal(blocked.status, 429);
});
