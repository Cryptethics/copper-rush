// Build config for play.html: ONE self-contained file (JS, CSS, fonts inlined)
// that opens with a double-click (file://), no server, no install, no network.
// Used by scripts/build-play.mjs — the normal `npm run build` is unchanged.
import { defineConfig } from "vite";

const fonts = ["lilita-one/400", "pixelify-sans/500", "pixelify-sans/700", "nunito/700", "nunito/900"];
export default defineConfig({
  base: "./",
  resolve: {
    // only the latin subsets (the game is in English) to keep the file small
    alias: fonts.map((f) => {
      const [pkg, w] = f.split("/");
      return { find: `@fontsource/${pkg}/${w}.css`, replacement: `@fontsource/${pkg}/latin-${w}.css` };
    }),
  },
  build: {
    target: "es2022",
    outDir: "dist-play",
    emptyOutDir: true,
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    modulePreload: false,
    chunkSizeWarningLimit: 5000,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
