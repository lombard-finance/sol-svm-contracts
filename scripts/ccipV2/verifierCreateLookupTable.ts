import { AddressLookupTableProgram, PublicKey } from "@solana/web3.js";
import { args, populate, provider, run, sendOrPopulate, usage } from "./common";

const USAGE = `Usage: ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_verifierCreateLookupTable <lookup table authority>

    Step 7a (per lane): creates an empty address lookup table. <lookup table authority> signs
    the extensions in step 7b. ANCHOR_WALLET pays and sends the transaction.

    --populate is not supported. The table address uses a recent slot, and a multisig proposal
    executes too late for it to be valid.`;
usage(USAGE);
const [authorityArg] = args(1, USAGE);

if (populate) {
  console.error("--populate is not supported for lookup table creation. Run without it.");
  process.exit(1);
}

const p = provider();
const authority = new PublicKey(authorityArg);

run("create lookup table", async () => {
  const payer = p.wallet.publicKey;
  const recentSlot = await p.connection.getSlot("finalized");
  const [ix, table] = AddressLookupTableProgram.createLookupTable({ authority, payer, recentSlot });
  console.log("lookup table address:", table.toBase58());
  await sendOrPopulate(p, [ix], payer, "create lookup table");
});
