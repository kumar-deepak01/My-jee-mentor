import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getFacultySessionInfo, logFacultyError } from '../server/_faculty-handler.js';

const loginShellPath = path.join(process.cwd(), 'server', 'templates', 'faculty-login-shell.html');
const fallbackShell = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,follow"><title>Faculty Login | My JEE Mentor</title><link rel="stylesheet" href="/css/custom.css"><script type="module" src="/js/main.js"></script></head><body><div id="app"><main><h1>Faculty Login</h1><form><label>ID<input name="id" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button type="submit">Login</button></form></main></div></body></html>';

async function sendLoginShell(res) {
  try {
    const html = await readFile(loginShellPath, 'utf8');
    res.statusCode = 200;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    return res.end(html);
  } catch (error) {
    logFacultyError('Faculty login shell read failed:', error);
    res.statusCode = 200;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    return res.end(fallbackShell);
  }
}

export default async function facultyLoginPage(req, res) {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-robots-tag', 'noindex, follow');
  const missing = ['FACULTY_SESSION_SECRET', 'BLOB_READ_WRITE_TOKEN'].filter((name) => !process.env[name] || (name === 'FACULTY_SESSION_SECRET' && process.env[name].length < 32));
  for (const name of missing) console.error(`Faculty login session validation unavailable: ${name} is missing or invalid.`);
  try {
    const protocol = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0];
    const host = req.headers.host || 'localhost';
    const session = await getFacultySessionInfo(new Request(`${protocol}://${host}/login.html`, {
      headers: { cookie: req.headers.cookie || '' }
    }));
    if (session?.role === 'doubts') {
      res.statusCode = 302;
      res.setHeader('location', '/faculty/doubts');
      return res.end();
    }
  } catch (error) {
    logFacultyError('Faculty login session check failed; serving login shell:', error);
  }
  return sendLoginShell(res);
}
