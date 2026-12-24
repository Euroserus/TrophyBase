import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["packages/*/test/**/*.test.ts", "apps/cloud/test/**/*.test.ts", "apps/web/src/**/*.test.ts"] },
});
