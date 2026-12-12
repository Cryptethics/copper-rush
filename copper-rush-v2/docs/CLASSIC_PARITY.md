# Classic Rush — paritate cu originalul (copper-beta.html)

Scorul NU a fost schimbat:
`score = round((copperScore * comboMult + diamondAdd) * diamondMult)`.

Verificat automat in `tests/classic.test.ts`, care incarca functiile ORIGINALE direct din
`copper-beta.html` (vm) si le compara cu portul:
- curba de viteza a gazului (`ghostRatio`) — identica pe 0..30 s
- pragurile de combo (`getComboMultiplier`) — identice 0..25
- tabela + extragerea diamantelor (`rollDiamondEffect`) — identice pentru aceleasi valori random
- cele 13 harti importate; rotatia Free = 8 harti, colturile se rotesc dupa o trecere completa
- mutatorul zilnic (hash UTC) si ordinea mutatorilor
- reguli: cupru pe fiecare dala eligibila, 3 zone de risc x 8 dale (x3), magnet de la 5 s
  (3.5 s, raza 2, o data), speed de la 10 s, frenzy la 25.000 s, runda de 30 s, prindere de gaz

Abateri (doar senzatia de miscare, nu reguli de scor):
1. Timestep fix 60 Hz in loc de dt variabil din requestAnimationFrame (plafonat 60 ms) —
   necesar pentru determinism si replay.
2. Input analogic: cu joystick-ul viteza scaleaza cu deflexia (tastatura = viteza plina, ca inainte).
3. Corner assist in coridoare (0.35 tile): jucatorul este impins spre banda libera cand apasa
   intr-un colt. Originalul se bloca in colturi pe mobil.
4. Seed-ul rundei este inregistrat (mulberry32) in loc de Math.random() — runda poate fi reluata
   bit cu bit din (config, inputuri) — baza pentru validarea scorului pe server.
5. Vizual: aceleasi harti, dar randate in noul stil lit pixel art; ceata "explored" este pastrata.

Classic este baza propusa pentru un viitor mod Paid: aceleasi reguli, plus replay verificabil.
