import { renderAdminDoubtsResponse } from '../server/doubts-pages.js';

export default async function adminDoubtsPageHandler(req, res) {
  const response = renderAdminDoubtsResponse();
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.statusCode = response.status;
  res.end(Buffer.from(await response.arrayBuffer()));
}
