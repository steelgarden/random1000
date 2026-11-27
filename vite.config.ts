import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  // Relative asset paths so the build works at https://<user>.github.io/<repo>/ without knowing the repo name.
  base: "./",
  build: { outDir: "../dist", emptyOutDir: true },
});
