# Copper Rush 2.0 — status prototip (2026-12-03)

Branch: `copper-rush-v2` (doar commit-uri locale; fara push/merge/deploy).
Paid Mode ramane pe pauza pe `paid-settlement-claim` (neatins).

## Ce exista
- Simulare determinista comuna (`src/sim`): 60 Hz fix, RNG seeded, input cuantizat, replay bit-exact,
  ruleaza headless (Node) — gata sa fie importata intr-o camera Colyseus.
- **Classic Rush**: port 1:1 al regulilor din copper-beta.html (vezi CLASSIC_PARITY.md).
- **Deep Dive**: 5 etaje + boss (Gas Heart, 4 supape), pereti soft/hard, minereu in pereti,
  harti procedurale, lanterna + intuneric, cota de cupru -> lift, 11 upgrade-uri + 3 sinergii,
  gaz (doarme/vaneaza), lilieci, prabusiri semnalizate, lazi cu abilitati, diamante, combo,
  dificultate crescatoare, rezultate, restart instant.
- **Copper Royale**: 6 jucatori (tu + 5 boti marcati BOT), 3:00, cupru carried vs banked,
  3 banci, zona de gaz care se strange in 3 faze, surge x2 in ultimele 30 s, PvP (lovitura scoate
  15% din cupru), KO (50% cade, 50% arde), respawn departe de inamici cu scut, regenerare,
  Dash/Bomb/Magnet/Shield/Freeze din lazi, clasament.
- Anti-abuz Royale (testat): imunitate la stun (fara stun-lock), knockback care scade rapid,
  victima nu-si poate relua imediat cuprul, KO pe buzunar gol nu da nimic (fara kill farming),
  ledger de conservare a cuprului verificat in fiecare secunda (fara duplicare / dubla numarare),
  incetinire la carried mare + bounty pe lider (anti-snowball), boti fara viteze imposibile,
  spawn-uri cu drum garantat spre fiecare banca, banca centrala mereu in zona finala,
  harta nu poate inchide jucatorul (hard rock nu sigileaza nimic).
- Client: Pixi 8, lit pixel art procedural (lightmap multiply + glow aditiv), particule, shake,
  text plutitor, sageti spre banci/lift; joystick flotant + 2 butoane + tastatura; audio sintetizat
  + muzica procedurala cu toggle-uri; meniu cu demo live de boti; HUD per mod; best-uri locale.

## Rezultate teste (ultima rulare)
- Unit (vitest): **111/111** — determinism, miscare/coliziuni, sapat, accesibilitate harti
  (25 seed-uri Deep + 25 Royale), contabilitate resurse, combat, KO/respawn, banking,
  power-up-uri, scor, boti, terminare meci, paritate Classic cu codul original.
- E2E (Playwright, Chromium): **17/17** pe desktop 1280x720, mobil portret 390x844@3x,
  mobil landscape 844x390@3x — toate 3 modurile, zero erori in consola, pauza, rezultate,
  restart, schimbare mod fara reload, ecranul de upgrade din Deep Dive.
- Performanta (Chromium headless, WebGL software/SwiftShader): 57–60 fps medie,
  p95 ~18 ms pe toate modurile si viewport-urile. Simulare: ~0.3 ms/tick pentru Royale cu 6 boti.
- Build productie: 441 kB JS (141 kB gzip).

## Limitari cunoscute
- Rar, cadre izolate de 80–110 ms in Deep/Royale (headless, software GL). Suspect: crearea unui
  `Text` Pixi nou pentru fiecare numar plutitor. Fix propus: BitmapText + pool.
- Testat doar in Chromium headless; neincercat pe telefoane reale (iOS Safari/Android Chrome).
- Royale e local vs boti; nu exista retea inca.
- Balans: botii "greedy" castiga rar; Deep Dive e calibrat cu un autopilot, nu cu jucatori reali.
- Audio sintetizat (functional, dar nu la nivel de sound design final).
- Fara tutorial interactiv (doar texte pe carduri + toast-uri in joc).

## Cum continui
1. `cd copper-rush-v2 && npm install && npm run dev`
2. Toate valorile de balans: `src/sim/tuning.ts`. Dupa modificari: `npm test` + `npm run sim -- 4`.
3. Inainte de commit: `npm run build && npm run test:e2e`.
4. Pasul urmator recomandat: multiplayer real pentru Royale (vezi mai jos), apoi playtest pe telefoane.

## Recomandari multiplayer (Colyseus)
- Serverul ruleaza `RoyaleSim` identic (acelasi `src/sim`), autoritar, la 60 Hz (sau 30 Hz cu dt dublu);
  clientii trimit doar `PlayerInput` cuantizat + numarul tick-ului.
- Snapshot-uri delta la 20 Hz (pozitii, hp, carried/banked, drops); dalele schimbate din `grid.dirty`.
- Client: predictie locala doar pentru propriul miner + reconciliere; ceilalti interpolati ~100 ms in urma.
- Hit-uri decise pe server cu lag compensation simpla (rewind <=150 ms) pentru swing.
- Botii raman pe server ca umplutura cand camera are <6 oameni (deja etichetati BOT).
- Classic/Deep raman single-player; scorurile se pot valida pe server prin `replay(log)`.
- Supabase (Free) doar pentru leaderboard/profil, nu in bucla de joc.
