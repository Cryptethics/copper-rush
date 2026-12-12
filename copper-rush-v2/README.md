# Copper Rush 2.0 — prototip jucabil (local)

Proiect separat de jocul original. Nu atinge `copper-beta.html`, `index.html`, `paid-claim.js`,
`tools/`, contractul Anchor sau Supabase. Ruleaza complet local, fara cont, fara wallet, fara retea.

## Cel mai simplu: play.html

Dublu-click pe `copper-rush-v2/play.html`: tot jocul (4 moduri, inclusiv **Mine Wars 3v3**) intr-un
singur fisier, fara instalare, fara server, fara retea. Se regenereaza cu `npm run build:play`.
Raportul Mine Wars: `docs/MINE_WARS_REPORT.md`.

## Pornire

```bash
cd copper-rush-v2
npm install
npm run dev          # http://localhost:5173  (si pe LAN, pentru test pe telefon)
```

Build de productie + preview local:

```bash
npm run build        # typecheck + bundle in dist/
npm run preview      # http://localhost:4173
```

Jocul original ramane pornibil independent (din radacina repo-ului, ca inainte).

## Teste

```bash
npm test                          # 153 teste unitare (vitest) pe simularea comuna (42 Mine Wars)
npx playwright install chromium   # o singura data
npm run test:e2e                  # Playwright: 3 moduri x desktop / mobil portret / mobil landscape
npm run sim -- 4                  # soak headless: 4 meciuri Royale doar cu boti + ledger
npm run sim -- minewars 40        # balans Mine Wars: 40 meciuri doar cu boti, win rate pe profesie/comportament
node scripts/shots-mw.mjs         # capturi Mine Wars (cu `npx vite --port 5201` pornit)
npx vite-node scripts/deepsoak.ts 8   # Deep Dive jucat de autopilot pe 8 seed-uri
```

Screenshot-urile reale generate de e2e sunt in `docs/screenshots/`.

## Controale

| Actiune | Tastatura | Touch |
|---|---|---|
| Miscare | WASD / sageti | joystick flotant (jumatatea stanga) |
| A: sapa / loveste (Classic: Magnet) | J / Space / 1 | buton mare |
| B: abilitate (Classic: Speed) | K / Shift / 2 | buton mic |
| Pauza | Esc / P | butonul pauza |
| Restart (pauza/rezultate) | R / Enter | Play again |
| Meniu | M | Menu |
| Moduri din meniu | 1 / 2 / 3 | carduri |

URL: `?seed=123` fixeaza seed-ul, `?mode=deep` porneste direct un mod.

## Structura

```
src/sim/      simulare determinista comuna (fara DOM) — ce va importa un server Colyseus
  core/       tick 60 Hz, RNG seeded, input cuantizat, evenimente
  world/      grid, miscare + corner assist, sapat, drops, combat, mapgen
  modes/      classic.ts (port 1:1), deepdive.ts, royale.ts
  bots/       royaleBot.ts (botii din Royale), deepAutopilot.ts (doar teste)
  tuning.ts   TOATE valorile de balans intr-un singur loc
src/client/   Pixi 8 renderer, input, audio, UI DOM
tests/        vitest (unit)          e2e/   Playwright
docs/         PROTOTYPE_STATUS.md, CLASSIC_PARITY.md, ASSETS.md, screenshots/
```

Debug in consola browserului: `__CR.state()`, `__CR.perf()`, `__CR.start("royale", 42)`,
`__CR.fastForward(600)`, `__CR.autopilot(true)`, `__CR.replayLog()`.
