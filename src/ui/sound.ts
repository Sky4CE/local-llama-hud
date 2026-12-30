/* A short tune when work is finished, the model hangs or the context is almost full. Browsers allow it only
 * after a click somewhere on the page. */
import { recall, remember, Signal } from "./dom.ts";
import { on } from "./state.ts";

const KEY = "local-llama-hud-sound";
/** [Hz, start, length] */
const TUNES = {
  done: [[659, 0, 0.18], [880, 0.15, 0.4]], notice: [[740, 0, 0.16], [740, 0.22, 0.26]], alarm: [[466, 0, 0.2], [349, 0.22, 0.2], [466, 0.44, 0.2], [349, 0.66, 0.4]],
} as const;
export const sound = { on: "AudioContext" in window && recall(KEY) === "1", ready: false, changed: new Signal() };
let ctx: AudioContext | null = null, rest = 0;
export async function play(name: keyof typeof TUNES): Promise<void> {
  if (!sound.on || !ctx) return;
  const audio = ctx;
  try {
    await audio.resume();
    const t0 = audio.currentTime + 0.03;
    for (const [hz, at, len] of TUNES[name]) {
      const tone = audio.createOscillator(), loud = audio.createGain();
      tone.frequency.value = hz;
      loud.gain.setValueAtTime(0.0001, t0 + at);
      loud.gain.exponentialRampToValueAtTime(0.22, t0 + at + 0.02);
      loud.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
      tone.connect(loud).connect(audio.destination);
      tone.start(t0 + at);
      tone.stop(t0 + at + len + 0.05);
    }
    /* an open audio device can keep a laptop awake */
    clearTimeout(rest);
    rest = window.setTimeout(() => void audio.suspend(), 3000);
  } catch { /* no audio device */ }
}
function unlock(): void {
  if (!sound.on || ctx) return;
  try { ctx = new AudioContext(); void ctx.suspend(); sound.ready = true; } catch { /* no audio device */ }
  sound.changed.tell();
}
export function toggleSound(): void {
  sound.on = !sound.on;
  remember(KEY, sound.on ? "1" : null);
  unlock();
  sound.changed.tell();
  void play("done");
}
for (const type of ["pointerdown", "keydown"] as const) document.addEventListener(type, unlock, true);
on.sound.on((tune) => void play(tune));
