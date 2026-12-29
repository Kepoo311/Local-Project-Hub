// Presence stream (TECH_SPEC §9): the page keeps one EventSource open so the
// server started by launch-hub.vbs knows a hub window is still alive. When the
// last window closes, the server's --exit-on-idle timer stops it.
export const PRESENCE_PATH = '/api/presence';

// Opens the stream and returns its disposer. EventSource reconnects on its own,
// so a dropped connection needs no retry logic here; the caller only closes it
// when the app unmounts. A browser without EventSource simply holds nothing.
export function holdPresence({ EventSourceImpl = globalThis.EventSource, url = PRESENCE_PATH } = {}) {
  if (typeof EventSourceImpl !== 'function') return () => {};

  const stream = new EventSourceImpl(url);
  return () => stream.close();
}
