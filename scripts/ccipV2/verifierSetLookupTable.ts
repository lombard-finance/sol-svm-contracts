import { PublicKey } from "@solana/web3.js";
import {
  args,
  poolProgram,
  provider,
  run,
  u64,
  sendOrPopulate,
  usage,
  verifierConfigPDA,
  verifierRemoteChainPDA
} from "./common";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_verifierSetLookupTable <verifier owner> <remote chain selector> <lookup table> [--populate]

    Step 7c (per lane): registers the lane's lookup table on the verifier remote chain config.
    Requires step 5.`;
usage(USAGE);
const a = args(3, USAGE);

const p = provider();
const program = poolProgram(p);
const authority = new PublicKey(a[0]);
const remoteChainSelector = u64(a[1], "remote chain selector");
const table = new PublicKey(a[2]);

run("set_verifier_lookup_table", async () => {
  const ix = await program.methods
    .setVerifierLookupTable(remoteChainSelector, table)
    .accountsPartial({
      verifierConfig: verifierConfigPDA(program.programId),
      authority,
      remoteChainConfig: verifierRemoteChainPDA(remoteChainSelector, program.programId)
    })
    .instruction();
  await sendOrPopulate(p, [ix], authority, "set_verifier_lookup_table");
});
