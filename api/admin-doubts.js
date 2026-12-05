import { renderAdminDoubtsResponse } from '../server/doubts-pages.js';

export default async function adminDoubtsPageHandler(req, res) {
  const protocol = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0];
  const host = req.headers.host || 'localhost';
  const request = new Request(`${protocol}://${host}${req.url || '/admin/doubts'}`, {
    headers: { cookie: req.headers.cookie || '' }
  });
  const response = renderAdminDoubtsResponse(request);
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.statusCode = response.status;
  res.end(Buffer.from(await response.arrayBuffer()));
}
