import {
  args,
  exists,
  poolConfigPDA,
  poolProgram,
  programDataPDA,
  provider,
  run,
  sendOrPopulate,
  usage
} from "./common";
import { PublicKey } from "@solana/web3.js";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_poolInitGlobalConfig <upgrade authority> [--populate]

    Step 2: initializes the pool's 2.0 global config PDA ("lombard_pool_config"). The upgrade
    authority signs. Run once per program.`;
usage(USAGE);
const [authorityArg] = args(1, USAGE);

const p = provider();
const program = poolProgram(p);
const authority = new PublicKey(authorityArg);

run("init_global_config", async () => {
  const config = poolConfigPDA(program.programId);
  if (await exists(p.connection, config)) {
    console.log(`pool global config ${config.toBase58()} already initialized`);
    return;
  }
  const ix = await program.methods
    .initGlobalConfig()
    .accountsPartial({
      config,
      authority,
      program: program.programId,
      programData: programDataPDA(program.programId)
    })
    .instruction();
  await sendOrPopulate(p, [ix], authority, "init_global_config");
});
