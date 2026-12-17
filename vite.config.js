import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (id.includes("recharts") || id.includes("victory-vendor") || id.includes("d3-")) {
              return "recharts";
            }
            if (id.includes("lucide-react")) {
              return "lucide-react";
            }
            if (id.includes("react-dom") || id.includes("/react/") || id.includes("\\react\\") || id.includes("scheduler")) {
              return "react-vendor";
            }
          }
        },
      },
    },
  },
});
