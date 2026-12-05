import { handleDoubtsRequest, logDoubtsError } from '../server/_doubts-handler.js';

export const config = {
  api: {
    bodyParser: false
  }
};

export default async function doubtsHandler(req, res) {
  try {
    const protocol = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0];
    const host = req.headers.host || 'localhost';
    const requestUrl = new URL(req.url || '/api/doubts', `${protocol}://${host}`).toString();
    const headers = new Headers();
    for (const name of ['cookie', 'content-type', 'content-length', 'origin', 'x-forwarded-for', 'x-real-ip', 'x-file-name', 'range']) {
      if (req.headers[name]) headers.set(name, req.headers[name]);
    }
    const method = req.method || 'GET';
    const hasBody = !['GET', 'HEAD'].includes(method);
    let requestBody;
    if (hasBody) {
      if (Buffer.isBuffer(req.body)) {
        requestBody = req.body;
      } else if (req.body !== undefined) {
        requestBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      } else {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        requestBody = Buffer.concat(chunks);
      }
    }
    const request = new Request(requestUrl, {
      method,
      headers,
      ...(hasBody && requestBody !== undefined ? { body: requestBody } : {})
    });
    const response = await handleDoubtsRequest(request);
    response.headers.forEach((value, name) => res.setHeader(name, value));
    res.statusCode = response.status;
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    logDoubtsError('Doubts API adapter error:', error);
    res.statusCode = 500;
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-robots-tag', 'noindex, nofollow');
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, code: 'DOUBTS_SERVICE_ERROR', message: 'The doubt tracker service is temporarily unavailable.' }));
  }
}
