const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  Connection, Keypair, PublicKey, SystemProgram,
  TransactionInstruction, Transaction,
  sendAndConfirmTransaction,
  LAMPORTS_PER_SOL,
} = require('@solana/web3.js');

// ---------------------------------------------------------------------------
// Program ID resolution (Option B per launch-simple plan):
//   1. If env var PROGRAM_ID is set, use it (after PublicKey validation).
//   2. Otherwise fall back to the address embedded in the IDL.
//   3. If neither source yields a valid pubkey, exit with a clear error.
// This removes the old hardcoded pubkey so init_devnet.js can target either
// the old devnet program or the new launch-simple program without source edits.
// ---------------------------------------------------------------------------
const IDL_PATH = path.join(
  os.homedir(),
  'copper-rush-anchor/target/idl/copper_rush_anchor.json',
);

function loadIdl() {
  try {
    return JSON.parse(fs.readFileSync(IDL_PATH, 'utf8'));
  } catch (e) {
    console.error('FATAL: cannot read IDL at', IDL_PATH);
    console.error('  Run "anchor build" first, or set env PROGRAM_ID and ensure the IDL exists.');
    console.error('  ' + e.message);
    process.exit(1);
  }
}

function resolveProgramId(idl) {
  const envValue = process.env.PROGRAM_ID;
  if (envValue && envValue.trim()) {
    const trimmed = envValue.trim();
    let pk;
    try {
      pk = new PublicKey(trimmed);
    } catch (e) {
      console.error('FATAL: env PROGRAM_ID is not a valid PublicKey:', JSON.stringify(envValue));
      console.error('  ' + e.message);
      process.exit(1);
    }
    console.log('[init] Program ID source: env PROGRAM_ID');
    console.log('[init] Program ID:       ', pk.toBase58());
    return pk;
  }

  // Anchor 1.0 stores the program address at the top level as "address";
  // older Anchor versions use "metadata.address". Support both.
  const addr = (idl && idl.address) || (idl && idl.metadata && idl.metadata.address);
  if (!addr) {
    console.error('FATAL: IDL has no top-level "address" nor "metadata.address" field.');
    console.error('  IDL path:', IDL_PATH);
    console.error('  Either set env PROGRAM_ID=<pubkey> or rebuild IDL with "anchor build".');
    process.exit(1);
  }

  let pk;
  try {
    pk = new PublicKey(addr);
  } catch (e) {
    console.error('FATAL: IDL address is not a valid PublicKey:', JSON.stringify(addr));
    console.error('  ' + e.message);
    process.exit(1);
  }
  console.log('[init] Program ID source: IDL ' + IDL_PATH);
  console.log('[init] Program ID:       ', pk.toBase58());
  return pk;
}

const idl = loadIdl();
const PROGRAM_ID = resolveProgramId(idl);

const BPF_LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const RPC = 'https://api.devnet.solana.com';

const TREASURY = new PublicKey('6CzmSfWPsy4wj3QBQ1jH8CJVULeHQRXbmK6fNPCX5V65');
const DEV      = new PublicKey('HaAShEiX69acKB56FEFHMrC3zJfuc5d2AXFuJVR6i2YS');
const BURN     = new PublicKey('Euarr1Pu3LMPWgZRcwUYEcjwfE6FzJ5W5wsN8Wm6AD39');
const ENTRY_FEE_LAMPORTS = 10_000_000n;

const POOLS = [
  { kind: 0, name: 'DAILY' },
  { kind: 1, name: 'WEEKLY' },
  { kind: 2, name: 'MONTHLY' },
  { kind: 3, name: 'JACKPOT' },
];

function loadKeypair(p) {
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

function pda(seeds) {
  return PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
}

function programDataAddress() {
  return PublicKey.findProgramAddressSync(
    [PROGRAM_ID.toBuffer()],
    BPF_LOADER_UPGRADEABLE,
  )[0];
}

function disc(idl, name) {
  const ix = idl.instructions.find((i) => i.name === name);
  if (!ix) throw new Error('IDL missing ix ' + name);
  return Buffer.from(ix.discriminator);
}

function u64LE(n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

async function main() {
  const admin = loadKeypair(
    path.join(os.homedir(), '.config/solana/id.json'),
  );
  const conn = new Connection(RPC, 'confirmed');

  console.log('=== Copper Rush devnet init ===');
  console.log('Program ID:    ', PROGRAM_ID.toBase58());
  console.log('Admin / signer:', admin.publicKey.toBase58());
  console.log('Treasury:      ', TREASURY.toBase58());
  console.log('Dev:           ', DEV.toBase58());
  console.log('Burn:          ', BURN.toBase58());
  console.log(
    'Entry fee:     ',
    ENTRY_FEE_LAMPORTS.toString(),
    'lamports  (',
    Number(ENTRY_FEE_LAMPORTS) / LAMPORTS_PER_SOL,
    'SOL )',
  );

  const pre = await conn.getBalance(admin.publicKey);
  console.log('Admin balance: ', pre / LAMPORTS_PER_SOL, 'SOL');

  const configPda = pda([Buffer.from('config')]);
  const programDataPda = programDataAddress();
  console.log('config PDA:    ', configPda.toBase58());
  console.log('programData:   ', programDataPda.toBase58());

  // ---- 1. init_config ----
  console.log('\n--- init_config ---');
  const cfgInfo = await conn.getAccountInfo(configPda);
  if (cfgInfo) {
    console.log('  Already initialized; data length =', cfgInfo.data.length);
  } else {
    const data = Buffer.concat([
      disc(idl, 'init_config'),
      admin.publicKey.toBuffer(),
      TREASURY.toBuffer(),
      DEV.toBuffer(),
      BURN.toBuffer(),
      u64LE(ENTRY_FEE_LAMPORTS),
    ]);
    const ix = new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: admin.publicKey, isSigner: true, isWritable: true },
        { pubkey: programDataPda, isSigner: false, isWritable: false },
        { pubkey: configPda, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });
    const sig = await sendAndConfirmTransaction(
      conn,
      new Transaction().add(ix),
      [admin],
      { commitment: 'confirmed' },
    );
    console.log('  OK - sig:', sig);
  }

  // ---- 2. init_pool x 4 ----
  for (const p of POOLS) {
    console.log('\n--- init_pool(' + p.name + '=' + p.kind + ') ---');
    const vsPda = pda([Buffer.from('vault_state'), Buffer.from([p.kind])]);
    const vaultPda = pda([Buffer.from('vault'), Buffer.from([p.kind])]);
    console.log('  vault_state PDA:', vsPda.toBase58());
    console.log('  vault PDA:      ', vaultPda.toBase58());
    const vsInfo = await conn.getAccountInfo(vsPda);
    if (vsInfo) {
      console.log('  Already initialized; data length =', vsInfo.data.length);
      continue;
    }
    const data = Buffer.concat([disc(idl, 'init_pool'), Buffer.from([p.kind])]);
    const ix = new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: admin.publicKey, isSigner: true, isWritable: true },
        { pubkey: configPda, isSigner: false, isWritable: false },
        { pubkey: vsPda, isSigner: false, isWritable: true },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });
    const sig = await sendAndConfirmTransaction(
      conn,
      new Transaction().add(ix),
      [admin],
      { commitment: 'confirmed' },
    );
    console.log('  OK - sig:', sig);
  }

  // ---- 3. Verify ----
  console.log('\n=== Verification ===');
  const cfg = await conn.getAccountInfo(configPda);
  console.log(
    'Config:',
    cfg
      ? 'OK (' + cfg.data.length + ' bytes, owner ' + cfg.owner.toBase58() + ')'
      : 'MISSING',
  );
  for (const p of POOLS) {
    const vsPda = pda([Buffer.from('vault_state'), Buffer.from([p.kind])]);
    const vaultPda = pda([Buffer.from('vault'), Buffer.from([p.kind])]);
    const vs = await conn.getAccountInfo(vsPda);
    const v = await conn.getAccountInfo(vaultPda);
    const vsStr = vs ? 'OK (' + vs.data.length + 'B)' : 'MISSING';
    const vStr = v
      ? 'OK (' + v.lamports + ' lamports, owner ' + v.owner.toBase58() + ')'
      : 'MISSING';
    console.log(
      'Pool ' + p.name.padEnd(8) + ': vault_state ' + vsStr + ' | vault ' + vStr,
    );
  }
  const post = await conn.getBalance(admin.publicKey);
  console.log(
    '\nAdmin balance after:',
    post / LAMPORTS_PER_SOL,
    'SOL  (delta:',
    (post - pre) / LAMPORTS_PER_SOL,
    'SOL)',
  );
}

main().catch((e) => {
  console.error('FATAL:', e);
  process.exit(1);
});
