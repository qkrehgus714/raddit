#!/usr/bin/env node
/**
 * 방문 집계 읽기 — 집계 코드는 오너 페이지(/owner)와 함께 쓰는 raddit-astro/src/lib/visitStats.mjs 에 있다.
 *
 * 출력: 일별 조회수·순방문자, utm_source·외부 리퍼러·페이지·언어·기기별, 많이 연 종목, 주요 동작, 최근 의견 (#240).
 * 의견에는 이메일이 있을 수 있으니 결과를 공개하지 않는다. DB 는 읽기 전용으로 연다.
 *
 * 사용: node scripts/visit-stats.mjs <raddit.db> [--days 14] [--top 10] [--feedback 20] [--json]
 * 서버에 배포하지 않고 실행 (DB 경로는 /etc/raddit/<env>.env 의 RADDIT_DB_PATH):
 *   (cat raddit-astro/src/lib/visitStats.mjs; echo 'await main(process.argv.slice(2));') |
 *     ssh <server> 'sudo -u raddit node --input-type=module - /var/lib/raddit/prod/raddit.db'
 */
import { main } from "../raddit-astro/src/lib/visitStats.mjs";

await main(process.argv.slice(2));
