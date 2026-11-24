import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import {
  ROUTER_CONFIG_SEED,
  args,
  eventAuthorityPDA,
  pda,
  poolProgram,
  poolStatePDA,
  provider,
  routerProgram,
  run,
  sendOrPopulate,
  tokenAdminRegistryPDA,
  usage
} from "./common";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_routerSetPoolInterfaceImplementation <token admin registry administrator> <mint> [--populate]

    Step 10 (per token): registers the pool as v2 in the router's TokenAdminRegistry
    (interface_version 2, account_resolution WithoutExtendedLookupTable). The router is read from
    the pool state. A v1/v2 registry entry is upgraded to v3 in the same transaction.

    Run this last. After it, 2.0 lanes use lock_or_burn_tokens_v2 and release_or_mint_tokens_v2.`;
usage(USAGE);
const a = args(2, USAGE);

const p = provider();
const pool = poolProgram(p);
const authority = new PublicKey(a[0]);
const mint = new PublicKey(a[1]);

run("set_pool_interface_implementation", async () => {
  const state = await pool.account.state.fetch(poolStatePDA(mint, pool.programId));
  const router = routerProgram(p, state.config.router);
  const config = pda([ROUTER_CONFIG_SEED], router.programId);
  const tokenAdminRegistry = tokenAdminRegistryPDA(mint, router.programId);
  const tar = await p.connection.getAccountInfo(tokenAdminRegistry);
  if (!tar) throw new Error(`token admin registry ${tokenAdminRegistry.toBase58()} not found`);

  const administrator = new PublicKey(tar.data.subarray(9, 41));
  if (!administrator.equals(authority)) {
    throw new Error(`token admin registry administrator is ${administrator.toBase58()}, not ${authority.toBase58()}`);
  }

  const ixs: TransactionInstruction[] = [];
  const version = tar.data[8];
  if (version < 3) {
    console.log(`token admin registry is v${version}, upgrading it to v3 first`);
    ixs.push(
      await router.methods
        .upgradeTokenAdminRegistry()
        .accountsPartial({ config, tokenAdminRegistry, mint, authority, systemProgram: SystemProgram.programId })
        .instruction()
    );
  } else {
    const current = await router.account.tokenAdminRegistry.fetch(tokenAdminRegistry);
    if (current.interfaceVersion === 2 && "withoutExtendedLookupTable" in current.accountResolution) {
      console.log("token admin registry already registers the pool as v2");
      return;
    }
    console.log(
      `current interface_version ${current.interfaceVersion}, account_resolution ${JSON.stringify(
        current.accountResolution
      )}`
    );
  }
  ixs.push(
    await router.methods
      .setPoolInterfaceImplementation({
        mint,
        interfaceVersion: 2,
        accountResolution: { withoutExtendedLookupTable: {} }
      })
      .accountsPartial({
        config,
        tokenAdminRegistry,
        authority,
        eventAuthority: eventAuthorityPDA(router.programId),
        program: router.programId
      })
      .instruction()
  );
  await sendOrPopulate(p, ixs, authority, "set_pool_interface_implementation");
});
