import { defineConfig } from "vitest/config";

const runNetwork = process.env.RUN_NETWORK_TESTS === "1";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    exclude: runNetwork ? ["node_modules/**"] : ["node_modules/**", "tests/**/*.network.test.ts"],
    testTimeout: 20000,
  },
});
