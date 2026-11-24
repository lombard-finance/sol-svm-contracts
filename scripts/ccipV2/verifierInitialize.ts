import {
  args,
  poolProgram,
  programDataPDA,
  provider,
  run,
  sendOrPopulate,
  usage,
  verifierConfigPDA,
  verifierStorageLocationsPDA
} from "./common";
import { PublicKey } from "@solana/web3.js";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_verifierInitialize <upgrade authority> [--populate]

    Step 3: initializes the verifier. Migrates the 1.6 global config PDA ("config") to the
    VerifierConfig, or creates it, and creates the storage locations PDA. The upgrade authority
    signs and becomes the verifier owner, storage location admin and allowlist admin. Run once
    per program.`;
usage(USAGE);
const [authorityArg] = args(1, USAGE);

const p = provider();
const program = poolProgram(p);
const authority = new PublicKey(authorityArg);

run("initialize_verifier", async () => {
  const verifierConfig = verifierConfigPDA(program.programId);
  const info = await p.connection.getAccountInfo(verifierConfig);
  if (info && info.owner.equals(program.programId)) {
    try {
      const cfg = await program.account.verifierConfig.fetch(verifierConfig);
      console.log(`verifier already initialized, owner ${cfg.owner.toBase58()}`);
      return;
    } catch (err) {
      // Proceed only if the account is the legacy PoolConfig, mirroring the on-chain migration check.
      const legacy = program.idl.accounts.find(a => a.name === "poolConfig");
      if (!legacy || !info.data.subarray(0, 8).equals(Buffer.from(legacy.discriminator))) throw err;
      console.log(`found legacy 1.6 config ${verifierConfig.toBase58()} (${info.data.length} bytes), migrating it`);
    }
  }
  const ix = await program.methods
    .initializeVerifier()
    .accountsPartial({
      verifierConfig,
      verifierStorageLocations: verifierStorageLocationsPDA(program.programId),
      authority,
      program: program.programId,
      programData: programDataPDA(program.programId)
    })
    .instruction();
  await sendOrPopulate(p, [ix], authority, "initialize_verifier");
});
