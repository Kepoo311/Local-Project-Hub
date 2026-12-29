import path from 'node:path';

import express from 'express';

// TECH_SPEC §8.1: the API only answers requests aimed at this machine's own
// hub page, so no other site open in the browser can drive it.
export const API_BODY_LIMIT_BYTES = 100 * 1024;
export const DEV_ORIGIN_PORT = 5173;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);
const DATA_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const FORBIDDEN_MESSAGE =
  'Request host or origin is not allowed. Open the hub at http://localhost and try again.';

export function sendError(res, status, code, message) {
  res.status(status).json({ error: { code, message } });
}

// Host and Origin are both authorities ("name:port"), so one parser serves both.
// A bare Host has no scheme, so it is parsed against a dummy one; an Origin
// carries its own and must be http(s). Userinfo is ignored by URL, which is
// fine here: browsers never send it in a Host or Origin header.
// Returns null when the value cannot be parsed at all, which is never allowed.
function parseAuthority(value, { withScheme = false } = {}) {
  if (typeof value !== 'string' || value === '') return null;

  try {
    const url = new URL(withScheme ? value : `http://${value}`);

    if (withScheme && url.protocol !== 'http:' && url.protocol !== 'https:') return null;

    return { hostname: url.hostname.toLowerCase(), port: url.port };
  } catch {
    return null;
  }
}

// The port is always part of the comparison: another program on this machine
// could otherwise serve a page from localhost on a different port.
function isLoopbackOnAllowedPort(authority, serverPort, { allowDevPort = false } = {}) {
  if (!LOOPBACK_HOSTS.has(authority.hostname)) return false;
  if (authority.port === String(serverPort)) return true;

  return allowDevPort && authority.port === String(DEV_ORIGIN_PORT);
}

// The port is read from the live socket instead of the configured value so the
// check also holds when the app is started on port 0 (tests) or another port.
export function createApiGuard({ sandbox = false } = {}) {
  return function apiGuard(req, res, next) {
    const serverPort = req.socket.localPort;
    const host = parseAuthority(req.headers.host);

    if (!host || !isLoopbackOnAllowedPort(host, serverPort)) {
      return sendError(res, 403, 'FORBIDDEN_ORIGIN', FORBIDDEN_MESSAGE);
    }

    // A request without Origin (curl, same-origin navigation, the VBS launcher)
    // is allowed once the Host check passes; it cannot be a cross-site fetch.
    if (req.headers.origin !== undefined) {
      const origin = parseAuthority(req.headers.origin, { withScheme: true });

      if (!origin || !isLoopbackOnAllowedPort(origin, serverPort, { allowDevPort: sandbox })) {
        return sendError(res, 403, 'FORBIDDEN_ORIGIN', FORBIDDEN_MESSAGE);
      }
    }

    return next();
  };
}

// Every endpoint that changes data takes a JSON body, so anything else is a
// client bug worth rejecting before a service sees it.
// The parser must only reject a bad content type on a route that exists, or an
// unknown /api route would answer 400 instead of the 404 TECH_SPEC §8.3
// promises. Routes that accept a body opt in by mounting this after apiNotFound.
export function createApiBodyParser() {
  const jsonParser = express.json({ limit: API_BODY_LIMIT_BYTES });

  return function apiBodyParser(req, res, next) {
    if (!DATA_CHANGING_METHODS.has(req.method)) return next();

    if (!req.is('application/json')) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Data-changing requests must send Content-Type: application/json.',
      );
    }

    return jsonParser(req, res, next);
  };
}

export function apiNotFound(req, res) {
  sendError(res, 404, 'NOT_FOUND', `Unknown API route: ${req.method} ${req.originalUrl}.`);
}

// Express reports body problems as parser errors; the envelope in TECH_SPEC
// §8.2 has no 413 code, so an oversized or malformed body is a 400.
function bodyErrorStatus(error) {
  switch (error?.type) {
    case 'entity.too.large':
      return 'Request body is larger than 100 KB.';
    case 'entity.parse.failed':
      return 'Request body is not valid JSON.';
    case 'charset.unsupported':
    case 'encoding.unsupported':
      return 'Request body uses an unsupported charset or encoding.';
    default:
      return null;
  }
}

export function apiErrorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  const validationMessage = bodyErrorStatus(error);

  if (validationMessage) {
    return sendError(res, 400, 'VALIDATION_ERROR', validationMessage);
  }

  console.error(`${req.method} ${req.originalUrl} failed:`, error);

  return sendError(res, 500, 'INTERNAL_ERROR', 'The hub hit an unexpected error. Check hub.log.');
}

// The built UI lives in dist/ (TECH_SPEC §2). The SPA fallback is registered
// last and uses '/{*splat}' because Express 5 rejects '*' as a path.
export function mountStatic(app, { distDir, hasIndex }) {
  app.use(express.static(distDir, { index: false }));

  app.get('/{*splat}', (req, res) => {
    if (!hasIndex) {
      return res.status(404).type('text/plain').send('UI is not built yet. Run "npm run build".');
    }

    return res.sendFile(path.join(distDir, 'index.html'));
  });
}
