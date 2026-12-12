# Assets si licente

| Ce | Sursa | Licenta |
|---|---|---|
| Toate sprite-urile (miner, gaz, lilieci, boss, tile-uri, minereu, diamante, lazi, banca, lift, iconite) | desenate procedural in cod: `src/client/art/*.ts` | original, al proiectului |
| Lumina / particule / glow | generate in cod (texturi radiale) | original |
| Toate efectele sonore + muzica | sintetizate WebAudio in `src/client/audio.ts` (fara fisiere audio) | original |
| Font "Lilita One" | @fontsource/lilita-one | SIL Open Font License 1.1 |
| Font "Pixelify Sans" | @fontsource/pixelify-sans | SIL Open Font License 1.1 |
| Font "Nunito" | @fontsource/nunito | SIL Open Font License 1.1 |
| PixiJS 8 | npm pixi.js | MIT |
| Hartile Classic (13) | extrase din `copper-beta.html` (jocul nostru) | al proiectului |

Nu exista emoji, placeholder-e sau asset-uri de la terti in joc. Fonturile OFL sunt incluse
in bundle prin npm (permis de OFL; nu se vand separat).

## Mine Wars (adaugate pe branch-ul claude-mine-wars)

| Ce | Sursa | Licenta |
|---|---|---|
| Mineri pe profesii (Sapper cu dinamita la brau, Hauler cu sac, Guard cu coif si scut, Prospector cu palarie si felinar), miner angajat | desenati procedural: `src/client/art/mineWarsArt.ts` | original |
| Smelter (cuptor cu steag de echipa), taraba magazinului, locuri de tureta, tureta (baza + teava), carucior, dinamita, cufarul de razboi | desenate procedural: `src/client/art/mineWarsArt.ts` | original |
| Iconite profesii / magazin (sapper, hauler, guard, prospector, cart, turret, hire, chest, smelter) | desenate procedural, inregistrate cu `registerIcon` | original |
| Vene (mare, cooperare, mica, ascunsa, de start), podea colorata pe echipe | desenate procedural: `src/client/art/tiles.ts` | original |
| Font bitmap "CRPixel" (textul plutitor si numele de deasupra minerilor) | generat la rulare din fontul Pixelify Sans (OFL) cu `BitmapFont.install` | OFL 1.1 (derivat) |
| Muzica Mine Wars (tobe de razboi, 112 bpm) + sunetele vena / cumparare / ping / Wanted / tureta | sintetizate WebAudio in `src/client/audio.ts` | original |
| Minimap | desenat in canvas din starea jocului | original |

Nimic din Mine Wars nu foloseste nume, grafica sau sunete din alte jocuri.
