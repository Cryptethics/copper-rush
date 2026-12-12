// Verbatim excerpt of the ORIGINAL Classic game logic (copper-beta.html), kept here so the
// Classic parity test runs on branches that do not carry copper-beta.html. Do not edit.
const DIAMOND_TYPES = [
    { id: "BLUE50",    color: "blue",  label: "+50",     prob: 0.4945, scoreAdd: 50  },
    { id: "BLUE75",    color: "blue",  label: "+75",     prob: 0.2500, scoreAdd: 75  },
    { id: "BLUE100",   color: "blue",  label: "+100",    prob: 0.1500, scoreAdd: 100 },
    { id: "GREEN125",  color: "green", label: "1.25x",   prob: 0.0700, scoreMult: 1.25 },
    { id: "GREEN150",  color: "green", label: "1.5x",    prob: 0.0250, scoreMult: 1.5 },
    { id: "GOLD2X",    color: "gold",  label: "2x",      prob: 0.0100, scoreMult: 2.0 },
    { id: "BLACK",     color: "black", label: "JACKPOT",  prob: 0.0005, jackpot: true },
  ];
  
function ghostRatio(elapsedSec) {
    if (elapsedSec <= 25) {
      return 0.10 + (elapsedSec / 25) * (0.92 - 0.10);
    }
    const frenzyProgress = Math.min(1, (elapsedSec - 25) / 5);
    return 0.92 + frenzyProgress * 0.40;
  }
function getComboMultiplier() {
    if (comboCount >= 25) return 1.5;
    if (comboCount >= 20) return 1.4;
    if (comboCount >= 15) return 1.3;
    if (comboCount >= 10) return 1.2;
    if (comboCount >= 5)  return 1.1;
    return 1.0;
  }
function rollDiamondEffect(rng) {
    // Remove types whose per-run cap has been reached
    const allowed = DIAMOND_TYPES.filter(dt => {
      if (dt.color === "green" && collectedRareColors.green) return false;
      if (dt.color === "gold"  && collectedRareColors.gold)  return false;
      if (dt.color === "black" && collectedRareColors.black) return false;
      return true;
    });
    if (allowed.length === 0) return DIAMOND_TYPES[0];

    // Redistribute: scale random value to the sum of remaining weights
    // so relative ratios between allowed types are preserved
    const totalProb = allowed.reduce((s, dt) => s + dt.prob, 0);
    const x = rng() * totalProb;
    let cumul = 0;
    for (const dt of allowed) {
      cumul += dt.prob;
      if (x < cumul) return dt;
    }
    // Float safety: if x lands exactly at totalProb, return last allowed type
    return allowed[allowed.length - 1];
  }
