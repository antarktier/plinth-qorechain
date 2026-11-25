import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("/node_modules/viem/")) return "evm";
          if (
            id.includes("/node_modules/@qorechain/") ||
            id.includes("/node_modules/@noble/") ||
            id.includes("/node_modules/@scure/")
          )
            return "signing";
        },
      },
      onwarn(warning, warn) {
        // React Server Component directives have no effect in this client-only app.
        if (
          warning.code === "MODULE_LEVEL_DIRECTIVE" &&
          (warning.id?.includes("/node_modules/@radix-ui/") ||
            warning.id?.includes("/node_modules/@base-ui/"))
        )
          return;
        if (
          warning.code === "INVALID_ANNOTATION" &&
          warning.id?.includes("/node_modules/@scure/base/")
        )
          return;
        warn(warning);
      },
    },
  },
  test: { name: "app", environment: "jsdom", include: ["src/**/*.test.tsx"] },
});
