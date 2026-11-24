import { PublicKey } from "@solana/web3.js";
import { args, poolProgram, provider, run, sendOrPopulate, usage, verifierConfigPDA } from "./common";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_verifierSetSupportedTokens <verifier owner> <mint> [<mint> ...] [--populate]

    Step 8: adds the given mints to the verifier's supported tokens (local_adapter = None).
    Mints that are already supported are skipped.`;
usage(USAGE);
const a = args(2, USAGE);

const p = provider();
const program = poolProgram(p);
const authority = new PublicKey(a[0]);
const mints = a.slice(1).map(m => new PublicKey(m));

run("set_verifier_supported_tokens", async () => {
  const verifierConfig = verifierConfigPDA(program.programId);
  const cfg = await program.account.verifierConfig.fetch(verifierConfig);
  const missing = mints.filter(m => !cfg.supportedTokens.some(t => t.localToken.equals(m)));
  if (missing.length === 0) {
    console.log("all mints already supported");
    return;
  }
  const ix = await program.methods
    .setVerifierSupportedTokens(
      [],
      missing.map(localToken => ({ localToken, localAdapter: null }))
    )
    .accountsPartial({ verifierConfig, authority })
    .instruction();
  await sendOrPopulate(p, [ix], authority, "set_verifier_supported_tokens");
});
