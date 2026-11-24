import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { sendOrPopulate, parseBooleanArg } from "../utils";
import { LombardTokenPool } from "../../target/types/lombard_token_pool";

// Provide instructions.
if (process.argv.indexOf("--help") > -1) {
  console.log(`Usage: PROGRAM_ID=<token_pool_program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn crosschain_tokenPoolSetChainConfigOverrideRateLimit <admin> <mint address> <remote chain selector> <in enabled> <in capacity> <in rate> <out enabled> <out capacity> <out rate> [--populate]

    Updates the rate limits of an existing FTF chain config override.`);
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
    const remoteChainSelector = new anchor.BN(process.argv[4]);
    const inbound = {
      enabled: parseBooleanArg(process.argv[5], "inbound enabled"),
      capacity: new anchor.BN(process.argv[6]),
      rate: new anchor.BN(process.argv[7])
    };
    const outbound = {
      enabled: parseBooleanArg(process.argv[8], "outbound enabled"),
      capacity: new anchor.BN(process.argv[9]),
      rate: new anchor.BN(process.argv[10])
    };

    const tx = await program.methods
      .setChainConfigOverrideRateLimit({ remoteChainSelector, mint, overrideType: { ftf: {} }, inbound, outbound })
      .accountsPartial({ authority: admin });

    await sendOrPopulate(provider, await tx.instruction(), admin, populate);
  } catch (err) {
    console.error("Error running tokenPoolSetChainConfigOverrideRateLimit:", err);
    process.exitCode = 1;
  }
})();
