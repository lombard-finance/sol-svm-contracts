import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { LombardTokenPool } from "../../target/types/lombard_token_pool";
import { normalizeForJson } from "../utils";

// Provide instructions.
if (process.argv.indexOf("--help") > -1) {
  console.log(`Usage: PROGRAM_ID=<token_pool_program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn crosschain_tokenPoolGetPoolFee <remote chain selector> <amount> <local token mint> <fee token mint> <finality flags u16> <finality block depth u16> [token args hex]

    Quotes the pool fee for a transfer (read-only, via simulation).`);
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

void (async () => {
  try {
    const remoteChainSelector = new anchor.BN(process.argv[2]);
    const amount = new anchor.BN(process.argv[3]);
    const localToken = new PublicKey(process.argv[4]);
    const feeToken = new PublicKey(process.argv[5]);
    const requestedFinalityConfig = { flags: Number(process.argv[6]), blockDepth: Number(process.argv[7]) };
    const tokenArgs = Buffer.from((process.argv[8] ?? "").replace(/^0x/, ""), "hex");

    const result = await program.methods
      .getPoolFee({ remoteChainSelector, amount, localToken, feeToken, requestedFinalityConfig, tokenArgs })
      .view();
    console.log(JSON.stringify(normalizeForJson(result), null, 2));
  } catch (err) {
    console.error("Error running tokenPoolGetPoolFee:", err);
    process.exitCode = 1;
  }
})();
