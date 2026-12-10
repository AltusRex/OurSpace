import { describe, expect, it } from "vitest";
import { watchdogTick, type WatchState } from "../src/script/watchdog.js";

describe("script watchdog", () => {
  it("stops a worker that stops answering while ticks arrive on time", () => {
    const s: WatchState = { lastTick: 0, lastPong: 0 };
    expect(watchdogTick(s, 1000)).toBe(false);
    expect(watchdogTick(s, 2000)).toBe(false);
    expect(watchdogTick(s, 3000)).toBe(false);
    expect(watchdogTick(s, 4000)).toBe(true);
  });

  it("keeps a worker that answers", () => {
    const s: WatchState = { lastTick: 0, lastPong: 0 };
    for (let t = 1000; t <= 20000; t += 1000) {
      expect(watchdogTick(s, t)).toBe(false);
      s.lastPong = t + 5;
    }
  });

  it("gives a fresh window after the browser held the timer back (background tab)", () => {
    const s: WatchState = { lastTick: 1000, lastPong: 1000 };
    // Next tick a minute later, as in a hidden Chrome tab: not a hang.
    expect(watchdogTick(s, 61000)).toBe(false);
    expect(watchdogTick(s, 62000)).toBe(false);
    // Still no answer 3 s after the late tick, with ticks back on time: now it is one.
    expect(watchdogTick(s, 63000)).toBe(false);
    expect(watchdogTick(s, 64001)).toBe(true);
  });
});
