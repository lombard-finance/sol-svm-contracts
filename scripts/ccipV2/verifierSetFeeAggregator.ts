import { PublicKey } from "@solana/web3.js";
import { args, poolProgram, provider, run, sendOrPopulate, usage, verifierConfigPDA } from "./common";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_verifierSetFeeAggregator <verifier owner> <fee aggregator> [--populate]

    Sets the account that receives the verifier's fees. withdraw_verifier_fee_tokens pays into
    the fee aggregator's ATA. It is unset after initialize_verifier.`;
usage(USAGE);
const a = args(2, USAGE);

const p = provider();
const program = poolProgram(p);
const authority = new PublicKey(a[0]);
const feeAggregator = new PublicKey(a[1]);

run("set_verifier_fee_aggregator", async () => {
  const ix = await program.methods
    .setVerifierFeeAggregator(feeAggregator)
    .accountsPartial({ verifierConfig: verifierConfigPDA(program.programId), authority })
    .instruction();
  await sendOrPopulate(p, [ix], authority, "set_verifier_fee_aggregator");
});
