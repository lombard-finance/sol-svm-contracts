import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { sendOrPopulate } from "../utils";
import { LombardTokenPool } from "../../target/types/lombard_token_pool";

// Provide instructions.
if (process.argv.indexOf("--help") > -1) {
  console.log(`Usage: PROGRAM_ID=<token_pool_program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn crosschain_tokenPoolSetVerifierSupportedTokens <authority> <set token[:localAdapter]...> -- <remove token...> [--populate]

    Sets/removes verifier supported tokens; entries before '--' are set (token or token:localAdapter), after are removed.`);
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
    const rest = process.argv.slice(3).filter(a => a !== "--populate");
    const sep = rest.indexOf("--");
    const setPart = sep === -1 ? rest : rest.slice(0, sep);
    const removePart = sep === -1 ? [] : rest.slice(sep + 1);
    const tokensToSet = setPart.map(pair => {
      const [t, a] = pair.split(":");
      return { localToken: new PublicKey(t), localAdapter: a ? new PublicKey(a) : null };
    });
    const tokensToRemove = removePart.map(t => new PublicKey(t));

    const tx = await program.methods
      .setVerifierSupportedTokens(tokensToRemove, tokensToSet)
      .accountsPartial({ authority });

    await sendOrPopulate(provider, await tx.instruction(), authority, populate);
  } catch (err) {
    console.error("Error running tokenPoolSetVerifierSupportedTokens:", err);
    process.exitCode = 1;
  }
})();
