import { execSync } from "node:child_process";
import { defineConfig } from "vite";

// Identifies the build in game logs: short commit hash and build date.
function buildId(): string {
  let commit = "dev";
  try {
    commit = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    /* not a git checkout */
  }
  return `${commit} ${new Date().toISOString().slice(0, 10)}`;
}

export default defineConfig({
  root: "web",
  // Relative asset paths so the build works at https://<user>.github.io/<repo>/ without knowing the repo name.
  base: "./",
  build: { outDir: "../dist", emptyOutDir: true },
  define: { __BUILD__: JSON.stringify(buildId()) },
});
