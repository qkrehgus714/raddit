/**
 * 오너 비밀번호 해시 (#252) — 서버와 scripts/owner-password.mjs 가 같이 쓴다.
 * 모양: scrypt:N:r:p:소금:해시 (base64url). `$` 가 없어 환경 파일·셸에 그대로 넣어도 안전하다.
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/** 메모리 128·N·r = 32MB. 서버 웹 상한(384MB) 안에서 한 번에 하나만 계산한다(owner.ts). */
const N = 32768, R = 8, P = 3, SALT = 16, KEY = 32;
export const PASSWORD_MIN = 12;

/** @param {string} password @param {Buffer} salt @returns {Promise<Buffer>} */
const derive = (password, salt) => new Promise((ok, fail) =>
  scrypt(password.normalize("NFC"), salt, KEY, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? fail(e) : ok(k)));

/** @param {string} password @returns {Promise<string>} */
export async function hashPassword(password) {
  if (password.length < PASSWORD_MIN) throw new Error(`비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다`);
  const salt = randomBytes(SALT);
  return ["scrypt", N, R, P, salt.toString("base64url"), (await derive(password, salt)).toString("base64url")].join(":");
}

/** 모양이 다르면 null — 부르는 쪽은 설정이 없는 것으로 본다. @param {string | undefined} s */
export function parseHash(s) {
  const m = /^scrypt:32768:8:3:([\w-]{22}):([\w-]{43})$/.exec(s?.trim() ?? "");
  return m ? { salt: Buffer.from(/** @type {string} */ (m[1]), "base64url"), key: Buffer.from(/** @type {string} */ (m[2]), "base64url") } : null;
}

/** @param {string} password @param {{ salt: Buffer, key: Buffer }} h */
export async function verifyPassword(password, h) {
  return timingSafeEqual(await derive(password, h.salt), h.key);
}
