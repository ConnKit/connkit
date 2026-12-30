/** Where a tab remembers the room it is in. `sessionStorage` fits: it survives a reload and other tabs cannot read it. */
export type SessionStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Everything the SDK needs from its surroundings, so that tests can supply clocks and networks of their own. */
export interface Platform {
  /** Monotonic milliseconds. May stop while the device sleeps. */
  now(): number;
  /** Wall-clock milliseconds, compared with `now` to notice sleep. */
  wall(): number;
  after(ms: number, fn: () => void): () => void;
  /** From 0 up to 1. */
  random(): number;
  post(url: URL, body: string, timeoutMs: number, authorization?: string): Promise<{ ok: boolean; text: string }>;
  socket(url: string): WebSocket;
  /** Calls back when the page returns to the foreground, or when only the network may have changed. */
  onWake(listener: (reason: "foreground" | "network") => void): () => void;
  readonly store: SessionStore | undefined;
}

export const browser: Platform = {
  now: () => performance.now(),
  wall: () => Date.now(),
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  random: () => Math.random(),
  async post(url, body, timeoutMs, authorization) {
    const response = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json", ...(authorization === undefined ? {} : { authorization }) }, body, signal: AbortSignal.timeout(timeoutMs),
    });
    return { ok: response.ok, text: await response.text() };
  },
  socket: (url) => new WebSocket(url),
  onWake(listener) {
    const { document, window } = globalThis;
    if (!document || !window) return () => {}; // Not a page.
    const shown = () => void (document.visibilityState === "visible" && listener("foreground"));
    const restored = (event: PageTransitionEvent) => void (event.persisted && listener("foreground"));
    const network = () => listener("network");
    document.addEventListener("visibilitychange", shown);
    // Pages frozen without being hidden, and pages kept for the back button.
    document.addEventListener("resume", shown);
    window.addEventListener("pageshow", restored);
    window.addEventListener("online", network);
    window.addEventListener("offline", network);
    return () => {
      document.removeEventListener("visibilitychange", shown);
      document.removeEventListener("resume", shown);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("online", network);
      window.removeEventListener("offline", network);
    };
  },
  get store() {
    try {
      // Node has one too, but there it would be shared by everything in the process.
      return globalThis.document ? globalThis.sessionStorage : undefined;
    } catch {
      return undefined; // Blocked by the browser's privacy settings.
    }
  },
};
