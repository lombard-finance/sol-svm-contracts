import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { LombardTokenPool } from "../../target/types/lombard_token_pool";
import { normalizeForJson } from "../utils";

// Provide instructions.
if (process.argv.indexOf("--help") > -1) {
  console.log(`Usage: PROGRAM_ID=<token_pool_program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn crosschain_tokenPoolObserveState <mint address>

    Prints the pool per-mint state observation (read-only, via simulation).`);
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
    const mint = new PublicKey(process.argv[2]);
    const result = await program.methods.observeState(mint).view();
    console.log(JSON.stringify(normalizeForJson(result), null, 2));
  } catch (err) {
    console.error("Error running tokenPoolObserveState:", err);
    process.exitCode = 1;
  }
})();
