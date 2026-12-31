import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/*.test.ts"],
    /* hours pass in some of them, and a busy computer takes its time for that */
    testTimeout: 30_000,
    /* `npm run coverage` fails if a new piece of the page comes without its tests */
    coverage: { include: ["src/**/*.ts"], reporter: ["text", "html"], thresholds: { lines: 97, statements: 95, functions: 95, branches: 90 } },
  },
});
