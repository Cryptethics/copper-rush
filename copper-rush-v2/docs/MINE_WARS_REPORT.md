# Mine Wars — raport

Branch: `claude-mine-wars` (pornit din `copper-rush-2`). **Toate cele 4 etape sunt gata.**

## Cum îl pornești

**Dublu-click pe `copper-rush-v2/play.html`.**
- Se deschide în browser și merge fără instalare, fără internet și fără cont.
- Același fișier conține și celelalte 3 moduri: Classic Rush, Deep Dive și Copper Royale.

## Cum se joacă

1. Din meniu alegi **Mine Wars** (al patrulea card).
2. Alegi o profesie. Tot acolo alegi cât de buni sunt boții (Easy / Normal / Hard).
3. Meciul durează 12 minute. Ești în echipa **Albastră** cu 2 boți; echipa **Roșie** are 3 boți. Toți boții au eticheta BOT.
4. Sapi copper din vene. Îl duci la **Smelter**, cuptorul din baza ta, ca să-l depui. Copper-ul depus nu ți-l mai poate lua nimeni.
5. Câștigă echipa cu mai mult copper depus. Ea ia și **cufărul de război**: tot ce au cheltuit ambele echipe în magazin.

**Pe calculator:**
- WASD sau săgeți: mergi.
- J sau Space: sapi și lovești.
- K sau Shift: abilitatea profesiei.
- E: magazinul (doar în bază); 1–4 cumperi.
- Esc: pauză.

**Pe telefon:**
- joystick-ul apare unde pui degetul, în stânga;
- butonul mare **DIG**: sapi și lovești;
- butonul albastru: abilitatea;
- butonul galben **SHOP**: magazinul (e aprins doar când ești în bază).

**Ce vezi pe ecran:**
- sus: viața (HP), copper-ul purtat (cu bară de capacitate), copper-ul depus, timpul, scorul echipelor și cufărul;
- dreapta sus: harta mică, cu bazele, venele și minerii;
- jos: abilitatea și magazinul.

**Ajutoare vizuale:**
- Când ai buzunarul pe jumătate plin, o săgeată la marginea ecranului arată spre Smelter.
- Adversarii au un inel roșu sub ei; coechipierii au inel albastru.

## Ce funcționează

### Harta și copper-ul
- Harta are 64 × 40 de dale și e **identică în oglindă** pentru cele două echipe. Un test verifică asta pe 20 de hărți.
- Fiecare bază are Smelter, magazin, loc de apariție și 2 locuri pentru turete.
- Pe hartă:
  - În centru sunt 3 vene mari; cea din mijloc e **vena de cooperare**: dă ×3 dacă o sapă 2 mineri din aceeași echipă.
  - Sus și jos sunt două culoare cu vene mici.
  - Lângă fiecare bază sunt 2 vene de start.
  - 4 vene sunt ascunse în rocă și le vede doar Prospectorul.
- Sunt două feluri de pereți. Cei moi se sparg cu târnăcopul. Cei tari se sparg doar cu dinamită.
- De la fiecare bază există mereu drum spre Smelter, spre centru și spre fiecare venă. Un test verifică asta pe 25 de hărți.
- Copper-ul are trei stări:
  - **purtat**: maximum 100, sau 200 pentru Hauler; peste 70% din capacitate mergi cu 20% mai încet;
  - **depus**: hotărăște câștigătorul;
  - **investit**: ce cheltui în magazin intră în cufărul de război.
- **Frenzy:** în ultimele 90 de secunde venele dau ×2.

### Lupta
- O lovitură dă 20 de daune, o dată la 0,6 secunde; HP 100 (Guard 140). Ținta se alege automat.
- **KO:** copper-ul purtat se împarte. Jumătate merge la cel care te-a doborât, cât îi încape în buzunar; restul cade pe jos. Copper-ul depus nu se pierde niciodată. Dacă ai buzunarul gol, nu dai nimic.
- Revii în bază după 6 secunde, cu scut 2 secunde.
- **Wanted:** cine face 3 KO-uri la rând fără să moară apare la adversari pe ecran și pe harta mică, până moare.
- **Final:** echipa câștigătoare ia cufărul și îl împarte în funcție de cât a depus fiecare membru. La egalitate, cufărul se împarte în două. Rezultatul tău = cât ai depus + partea ta din cufăr.

### Profesiile
| Profesie | Pasiv | Butonul B |
|---|---|---|
| Sapper | — | Dinamită: fitil de 1,5 s, sparge orice perete pe 2 dale, 40 de daune adversarilor (12 s până o poți folosi din nou) |
| Hauler | Duce 200 în loc de 100 | Sprint: +60% viteză timp de 3 s (10 s) |
| Guard | 140 HP | Scut de grup: aliații din 3 dale iau jumătate din daune timp de 4 s (15 s) |
| Prospector | Vede venele ascunse, sapă cu 25% mai repede | Ping: arată adversarii și venele pe 10 dale timp de 5 s (12 s) |

Fiecare profesie are siluetă proprie: dinamită la brâu, sac în spate, coif cu scut, pălărie cu felinar.

### Magazinul
Merge doar în baza ta și se plătește din copper-ul depus.

| Ce cumperi | Preț | Ce face |
|---|---|---|
| Târnăcop nivel 2 / 3 | 60 / 90 | +25% săpat și +5 daune pe nivel |
| Căruță | 120 | Duce singură până la 150 de copper de la o venă la Smelter; 80 HP |
| Turetă | 100 | Trage în adversarii din 5 dale (10 daune/s); 2 locuri pe bază |
| Miner angajat | 90 | Sapă singur și aduce copper acasă; 40 HP |

### Boții
- Sunt trei comportamente, câte unul din fiecare în fiecare echipă:
  - **Farmer** sapă și depune des;
  - **Raider** vânează mineri încărcați și căruțe;
  - **Guard** apără baza și coechipierii încărcați.
- Sunt trei niveluri: Easy, Normal și Hard.
- Boții nu trișează. Văd doar ce vede echipa lor, au aceleași viteze și daune ca tine și cumpără din același magazin.

### Grafică, sunet și telefon
- Echipa ta e albastră și cea adversă roșie, pe podeaua bazelor, pe inelele de sub mineri, pe barele de viață și pe harta mică. Tu ai inel auriu.
- **Efecte:**
  - scântei la săpat;
  - cifre plutitoare („+12 DEPOSITED”);
  - „KO!”, eticheta WANTED, explozii de dinamită, gloanțele turetelor;
  - lumină schimbată în Frenzy.
- **Muzica** e proprie, cu tobe de război, plus sunete pentru venă, cumpărare, ping, Wanted și turetă. Toate sunt generate în cod, fără fișiere.
- **Telefon:** jocul e verificat pe ecran vertical (390 × 844) și orizontal (844 × 390).
- **Sacadarea textului plutitor:** am reparat-o. Textul folosește acum un font pregătit o singură dată și refolosit. Jocul merge la 60 de cadre pe secundă, cu cel mai lent cadru sub 20 ms.

## Ce poți să încerci
1. Alege **Hauler** și umple sacul la 200 din venele de lângă bază. Simte cum merge mai greu peste 70%, apoi depune.
2. Mergi cu un coechipier la **vena din centru**. Când sapă amândoi, scrie „x3 TEAM BONUS”.
3. Strânge 100 de copper depus și cumpără o **turetă**. Atrage un adversar în bază și vezi cum trage.
4. Joacă **Sapper** și aruncă dinamită în peretele tare (gri închis). Așa îți faci o scurtătură.
5. Joacă **Prospector** și apasă B. Apar adversarii din jur și venele ascunse.
6. Uită-te la ultimele 90 de secunde (**FRENZY**): venele dau dublu și toată lumea aleargă.

## Ce nu e gata / ce știu că e slab
- Joci doar tu cu boți. **Multiplayer real** între oameni nu există încă, pentru că brief-ul cerea totul local, fără rețea.
- Într-o încăierare cu 3–4 mineri lipiți, numele de deasupra capului se suprapun.
- Căruța și minerul angajat aleg singuri cea mai apropiată venă; nu le poți spune unde să meargă.
- Magazinul nu pune jocul pe pauză. Dacă îl deschizi lângă un adversar, poți fi lovit.
- Echilibrul e doar o primă versiune (vezi mai jos). Toate cifrele sunt într-un singur loc, `src/sim/tuning.ts`, secțiunea `MINE_WARS`.

## Alegeri pe care le-am făcut singur (și de ce)
- **Frenzy ×2 și vena de cooperare ×3** fac vena să dea copper **mai repede**, nu copper nou. Altfel s-ar încălca regula „6.000 fix”.
- **Copper-ul de pe jos nu dispare niciodată.** În Copper Royale dispărea; aici ar fi însemnat bani pierduți.
- **Turetele omoară fără să ia copper**, pentru că o turetă nu are buzunar. Tot ce avea victima cade pe jos.
- **Turetele au 300 HP** și pot fi distruse de adversari. Brief-ul nu spunea nimic despre asta.
- La **egalitate cu cufăr impar**, unitatea în plus merge la echipa Albastră.
- La **vena de cooperare** contează doar minerii-jucători, nu și minerii angajați.
- **Venele ascunse** devin vizibile pentru toți după ce cineva începe să le sape.
- **Vederea:** vezi 8,5 dale în jurul fiecărui coechipier, plus baza ta. Adversarii din întuneric nu se văd.
- Testul de paritate pentru Classic avea nevoie de fișierul jocului original, care nu e pe acest branch. Am pus o copie exactă doar a funcțiilor testate în `tests/fixtures/`.

## Regula de aur (copper-ul nu se creează și nu se pierde)
Pe tot parcursul meciului suma rămâne exact **6.000**. Ea cuprinde copper-ul din:
- vene;
- buzunare;
- depuneri;
- jos;
- cufăr;
- căruțe și mineri angajați;
- părțile din cufăr deja plătite.

Teste:
- un meci întreg de 12 minute, verificat la **fiecare** din cele 43.200 de pași;
- încă 7 meciuri cu dificultăți diferite, unul cu un jucător simulat;
- un meci plin de cumpărături și KO-uri.

Toate au trecut. Simulatorul de balans a verificat-o și în fiecare din cele 40 de meciuri.

## Teste
- **153 de teste unitare trec:** cele 111 vechi + 42 noi pentru Mine Wars. Cele noi acoperă:
  - harta;
  - regula de aur;
  - determinismul (același seed și aceleași comenzi dau exact același meci, inclusiv reluarea cu cumpărături);
  - stările copper-ului;
  - lupta și KO;
  - profesiile;
  - magazinul și cufărul;
  - finalul și egalitatea;
  - boții.
- **Teste în browser:** **20 trec** în 3 formate (calculator, telefon vertical, telefon orizontal); unul e sărit intenționat, ca înainte. Cel nou pentru Mine Wars face drumul complet: meniu → profesie → joc → magazin (cumpără un târnăcop) → tot meciul → rezultate → încă un meci.
- Testul pe telefon a prins un bug real: zona joystick-ului acoperea magazinul și nu puteai apăsa pe obiecte. E reparat.
- Celelalte 3 moduri au trecut aceleași teste ca înainte.
- `play.html` a fost deschis direct de pe disc: zero erori, zero cereri pe internet.

## Echilibru (simulatorul)
`npm run sim -- minewars 40` rulează 40 de meciuri doar cu boți Normal. Echipele sunt amestecate la întâmplare: o echipă poate avea 2 Hauleri și niciun Guard.

| Profesie | Echipa a câștigat | Copper final mediu | KO-uri medii |
|---|---|---|---|
| Hauler | 57% | 967 | 2,0 |
| Sapper | 50% | 935 | 6,8 |
| Guard | 48% | 829 | 2,5 |
| Prospector | 43% | 935 | 1,9 |

| Comportament bot | Echipa a câștigat | Copper final mediu |
|---|---|---|
| Farmer | 63% | 1201 |
| Raider | 44% | 740 |
| Guard | 43% | 890 |

**Ce înseamnă:**
- Profesiile sunt destul de apropiate (43–57%). Hauler e puțin peste, Prospector puțin sub.
- La boți, cine sapă câștigă mai des decât cine vânează. Bătăile nu se merită încă destul. Asta se reglează din `tuning.ts`; de exemplu, o parte mai mare din copper la KO, sau vene mai bogate în centru, ca lupta să aibă miză.
- În medie, cufărul de război plătit câștigătorilor e de ~1.270 de copper pe meci, deci magazinul contează.
- La final rămân în vene ~480 din 6.000, deci aproape tot pot-ul ajunge în joc.
- Simularea rulează cu ~0,4 ms pe pas, adică un meci de 12 minute în ~18 secunde.

**Albastru contra Roșu.** În cele 40 de meciuri amestecate, Roșu a câștigat 60% și Albastru 37,5%. Am verificat dacă harta favorizează o parte. Am rulat încă 29 de meciuri în care ambele echipe au exact aceleași profesii și comportamente. Rezultatul: Albastru 13, Roșu 15, egal 1. Diferența e în limita întâmplării, deci harta pare corectă. Merită însă reverificată cu mai multe meciuri, după orice schimbare de hartă.

## Unde sunt lucrurile
- **Jocul:** `copper-rush-v2/play.html`.
- **Capturi:** `copper-rush-v2/docs/screenshots/mine-wars/`, câte 7 pentru calculator, telefon vertical și telefon orizontal: meniu, profesie, mijlocul meciului, luptă, magazin, Frenzy, rezultate.
- **Codul modului:**
  - `src/sim/modes/minewars.ts` (regulile);
  - `src/sim/world/mineWarsMap.ts` (harta);
  - `src/sim/bots/mineWarsBot.ts` (boții);
  - `src/client/art/mineWarsArt.ts` (desenele).
- **Toate cifrele de joc:** `src/sim/tuning.ts`, secțiunea `MINE_WARS`.
- **Grafica și sunetele noi** sunt listate în `docs/ASSETS.md`. Toate sunt originale, desenate sau generate în cod.
