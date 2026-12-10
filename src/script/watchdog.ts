/**
 * The frame pings the script worker every second and stops it when no answer comes for 3 s.
 * Browsers slow timers down in background tabs (Chrome: to once a minute after a while), so a
 * late tick says nothing about the worker: after a gap, the worker gets a fresh 3 s window.
 */
export const PING_MS = 1000;
export const HANG_MS = 3000;
/** A tick this late means the timer itself was held back (hidden tab, sleeping laptop). */
export const LATE_TICK_MS = 2000;

export interface WatchState {
  lastTick: number;
  lastPong: number;
}

/** One watchdog tick: returns whether the worker counts as hung. Updates `s` in place. */
export function watchdogTick(s: WatchState, now: number): boolean {
  if (now - s.lastTick > LATE_TICK_MS) s.lastPong = now;
  s.lastTick = now;
  return now - s.lastPong > HANG_MS;
}
