import { PublicKey } from "@solana/web3.js";
import {
  args,
  ccvSignerPDA,
  exists,
  poolProgram,
  poolStates,
  provider,
  run,
  sendOrPopulate,
  u64,
  uint,
  usage,
  verifierConfigPDA,
  verifierRemoteChainPDA
} from "./common";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_verifierSetChainConfig <verifier owner> <ccip router> <remote chain selector> <fee usd cents> <gas for verification> <payload size bytes> [--populate]

    Step 5 (per lane): creates or edits the verifier's remote chain config. router_signer is the
    router PDA ["ccv_signer", PROGRAM_ID]. <ccip router> must be the router in the pool state.

    Example (staging values): ... <owner> <router> 5009297550715157269 45 350000 320`;
usage(USAGE);
const a = args(6, USAGE);

const p = provider();
const program = poolProgram(p);
const authority = new PublicKey(a[0]);
const router = new PublicKey(a[1]);
const remoteChainSelector = u64(a[2], "remote chain selector");

const params = {
  remoteChainSelector,
  chainConfig: {
    routerSigner: ccvSignerPDA(program.programId, router),
    fee: { 0: uint(a[3], "fee") },
    gasForVerification: { 0: uint(a[4], "gas for verification") },
    payloadSizeBytes: uint(a[5], "payload size bytes")
  }
};

run("verifier chain config", async () => {
  // router_signer must come from the router the pools use.
  for (const state of await poolStates(program)) {
    if (!state.config.router.equals(router)) {
      throw new Error(
        `pool for ${state.config.mint.toBase58()} uses router ${state.config.router.toBase58()}, not ${router.toBase58()}`
      );
    }
  }
  const remoteChainConfig = verifierRemoteChainPDA(remoteChainSelector, program.programId);
  console.log(`router signer: ${params.chainConfig.routerSigner.toBase58()}`);
  const accounts = { verifierConfig: verifierConfigPDA(program.programId), authority, remoteChainConfig };
  const ix = (await exists(p.connection, remoteChainConfig))
    ? await program.methods.editVerifierChainConfig(params).accountsPartial(accounts).instruction()
    : await program.methods.initVerifierChainConfig(params).accountsPartial(accounts).instruction();
  await sendOrPopulate(p, [ix], authority, "verifier chain config");
});
