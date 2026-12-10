import { describe, expect, it } from "vitest";
import { readSoundOn, SOUND_KEY, throttled, writeSoundOn } from "./sound";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};
const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };

describe("소리 설정 — 기본 꺼짐, localStorage 에 기억", () => {
  it("저장된 값이 없으면 꺼짐", () => {
    expect(readSoundOn(mem())).toBe(false);
  });
  it("켜면 '1' 로 저장하고 다시 읽으면 켜짐", () => {
    const s = mem();
    writeSoundOn(s, true);
    expect(s.m.get(SOUND_KEY)).toBe("1");
    expect(readSoundOn(s)).toBe(true);
    writeSoundOn(s, false);
    expect(readSoundOn(s)).toBe(false);
  });
  it("저장소가 막혀 있어도(사생활 보호 모드) 던지지 않고 꺼짐", () => {
    expect(readSoundOn(broken)).toBe(false);
    expect(() => writeSoundOn(broken, true)).not.toThrow();
    expect(readSoundOn(null)).toBe(false);
  });
});

describe("throttled — 같은 소리가 겹쳐 울리지 않게", () => {
  it("간격 안의 같은 소리는 건너뛴다", () => {
    const last: Record<string, number> = {};
    expect(throttled(last, "tick", 1000)).toBe(false);
    expect(throttled(last, "tick", 1050)).toBe(true);
    expect(throttled(last, "tick", 1200)).toBe(false);
  });
  it("소리마다 따로 센다", () => {
    const last: Record<string, number> = {};
    expect(throttled(last, "tick", 1000)).toBe(false);
    expect(throttled(last, "chime", 1001)).toBe(false);
  });
});
