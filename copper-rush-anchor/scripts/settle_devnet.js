// settle_devnet.js — TEST: post_settlement for a single-winner Merkle tree
// where root == leaf. Winner = admin wallet. Payout = pending total_collected.
//
// Usage:
//   node scripts/settle_devnet.js                 # DAILY (0), period_id=3
//   node scripts/settle_devnet.js <kind> <period> # e.g. 1 0 for WEEKLY/0
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const {
  Connection, Keypair, PublicKey, SystemProgram,
  TransactionInstruction, Transaction,
  sendAndConfirmTransaction, LAMPORTS_PER_SOL,
} = require("@solana/web3.js");

const PROGRAM_ID = new PublicKey("3e8EsKpaRaHevRLyPdWW73NELqHC1keBD6ZMVrbV2rUF");
const RPC = "https://api.devnet.solana.com";
const DOMAIN_LEAF = 0x00;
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

// Mirrors utils::compute_leaf in the Rust program:
//   sha256( DOMAIN_LEAF || pool_kind(1) || period_id_le(8)
//          || winner(32) || amount_le(8) || leaf_index_le(4) )
function computeLeaf(poolKind, periodId, winner, amount, leafIndex) {
  const h = crypto.createHash("sha256");
  h.update(Buffer.from([DOMAIN_LEAF]));
  h.update(Buffer.from([poolKind]));
  h.update(u64LE(periodId));
  h.update(winner.toBuffer());
  h.update(u64LE(amount));
  h.update(u32LE(leafIndex));
  return h.digest();
}

async function main() {
  const argKind   = process.argv[2] !== undefined ? Number(process.argv[2]) : 0;
  const argPeriod = process.argv[3] !== undefined ? BigInt(process.argv[3]) : 3n;

  const idl   = JSON.parse(fs.readFileSync(path.join(os.homedir(), "copper-rush-anchor/target/idl/copper_rush_anchor.json"), "utf8"));
  const admin = loadKeypair(path.join(os.homedir(), ".config/solana/id.json"));
  const conn  = new Connection(RPC, "confirmed");

  console.log("=== Copper Rush devnet post_settlement (TEST: single winner) ===");
  console.log("Program:  ", PROGRAM_ID.toBase58());
  console.log("Admin:    ", admin.publicKey.toBase58());
  console.log("Pool:     ", NAMES[argKind], "(kind", argKind + ")");
  console.log("Period ID:", argPeriod.toString());

  const configPda = pda([Buffer.from("config")]);
  const vsPda     = pda([Buffer.from("vault_state"), Buffer.from([argKind])]);
  const pendPda   = pda([Buffer.from("pending"),     Buffer.from([argKind]), u64LE(argPeriod)]);
  const periodPda = pda([Buffer.from("period"),      Buffer.from([argKind]), u64LE(argPeriod)]);

  const pendInfo = await conn.getAccountInfo(pendPda);
  if (!pendInfo) {
    console.error("PendingSettlement does not exist for this (pool, period). Run seal_devnet.js first.");
    process.exit(1);
  }
  // PendingSettlement layout (after 8B disc):
  //   pool_kind u8 | bump u8 | period_id u64 | total_collected u64 | rent_payer Pubkey | sealed_at i64 | _reserved [u8;32]
  const pd = pendInfo.data;
  const pendTotalColl = pd.readBigUInt64LE(18);
  const pendRentPayer = new PublicKey(pd.slice(26, 58));
  console.log("  pending PDA:", pendPda.toBase58());
  console.log("  period  PDA:", periodPda.toBase58());
  console.log("  total_collected:", pendTotalColl.toString(), "lamports =", Number(pendTotalColl) / LAMPORTS_PER_SOL, "SOL");
  console.log("  rent_payer    :", pendRentPayer.toBase58());

  if (await conn.getAccountInfo(periodPda)) {
    console.error("Period PDA already exists — settlement was already posted for this period.");
    process.exit(1);
  }

  // Single-winner test: leaf_index=0, winner=admin, amount=total_collected, root=leaf.
  const winner    = admin.publicKey;
  const leafIndex = 0;
  const amount    = pendTotalColl;
  const leaf      = computeLeaf(argKind, argPeriod, winner, amount, leafIndex);
  const merkleRoot = leaf;
  console.log("");
  console.log("Single-leaf Merkle (root == leaf):");
  console.log("  winner    :", winner.toBase58());
  console.log("  amount    :", amount.toString());
  console.log("  leaf_index:", leafIndex);
  console.log("  leaf/root :", leaf.toString("hex"));

  const data = Buffer.concat([
    disc(idl, "post_settlement"),
    Buffer.from([argKind]),
    u64LE(argPeriod),
    merkleRoot,
    u64LE(amount),
    u32LE(1),
  ]);
  const ix = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: admin.publicKey, isSigner: true,  isWritable: true  },
      { pubkey: configPda,        isSigner: false, isWritable: false },
      { pubkey: vsPda,            isSigner: false, isWritable: true  },
      { pubkey: pendPda,          isSigner: false, isWritable: true  },
      { pubkey: periodPda,        isSigner: false, isWritable: true  },
      { pubkey: pendRentPayer,    isSigner: false, isWritable: true  },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });

  const vsBefore     = (await conn.getAccountInfo(vsPda)).data;
  const awaitBefore  = vsBefore.readBigUInt64LE(8 + 31);
  const obligBefore  = vsBefore.readBigUInt64LE(8 + 39);
  const adminBefore  = await conn.getBalance(admin.publicKey);
  const rentpBefore  = await conn.getBalance(pendRentPayer);
  console.log("");
  console.log("Before:");
  console.log("  vault_state.awaiting_settlement_total:", awaitBefore.toString());
  console.log("  vault_state.obligations_lamports     :", obligBefore.toString());
  console.log("  admin balance     :", adminBefore / LAMPORTS_PER_SOL, "SOL");
  console.log("  rent_payer balance:", rentpBefore / LAMPORTS_PER_SOL, "SOL");

  console.log("");
  console.log("Sending post_settlement...");
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [admin], { commitment: "confirmed" });
  console.log("OK — sig:", sig);

  const periodAfter = await conn.getAccountInfo(periodPda);
  const pendAfter   = await conn.getAccountInfo(pendPda);
  const vsAfter     = (await conn.getAccountInfo(vsPda)).data;
  const awaitAfter  = vsAfter.readBigUInt64LE(8 + 31);
  const obligAfter  = vsAfter.readBigUInt64LE(8 + 39);
  const adminAfter  = await conn.getBalance(admin.publicKey);
  const rentpAfter  = await conn.getBalance(pendRentPayer);

  console.log("");
  console.log("After:");
  console.log("  Period PDA          :", periodAfter ? "CREATED (" + periodAfter.data.length + "B)" : "MISSING");
  console.log("  PendingSettlement   :", pendAfter ? "STILL EXISTS" : "CLOSED (rent refunded)");
  console.log("  vault_state.awaiting:", awaitAfter.toString(), "(delta:", (awaitAfter - awaitBefore).toString(), ")");
  console.log("  vault_state.obligs  :", obligAfter.toString(),  "(delta:", (obligAfter - obligBefore).toString(),  ")");
  console.log("  admin balance       :", adminAfter / LAMPORTS_PER_SOL, "SOL  (delta:", (adminAfter - adminBefore) / LAMPORTS_PER_SOL, "SOL)");
  console.log("  rent_payer balance  :", rentpAfter / LAMPORTS_PER_SOL, "SOL  (delta:", (rentpAfter - rentpBefore) / LAMPORTS_PER_SOL, "SOL)");
  if (periodAfter) {
    // Period layout (after 8B disc):
    //   pool_kind u8 | bump u8 | period_id u64 | merkle_root [u8;32]
    //   | total_payout u64 | claimed_so_far u64 | num_winners u32
    //   | num_claimed u32 | is_finalized bool
    const pa = periodAfter.data;
    console.log("  Period.total_payout :", pa.readBigUInt64LE(8 + 42).toString());
    console.log("  Period.claimed_so_far:", pa.readBigUInt64LE(8 + 50).toString());
    console.log("  Period.num_winners  :", pa.readUInt32LE(8 + 58));
    console.log("  Period.num_claimed  :", pa.readUInt32LE(8 + 62));
    console.log("  Period.is_finalized :", pa.readUInt8(8 + 66) === 1);
  }
  console.log("");
  console.log("Next: node scripts/claim_devnet.js", argKind, argPeriod.toString());
}

main().catch((e) => { console.error("FATAL:", e); process.exit(1); });
