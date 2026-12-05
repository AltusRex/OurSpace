/**
 * Sound for profile scripts: a small set of built-in sound effects and single notes, all made on
 * the visitor's own computer with the Web Audio API. Nothing is downloaded, so sound needs no
 * network and no files, and a script can't play anything it brought along.
 *
 * Visitors stay in charge: the frame plays nothing until they have clicked or pressed a key in
 * the profile, keeps every sound short and quiet, limits how many play per second, and shows a
 * mute button once a profile makes a sound.
 */

export type Wave = "sine" | "square" | "triangle" | "sawtooth";
export const WAVES: readonly Wave[] = ["sine", "square", "triangle", "sawtooth"];

/** One synthesized part of a sound: a pitch sweep with a quick attack and a fade out. */
interface Part {
  wave: Wave;
  from: number;
  to: number;
  /** Seconds after the sound starts. */
  at: number;
  len: number;
  gain: number;
  /** Noise instead of a tone (for hits and booms). */
  noise?: boolean;
}

const tone = (wave: Wave, from: number, to: number, at: number, len: number, gain = 1): Part => ({ wave, from, to, at, len, gain });

export const SOUNDS: Record<string, Part[]> = {
  beep: [tone("square", 880, 880, 0, 0.12, 0.5)],
  blip: [tone("square", 1200, 1600, 0, 0.06, 0.4)],
  click: [tone("triangle", 2000, 1200, 0, 0.03, 0.6)],
  pop: [tone("sine", 400, 1200, 0, 0.08)],
  coin: [tone("square", 988, 988, 0, 0.08, 0.4), tone("square", 1319, 1319, 0.08, 0.25, 0.4)],
  jump: [tone("square", 300, 700, 0, 0.18, 0.4)],
  laser: [tone("sawtooth", 1400, 200, 0, 0.2, 0.35)],
  powerup: [tone("square", 523, 523, 0, 0.08, 0.35), tone("square", 659, 659, 0.08, 0.08, 0.35), tone("square", 784, 784, 0.16, 0.08, 0.35), tone("square", 1047, 1047, 0.24, 0.2, 0.35)],
  chime: [tone("sine", 1319, 1319, 0, 0.6, 0.6), tone("sine", 1976, 1976, 0.02, 0.5, 0.3)],
  whoosh: [{ wave: "sine", from: 800, to: 200, at: 0, len: 0.35, gain: 0.5, noise: true }],
  hit: [{ wave: "sine", from: 0, to: 0, at: 0, len: 0.12, gain: 0.8, noise: true }, tone("square", 160, 80, 0, 0.1, 0.4)],
  boom: [{ wave: "sine", from: 0, to: 0, at: 0, len: 0.6, gain: 0.9, noise: true }, tone("sine", 120, 40, 0, 0.5)],
  win: [tone("triangle", 523, 523, 0, 0.12), tone("triangle", 659, 659, 0.12, 0.12), tone("triangle", 784, 784, 0.24, 0.12), tone("triangle", 1047, 1047, 0.36, 0.4)],
  lose: [tone("triangle", 392, 392, 0, 0.2), tone("triangle", 330, 330, 0.2, 0.2), tone("triangle", 262, 250, 0.4, 0.5)],
};

export const SOUND_NAMES = Object.keys(SOUNDS);
/** The longest note a script may play, in seconds. */
export const MAX_NOTE = 2;
/** Highest volume a script can ask for, before the frame's own master volume. */
const MASTER = 0.35;

const NOTE = /^([A-Ga-g])([#b]?)(-?\d)$/;
const STEPS: Record<string, number> = { c: -9, d: -7, e: -5, f: -4, g: -2, a: 0, b: 2 };

/** "A4" -> 440, "C#5", "Eb3"; or a frequency in Hz. Null when it isn't a playable pitch. */
export function noteFrequency(note: string | number): number | null {
  if (typeof note === "number") return Number.isFinite(note) && note >= 40 && note <= 4000 ? note : null;
  const m = NOTE.exec(note.trim());
  if (!m) return null;
  const semis = STEPS[m[1].toLowerCase()] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + (Number(m[3]) - 4) * 12;
  const f = 440 * 2 ** (semis / 12);
  return f >= 40 && f <= 4000 ? Math.round(f * 100) / 100 : null;
}

export const isSoundName = (name: unknown): name is string => typeof name === "string" && Object.hasOwn(SOUNDS, name);

/** Plays a built-in sound. `pitch` shifts it by semitones (-12..12). */
export function playEffect(ctx: AudioContext, out: AudioNode, name: string, volume: number, pitch: number): void {
  if (!isSoundName(name)) return;
  const shift = 2 ** (Math.max(-12, Math.min(12, pitch)) / 12);
  for (const p of SOUNDS[name]) part(ctx, out, { ...p, from: p.from * shift, to: p.to * shift }, volume);
}

/** Plays one note. */
export function playNote(ctx: AudioContext, out: AudioNode, freq: number, seconds: number, volume: number, wave: Wave): void {
  part(ctx, out, tone(WAVES.includes(wave) ? wave : "sine", freq, freq, 0, Math.min(MAX_NOTE, Math.max(0.02, seconds)), 0.7), volume);
}

function part(ctx: AudioContext, out: AudioNode, p: Part, volume: number): void {
  const t0 = ctx.currentTime + p.at;
  const g = ctx.createGain();
  const peak = MASTER * Math.max(0, Math.min(1, volume)) * p.gain;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + p.len);
  g.connect(out);
  let src: AudioScheduledSourceNode;
  if (p.noise) {
    const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * p.len), ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const n = ctx.createBufferSource();
    n.buffer = buf;
    if (p.from > 0) {
      const f = ctx.createBiquadFilter();
      f.type = "bandpass";
      f.frequency.setValueAtTime(p.from, t0);
      f.frequency.exponentialRampToValueAtTime(Math.max(40, p.to), t0 + p.len);
      n.connect(f);
      f.connect(g);
    } else n.connect(g);
    src = n;
  } else {
    const o = ctx.createOscillator();
    o.type = p.wave;
    o.frequency.setValueAtTime(p.from, t0);
    if (p.to !== p.from) o.frequency.exponentialRampToValueAtTime(Math.max(20, p.to), t0 + p.len);
    o.connect(g);
    src = o;
  }
  src.start(t0);
  src.stop(t0 + p.len + 0.02);
  src.onended = () => g.disconnect();
}
