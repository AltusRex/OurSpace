import { describe, expect, it } from "vitest";
import { createEngine, type Command } from "../src/script/engine.js";
import { DEFAULT_SCRIPT_LIMITS, normalizeLimits, type ScriptLimits } from "../src/script/limits.js";
import { isSoundName, noteFrequency, SOUND_NAMES } from "../src/script/sound.js";
import { READY_BOXES } from "../src/script/ready-boxes.js";

function run(source: string, limits: Partial<ScriptLimits> = {}, owner?: string) {
  const cmds: Command[] = [];
  const engine = createEngine(source, { ...DEFAULT_SCRIPT_LIMITS, ...limits }, {
    emit: (c) => cmds.push(c),
    now: () => 0,
    random: () => 0.5,
    setTimer: () => {},
    clearTimer: () => {},
    stopped: () => {},
  }, owner);
  return { error: engine.start(), cmds };
}

describe("script sound", () => {
  it("names built-in sounds and notes as plain commands, clamped", () => {
    const r = run(`
      sound.play("coin")
      sound.play("jump", { volume = 5, pitch = -40 })
      sound.note("A4", 9, { volume = 0.5, wave = "square" })
      sound.note(261.63)
      sound.note("C#5", 0.1, { wave = "<script>" })
    `);
    expect(r.error).toBeNull();
    expect(r.cmds).toEqual([
      { op: "sound", name: "coin", volume: 1, pitch: 0 },
      { op: "sound", name: "jump", volume: 1, pitch: -12 },
      { op: "note", freq: 440, time: 2, volume: 0.5, wave: "square" },
      { op: "note", freq: 261.63, time: 0.3, volume: 1, wave: "sine" },
      { op: "note", freq: 554.37, time: 0.1, volume: 1, wave: "sine" },
    ]);
  });

  it.each(["https://evil.test/a.mp3", "__proto__", "toString", "data:audio/wav;base64,AAAA"])("refuses anything that isn't a built-in sound: %s", (name) => {
    const r = run(`sound.play(${JSON.stringify(name)})`);
    expect(r.error).toContain("sound.play knows");
    expect(r.cmds.filter((c) => c.op === "sound")).toEqual([]);
  });

  it("refuses pitches outside 40 to 4000 Hz and junk notes", () => {
    for (const n of ['"H4"', '"C9"', "20", "99999", '"A4; drop"', "{}"]) {
      const r = run(`sound.note(${n})`);
      expect(r.error, n).not.toBeNull();
      expect(r.cmds.filter((c) => c.op === "note"), n).toEqual([]);
    }
  });

  it("an admin can turn script sound off (0 sounds a second)", () => {
    const r = run(`sound.play("coin"); sound.note("C4")`, { soundsPerSecond: 0 });
    expect(r.error).toBeNull();
    expect(r.cmds).toEqual([]);
  });

  it("lists the sounds for scripts, and limits stay in a safe range", () => {
    const r = run(`print(#sound.names(), sound.names()[1])`);
    expect(r.cmds).toEqual([{ op: "log", text: `${SOUND_NAMES.length} ${SOUND_NAMES[0]}` }]);
    expect(normalizeLimits({ soundsPerSecond: 1000 }).soundsPerSecond).toBe(30);
    expect(normalizeLimits({ soundsPerSecond: -5 }).soundsPerSecond).toBe(0);
    expect(isSoundName("constructor")).toBe(false);
    expect(noteFrequency("A4")).toBe(440);
    expect(noteFrequency("Eb3")).toBe(155.56);
  });

  it("the Sound board ready-made box runs", () => {
    const r = run(READY_BOXES["sound-board"].box.script!, {}, "sound-board");
    expect(r.error).toBeNull();
  });
});
