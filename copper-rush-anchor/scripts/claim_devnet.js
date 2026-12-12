// claim_devnet.js — TEST: claim for the single-winner Merkle tree posted by
// settle_devnet.js. Proof is empty (single-leaf tree: leaf == root, walk skips).
//
// Usage:
//   node scripts/claim_devnet.js                        # DAILY (0), period_id=3, leaf=0
//   node scripts/claim_devnet.js <kind> <period> [leaf]
const fs = require("fs");
const path = require("path");
const os = require("os");
const {
  Connection, Keypair, PublicKey, SystemProgram,
  TransactionInstruction, Transaction,
  sendAndConfirmTransaction, LAMPORTS_PER_SOL,
} = require("@solana/web3.js");

const PROGRAM_ID = new PublicKey("3e8EsKpaRaHevRLyPdWW73NELqHC1keBD6ZMVrbV2rUF");
const RPC = "https://api.devnet.solana.com";
const NAMES = ["DAILY", "WEEKLY", "MONTHLY", "JACKPOT"];

function loadKeypair(p) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8"))));
}
function pda(seeds) { return PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0]; }
function disc(idl, name) {
  const ix = idl.instructions.find((i) => i.name === name);
  if (!ix) throw new Error("IDL missing " + name);
  return Buffer.from(ix.discriminator);
}
function u64LE(n) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }
function u32LE(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }

async function main() {
  const argKind   = process.argv[2] !== undefined ? Number(process.argv[2]) : 0;
  const argPeriod = process.argv[3] !== undefined ? BigInt(process.argv[3]) : 3n;
  const argLeaf   = process.argv[4] !== undefined ? Number(process.argv[4]) : 0;

  const idl    = JSON.parse(fs.readFileSync(path.join(os.homedir(), "copper-rush-anchor/target/idl/copper_rush_anchor.json"), "utf8"));
  const winner = loadKeypair(path.join(os.homedir(), ".config/solana/id.json"));
  const conn   = new Connection(RPC, "confirmed");

  console.log("=== Copper Rush devnet claim (TEST) ===");
  console.log("Program  :", PROGRAM_ID.toBase58());
  console.log("Winner   :", winner.publicKey.toBase58());
  console.log("Pool     :", NAMES[argKind], "(kind", argKind + ")");
  console.log("Period ID:", argPeriod.toString());
  console.log("Leaf idx :", argLeaf);

  const vsPda          = pda([Buffer.from("vault_state"), Buffer.from([argKind])]);
  const vaultPda       = pda([Buffer.from("vault"),       Buffer.from([argKind])]);
  const periodPda      = pda([Buffer.from("period"),      Buffer.from([argKind]), u64LE(argPeriod)]);
  const claimMarkerPda = pda([Buffer.from("claim"),       periodPda.toBuffer(), u32LE(argLeaf)]);

  console.log("  vault_state :", vsPda.toBase58());
  console.log("  vault       :", vaultPda.toBase58());
  console.log("  period      :", periodPda.toBase58());
  console.log("  claim_marker:", claimMarkerPda.toBase58());

  const periodInfo = await conn.getAccountInfo(periodPda);
  if (!periodInfo) { console.error("Period PDA missing — run settle_devnet.js first."); process.exit(1); }
  // Period layout (after 8B disc):
  //   pool_kind u8 | bump u8 | period_id u64 | merkle_root [u8;32]
  //   | total_payout u64 | claimed_so_far u64 | num_winners u32
  //   | num_claimed u32 | is_finalized bool
  const pd = periodInfo.data;
  const pTotalPayout  = pd.readBigUInt64LE(8 + 42);
  const pClaimedSoFar = pd.readBigUInt64LE(8 + 50);
  const pNumWinners   = pd.readUInt32LE(8 + 58);
  const pNumClaimed   = pd.readUInt32LE(8 + 62);
  console.log("  Period.total_payout  :", pTotalPayout.toString());
  console.log("  Period.claimed_so_far:", pClaimedSoFar.toString());
  console.log("  Period.num_winners   :", pNumWinners);
  console.log("  Period.num_claimed   :", pNumClaimed);

  if (await conn.getAccountInfo(claimMarkerPda)) {
    console.error("ClaimMarker already exists — this leaf was already claimed.");
    process.exit(1);
  }

  // For the single-winner test, the full payout is owed to this leaf.
  const amount = pTotalPayout;

  // claim ix data: disc(8) | pool_kind(1) | period_id(8) | leaf_index(4)
  //              | amount(8) | proof_len(4 LE) | proof bytes (0 here)
  const data = Buffer.concat([
    disc(idl, "claim"),
    Buffer.from([argKind]),
    u64LE(argPeriod),
    u32LE(argLeaf),
    u64LE(amount),
    u32LE(0),
  ]);

  const ix = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: winner.publicKey, isSigner: true,  isWritable: true  },
      { pubkey: periodPda,        isSigner: false, isWritable: true  },
      { pubkey: claimMarkerPda,   isSigner: false, isWritable: true  },
      { pubkey: vsPda,            isSigner: false, isWritable: true  },
      { pubkey: vaultPda,         isSigner: false, isWritable: true  },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });

  const winnerBefore = await conn.getBalance(winner.publicKey);
  const vaultBefore  = await conn.getBalance(vaultPda);
  const vsBefore     = (await conn.getAccountInfo(vsPda)).data;
  const obligBefore  = vsBefore.readBigUInt64LE(8 + 39);
  const paidLifeBef  = vsBefore.readBigUInt64LE(8 + 55);
  console.log("");
  console.log("Before:");
  console.log("  winner balance :", winnerBefore / LAMPORTS_PER_SOL, "SOL");
  console.log("  vault  balance :", vaultBefore, "lamports");
  console.log("  obligations    :", obligBefore.toString());
  console.log("  total_paid_life:", paidLifeBef.toString());

  console.log("");
  console.log("Sending claim...");
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [winner], { commitment: "confirmed" });
  console.log("OK — sig:", sig);

  const winnerAfter = await conn.getBalance(winner.publicKey);
  const vaultAfter  = await conn.getBalance(vaultPda);
  const vsAfter     = (await conn.getAccountInfo(vsPda)).data;
  const obligAfter  = vsAfter.readBigUInt64LE(8 + 39);
  const paidLifeAft = vsAfter.readBigUInt64LE(8 + 55);
  const periodAfter = await conn.getAccountInfo(periodPda);
  const cmAfter     = await conn.getAccountInfo(claimMarkerPda);

  console.log("");
  console.log("After:");
  console.log("  winner balance :", winnerAfter / LAMPORTS_PER_SOL, "SOL  (delta:", (winnerAfter - winnerBefore) / LAMPORTS_PER_SOL, "SOL)");
  console.log("  vault  balance :", vaultAfter, "lamports (delta:", vaultAfter - vaultBefore, ")");
  console.log("  obligations    :", obligAfter.toString(), "(delta:", (obligAfter - obligBefore).toString(), ")");
  console.log("  total_paid_life:", paidLifeAft.toString(), "(delta:", (paidLifeAft - paidLifeBef).toString(), ")");
  if (periodAfter) {
    const pa = periodAfter.data;
    console.log("  Period.claimed_so_far:", pa.readBigUInt64LE(8 + 50).toString());
    console.log("  Period.num_claimed   :", pa.readUInt32LE(8 + 62));
  }
  console.log("  ClaimMarker    :", cmAfter ? "CREATED (" + cmAfter.data.length + "B)" : "MISSING");
}

main().catch((e) => { console.error("FATAL:", e); process.exit(1); });
