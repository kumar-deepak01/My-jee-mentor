import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFacultySessionInfo } from '../server/_faculty-handler.js';

const templatesRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server/templates');

export default async function facultyLoginPage(req, res) {
  try {
    const protocol = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0];
    const host = req.headers.host || 'localhost';
    const session = await getFacultySessionInfo(new Request(`${protocol}://${host}/login.html`, {
      headers: { cookie: req.headers.cookie || '' }
    }));
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-robots-tag', 'noindex, follow');
    if (session?.role === 'doubts') {
      res.statusCode = 302;
      res.setHeader('location', '/faculty/doubts');
      return res.end();
    }
    return res.sendFile(path.join(templatesRoot, 'faculty-login-shell.html'));
  } catch {
    res.statusCode = 503;
    res.setHeader('cache-control', 'no-store');
    return res.end('Faculty login is temporarily unavailable.');
  }
}
