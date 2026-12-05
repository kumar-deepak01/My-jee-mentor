import { renderFacultyDoubtsResponse, renderLegacyFacultyDoubtsRedirect } from '../server/doubts-pages.js';

export default async function facultyDoubtsPageHandler(req, res) {
  const protocol = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0];
  const host = req.headers.host || 'localhost';
  const url = new URL(req.url || '/', `${protocol}://${host}`);
  const response = url.searchParams.has('slug')
    ? renderLegacyFacultyDoubtsRedirect()
    : await renderFacultyDoubtsResponse(new Request(`${protocol}://${host}/faculty/doubts`, { headers: { cookie: req.headers.cookie || '' } }));
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.statusCode = response.status;
  res.end(Buffer.from(await response.arrayBuffer()));
}
