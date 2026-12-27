import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// В этом стенде весь API подменяет Playwright. Прокси на реальный backend нет.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "test-results/android-ui" },
  preview: { host: "127.0.0.1", port: 18181, strictPort: true },
});
