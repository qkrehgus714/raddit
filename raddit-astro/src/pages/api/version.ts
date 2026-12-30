import type { APIRoute } from "astro";
import { jsonCached } from "@/lib/respond";
import { historyHealth } from "@/lib/historyHealth";
import { historyDb } from "@/lib/signals";
import pkg from "../../../package.json";

export const GET: APIRoute = async () => {
  // history: 언급 이력의 마지막 기록과 지연 여부 — stale 이면 수집이 멈춘 것 (#246)
  return jsonCached({ version: pkg.version ?? "0.0.0", history: historyHealth(historyDb()) }, 300, 600);
};
