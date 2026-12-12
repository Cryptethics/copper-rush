// Builds copper-rush-v2/play.html — the whole game in a single HTML file.
//   npm run build:play
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
execSync("npx vite build --config vite.play.config.ts", { cwd: root, stdio: "inherit" });
const out = join(root, "dist-play");
let html = readFileSync(join(out, "index.html"), "utf8");
const assets = readdirSync(join(out, "assets"));
const js = assets.filter((f) => f.endsWith(".js"));
const css = assets.filter((f) => f.endsWith(".css"));
if (js.length !== 1) throw new Error("expected exactly one JS bundle, got " + js.join(", "));
const read = (f) => readFileSync(join(out, "assets", f), "utf8");
// strip the external tags, then inline (</script> inside code is escaped)
html = html.replace(/\s*<script type="module"[^>]*><\/script>/, "").replace(/\s*<link rel="stylesheet"[^>]*>/g, "");
const style = css.map((f) => `<style>\n${read(f)}\n</style>`).join("\n");
const code = read(js[0]).replace(/<\/script/gi, "<\\/script");
html = html.replace("</head>", `${style}\n</head>`).replace("</body>", `<script type="module">\n${code}\n</script>\n</body>`);
html = html.replace("<title>Copper Rush 2.0 — prototype</title>", "<title>Copper Rush 2.0 — Mine Wars prototype (play.html)</title>");
writeFileSync(join(root, "play.html"), html);
console.log(`play.html written: ${(html.length / 1024 / 1024).toFixed(2)} MB`);
