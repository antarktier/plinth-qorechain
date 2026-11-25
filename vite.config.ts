import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    ignorePatterns: [
      "**/dist/**",
      "app/playwright-report/**",
      "app/test-results/**",
      "contracts/**",
    ],
  },
  lint: { options: { typeAware: true, typeCheck: true } },
  test: {
    projects: [
      "app/vite.config.ts",
      { test: { name: "intent", include: ["packages/intent/test/**/*.test.ts"] } },
      { test: { name: "solver", include: ["solver/test/**/*.test.ts"], pool: "forks" } },
    ],
  },
});
