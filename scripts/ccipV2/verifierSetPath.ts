import { PublicKey } from "@solana/web3.js";
import {
  args,
  bytes32,
  hex,
  lombardChainId,
  poolChainConfigPDA,
  poolProgram,
  poolStates,
  provider,
  run,
  u64,
  sendOrPopulate,
  usage,
  verifierConfigPDA,
  verifierRemoteChainPDA
} from "./common";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_verifierSetPath <verifier owner> <remote chain selector> <lombard chain id> <allowed caller> <remote bridge sender> [--populate]

    Step 6 (per lane): sets the verifier's Lombard bridge path for a lane. Requires step 5.
      lombard chain id      decimal (1 for Ethereum) or a 0x-prefixed bytes32. Must match the
                            pools' 1.6 config for the lane.
      allowed caller        hex address allowed to call the bridge on the destination chain
                            (Solana as source)
      remote bridge sender  hex address that called the bridge on the source chain (Solana as
                            destination)`;
usage(USAGE);
const a = args(5, USAGE);

const p = provider();
const program = poolProgram(p);
const authority = new PublicKey(a[0]);
const remoteChainSelector = u64(a[1], "remote chain selector");
const lChainId = lombardChainId(a[2]);
const allowedCaller = bytes32(a[3]);
const remoteBridgeSender = bytes32(a[4]);

run("set_verifier_path", async () => {
  // Bridge and mailbox PDAs use the Lombard chain ID. Check it against each pool's 1.6 lane config.
  let checked = 0;
  for (const state of await poolStates(program)) {
    const mint = state.config.mint;
    const chainConfig = await program.account.chainConfig.fetchNullable(
      poolChainConfigPDA(remoteChainSelector, mint, program.programId)
    );
    if (!chainConfig) continue;
    const poolChainId = chainConfig.bridge.destinationChainId;
    if (hex(poolChainId) !== hex(lChainId)) {
      throw new Error(
        `l_chain_id ${hex(lChainId)} does not match ${hex(poolChainId)} in the 1.6 config of ${mint.toBase58()}`
      );
    }
    checked++;
  }
  if (checked === 0) console.log(`warning: no 1.6 config for lane ${remoteChainSelector}. l_chain_id not checked.`);
  console.log(
    `l_chain_id ${hex(lChainId)}\nallowed_caller ${hex(allowedCaller)}\nremote_bridge_sender ${hex(remoteBridgeSender)}`
  );
  const ix = await program.methods
    .setVerifierPath(remoteChainSelector, lChainId, allowedCaller, remoteBridgeSender)
    .accountsPartial({
      verifierConfig: verifierConfigPDA(program.programId),
      authority,
      remoteChainConfig: verifierRemoteChainPDA(remoteChainSelector, program.programId)
    })
    .instruction();
  await sendOrPopulate(p, [ix], authority, "set_verifier_path");
});
