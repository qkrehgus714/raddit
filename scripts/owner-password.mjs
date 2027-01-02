#!/usr/bin/env node
/**
 * 오너 페이지(/owner) 비밀번호 만들기 (#252).
 *
 * 사용: node scripts/owner-password.mjs <원문을 저장할 새 파일>
 * 무작위 비밀번호를 만들어 원문은 그 파일에만 쓰고, 표준출력에는 해시가 든 환경변수 한 줄만 낸다.
 * 그 줄을 서버의 /etc/raddit/<env>.env 에 넣고 raddit-web@<env> 를 재시작한다. 이미 있는 파일은 덮지 않는다.
 */
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { hashPassword } from "../raddit-astro/src/lib/ownerPassword.mjs";

const out = process.argv[2];
if (!out) { console.error("사용: node scripts/owner-password.mjs <원문을 저장할 새 파일>"); process.exit(2); }
const password = randomBytes(18).toString("base64url"); // 144비트
writeFileSync(out, `${password}\n`, { flag: "wx", mode: 0o600 });
console.log(`OWNER_PASSWORD_HASH=${await hashPassword(password)}`);
