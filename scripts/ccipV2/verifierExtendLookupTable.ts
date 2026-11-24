import { AddressLookupTableProgram, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  BRIDGE_CONFIG_SEED,
  BRIDGE_LOCAL_TOKEN_CONFIG_SEED,
  BRIDGE_REMOTE_CONFIG_SEED,
  BRIDGE_REMOTE_TOKEN_CONFIG_SEED,
  BRIDGE_SENDER_CONFIG_SEED,
  BRIDGE_TOKEN_AUTHORITY_SEED,
  CV_REMOTE_CHAIN_SEED,
  FQ_DEST_CHAIN_SEED,
  FQ_DEST_CHAIN_V2_SEED,
  FQ_PER_CHAIN_PER_TOKEN_SEED,
  MAILBOX_CONFIG_SEED,
  MAILBOX_INBOUND_PATH_SEED,
  MAILBOX_OUTBOUND_PATH_SEED,
  MAILBOX_SENDER_CONFIG_SEED,
  ROUTER_CONFIG_SEED,
  ROUTER_DEST_CHAIN_STATE_V2_SEED,
  args,
  ccvSignerPDA,
  eventAuthorityPDA,
  pda,
  poolChainConfigOverridePDA,
  poolChainConfigPDA,
  poolChainConfigV2PDA,
  WRAPPED_SOL,
  ata,
  feeVaultPDA,
  poolProgram,
  poolSignerPDA,
  poolStatePDA,
  provider,
  routerProgram,
  run,
  u64,
  selectorLE,
  sendOrPopulate,
  usage,
  verifierConfigPDA,
  verifierRemoteChainPDA
} from "./common";

const USAGE = `Usage: PROGRAM_ID=<program_id> ANCHOR_PROVIDER_URL=<rpc_url> ANCHOR_WALLET=<wallet_path> yarn ccipV2_verifierExtendLookupTable <lookup table authority> <lookup table> <remote chain selector> <bridge> <mailbox> <comma-separated mints> [committee verifier] [--populate]

    Step 7b (per lane): adds the accounts used by Lombard token transfers on the lane to its
    lookup table. This covers the bridge, mailbox, verifier and pool PDAs, the router and fee
    quoter accounts, and the wSOL and LINK fee vaults. Addresses already in the table are skipped.

    The router and Lombard chain ID are read from the first mint's pool config. The fee quoter and
    LINK mint are read from the router config. Set FEE_QUOTER or LINK_MINT to override them.
    [committee verifier] adds the committee verifier's remote chain config PDA.`;
usage(USAGE);
const a = args(6, USAGE);

const p = provider();
const program = poolProgram(p);
const authority = new PublicKey(a[0]);
const table = new PublicKey(a[1]);
const selector = u64(a[2], "remote chain selector");
const bridge = new PublicKey(a[3]);
const mailbox = new PublicKey(a[4]);
const mints = a[5].split(",").map(m => new PublicKey(m));
const committeeVerifier = a[6] ? new PublicKey(a[6]) : undefined;

// Addresses per extend_lookup_table instruction. Keeps each Squads proposal under the size limit.
const CHUNK = 20;

run("extend lookup table", async () => {
  const id = program.programId;
  const state = await program.account.state.fetch(poolStatePDA(mints[0], id));
  const router = state.config.router;
  const lChainId = Buffer.from(
    (await program.account.chainConfig.fetch(poolChainConfigPDA(selector, mints[0], id))).bridge.destinationChainId
  );
  let feeQuoter = process.env.FEE_QUOTER ? new PublicKey(process.env.FEE_QUOTER) : undefined;
  let link = process.env.LINK_MINT ? new PublicKey(process.env.LINK_MINT) : undefined;
  if (!feeQuoter || !link) {
    const routerConfig = await routerProgram(p, router).account.config.fetch(pda([ROUTER_CONFIG_SEED], router));
    feeQuoter = feeQuoter ?? routerConfig.feeQuoter;
    link = link ?? routerConfig.linkTokenMint;
  }
  console.log(
    `router ${router.toBase58()}, fee quoter ${feeQuoter.toBase58()}, LINK ${link.toBase58()}, lombard chain id 0x${lChainId.toString(
      "hex"
    )}`
  );

  // Fee vault token accounts for verifier and pool fees, per fee token.
  const feeVaultOwners = [feeVaultPDA(id), ...mints.map(m => feeVaultPDA(id, m))];
  const feeVaults: PublicKey[] = [];
  for (const feeToken of [WRAPPED_SOL, link].filter(m => !m.equals(PublicKey.default))) {
    const info = await p.connection.getAccountInfo(feeToken);
    if (!info) throw new Error(`fee token ${feeToken.toBase58()} not found`);
    feeVaults.push(...feeVaultOwners.map(owner => ata(owner, feeToken, info.owner)));
  }

  const bridgeConfig = pda([BRIDGE_CONFIG_SEED], bridge);
  const sel = selectorLE(selector);
  const entries: PublicKey[] = [
    // Lombard pool + verifier
    id,
    verifierConfigPDA(id),
    eventAuthorityPDA(id),
    verifierRemoteChainPDA(selector, id),
    ccvSignerPDA(id, router),
    // Lombard bridge
    bridge,
    bridgeConfig,
    pda([BRIDGE_TOKEN_AUTHORITY_SEED], bridge),
    pda([BRIDGE_REMOTE_CONFIG_SEED, lChainId], bridge),
    // Lombard mailbox
    mailbox,
    pda([MAILBOX_CONFIG_SEED], mailbox),
    pda([MAILBOX_SENDER_CONFIG_SEED, bridgeConfig.toBuffer()], mailbox),
    pda([MAILBOX_INBOUND_PATH_SEED, lChainId], mailbox),
    pda([MAILBOX_OUTBOUND_PATH_SEED, lChainId], mailbox),
    SystemProgram.programId,
    // ccip_send
    pda([ROUTER_DEST_CHAIN_STATE_V2_SEED, sel], router),
    pda([FQ_DEST_CHAIN_SEED, sel], feeQuoter),
    pda([FQ_DEST_CHAIN_V2_SEED, sel], feeQuoter)
  ];
  if (committeeVerifier) entries.push(pda([CV_REMOTE_CHAIN_SEED, sel], committeeVerifier));
  entries.push(...feeVaults);
  for (const mint of mints) {
    const signer = poolSignerPDA(mint, id);
    entries.push(
      signer,
      pda([BRIDGE_SENDER_CONFIG_SEED, signer.toBuffer()], bridge),
      pda([BRIDGE_LOCAL_TOKEN_CONFIG_SEED, mint.toBuffer()], bridge),
      pda([BRIDGE_REMOTE_TOKEN_CONFIG_SEED, mint.toBuffer(), lChainId], bridge),
      poolChainConfigPDA(selector, mint, id),
      poolChainConfigV2PDA(selector, mint, id),
      poolChainConfigOverridePDA(selector, mint, id),
      pda([FQ_PER_CHAIN_PER_TOKEN_SEED, sel, mint.toBuffer()], feeQuoter)
    );
  }

  const current = (await p.connection.getAddressLookupTable(table)).value;
  if (!current) throw new Error(`lookup table ${table.toBase58()} not found`);
  const seen = new Set(current.state.addresses.map(k => k.toBase58()));
  const missing = entries.filter(k => {
    const s = k.toBase58();
    if (seen.has(s)) return false;
    seen.add(s);
    return true;
  });
  console.log(`${current.state.addresses.length} addresses already in the table, adding ${missing.length}:`);
  missing.forEach(k => console.log("  " + k.toBase58()));

  for (let i = 0; i < missing.length; i += CHUNK) {
    const ix = AddressLookupTableProgram.extendLookupTable({
      payer: authority,
      authority,
      lookupTable: table,
      addresses: missing.slice(i, i + CHUNK)
    });
    await sendOrPopulate(p, [ix], authority, `extend lookup table [${i}..${Math.min(i + CHUNK, missing.length)})`);
  }
});
