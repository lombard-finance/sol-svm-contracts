import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { sendOrPopulate, parseBytes32Arg, parseLombardChainIdArg, poolStates } from "../utils";
import { LombardTokenPool } from "../../target/types/lombard_token_pool";

// Provide instructions.
if (process.argv.indexOf("--help") > -1) {
  console.log(`Usage: PROGRAM_ID=<token_pool_program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn crosschain_tokenPoolSetVerifierPath <authority> <remote chain selector> <lombard chain id> <allowed caller hex> <remote bridge sender hex> [--populate]

    Sets the verifier path (Lombard chain id, allowed caller, remote bridge sender) for a destination chain.
    The Lombard chain id is decimal (1 for Ethereum) or a 0x-prefixed bytes32; it is checked against
    each pool's 1.6 lane config. Hex addresses of up to 32 bytes are left-padded to bytes32.`);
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
    const lChainId = parseLombardChainIdArg(process.argv[4], "lombard chain id");
    const allowedCaller = parseBytes32Arg(process.argv[5], "allowed caller");
    const remoteBridgeSender = parseBytes32Arg(process.argv[6], "remote bridge sender");

    // Bridge/mailbox PDAs use the Lombard chain id: check it against each pool's 1.6 lane config
    let checked = 0;
    for (const state of await poolStates(program)) {
      const chainConfigPDA = PublicKey.findProgramAddressSync(
        [
          Buffer.from("ccip_tokenpool_chainconfig"),
          remoteChainSelector.toBuffer("le", 8),
          state.config.mint.toBuffer()
        ],
        program.programId
      )[0];
      const chainConfig = await program.account.chainConfig.fetchNullable(chainConfigPDA);
      if (!chainConfig) continue;
      const poolChainId = Buffer.from(chainConfig.bridge.destinationChainId).toString("hex");
      if (poolChainId !== Buffer.from(lChainId).toString("hex")) {
        throw new Error(
          `lombard chain id 0x${Buffer.from(lChainId).toString(
            "hex"
          )} does not match 0x${poolChainId} in the lane config of ${state.config.mint.toBase58()}`
        );
      }
      checked++;
    }
    if (checked === 0)
      console.log(`warning: no 1.6 lane config for selector ${remoteChainSelector}; lombard chain id not checked`);

    const tx = await program.methods
      .setVerifierPath(remoteChainSelector, lChainId, allowedCaller, remoteBridgeSender)
      .accountsPartial({ authority });

    await sendOrPopulate(provider, await tx.instruction(), authority, populate);
  } catch (err) {
    console.error("Error running tokenPoolSetVerifierPath:", err);
    process.exitCode = 1;
  }
})();
