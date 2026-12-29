// Presence: one long-lived SSE stream per open hub window. When the last window
// closes its stream drops, and a server started with --exit-on-idle stops after
// a short grace period so a closed shortcut does not leave node running.
//
// The stream is read-only and carries only keep-alive comments: the window never
// sends anything on it, so the route needs no body and cannot be used to write.
export const PRESENCE_PATH = '/api/presence';
export const DEFAULT_IDLE_GRACE_MS = 8000;
export const DEFAULT_KEEPALIVE_MS = 25000;

export function createPresenceService({
  graceMs = DEFAULT_IDLE_GRACE_MS,
  keepAliveMs = DEFAULT_KEEPALIVE_MS,
  onIdle = null,
} = {}) {
  const clients = new Set();
  let graceTimer = null;
  let keepAliveTimer = null;
  let everConnected = false;
  let idleHandler = onIdle;

  function stopKeepAlive() {
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
  }

  function fireIdle() {
    graceTimer = null;
    // A window that reconnected during the grace period keeps the server alive.
    if (clients.size === 0 && idleHandler) idleHandler();
  }

  // The idle clock only starts once a window has connected: a server whose
  // browser never reached the page must not die while it is still starting up.
  function scheduleIdle() {
    if (!idleHandler || graceTimer || !everConnected) return;
    graceTimer = setTimeout(fireIdle, graceMs);
    graceTimer.unref?.();
  }

  function connect(res) {
    everConnected = true;
    clients.add(res);
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    if (!keepAliveTimer && keepAliveMs > 0) {
      keepAliveTimer = setInterval(() => {
        for (const client of clients) client.write(': keep-alive\n\n');
      }, keepAliveMs);
      keepAliveTimer.unref?.();
    }
  }

  function disconnect(res) {
    clients.delete(res);
    if (clients.size === 0) {
      stopKeepAlive();
      scheduleIdle();
    }
  }

  return {
    count: () => clients.size,
    connect,
    disconnect,
    // Lets startServer attach the stop handler after the listener exists.
    setIdleHandler(handler) {
      idleHandler = handler;
      if (clients.size === 0) scheduleIdle();
    },
    // Ends every open stream so server.close() is not held up by them.
    dispose() {
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      stopKeepAlive();
      for (const client of clients) client.end();
      clients.clear();
    },
  };
}

// The route writes the SSE preamble and hands the response to the service; the
// service owns the keep-alive and the idle timer.
export function openPresenceStream(req, res, presence) {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(': connected\n\n');

  presence.connect(res);
  res.on('close', () => presence.disconnect(res));
}
