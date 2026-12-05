import { handleDoubtsRequest, logDoubtsError } from './_doubts-handler.js';

export default async function doubtsRoute(req, res) {
  try {
    const protocol = req.headers['x-forwarded-proto']?.split(',')[0] || req.protocol || 'http';
    const requestUrl = `${protocol}://${req.headers.host}${req.originalUrl}`;
    const headers = new Headers();
    for (const name of ['cookie', 'content-type', 'content-length', 'origin', 'x-forwarded-for', 'x-real-ip', 'x-file-name', 'range']) {
      if (req.headers[name]) headers.set(name, req.headers[name]);
    }
    const method = req.method;
    let bodyInit;
    if (!['GET', 'HEAD'].includes(method)) {
      if (Buffer.isBuffer(req.body)) {
        bodyInit = req.body;
      } else if (typeof req.body === 'string') {
        bodyInit = req.body;
      } else if (req.body && Object.keys(req.body).length > 0) {
        bodyInit = JSON.stringify(req.body);
      } else {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        bodyInit = chunks.length ? Buffer.concat(chunks) : '{}';
      }
    }
    const request = new Request(requestUrl, {
      method,
      headers,
      ...(bodyInit !== undefined ? { body: bodyInit } : {})
    });
    const response = await handleDoubtsRequest(request);
    response.headers.forEach((value, name) => res.setHeader(name, value));
    res.status(response.status).send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    logDoubtsError('Doubts Express adapter error:', error);
    res.status(500).set('cache-control', 'no-store').json({
      ok: false,
      code: 'DOUBTS_SERVICE_ERROR',
      message: 'The doubt tracker service is temporarily unavailable.'
    });
  }
}
