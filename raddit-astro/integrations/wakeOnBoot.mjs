import { appendFile, copyFile } from "node:fs/promises";

/**
 * Astro node standalone 에는 서버 부팅 훅이 없어, 빌드된 entry.mjs 끝에 자기 요청을 덧붙인다.
 * systemd 유닛이나 배포 스크립트가 아니라 빌드에 두는 이유: 누가 재시작하든 같이 돈다.
 */
export default function wakeOnBoot() {
  let serverDir;
  return {
    name: "raddit-wake-on-boot",
    hooks: {
      "astro:config:done": ({ config }) => { serverDir = config.build.server; },
      "astro:build:done": async () => {
        await copyFile(new URL("./wake.mjs", import.meta.url), new URL("wake.mjs", serverDir));
        await appendFile(
          new URL("entry.mjs", serverDir),
          '\nimport("./wake.mjs").then((m) => m.wake(m.wakeUrl(process.env)));\n',
        );
      },
    },
  };
}
