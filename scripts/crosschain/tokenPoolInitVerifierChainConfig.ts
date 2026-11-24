import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { sendOrPopulate, parseBnArg, parseUintArg, poolStates } from "../utils";
import { LombardTokenPool } from "../../target/types/lombard_token_pool";

// Provide instructions.
if (process.argv.indexOf("--help") > -1) {
  console.log(`Usage: PROGRAM_ID=<token_pool_program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn crosschain_tokenPoolInitVerifierChainConfig <authority> <remote chain selector> <ccip router> <fee usd cents u32> <gas for verification u32> <payload size bytes u32> [--allow-no-pool] [--populate]

    Initializes the verifier's remote chain config for a destination chain. router_signer is derived
    as the router PDA ["ccv_signer", PROGRAM_ID]; <ccip router> must be the router in the pool state.
    With no pool state to validate against, the script refuses unless --allow-no-pool is passed.`);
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
    const remoteChainSelector = parseBnArg(process.argv[3], "remote chain selector");
    const router = new PublicKey(process.argv[4]);
    // router_signer must come from the router the pools use
    const states = await poolStates(program);
    if (states.length === 0 && !process.argv.includes("--allow-no-pool")) {
      throw new Error(
        "no pool state found to validate <ccip router> against. Pass --allow-no-pool to configure anyway."
      );
    }
    for (const state of states) {
      if (!state.config.router.equals(router)) {
        throw new Error(
          `pool for ${state.config.mint.toBase58()} uses router ${state.config.router.toBase58()}, not ${router.toBase58()}`
        );
      }
    }
    const routerSigner = PublicKey.findProgramAddressSync(
      [Buffer.from("ccv_signer"), program.programId.toBuffer()],
      router
    )[0];
    console.log("router signer:", routerSigner.toBase58());
    const chainConfig = {
      routerSigner,
      fee: [parseUintArg(process.argv[5], "fee usd cents", 32)] as [number],
      gasForVerification: [parseUintArg(process.argv[6], "gas for verification", 32)] as [number],
      payloadSizeBytes: parseUintArg(process.argv[7], "payload size bytes", 32)
    };

    const tx = await program.methods
      .initVerifierChainConfig({ remoteChainSelector, chainConfig })
      .accountsPartial({ authority });

    await sendOrPopulate(provider, await tx.instruction(), authority, populate);
  } catch (err) {
    console.error("Error running tokenPoolInitVerifierChainConfig:", err);
    process.exitCode = 1;
  }
})();
