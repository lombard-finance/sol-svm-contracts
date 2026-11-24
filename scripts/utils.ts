import { Connection, Keypair, Transaction, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { AnchorProvider, BN, IdlAccounts, Program } from "@coral-xyz/anchor";
import { LombardTokenPool } from "../target/types/lombard_token_pool";
import * as fs from "fs";
import { resolve as resolvePath } from "path";
import bs58 from "bs58";
import { CONFIG_SEED, TOKEN_AUTHORITY_SEED, METADATA_SEED } from "./constants";

/** Sends the instruction with ANCHOR_WALLET (Staging/Gastald), or with populate=true prints the
 *  base58 message for the Squads multisig (PROD) with `feePayer` (the vault/authority) as fee payer. */
export async function sendOrPopulate(
  provider: AnchorProvider,
  instruction: TransactionInstruction,
  feePayer: PublicKey,
  populate: boolean
): Promise<void> {
  if (populate) {
    console.log("Transaction bytes:", await getBase58EncodedTxBytes(instruction, provider.connection, feePayer));
    return;
  }
  const wallet = provider.wallet.publicKey;
  const foreign = instruction.keys.find(k => k.isSigner && !k.pubkey.equals(wallet));
  if (foreign) {
    throw new Error(
      `${foreign.pubkey.toBase58()} must sign and is not ANCHOR_WALLET. Use --populate for a multisig transaction.`
    );
  }
  console.log("Transaction Signature:", await provider.sendAndConfirm(new Transaction().add(instruction)));
}

/** All pool states that decode with the current layout. Long-lived environments can hold stale
 *  states from old program versions; those are skipped with a warning instead of failing the sweep. */
export async function poolStates(
  program: Program<LombardTokenPool>
): Promise<IdlAccounts<LombardTokenPool>["state"][]> {
  const idlAccount = program.idl.accounts.find(acc => acc.name === "state");
  if (!idlAccount) throw new Error("state account missing from the IDL");
  const accounts = await program.provider.connection.getProgramAccounts(program.programId, {
    filters: [{ memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(idlAccount.discriminator)) } }]
  });
  const states: IdlAccounts<LombardTokenPool>["state"][] = [];
  for (const { pubkey, account } of accounts) {
    try {
      states.push(program.coder.accounts.decode("state", account.data));
    } catch {
      console.log(`skipping stale pool state ${pubkey.toBase58()} (${account.data.length} bytes, old layout)`);
    }
  }
  return states;
}

/** Resolve and validate a CLI-supplied .json params file path, then parse its contents. */
export function readJsonParams(argPath: string): unknown {
  const paramsPath = resolvePath(argPath);
  if (!paramsPath.endsWith(".json")) {
    console.error("params file must be a .json file");
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(paramsPath, "utf8"));
}

/** Parses a CLI boolean argument, accepting only case-insensitive "true"/"false". */
export function parseBooleanArg(value: string | undefined, name: string): boolean {
  const normalized = (value ?? "").toLowerCase();
  if (normalized !== "true" && normalized !== "false") {
    throw new Error(`${name} must be "true" or "false", got: ${value}`);
  }
  return normalized === "true";
}

/** Parses a CLI unsigned integer argument, enforcing the given bit width. */
export function parseUintArg(value: string | undefined, name: string, bits: number): number {
  if (!value || !/^\d+$/.test(value)) throw new Error(`${name} must be a decimal unsigned integer, got: ${value}`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed >= 2 ** bits)
    throw new Error(`${name} does not fit in u${bits}: ${value}`);
  return parsed;
}

/** Parses a CLI u64/u256 decimal argument into a BN without precision loss. */
export function parseBnArg(value: string | undefined, name: string): BN {
  if (!value || !/^\d+$/.test(value)) throw new Error(`${name} must be a decimal unsigned integer, got: ${value}`);
  return new BN(value);
}

/** Recursively converts BNs to decimal strings, PublicKeys to base58 and Buffers to hex for JSON output. */
export function normalizeForJson(value: unknown): unknown {
  if (BN.isBN(value)) return value.toString();
  if (value instanceof PublicKey) return value.toBase58();
  if (Buffer.isBuffer(value)) return value.toString("hex");
  if (Array.isArray(value)) return value.map(normalizeForJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalizeForJson(v)]));
  }
  return value;
}

/** Hex string of up to 32 bytes, with or without 0x, left-padded to bytes32 like abi.encode(address). */
export function parseBytes32Arg(value: string | undefined, name: string): number[] {
  // Buffer.from(_, "hex") stops at the first invalid character without an error.
  const body = (value ?? "").replace(/^0x/, "");
  if (!/^[0-9a-fA-F]+$/.test(body) || body.length % 2 !== 0 || body.length > 64)
    throw new Error(`${name} "${value}" must be 1-32 bytes of hex`);
  const raw = Buffer.from(body, "hex");
  const out = Buffer.alloc(32);
  raw.copy(out, 32 - raw.length);
  return Array.from(out);
}

/** Lombard chain ID as big-endian uint32 left-padded to 32 bytes: decimal (1 = Ethereum) or 0x-bytes32. */
export function parseLombardChainIdArg(value: string | undefined, name: string): number[] {
  if (value?.startsWith("0x")) return parseBytes32Arg(value, name);
  if (!value || !/^[1-9][0-9]*$/.test(value) || Number(value) > 0xffffffff) {
    throw new Error(`${name} "${value}" must be a non-zero uint32 Lombard chain ID or a 0x-prefixed bytes32`);
  }
  const out = Buffer.alloc(32);
  out.writeUInt32BE(Number(value), 28);
  return Array.from(out);
}

/** Revives JSON params: base58 strings decoding to 32 bytes become PublicKeys, decimal strings become BNs. */
export function reviveJsonParams(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveJsonParams);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reviveJsonParams(v)]));
  }
  if (typeof value === "string") {
    try {
      const pk = new PublicKey(value);
      if (pk.toBase58() === value) return pk;
    } catch {
      /* not a pubkey */
    }
    if (/^\d+$/.test(value)) return new BN(value);
  }
  return value;
}

/** Load keypair from ANCHOR_WALLET path for use as a Signer with .secretKey (e.g. SPL createAssociatedTokenAccount / transaction.sign). */
export function loadWalletKeypair(): Keypair {
  const path = process.env.ANCHOR_WALLET;
  if (!path) throw new Error("ANCHOR_WALLET is not set");
  const secret = JSON.parse(fs.readFileSync(path, "utf-8"));
  return Keypair.fromSecretKey(new Uint8Array(secret));
}

export async function getBase58EncodedTxBytes(
  instruction: TransactionInstruction,
  connection: Connection,
  feePayer?: PublicKey
) {
  const transaction = new Transaction().add(instruction);

  const { blockhash } = await connection.getLatestBlockhash();
  transaction.recentBlockhash = blockhash;

  if (feePayer) {
    transaction.feePayer = feePayer;
  } else {
    const provider = AnchorProvider.env();
    transaction.feePayer = provider.wallet.publicKey;
  }

  const serializedTransaction = transaction.serializeMessage();
  const base58EncodedTx = bs58.encode(serializedTransaction);
  return base58EncodedTx;
}

export function getConfigPDA(program: PublicKey) {
  return PublicKey.findProgramAddressSync([CONFIG_SEED], program)[0];
}

export function getTokenAuthority(program: PublicKey) {
  return PublicKey.findProgramAddressSync([TOKEN_AUTHORITY_SEED], program)[0];
}

export function getMetadataPDA(payloadHash: Buffer, payer: PublicKey, program: PublicKey) {
  return PublicKey.findProgramAddressSync([payloadHash, METADATA_SEED, payer.toBuffer()], program)[0];
}

export function getMintPayloadPDA(payloadHash: Buffer, program: PublicKey) {
  return PublicKey.findProgramAddressSync([payloadHash], program)[0];
}

export function getValsetPayloadPDA(payloadHash: Buffer, payer: PublicKey, program: PublicKey) {
  return PublicKey.findProgramAddressSync([payloadHash, payer.toBuffer()], program)[0];
}

export function getPeerConfigPDA() {
  const oftStore = new PublicKey("CQeKmXxoGog57U5jPyYz7YAo8AuLUdoDqxGTXtMPkMuc");
  const dstEidBuffer = Buffer.alloc(4);
  dstEidBuffer.writeUInt32BE(30101);
  const oft = new PublicKey("7QkBVz37mjevzKYJDcVy6xKDG1hUewWgj51Dehgcu5sM");
  const [peerConfigPDA] = PublicKey.findProgramAddressSync(
    [Buffer.from("Peer"), oftStore.toBuffer(), dstEidBuffer],
    oft
  );
  console.log(peerConfigPDA);
}
