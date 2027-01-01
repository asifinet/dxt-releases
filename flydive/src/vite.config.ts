import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed dev port and strictPort to avoid surprises.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Ignore the Rust build output: cargo holds an exclusive lock on the
      // freshly-linked flydive_widget.exe, which makes chokidar throw
      // EBUSY and crash the dev server (and abort `tauri dev`).
      ignored: ["**/src-tauri/target/**", "**/src-tauri/**/target/**"],
    },
  },
  build: {
    target: "es2022",
    outDir: "dist",
  },
});
