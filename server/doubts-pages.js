import { hasFinanceSession } from './admin-auth.js';
import { getFacultySessionInfo } from './_faculty-handler.js';

const escapeAttr = value =>
  String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));

function baseHtmlShell({ title, description, scriptSrc, dataAttrs = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#f47721">
  <meta name="robots" content="noindex, nofollow">
  <meta name="description" content="${escapeAttr(description)}">
  <title>${escapeAttr(title)}</title>
  <link rel="icon" href="/favicon.ico" sizes="any">
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="/css/custom.css">
  <link rel="stylesheet" href="/css/doubts.css">
</head>
<body>
  <div id="doubt-app" ${dataAttrs}>
    <div class="dt-boot-loading">Loading Doubt Tracker…</div>
  </div>
  <script type="module" src="${escapeAttr(scriptSrc)}"></script>
</body>
</html>`;
}

export async function renderFacultyDoubtsResponse(request) {
  const session = await getFacultySessionInfo(request);
  if (!session || session.role !== 'doubts') {
    return new Response(null, {
      status: 302,
      headers: { location: '/login.html', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' }
    });
  }

  const html = baseHtmlShell({
    title: 'Faculty Doubt Tracker | My JEE Mentor',
    description: 'Private faculty doubt submission portal.',
    scriptSrc: '/js/doubt-faculty.js',
    dataAttrs: ''
  });

  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow'
    }
  });
}

export function renderLegacyFacultyDoubtsRedirect() {
  return new Response(null, { status: 302, headers: { location: '/login.html', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } });
}

export function renderAdminDoubtsResponse(request) {
  if (!hasFinanceSession(request)) {
    return new Response(null, {
      status: 302,
      headers: {
        location: '/finance',
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow'
      }
    });
  }
  const html = baseHtmlShell({
    title: 'Doubt Tracker Admin | My JEE Mentor',
    description: 'Private admin and finance dashboard for solved doubts.',
    scriptSrc: '/js/doubt-admin.js'
  });

  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow'
    }
  });
}
