// Shared helpers for the CCIP 2.0 migration scripts of the Lombard token pool.
//
// The 2.0 IDL is in ./idl, separate from the 1.6 IDL in target/idl. Its address is replaced
// with PROGRAM_ID.
import * as anchor from "@coral-xyz/anchor";
import { Connection, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { LombardTokenPool } from "./idl/lombard_token_pool";
import { CcipRouter } from "./idl/ccip_router";

export const BPF_LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const WRAPPED_SOL = new PublicKey("So11111111111111111111111111111111111111112");

// --- Lombard token pool (pool role) seeds ---
export const POOL_STATE_SEED = Buffer.from("ccip_tokenpool_config");
export const POOL_SIGNER_SEED = Buffer.from("ccip_tokenpool_signer");
export const POOL_CHAIN_CONFIG_SEED = Buffer.from("ccip_tokenpool_chainconfig");
export const POOL_CHAIN_CONFIG_V2_SEED = Buffer.from("ccip_tokenpool_chainconfig_2_0");
export const POOL_CHAIN_CONFIG_OVERRIDE_SEED = Buffer.from("chainconfig_override");
export const POOL_CONFIG_SEED = Buffer.from("lombard_pool_config");
// --- Lombard token pool (verifier role) seeds ---
export const VERIFIER_CONFIG_SEED = Buffer.from("config");
export const VERIFIER_REMOTE_CHAIN_SEED = Buffer.from("lombard_verifier_remote_chain");
export const VERIFIER_STORAGE_LOCATIONS_SEED = Buffer.from("lombard_verifier_storage_locs");
export const EVENT_AUTHORITY_SEED = Buffer.from("__event_authority");
export const FEE_VAULT_SEED = Buffer.from("fee_vault");
// --- Lombard bridge / mailbox seeds ---
export const BRIDGE_CONFIG_SEED = Buffer.from("bridge_config");
export const BRIDGE_TOKEN_AUTHORITY_SEED = Buffer.from("token_authority");
export const BRIDGE_SENDER_CONFIG_SEED = Buffer.from("sender_config");
export const BRIDGE_LOCAL_TOKEN_CONFIG_SEED = Buffer.from("local_token_config");
export const BRIDGE_REMOTE_CONFIG_SEED = Buffer.from("remote_bridge_config");
export const BRIDGE_REMOTE_TOKEN_CONFIG_SEED = Buffer.from("remote_token_config");
export const MAILBOX_CONFIG_SEED = Buffer.from("mailbox_config");
export const MAILBOX_SENDER_CONFIG_SEED = Buffer.from("sender_config");
export const MAILBOX_INBOUND_PATH_SEED = Buffer.from("inbound_message_path");
export const MAILBOX_OUTBOUND_PATH_SEED = Buffer.from("outbound_message_path");
// --- CCIP router / fee quoter / committee verifier seeds ---
export const ROUTER_CONFIG_SEED = Buffer.from("config");
export const ROUTER_TOKEN_ADMIN_REGISTRY_SEED = Buffer.from("token_admin_registry");
export const ROUTER_CCV_SIGNER_SEED = Buffer.from("ccv_signer");
export const ROUTER_DEST_CHAIN_STATE_V2_SEED = Buffer.from("dest_chain_state_v2");
export const FQ_DEST_CHAIN_SEED = Buffer.from("dest_chain");
export const FQ_DEST_CHAIN_V2_SEED = Buffer.from("dest_chain_v2");
export const FQ_PER_CHAIN_PER_TOKEN_SEED = Buffer.from("per_chain_per_token_config");
export const CV_REMOTE_CHAIN_SEED = Buffer.from("remote_chain");

export function usage(text: string) {
  if (process.argv.indexOf("--help") > -1) {
    console.log(text);
    process.exit(0);
  }
}

// Positional args, with flags (--populate) stripped out.
export function args(min: number, text: string): string[] {
  const a = process.argv.slice(2).filter(x => !x.startsWith("--"));
  if (a.length < min) {
    console.log(text);
    process.exit(1);
  }
  return a;
}

export const populate = process.argv.indexOf("--populate") > -1;

export function provider(): anchor.AnchorProvider {
  const p = anchor.AnchorProvider.env();
  anchor.setProvider(p);
  return p;
}

export function poolProgram(p: anchor.AnchorProvider): anchor.Program<LombardTokenPool> {
  if (!process.env.PROGRAM_ID) {
    console.error("no program Id set");
    process.exit(1);
  }
  const idl = require("./idl/lombard_token_pool.json");
  return new anchor.Program({ ...idl, address: process.env.PROGRAM_ID }, p) as anchor.Program<LombardTokenPool>;
}

export function routerProgram(p: anchor.AnchorProvider, router: PublicKey): anchor.Program<CcipRouter> {
  const idl = require("./idl/ccip_router.json");
  return new anchor.Program({ ...idl, address: router.toBase58() }, p) as anchor.Program<CcipRouter>;
}

// All pool states that decode with the current layout. Long-lived environments can hold stale
// states from old program versions; those are skipped with a warning instead of failing the sweep.
export async function poolStates(
  program: anchor.Program<LombardTokenPool>
): Promise<anchor.IdlAccounts<LombardTokenPool>["state"][]> {
  const idlAccount = program.idl.accounts.find(acc => acc.name === "state");
  if (!idlAccount) throw new Error("state account missing from the IDL");
  const accounts = await program.provider.connection.getProgramAccounts(program.programId, {
    filters: [{ memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(idlAccount.discriminator)) } }]
  });
  const states: anchor.IdlAccounts<LombardTokenPool>["state"][] = [];
  for (const { pubkey, account } of accounts) {
    try {
      states.push(program.coder.accounts.decode("state", account.data));
    } catch {
      console.log(`skipping stale pool state ${pubkey.toBase58()} (${account.data.length} bytes, old layout)`);
    }
  }
  return states;
}

// Strict decimal parsing. Number("") is 0 and Number("1e3") is 1000.
export function u64(value: string, name: string): anchor.BN {
  if (!/^[0-9]+$/.test(value)) throw new Error(`${name} "${value}" must be a decimal integer`);
  const n = new anchor.BN(value);
  if (n.bitLength() > 64) throw new Error(`${name} "${value}" doesn't fit in a u64`);
  return n;
}

export function uint(value: string, name: string, max = 0xffffffff): number {
  if (!/^[0-9]+$/.test(value) || Number(value) > max)
    throw new Error(`${name} "${value}" must be an integer in [0, ${max}]`);
  return Number(value);
}

export function selectorLE(selector: anchor.BN): Buffer {
  return selector.toArrayLike(Buffer, "le", 8);
}

export function pda(seeds: (Buffer | Uint8Array)[], program: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(seeds, program)[0];
}

export function programDataPDA(program: PublicKey): PublicKey {
  return pda([program.toBuffer()], BPF_LOADER_UPGRADEABLE);
}

export function poolStatePDA(mint: PublicKey, program: PublicKey) {
  return pda([POOL_STATE_SEED, mint.toBuffer()], program);
}

export function poolSignerPDA(mint: PublicKey, program: PublicKey) {
  return pda([POOL_SIGNER_SEED, mint.toBuffer()], program);
}

export function poolChainConfigPDA(selector: anchor.BN, mint: PublicKey, program: PublicKey) {
  return pda([POOL_CHAIN_CONFIG_SEED, selectorLE(selector), mint.toBuffer()], program);
}

export function poolChainConfigV2PDA(selector: anchor.BN, mint: PublicKey, program: PublicKey) {
  return pda([POOL_CHAIN_CONFIG_V2_SEED, selectorLE(selector), mint.toBuffer()], program);
}

export function poolChainConfigOverridePDA(selector: anchor.BN, mint: PublicKey, program: PublicKey) {
  return pda([POOL_CHAIN_CONFIG_OVERRIDE_SEED, selectorLE(selector), mint.toBuffer(), Buffer.from("ftf")], program);
}

export function poolConfigPDA(program: PublicKey) {
  return pda([POOL_CONFIG_SEED], program);
}

export function verifierConfigPDA(program: PublicKey) {
  return pda([VERIFIER_CONFIG_SEED], program);
}

export function verifierRemoteChainPDA(selector: anchor.BN, program: PublicKey) {
  return pda([VERIFIER_REMOTE_CHAIN_SEED, selectorLE(selector)], program);
}

export function verifierStorageLocationsPDA(program: PublicKey) {
  return pda([VERIFIER_STORAGE_LOCATIONS_SEED], program);
}

export function eventAuthorityPDA(program: PublicKey) {
  return pda([EVENT_AUTHORITY_SEED], program);
}

// Fee vault owner PDA. The verifier's has no qualifier, a pool's is qualified by mint.
export function feeVaultPDA(program: PublicKey, mint?: PublicKey) {
  return pda(mint ? [FEE_VAULT_SEED, mint.toBuffer()] : [FEE_VAULT_SEED], program);
}

export function ata(owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey) {
  return pda([owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()], ATA_PROGRAM);
}

export function ccvSignerPDA(verifier: PublicKey, router: PublicKey) {
  return pda([ROUTER_CCV_SIGNER_SEED, verifier.toBuffer()], router);
}

export function tokenAdminRegistryPDA(mint: PublicKey, router: PublicKey) {
  return pda([ROUTER_TOKEN_ADMIN_REGISTRY_SEED, mint.toBuffer()], router);
}

// Hex string of up to 32 bytes, with or without 0x, left-padded to bytes32 like abi.encode(address).
export function bytes32(hex: string): number[] {
  // Buffer.from(_, "hex") stops at the first invalid character without an error.
  const body = hex.replace(/^0x/, "");
  if (!/^[0-9a-fA-F]+$/.test(body) || body.length % 2 !== 0 || body.length > 64)
    throw new Error(`"${hex}" must be 1-32 bytes of hex`);
  const raw = Buffer.from(body, "hex");
  const out = Buffer.alloc(32);
  raw.copy(out, 32 - raw.length);
  return Array.from(out);
}

// Lombard chain ID as a big-endian uint32 left-padded to 32 bytes. Takes a decimal ID (1 for
// Ethereum mainnet) or a 0x-prefixed bytes32.
export function lombardChainId(value: string): number[] {
  if (value.startsWith("0x")) return bytes32(value);
  if (!/^[1-9][0-9]*$/.test(value) || Number(value) > 0xffffffff) {
    throw new Error(`"${value}" must be a non-zero uint32 Lombard chain ID or a 0x-prefixed bytes32`);
  }
  const out = Buffer.alloc(32);
  out.writeUInt32BE(Number(value), 28);
  return Array.from(out);
}

export function hex(bytes: number[] | Uint8Array | Buffer): string {
  return "0x" + Buffer.from(bytes).toString("hex");
}

export async function exists(connection: Connection, address: PublicKey): Promise<boolean> {
  return (await connection.getAccountInfo(address)) !== null;
}

// Sends the instructions with the provider wallet. With --populate, prints the base58 message
// for Squads instead, with `payer` as fee payer.
export async function sendOrPopulate(
  p: anchor.AnchorProvider,
  ixs: TransactionInstruction[],
  payer: PublicKey,
  label: string
) {
  if (ixs.length === 0) {
    console.log(`${label}: nothing to do`);
    return;
  }
  const tx = new Transaction().add(...ixs);
  if (!populate) {
    const wallet = p.wallet.publicKey;
    const other = ixs.flatMap(ix => ix.keys).find(k => k.isSigner && !k.pubkey.equals(wallet));
    if (other) {
      throw new Error(
        `${other.pubkey.toBase58()} must sign and is not ANCHOR_WALLET. Use --populate for a multisig transaction.`
      );
    }
  }
  if (populate) {
    tx.recentBlockhash = (await p.connection.getLatestBlockhash()).blockhash;
    tx.feePayer = payer;
    console.log(`${label} transaction bytes:`, bs58.encode(tx.serializeMessage()));
  } else {
    console.log(`${label} transaction signature:`, await p.sendAndConfirm(tx));
  }
}

export function run(label: string, f: () => Promise<void>) {
  f().catch(err => {
    console.error(`Error in ${label}:`, err);
    process.exit(1);
  });
}
