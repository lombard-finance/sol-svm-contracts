import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { sendOrPopulate } from "../utils";
import { LombardTokenPool } from "../../target/types/lombard_token_pool";

// Provide instructions.
if (process.argv.indexOf("--help") > -1) {
  console.log(`Usage: PROGRAM_ID=<token_pool_program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn crosschain_tokenPoolSetVerifierLookupTable <authority> <remote chain selector> <lookup table | none> [--populate]

    Sets (or clears with 'none') the address lookup table for a verifier destination chain.`);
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
    const authority = new PublicKey(process.argv[2]);
    const remoteChainSelector = new anchor.BN(process.argv[3]);
    const lookupTable = process.argv[4].toLowerCase() === "none" ? null : new PublicKey(process.argv[4]);

    const tx = await program.methods
      .setVerifierLookupTable(remoteChainSelector, lookupTable)
      .accountsPartial({ authority });

    await sendOrPopulate(provider, await tx.instruction(), authority, populate);
  } catch (err) {
    console.error("Error running tokenPoolSetVerifierLookupTable:", err);
    process.exitCode = 1;
  }
})();
