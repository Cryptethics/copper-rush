# Mine Wars — raport

Branch: `claude-mine-wars` (pornit din `copper-rush-2`).
Stare: **etapele 1, 2 și 3 sunt gata**. Etapa 4 (grafică finală, telefon, `play.html`, capturi) e în lucru.

## Cum se joacă

1. Din meniu alegi **Mine Wars** (al patrulea card).
2. Alegi o profesie: Sapper, Hauler, Guard sau Prospector. Tot acolo alegi cât de buni sunt boții (Easy / Normal / Hard).
3. Meciul durează 12 minute. Ești în echipa **Albastră** cu 2 boți; echipa **Roșie** are 3 boți. Boții au eticheta BOT.
4. Sapi copper din vene. Îl duci la **Smelter**, cuptorul din baza ta, ca să-l depui. Copper-ul depus e în siguranță.
5. Câștigă echipa care are mai mult copper depus la final.

**Controale pe calculator:**
- WASD sau săgeți: mergi.
- J sau Space: sapi și lovești.
- K sau Shift: abilitatea profesiei.
- E: magazinul (doar în bază); 1–4 cumperi.
- Esc: pauză.

**Controale pe telefon:**
- joystick-ul apare unde pui degetul;
- buton mare: DIG (sapi și lovești);
- buton mic: abilitatea;
- buton galben: SHOP.

## Ce funcționează

### Etapa 1 — harta, mișcarea, săpatul, cele două baze
- Harta are 64 × 40 de dale și e **identică în oglindă** pentru cele două echipe.
- Fiecare bază are Smelter, magazin, loc de apariție și 2 locuri pentru turete.
- Pe hartă:
  - În centru sunt 3 vene mari; cea din mijloc e **vena de cooperare**.
  - Sus și jos sunt două culoare cu vene mici, mai sigure.
  - Lângă fiecare bază sunt 2 vene de start.
  - În rocă sunt ascunse 4 vene, pe care le vede doar Prospectorul.
- Sunt două feluri de pereți. Cei moi se sparg cu târnăcopul. Cei tari se sparg doar cu dinamită.
- Copper-ul are trei stări, afișate tot timpul pe ecran:
  - **purtat**: cât duci cu tine, cu bară de capacitate;
  - **depus**: cât ai livrat la Smelter;
  - **cufărul de război**: cât s-a investit în magazin.
- Peste 70% din capacitate minerul merge cu 20% mai încet.

### Etapa 2 — lupta, KO, cufărul de război, finalul, boții
- **Lovitura:**
  - 20 de daune, o dată la 0,6 secunde;
  - ținta e aleasă automat (auto-aim);
  - coechipierii nu se pot lovi între ei.
- **KO:**
  - Copper-ul purtat se împarte: jumătate merge la cel care te-a doborât, cât îi încape în buzunar; restul cade pe jos.
  - Copper-ul depus nu se pierde niciodată.
  - Dacă ai buzunarul gol, nu dai nimic.
- Revii în bază după 6 secunde, cu scut 2 secunde.
- **Wanted:** cine face 3 KO-uri la rând fără să moară apare pe harta adversarilor până moare.
- **Final:** câștigă echipa cu mai mult copper depus. Echipa câștigătoare ia tot cufărul de război și îl împarte în funcție de cât a depus fiecare. La egalitate, cufărul se împarte în două.
- **Frenzy:** în ultimele 90 de secunde venele dau ×2.
- **Boți:**
  - Sunt trei comportamente: **Farmer** sapă și depune des; **Raider** vânează mineri încărcați și căruțe; **Guard** apără baza și coechipierii.
  - Sunt trei niveluri de dificultate.
  - Boții văd doar ce ar vedea un om din echipa lor și n-au viteză sau daune în plus.

### Etapa 3 — profesiile și magazinul
| Profesie | Pasiv | Butonul B |
|---|---|---|
| Sapper | — | Dinamită: fitil de 1,5 s, sparge orice perete pe 2 dale, 40 de daune |
| Hauler | Duce 200 în loc de 100 | Sprint: +60% viteză timp de 3 s |
| Guard | 140 HP | Scut de grup: aliații din jur iau jumătate din daune timp de 4 s |
| Prospector | Vede venele ascunse, sapă cu 25% mai repede | Ping: arată adversarii și venele pe 10 dale timp de 5 s |

Magazinul funcționează doar în baza ta. Se plătește din copper-ul depus, iar banii intră în cufărul de război:

| Ce cumperi | Preț |
|---|---|
| Târnăcop nivel 2 / 3 | 60 / 90 |
| Căruță | 120 |
| Turetă | 100 |
| Miner angajat | 90 |

### Regula de aur
În orice moment, copper-ul din vene, cel purtat, cel depus, cel de pe jos, cufărul, încărcătura căruțelor și a minerilor angajați, plus părțile din cufăr deja plătite, adunate, dau exact **6.000**.

Un test verifică asta la **fiecare tick** al unui meci întreg de 12 minute, adică 43.200 de tick-uri, plus încă 7 meciuri. Nimic nu creează și nimic nu distruge copper.

## Ce nu e gata încă
- Etapa 4: grafica finală, testele pe telefon, `play.html`, capturile de ecran.
- Rezultatele complete ale simulatorului de balans, cu 40 de meciuri.

## Alegeri pe care le-am făcut singur (și de ce)
- **Frenzy ×2 și vena de cooperare ×3** fac vena să dea copper **mai repede**, nu copper nou. Altfel s-ar încălca regula „copper total fix”.
- **Copper-ul de pe jos nu dispare niciodată.** În Copper Royale dispărea după 30 de secunde; aici ar fi însemnat bani pierduți.
- **Turetele omoară fără să ia copper**, pentru că o turetă nu are buzunar. Tot ce avea victima cade pe jos.
- **Turetele au 300 HP** și pot fi distruse de adversari. Brief-ul nu spunea nimic despre asta.
- **Căruța și minerul angajat** aleg singuri cea mai apropiată venă. Nu am făcut un meniu de alegere a venei, ca să rămână simplu pe telefon.
- La **egalitate cu un cufăr impar**, unitatea în plus merge la echipa Albastră.
- La **vena de cooperare** contează doar minerii-jucători, nu și minerii angajați.
- **Vederea** e de 8,5 dale în jurul fiecărui coechipier, plus baza ta. Adversarii din întuneric nu se văd.
- Testul de paritate pentru Classic avea nevoie de fișierul jocului original, `copper-beta.html`, care nu e pe acest branch. Am pus o copie exactă doar a funcțiilor testate în `tests/fixtures/`.

## Teste
- Teste unitare: **153 trec** (111 vechi + 42 noi pentru Mine Wars).
- Build: trece.
