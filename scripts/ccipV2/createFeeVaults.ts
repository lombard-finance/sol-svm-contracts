import { PublicKey, TransactionInstruction, SystemProgram } from "@solana/web3.js";
import {
  ATA_PROGRAM,
  ROUTER_CONFIG_SEED,
  WRAPPED_SOL,
  args,
  ata,
  exists,
  feeVaultPDA,
  pda,
  poolProgram,
  poolStatePDA,
  populate,
  provider,
  routerProgram,
  run,
  sendOrPopulate,
  usage
} from "./common";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_createFeeVaults <comma-separated pool mints> [<fee token mint> ...] [--populate]

    Creates the fee vault token accounts for CCIP 2.0 fees, per fee token:
      verifier   owner PDA ["fee_vault"]
      each mint  owner PDA ["fee_vault", mint]
    Fee tokens default to wSOL and the router's LINK mint. Anyone can run this. ANCHOR_WALLET pays.`;
usage(USAGE);
const a = args(1, USAGE);

const p = provider();
const program = poolProgram(p);
const mints = a[0].split(",").map(m => new PublicKey(m));

run("create fee vaults", async () => {
  let feeTokens = a.slice(1).map(m => new PublicKey(m));
  if (feeTokens.length === 0) {
    const router = (await program.account.state.fetch(poolStatePDA(mints[0], program.programId))).config.router;
    const link = (await routerProgram(p, router).account.config.fetch(pda([ROUTER_CONFIG_SEED], router))).linkTokenMint;
    feeTokens = [WRAPPED_SOL, link].filter(m => !m.equals(PublicKey.default));
  }
  const payer = p.wallet.publicKey;
  const owners = [
    { label: "verifier", owner: feeVaultPDA(program.programId) },
    ...mints.map(m => ({ label: `pool ${m.toBase58()}`, owner: feeVaultPDA(program.programId, m) }))
  ];
  const ixs: TransactionInstruction[] = [];
  for (const feeToken of feeTokens) {
    const info = await p.connection.getAccountInfo(feeToken);
    if (!info) throw new Error(`fee token ${feeToken.toBase58()} not found`);
    const tokenProgram = info.owner;
    for (const { label, owner } of owners) {
      const vault = ata(owner, feeToken, tokenProgram);
      if (await exists(p.connection, vault)) {
        console.log(`${label} ${feeToken.toBase58()} vault ${vault.toBase58()} exists`);
        continue;
      }
      console.log(`${label} ${feeToken.toBase58()} vault ${vault.toBase58()} will be created`);
      // CreateIdempotent (1)
      ixs.push(
        new TransactionInstruction({
          programId: ATA_PROGRAM,
          keys: [
            { pubkey: payer, isSigner: true, isWritable: true },
            { pubkey: vault, isSigner: false, isWritable: true },
            { pubkey: owner, isSigner: false, isWritable: false },
            { pubkey: feeToken, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            { pubkey: tokenProgram, isSigner: false, isWritable: false }
          ],
          data: Buffer.from([1])
        })
      );
    }
  }
  if (populate) console.log("note: fee vault creation does not need the multisig");
  await sendOrPopulate(p, ixs, payer, "create fee vaults");
});
