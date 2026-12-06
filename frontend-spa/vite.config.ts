import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
// Removed Replit-specific plugin imports (runtime error modal, cartographer)

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Bakes the brand's <title> and icons into index.html at build time, so "Add to
// Home Screen" and crawlers see them without running JS. Vite's %VITE_X%
// replacement has no fallback, hence a plugin.
function brandHtml(): Plugin {
  let env: Record<string, string> = {};
  const str = (name: string, fallback: string) => {
    const value = env[name];
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
  };
  return {
    name: "brand-html",
    configResolved(config) {
      env = config.env;
    },
    transformIndexHtml() {
      // Mirrors BRAND.documentTitle in src/config/brand.ts: change both.
      const title = str("VITE_BRAND_DOCUMENT_TITLE", str("VITE_BRAND_NAME", "Che Pizza") + " — Fidelity");
      const favicon = str("VITE_BRAND_FAVICON_URL", "");
      return [
        { tag: "title", children: escapeHtml(title), injectTo: "head" },
        { tag: "link", attrs: { rel: "icon", href: escapeHtml(favicon || "/favicon.png") }, injectTo: "head" },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: escapeHtml(favicon || "/apple-touch-icon.png") }, injectTo: "head" },
      ];
    },
  };
}

export default defineConfig({
  plugins: [react(), brandHtml()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
  },
  // Use project root as root (previously pointed to non-existent client/ folder)
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist"),
    emptyOutDir: true,
  },
  server: {
    proxy: {
      // Dev-only proxy so the local dev server can talk to prod backends
      // same-origin (no CORS). Not used by `vite build`.
      "/user-svc": {
        target: "https://user.returnacy.app",
        changeOrigin: true,
        secure: false,
        rewrite: (p) => p.replace(/^\/user-svc/, ""),
      },
      "/business-svc": {
        target: "https://fidelity.business.chepizzadasalva.it",
        changeOrigin: true,
        secure: false,
        rewrite: (p) => p.replace(/^\/business-svc/, ""),
      },
      "/api": {
        target: "https://fidelity.business.chepizzadasalva.it",
        changeOrigin: true,
        secure: false,
      },
    },
  },
});
