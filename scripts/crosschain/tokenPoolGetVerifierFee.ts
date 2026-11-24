import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { LombardTokenPool } from "../../target/types/lombard_token_pool";
import { normalizeForJson, readJsonParams } from "../utils";

// Provide instructions.
if (process.argv.indexOf("--help") > -1) {
  console.log(`Usage: PROGRAM_ID=<token_pool_program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn crosschain_tokenPoolGetVerifierFee <params json file>

    Quotes the verifier fee for a message (read-only, via simulation). JSON fields: destChainSelector,\n    message: { receiver hex, data hex, tokenAmounts: [{token, amount}], feeToken, extraArgs hex },\n    extraArgs hex, finality: { flags, blockDepth }. u64 fields (destChainSelector, amount) should be\n    quoted decimal strings; plain integers are accepted only while they fit in a double exactly.`);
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
    type VerifierFeeParamsFile = {
      destChainSelector: string | number;
      message: {
        receiver: string;
        data: string;
        tokenAmounts?: { token: string; amount: string | number }[];
        feeToken: string;
        extraArgs: string;
      };
      extraArgs: string;
      finality: { flags: string | number; blockDepth: string | number };
    };
    const raw = readJsonParams(process.argv[2]) as VerifierFeeParamsFile;
    const hexb = (s: string) => Buffer.from((s ?? "").replace(/^0x/, ""), "hex");
    // Quoted decimal strings keep u64 precision; JSON numbers are safe only up to 2^53
    const bnField = (v: string | number, name: string): anchor.BN => {
      if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return new anchor.BN(v);
      if (typeof v === "string" && /^\d+$/.test(v)) return new anchor.BN(v);
      throw new Error(`${name} must be a decimal string or exactly-representable unsigned integer, got: ${v}`);
    };
    const destChainSelector = bnField(raw.destChainSelector, "destChainSelector");
    const params = {
      destChainSelector,
      message: {
        receiver: hexb(raw.message.receiver),
        data: hexb(raw.message.data),
        tokenAmounts: (raw.message.tokenAmounts ?? []).map((t: { token: string; amount: string | number }) => ({
          token: new PublicKey(t.token),
          amount: bnField(t.amount, "tokenAmounts.amount")
        })),
        feeToken: new PublicKey(raw.message.feeToken),
        extraArgs: hexb(raw.message.extraArgs)
      },
      extraArgs: hexb(raw.extraArgs),
      finality: { flags: Number(raw.finality.flags), blockDepth: Number(raw.finality.blockDepth) }
    };
    // get_verifier_fee requires authority == remote_chain_config.admin_config.router_signer;
    // simulation runs with sigVerify off, so passing the PDA as the signer account suffices
    const remoteChainConfigPDA = PublicKey.findProgramAddressSync(
      [Buffer.from("lombard_verifier_remote_chain"), destChainSelector.toBuffer("le", 8)],
      program.programId
    )[0];
    const remoteChainConfig = await program.account.verifierRemoteChainConfig.fetch(remoteChainConfigPDA);
    const result = await program.methods
      .getVerifierFee(params)
      .accountsPartial({
        authority: remoteChainConfig.adminConfig.routerSigner,
        remoteChainConfig: remoteChainConfigPDA
      })
      .view();
    console.log(JSON.stringify(normalizeForJson(result), null, 2));
  } catch (err) {
    console.error("Error running tokenPoolGetVerifierFee:", err);
    process.exitCode = 1;
  }
})();
