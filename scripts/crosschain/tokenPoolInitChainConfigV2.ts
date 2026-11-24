import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { sendOrPopulate, readJsonParams, reviveJsonParams } from "../utils";
import { LombardTokenPool } from "../../target/types/lombard_token_pool";

// Provide instructions.
if (process.argv.indexOf("--help") > -1) {
  console.log(`Usage: PROGRAM_ID=<token_pool_program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn crosschain_tokenPoolInitChainConfigV2 <admin> <params json file> [--populate]

    Initializes the CCIP v2 lane config (chain_config_v2) for a mint/remote chain.

    JSON file fields (camelCase, numbers may be plain integers): mint, remoteChainSelector,
    allowedFinalityConfig: { flags, blockDepth }, tokenTransferFeeConfig: { destGasOverhead: [u32],
    destBytesOverhead, finalityFee: [u32], fastFinalityFee: [u32], finalityBpsFee, fastFinalityBpsFee,
    isEnabled }, ccvConfig: { thresholdAmount, outboundCcvs: [], thresholdOutboundCcvs: [],
    inboundCcvs: [], thresholdInboundCcvs: [] }. Pubkeys as base58 strings. u64 fields
    (remoteChainSelector, thresholdAmount) should be quoted decimal strings to avoid JSON
    number precision loss; narrower integer fields may stay plain numbers.`);
  process.exit(0);
}

const provider = anchor.AnchorProvider.env();
anchor.setProvider(provider);

// Check for program ID match.
if (!process.env.PROGRAM_ID) {
  console.error("no program Id set");
  process.exit(1);
}
// The IDL address is replaced with PROGRAM_ID so one build serves every environment
const program = new anchor.Program(
  { ...require("../../target/idl/lombard_token_pool.json"), address: process.env.PROGRAM_ID },
  provider
) as anchor.Program<LombardTokenPool>;

// If the populate flag is passed, we return the bytes instead of sending.
let populate = process.argv.includes("--populate");

void (async () => {
  try {
    const admin = new PublicKey(process.argv[2]);
    const params = reviveJsonParams(readJsonParams(process.argv[3])) as Parameters<
      typeof program.methods.initChainConfigV2
    >[0];

    const tx = await program.methods.initChainConfigV2(params).accountsPartial({ authority: admin });

    await sendOrPopulate(provider, await tx.instruction(), admin, populate);
  } catch (err) {
    console.error("Error running tokenPoolInitChainConfigV2:", err);
    process.exitCode = 1;
  }
})();
