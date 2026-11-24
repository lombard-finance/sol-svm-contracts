import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import {
  args,
  eventAuthorityPDA,
  exists,
  poolChainConfigPDA,
  poolChainConfigV2PDA,
  poolProgram,
  poolStatePDA,
  provider,
  run,
  sendOrPopulate,
  u64,
  uint,
  usage
} from "./common";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_poolSetChainConfigV2 <pool owner> <mint> <remote chain selector> <dest gas overhead> <dest bytes overhead> <finality fee usd cents> <fast finality fee usd cents> [--populate]

    Step 4 (per token, per lane): creates or edits the pool's ChainConfigV2 for a lane.
    allowed_finality_config is zero (wait for finality). ccv_config is empty because the pool
    hardcodes the Lombard verifier and the lane's default CCV. BPS fees are 0. The pool rejects
    other values.

    Example (staging values): ... <owner> <mint> 5009297550715157269 32000 32 50 75`;
usage(USAGE);
const a = args(7, USAGE);

const p = provider();
const program = poolProgram(p);
const authority = new PublicKey(a[0]);
const mint = new PublicKey(a[1]);
const remoteChainSelector = u64(a[2], "remote chain selector");

const params = {
  mint,
  remoteChainSelector,
  allowedFinalityConfig: { flags: 0, blockDepth: 0 },
  tokenTransferFeeConfig: {
    destGasOverhead: { 0: uint(a[3], "dest gas overhead") },
    destBytesOverhead: uint(a[4], "dest bytes overhead"),
    finalityFee: { 0: uint(a[5], "finality fee") },
    fastFinalityFee: { 0: uint(a[6], "fast finality fee") },
    finalityBpsFee: 0,
    fastFinalityBpsFee: 0,
    isEnabled: true
  },
  ccvConfig: {
    thresholdAmount: new anchor.BN(0),
    outboundCcvs: [],
    thresholdOutboundCcvs: [],
    inboundCcvs: [],
    thresholdInboundCcvs: []
  }
};

run("set chain config v2", async () => {
  if (!(await exists(p.connection, poolChainConfigPDA(remoteChainSelector, mint, program.programId)))) {
    throw new Error(
      `no 1.6 chain config for ${mint.toBase58()} on lane ${remoteChainSelector}. Configure the lane first.`
    );
  }
  const chainConfigV2 = poolChainConfigV2PDA(remoteChainSelector, mint, program.programId);
  const accounts = {
    state: poolStatePDA(mint, program.programId),
    chainConfigV2,
    authority,
    eventAuthority: eventAuthorityPDA(program.programId),
    program: program.programId
  };
  const ix = (await exists(p.connection, chainConfigV2))
    ? await program.methods.editChainConfigV2(params).accountsPartial(accounts).instruction()
    : await program.methods.initChainConfigV2(params).accountsPartial(accounts).instruction();
  await sendOrPopulate(p, [ix], authority, "chain config v2");
});
