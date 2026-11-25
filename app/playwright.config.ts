import { defineConfig } from "@playwright/test";

const rpcPort = process.env.PLINTH_E2E_RPC_PORT ?? "18545";
const solverPort = process.env.PLINTH_E2E_SOLVER_PORT ?? "18787";
const appPort = process.env.PLINTH_E2E_APP_PORT ?? "15173";
const solver = `http://127.0.0.1:${solverPort}`;
const baseURL = `http://127.0.0.1:${appPort}`;

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  use: { baseURL, viewport: { width: 1440, height: 1000 } },
  webServer: [
    {
      command: "bun scripts/local-devnet.ts",
      cwd: "..",
      url: `${solver}/ready`,
      timeout: 90_000,
      env: { ANVIL_PORT: rpcPort, PLINTH_SOLVER_PORT: solverPort },
      gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    },
    {
      command: `vp build && vp preview --host 127.0.0.1 --port ${appPort} --strictPort`,
      url: baseURL,
      timeout: 60_000,
      env: { VITE_LOCAL_SOLVER_URL: solver },
    },
  ],
});
