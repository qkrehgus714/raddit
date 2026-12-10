/**
 * 효과음 (디자인 C, #211) — Web Audio 로 만든 짧은 소리. 파일을 받지 않는다.
 *
 * - 기본은 꺼짐. 스피커 버튼으로 켜면 localStorage("raddit-sound")에 기억한다(막혀 있으면 조용히 꺼짐).
 * - tick: 실시간 값이 바뀔 때 · chime: 종목이 ×3 신호 구역에 들어올 때 · click: 탭·버튼.
 * - 같은 소리는 간격을 두고, 탭이 숨었을 땐 울리지 않는다.
 */

export const SOUND_KEY = "raddit-sound";
export type SoundName = "tick" | "chime" | "click";
type Store = { getItem(k: string): string | null; setItem(k: string, v: string): void };

export function readSoundOn(store: Pick<Store, "getItem"> | null | undefined): boolean {
  try { return store?.getItem(SOUND_KEY) === "1"; } catch { return false; }
}

export function writeSoundOn(store: Pick<Store, "setItem"> | null | undefined, on: boolean) {
  try { store?.setItem(SOUND_KEY, on ? "1" : "0"); } catch { /* 사생활 보호 모드 등 */ }
}

const GAP: Record<SoundName, number> = { tick: 140, chime: 900, click: 40 };

/** 같은 소리를 너무 자주 울리려 하면 true(건너뜀). 아니면 시각을 기록하고 false. */
export function throttled(last: Record<string, number>, name: SoundName, now: number): boolean {
  if (now - (last[name] ?? -Infinity) < GAP[name]) return true;
  last[name] = now;
  return false;
}

function safeStorage(): Storage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

function tone(ctx: AudioContext, out: AudioNode, o: { f: number; f2?: number; t: number; dur?: number; g?: number; a?: number }) {
  const { f, f2, t, dur = 0.12, g = 0.2, a = 0.004 } = o;
  const osc = ctx.createOscillator(), gn = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(f, t);
  if (f2) osc.frequency.exponentialRampToValueAtTime(f2, t + dur * 0.9);
  gn.gain.setValueAtTime(0.0001, t);
  gn.gain.exponentialRampToValueAtTime(g, t + a);
  gn.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gn).connect(out);
  osc.start(t); osc.stop(t + dur + 0.03);
}

let noiseBuf: AudioBuffer | null = null;
function noise(ctx: AudioContext, out: AudioNode, o: { t: number; dur: number; g: number; f: number }) {
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.3), ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const s = ctx.createBufferSource(); s.buffer = noiseBuf;
  const fl = ctx.createBiquadFilter(); fl.type = "lowpass"; fl.frequency.value = o.f; fl.Q.value = 0.7;
  const gn = ctx.createGain();
  gn.gain.setValueAtTime(o.g, o.t); gn.gain.exponentialRampToValueAtTime(0.0001, o.t + o.dur);
  s.connect(fl).connect(gn).connect(out);
  s.start(o.t); s.stop(o.t + o.dur + 0.02);
}

const VOICE: Record<SoundName, (c: AudioContext, o: AudioNode, t: number) => void> = {
  tick: (c, o, t) => tone(c, o, { f: 880, t, dur: 0.07, g: 0.035, a: 0.003 }),
  chime: (c, o, t) => {
    tone(c, o, { f: 659, t, dur: 0.9, g: 0.06, a: 0.01 });
    tone(c, o, { f: 988, t: t + 0.12, dur: 1.1, g: 0.05, a: 0.01 });
    tone(c, o, { f: 1976, t: t + 0.12, dur: 0.4, g: 0.008 });
  },
  click: (c, o, t) => noise(c, o, { t, dur: 0.035, g: 0.12, f: 900 }),
};

export class Sfx {
  on: boolean;
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private last: Record<string, number> = {};

  constructor() { this.on = readSoundOn(safeStorage()); }

  private ensure(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      try {
        this.ctx = new AC();
        const comp = this.ctx.createDynamicsCompressor();
        this.out = this.ctx.createGain(); this.out.gain.value = 0.55;
        this.out.connect(comp).connect(this.ctx.destination);
      } catch { this.ctx = null; return null; }
    }
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  /** 브라우저는 사용자 동작 안에서만 소리를 허용한다 — 켜져 있으면 첫 입력 때 깨운다 */
  wake() { if (this.on) this.ensure(); }

  set(on: boolean) {
    this.on = on;
    writeSoundOn(safeStorage(), on);
    if (on) { this.ensure(); this.play("click", true); }
  }

  play(name: SoundName, force = false) {
    if (!this.on || typeof document === "undefined" || document.hidden) return;
    if (!force && throttled(this.last, name, performance.now())) return;
    const ctx = this.ensure();
    if (!ctx || !this.out) return;
    try { VOICE[name](ctx, this.out, ctx.currentTime + 0.005); } catch { /* 오디오 장치 없음 */ }
  }
}
