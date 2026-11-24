import { PublicKey } from "@solana/web3.js";
import {
  ROUTER_CONFIG_SEED,
  WRAPPED_SOL,
  args,
  ata,
  ccvSignerPDA,
  exists,
  feeVaultPDA,
  hex,
  pda,
  poolChainConfigPDA,
  poolChainConfigV2PDA,
  poolConfigPDA,
  poolProgram,
  poolStatePDA,
  programDataPDA,
  provider,
  routerProgram,
  run,
  tokenAdminRegistryPDA,
  u64,
  usage,
  verifierConfigPDA,
  verifierRemoteChainPDA,
  verifierStorageLocationsPDA
} from "./common";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_status <comma-separated mints> <comma-separated remote chain selectors>

    Read-only. Prints which migration steps are done for the given mints and lanes, and the
    current 1.6 config.`;
usage(USAGE);
const a = args(2, USAGE);

const p = provider();
const program = poolProgram(p);
const id = program.programId;
const mints = a[0].split(",").map(m => new PublicKey(m));
const selectors = a[1].split(",").map(s => u64(s, "remote chain selector"));

const mark = (done: boolean) => (done ? "[x]" : "[ ]");

run("status", async () => {
  const c = p.connection;
  const programData = await c.getAccountInfo(programDataPDA(id));
  if (!programData) throw new Error(`${id.toBase58()} is not an upgradeable program`);
  const upgradeAuthority = programData.data[12] ? new PublicKey(programData.data.subarray(13, 45)).toBase58() : "none";
  console.log(
    `program ${id.toBase58()}: upgrade authority ${upgradeAuthority}, program data ${
      programData.data.length - 45
    } bytes`
  );

  console.log(`${mark(await exists(c, poolConfigPDA(id)))} 2. pool global config (${poolConfigPDA(id).toBase58()})`);

  const verifierConfig = verifierConfigPDA(id);
  let supported: PublicKey[] = [];
  try {
    const cfg = await program.account.verifierConfig.fetch(verifierConfig);
    supported = cfg.supportedTokens.map(t => t.localToken);
    const locations = await program.account.verifierStorageLocations.fetch(verifierStorageLocationsPDA(id));
    console.log(
      `[x] 3. verifier initialized: owner ${cfg.owner.toBase58()}, fee aggregator ${cfg.feeAggregator.toBase58()}, storage locations ${
        locations.locations.length
      }`
    );
  } catch {
    const legacy = await c.getAccountInfo(verifierConfig);
    console.log(
      `[ ] 3. verifier initialized (${
        legacy ? `legacy 1.6 config present, ${legacy.data.length} bytes` : "no config account"
      })`
    );
  }

  for (const sel of selectors) {
    const rc = verifierRemoteChainPDA(sel, id);
    let remote: Awaited<ReturnType<typeof program.account.verifierRemoteChainConfig.fetch>> | null = null;
    try {
      remote = await program.account.verifierRemoteChainConfig.fetch(rc);
    } catch {}
    console.log(`lane ${sel.toString()}:`);
    if (!remote) {
      console.log(`  [ ] 5. verifier chain config\n  [ ] 6. verifier path\n  [ ] 7. verifier lookup table`);
      continue;
    }
    const ac = remote.adminConfig;
    console.log(
      `  [x] 5. verifier chain config: router signer ${ac.routerSigner.toBase58()}, fee ${ac.fee[0]}c, gas ${
        ac.gasForVerification[0]
      }, payload ${ac.payloadSizeBytes} bytes`
    );
    const path = remote.path;
    const pathSet = path.lChainId.some((b: number) => b !== 0);
    console.log(
      `  ${mark(pathSet)} 6. verifier path: l_chain_id ${hex(path.lChainId)}, allowed_caller ${hex(
        path.allowedCaller
      )}, remote_bridge_sender ${hex(path.remoteBridgeSender)}`
    );
    let lut = "unset";
    if (remote.lookupTable) {
      const t = (await c.getAddressLookupTable(remote.lookupTable)).value;
      lut = `${remote.lookupTable.toBase58()} (${t ? t.state.addresses.length : "missing"} addresses)`;
    }
    console.log(`  ${mark(!!remote.lookupTable)} 7. verifier lookup table: ${lut}`);
  }

  for (const mint of mints) {
    console.log(`mint ${mint.toBase58()}:`);
    let state;
    try {
      state = await program.account.state.fetch(poolStatePDA(mint, id));
    } catch {
      console.log("  no pool state for this mint");
      continue;
    }
    const router = state.config.router;
    console.log(
      `  pool owner ${state.config.owner.toBase58()}, rate limit admin ${state.config.rateLimitAdmin.toBase58()}, router ${router.toBase58()}`
    );
    console.log(`  router signer for this router: ${ccvSignerPDA(id, router).toBase58()}`);
    console.log(`  ${mark(supported.some(s => s.equals(mint)))} 8. verifier supported token`);

    for (const sel of selectors) {
      try {
        const cc = await program.account.chainConfig.fetch(poolChainConfigPDA(sel, mint, id));
        const r = cc.base.remote;
        console.log(
          `  lane ${sel.toString()} (1.6): lombard chain id ${hex(
            cc.bridge.destinationChainId
          )}, destination caller ${hex(cc.bridge.destinationCaller)}`
        );
        console.log(
          `    remote token ${hex(r.tokenAddress.address)} (${r.decimals} decimals), remote pools ${r.poolAddresses
            .map((x: { address: Buffer }) => hex(x.address))
            .join(", ")}`
        );
        const fmt = (b: {
          cfg: { enabled: boolean; capacity: { toString(): string }; rate: { toString(): string } };
        }) => `${b.cfg.enabled ? "on" : "off"} capacity ${b.cfg.capacity.toString()} rate ${b.cfg.rate.toString()}`;
        console.log(
          `    rate limits: inbound ${fmt(cc.base.inboundRateLimit)}, outbound ${fmt(cc.base.outboundRateLimit)}`
        );
      } catch {
        console.log(`  lane ${sel.toString()}: no 1.6 chain config for this mint`);
        continue;
      }
      try {
        const v2 = await program.account.chainConfigV2.fetch(poolChainConfigV2PDA(sel, mint, id));
        const f = v2.tokenTransferFeeConfig;
        // Configs written before the program rejected BPS fees can still have them.
        const bpsOk = f.finalityBpsFee === 0 && f.fastFinalityBpsFee === 0;
        if (!bpsOk) console.log(`    [!] 4. BPS fees must be 0. Re-run poolSetChainConfigV2.`);
        console.log(
          `    ${mark(bpsOk)} 4. chain config v2: gas overhead ${f.destGasOverhead[0]}, bytes overhead ${
            f.destBytesOverhead
          }, fees ${f.finalityFee[0]}c/${f.fastFinalityFee[0]}c, bps ${f.finalityBpsFee}/${
            f.fastFinalityBpsFee
          }, enabled ${f.isEnabled}, finality ${JSON.stringify(v2.allowedFinalityConfig)}`
        );
      } catch {
        console.log(`    [ ] 4. chain config v2`);
      }
    }

    const feeTokens = [WRAPPED_SOL];
    try {
      const rc = await routerProgram(p, router).account.config.fetch(pda([ROUTER_CONFIG_SEED], router));
      if (!rc.linkTokenMint.equals(PublicKey.default)) feeTokens.push(rc.linkTokenMint);
    } catch {
      console.log("  (could not decode router config, checking wSOL fee vaults only)");
    }
    for (const ft of feeTokens) {
      const info = await c.getAccountInfo(ft);
      if (!info) continue;
      const v = await exists(c, ata(feeVaultPDA(id), ft, info.owner));
      const pv = await exists(c, ata(feeVaultPDA(id, mint), ft, info.owner));
      console.log(
        `  ${mark(v && pv)} fee vaults for ${ft.toBase58()}: verifier ${v ? "exists" : "missing"}, pool ${
          pv ? "exists" : "missing"
        }`
      );
    }

    const tarAddress = tokenAdminRegistryPDA(mint, router);
    const tar = await c.getAccountInfo(tarAddress);
    if (!tar) {
      console.log(`  [ ] 10. token admin registry ${tarAddress.toBase58()} not found`);
      continue;
    }
    const version = tar.data[8];
    const admin = new PublicKey(tar.data.subarray(9, 41)).toBase58();
    if (version < 3) {
      console.log(`  [ ] 10. token admin registry v${version}, administrator ${admin}`);
    } else {
      const t = await routerProgram(p, router).account.tokenAdminRegistry.fetch(tarAddress);
      console.log(
        `  ${mark(
          t.interfaceVersion === 2
        )} 10. token admin registry v${version}: administrator ${admin}, interface_version ${
          t.interfaceVersion
        }, account_resolution ${Object.keys(t.accountResolution)[0]}`
      );
    }
  }
});
