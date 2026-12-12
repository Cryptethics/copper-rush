// seal_devnet.js — call seal_period on the Copper Rush devnet program for a
// given pool kind. Default: DAILY (0). Reads current open_period_id from the
// VaultState account, derives the PendingSettlement PDA, and submits the ix.
//
// Usage:
//   node scripts/seal_devnet.js            # seals DAILY (kind 0)
//   node scripts/seal_devnet.js 0          # seals DAILY
//   node scripts/seal_devnet.js 1          # seals WEEKLY
//   node scripts/seal_devnet.js 2          # seals MONTHLY
//   node scripts/seal_devnet.js 3          # seals JACKPOT round
const fs = require("fs");
const path = require("path");
const os = require("os");
const {
  Connection, Keypair, PublicKey, SystemProgram,
  TransactionInstruction, Transaction,
  sendAndConfirmTransaction,
  LAMPORTS_PER_SOL,
} = require("@solana/web3.js");

const PROGRAM_ID = new PublicKey("3e8EsKpaRaHevRLyPdWW73NELqHC1keBD6ZMVrbV2rUF");
const RPC = "https://api.devnet.solana.com";
const POOL_NAMES = ["DAILY", "WEEKLY", "MONTHLY", "JACKPOT"];

function loadKeypair(p) {
  const raw = JSON.parse(fs.readFileSync(p, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

function pda(seeds) {
  return PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
}

function disc(idl, name) {
  const ix = idl.instructions.find((i) => i.name === name);
  if (!ix) throw new Error("IDL missing ix " + name);
  return Buffer.from(ix.discriminator);
}

function u64LE(n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

// VaultState layout: 8-byte Anchor discriminator, then:
//   pool_kind u8, bump u8, vault_bump u8, epoch_zero i64,
//   period_duration_seconds u32, open_period_id u64, ...
// open_period_id starts at offset 8 + 1 + 1 + 1 + 8 + 4 = 23
function decodeVaultState(buf) {
  if (buf.length < 8 + 31) throw new Error("VaultState too small: " + buf.length);
  const o = 8;
  const pool_kind = buf.readUInt8(o + 0);
  const bump = buf.readUInt8(o + 1);
  const vault_bump = buf.readUInt8(o + 2);
  const epoch_zero = buf.readBigInt64LE(o + 3);
  const period_duration_seconds = buf.readUInt32LE(o + 11);
  const open_period_id = buf.readBigUInt64LE(o + 15);
  const open_period_collected = buf.readBigUInt64LE(o + 23);
  return {
    pool_kind, bump, vault_bump, epoch_zero, period_duration_seconds,
    open_period_id, open_period_collected,
  };
}

async function main() {
  const argKind = process.argv[2] !== undefined ? Number(process.argv[2]) : 0;
  if (!Number.isInteger(argKind) || argKind < 0 || argKind > 3) {
    throw new Error("pool_kind must be 0..3, got: " + process.argv[2]);
  }
  const poolKind = argKind;
  const poolName = POOL_NAMES[poolKind];

  const idlPath = path.join(
    os.homedir(),
    "copper-rush-anchor/target/idl/copper_rush_anchor.json",
  );
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8"));
  const caller = loadKeypair(
    path.join(os.homedir(), ".config/solana/id.json"),
  );
  const conn = new Connection(RPC, "confirmed");

  console.log("=== Copper Rush devnet seal_period ===");
  console.log("Program ID:", PROGRAM_ID.toBase58());
  console.log("Caller:    ", caller.publicKey.toBase58());
  console.log("Pool:      ", poolName, "(kind =", poolKind + ")");

  const pre = await conn.getBalance(caller.publicKey);
  console.log("Caller balance:", pre / LAMPORTS_PER_SOL, "SOL");

  const vsPda = pda([Buffer.from("vault_state"), Buffer.from([poolKind])]);
  console.log("vault_state PDA:", vsPda.toBase58());

  const vsInfo = await conn.getAccountInfo(vsPda);
  if (!vsInfo) throw new Error("vault_state not initialized for " + poolName);
  const vs = decodeVaultState(vsInfo.data);
  console.log("  open_period_id:        ", vs.open_period_id.toString());
  console.log("  open_period_collected: ", vs.open_period_collected.toString(), "lamports");
  console.log("  period_duration_seconds:", vs.period_duration_seconds);
  console.log("  epoch_zero:            ", vs.epoch_zero.toString());

  if (vs.period_duration_seconds > 0) {
    const periodEnd = Number(vs.epoch_zero) + (Number(vs.open_period_id) + 1) * vs.period_duration_seconds;
    const now = Math.floor(Date.now() / 1000);
    const ageH = (now - periodEnd) / 3600;
    console.log("  period end (unix):     ", periodEnd, ageH >= 0 ? "(expired " + ageH.toFixed(2) + "h ago)" : "(open " + (-ageH).toFixed(2) + "h left)");
    if (ageH < 0) {
      console.warn("  WARNING: period not yet expired — seal will fail with PeriodNotExpired");
    }
  }

  const expectedOpenPeriodId = vs.open_period_id;
  const pendingPda = pda([
    Buffer.from("pending"),
    Buffer.from([poolKind]),
    u64LE(expectedOpenPeriodId),
  ]);
  console.log("pending_settlement PDA:", pendingPda.toBase58());

  const pendingInfo = await conn.getAccountInfo(pendingPda);
  if (pendingInfo) {
    console.log("  PendingSettlement already exists; data length =", pendingInfo.data.length);
    console.log("  This period was already sealed. Need post_settlement next.");
    return;
  }

  const data = Buffer.concat([
    disc(idl, "seal_period"),
    Buffer.from([poolKind]),
    u64LE(expectedOpenPeriodId),
  ]);
  const ix = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: caller.publicKey, isSigner: true, isWritable: true },
      { pubkey: vsPda, isSigner: false, isWritable: true },
      { pubkey: pendingPda, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });

  console.log("\nSending seal_period...");
  const sig = await sendAndConfirmTransaction(
    conn,
    new Transaction().add(ix),
    [caller],
    { commitment: "confirmed" },
  );
  console.log("OK — sig:", sig);

  const vsAfter = await conn.getAccountInfo(vsPda);
  const vsA = decodeVaultState(vsAfter.data);
  console.log("\n=== After seal ===");
  console.log("  open_period_id:        ", vsA.open_period_id.toString());
  console.log("  open_period_collected: ", vsA.open_period_collected.toString());
  const pendingAfter = await conn.getAccountInfo(pendingPda);
  if (pendingAfter) {
    console.log("  PendingSettlement: OK (" + pendingAfter.data.length + " bytes)");
  } else {
    console.log("  PendingSettlement: not created (branch B — empty period)");
  }
  const post = await conn.getBalance(caller.publicKey);
  console.log("Caller balance after:", post / LAMPORTS_PER_SOL, "SOL  (delta:",
    (post - pre) / LAMPORTS_PER_SOL, "SOL)");
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
