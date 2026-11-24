import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { sendOrPopulate } from "../utils";
import { LombardTokenPool } from "../../target/types/lombard_token_pool";

// Provide instructions.
if (process.argv.indexOf("--help") > -1) {
  console.log(`Usage: PROGRAM_ID=<token_pool_program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn crosschain_tokenPoolEditChainRemoteConfigLombard <admin> <mint address> <remote chain selector> <destination chain id hex32> <destination caller hex32> [--populate]

    Updates the Lombard-specific lane fields (destination chain id / destination caller) of an existing chain config.`);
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
    const mint = new PublicKey(process.argv[3]);
    const chainSelector = new anchor.BN(process.argv[4]);
    const destinationChainId = Array.from(Buffer.from(process.argv[5].replace(/^0x/, ""), "hex"));
    const destinationCaller = Array.from(Buffer.from(process.argv[6].replace(/^0x/, ""), "hex"));
    if (destinationChainId.length !== 32 || destinationCaller.length !== 32) {
      throw new Error("destination chain id and destination caller must be 32-byte hex strings");
    }

    const tx = await program.methods
      .editChainRemoteConfigLombard(chainSelector, mint, { destinationChainId, destinationCaller })
      .accountsPartial({ authority: admin });

    await sendOrPopulate(provider, await tx.instruction(), admin, populate);
  } catch (err) {
    console.error("Error running tokenPoolEditChainRemoteConfigLombard:", err);
    process.exitCode = 1;
  }
})();
