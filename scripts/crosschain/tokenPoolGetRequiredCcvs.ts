import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { LombardTokenPool } from "../../target/types/lombard_token_pool";
import { normalizeForJson } from "../utils";

// Provide instructions.
if (process.argv.indexOf("--help") > -1) {
  console.log(`Usage: PROGRAM_ID=<token_pool_program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn crosschain_tokenPoolGetRequiredCcvs <remote chain selector> <amount u256 decimal> <local token mint> <direction inbound|outbound> <finality flags u16> <finality block depth u16>

    Lists the CCVs required for a transfer (read-only, via simulation).`);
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
    const beBytes = Array.from(new anchor.BN(process.argv[3]).toArrayLike(Buffer, "be", 32));
    const localToken = new PublicKey(process.argv[4]);
    const directionArg = (process.argv[5] ?? "").toLowerCase();
    if (directionArg !== "inbound" && directionArg !== "outbound") {
      throw new Error(`direction must be inbound or outbound, got: ${process.argv[5]}`);
    }
    const direction: { inbound: Record<string, never> } | { outbound: Record<string, never> } =
      directionArg === "inbound" ? { inbound: {} } : { outbound: {} };
    const requestedFinalityConfig = { flags: Number(process.argv[6]), blockDepth: Number(process.argv[7]) };

    const result = await program.methods
      .getRequiredCcvs({ remoteChainSelector, amount: { beBytes }, localToken, direction, requestedFinalityConfig })
      .view();
    console.log(JSON.stringify(normalizeForJson(result), null, 2));
  } catch (err) {
    console.error("Error running tokenPoolGetRequiredCcvs:", err);
    process.exitCode = 1;
  }
})();
