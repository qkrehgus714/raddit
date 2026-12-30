import type { APIRoute } from "astro";
import { jsonCached } from "@/lib/respond";
import { historyHealth } from "@/lib/historyHealth";
import { redditPostsHealth } from "@/lib/collectHealth";
import { historyDb } from "@/lib/signals";
import pkg from "../../../package.json";

export const GET: APIRoute = async () => {
  // history: 언급 이력의 마지막 기록과 지연 여부 — stale 이면 수집이 멈춘 것 (#246)
  // posts: 레딧 글도 같은 모양 — 가장 최근 글의 작성 시각 기준
  return jsonCached({
    version: pkg.version ?? "0.0.0", history: historyHealth(historyDb()), posts: redditPostsHealth(),
  }, 300, 600);
};
