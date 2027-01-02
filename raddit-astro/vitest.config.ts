// .astro 페이지와 "@/…" 경로를 테스트에서도 그대로 불러오려고 Astro 의 Vite 설정을 쓴다.
import { getViteConfig } from "astro/config";

export default getViteConfig({});
