import type { APIRoute } from "astro";
import { denyJson, ownerGate, ownerJson, ownerReport } from "@/lib/owner";

// 오너 통계 JSON (#252) — /owner 화면과 같은 자료. ?days=1|7|30 &kind=real|useful|confusing|bug|feature|test
export const GET: APIRoute = ({ request, url }) => {
  const gate = ownerGate(request.headers);
  return "deny" in gate ? denyJson(gate.deny) : ownerJson(ownerReport(gate.db, url.searchParams));
};
