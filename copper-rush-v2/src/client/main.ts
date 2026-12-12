import "@fontsource/lilita-one/400.css";
import "@fontsource/pixelify-sans/500.css";
import "@fontsource/pixelify-sans/700.css";
import "@fontsource/nunito/700.css";
import "@fontsource/nunito/900.css";
import "./style.css";
import { Game } from "./game";
import { iconURL } from "./art/sprites";

async function main() {
  const root = document.getElementById("app")!;
  // fonts must be ready before Pixi rasterizes text
  await Promise.race([
    Promise.all([
      document.fonts.load('700 20px "Pixelify Sans"'),
      document.fonts.load('400 20px "Lilita One"'),
      document.fonts.load('700 20px "Nunito"'),
    ]),
    new Promise((r) => setTimeout(r, 2500)),
  ]);
  root.innerHTML = "";
  document.documentElement.style.setProperty("--heart", `url(${iconURL("heart")})`);
  const game = new Game();
  await game.boot(root);
  (window as any).__CR = game.debugAPI();
  const m = new URLSearchParams(location.search).get("mode");
  if (m === "classic" || m === "deep" || m === "royale") game.start(m);
}

main().catch((e) => {
  console.error(e);
  document.getElementById("app")!.innerHTML = `<div class="boot">Could not start: ${String(e?.message || e)}</div>`;
});
