import { defineConfig } from "vitest/config";
import solid from "@solidjs/vite-plugin";

export default defineConfig({
  // soulwindow/solid ships JSX source (`solid` export condition). With `environment: "node"` the
  // plugin compiles it for the server, so the node-env suites that reach a component
  // (reader-session → ReaderActions) can import it.
  plugins: [solid()],
  resolve: {
    // One Solid runtime: never the copy inside a linked soulwindow checkout.
    dedupe: ["solid-js", "@solidjs/web"],
  },
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
  },
});
