import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, ".") } },
  test: {
    projects: [
      { extends: true, test: { name: "unit", include: ["tests/unit/**/*.test.ts"] } },
      { extends: true, test: { name: "ui", environment: "jsdom", include: ["tests/ui/**/*.test.{ts,tsx}"], setupFiles: ["tests/ui/setup.ts"], testTimeout: 10000 } },
      // rls: fixture-INDEPENDENT security tests (tests/rls/). Safe against hp-dev: no SOP documents, sections or citations are created.
      { extends: true, test: { name: "rls", include: ["tests/rls/**/*.test.ts"], setupFiles: ["tests/guard/setup.ts"], testTimeout: 30000,
          hookTimeout: 60000, fileParallelism: false } },
      // rls-local: fixture-DEPENDENT security tests (reserved SOP97, superseded versions, forged citations). LOCAL STACK ONLY.
      { extends: true, test: { name: "rls-local", include: ["tests/rls-local/**/*.test.ts"], setupFiles: ["tests/guard/setup.ts", "tests/guard/local-only.ts"],
          testTimeout: 30000, hookTimeout: 60000, fileParallelism: false } },
      // integration: ingests the SOP98 fixture and the real SOPs with fake embeddings. LOCAL STACK ONLY.
      { extends: true, test: { name: "integration", include: ["tests/integration/**/*.test.ts"], setupFiles: ["tests/guard/setup.ts", "tests/guard/local-only.ts"],
          testTimeout: 60000, fileParallelism: false } },
    ],
  },
});
