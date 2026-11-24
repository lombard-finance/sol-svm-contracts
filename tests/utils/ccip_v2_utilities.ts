import { BN } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { keccak256, toUtf8Bytes } from "ethers";

/// TS mirror of ccip-common's `TokenTransferV1` wire codec (messages.rs).
export interface CcipTokenTransferV1 {
  amountBe: Buffer; // 32-byte big-endian ProtocolAmount
  sourcePoolAddress: Buffer;
  sourceTokenAddress: Buffer;
  destTokenAddress: Buffer;
  tokenReceiver: Buffer;
  extraData: Buffer;
}

/// TS mirror of ccip-common's `MessageV1` wire codec (messages.rs).
export interface CcipMessageV1 {
  sourceChainSelector: BN;
  destChainSelector: BN;
  messageNumber: BN;
  executionGasLimit: number;
  ccipReceiveGasLimit: number;
  finalityFlags: number;
  finalityBlockDepth: number;
  ccvAndExecutorHash: Buffer; // 32 bytes
  onRampAddress: Buffer;
  offRampAddress: Buffer;
  sender: Buffer;
  receiver: Buffer;
  destBlob: Buffer;
  tokenTransfer: CcipTokenTransferV1 | null;
  data: Buffer;
}

function tlvU8(value: Buffer): Buffer {
  if (value.length > 0xff) throw new Error("tlv u8 overflow");
  return Buffer.concat([Buffer.from([value.length]), value]);
}

function tlvU16(value: Buffer): Buffer {
  if (value.length > 0xffff) throw new Error("tlv u16 overflow");
  const len = Buffer.alloc(2);
  len.writeUInt16BE(value.length);
  return Buffer.concat([len, value]);
}

function u64Be(value: BN): Buffer {
  return value.toArrayLike(Buffer, "be", 8);
}

export function protocolAmountBe(amount: number | bigint): Buffer {
  return new BN(amount.toString()).toArrayLike(Buffer, "be", 32);
}

export function encodeTokenTransferV1(tt: CcipTokenTransferV1): Buffer {
  if (tt.amountBe.length !== 32) throw new Error("ProtocolAmount must be 32 bytes");
  return Buffer.concat([
    Buffer.from([1]), // version
    tt.amountBe,
    tlvU8(tt.sourcePoolAddress),
    tlvU8(tt.sourceTokenAddress),
    tlvU8(tt.destTokenAddress),
    tlvU8(tt.tokenReceiver),
    tlvU16(tt.extraData)
  ]);
}

export function encodeCcipMessageV1(msg: CcipMessageV1): Buffer {
  if (msg.ccvAndExecutorHash.length !== 32) throw new Error("ccvAndExecutorHash must be 32 bytes");
  const gas = Buffer.alloc(8);
  gas.writeUInt32BE(msg.executionGasLimit, 0);
  gas.writeUInt32BE(msg.ccipReceiveGasLimit, 4);
  const finality = Buffer.alloc(4);
  finality.writeUInt16BE(msg.finalityFlags, 0);
  finality.writeUInt16BE(msg.finalityBlockDepth, 2);
  const tokenTransfer = msg.tokenTransfer ? encodeTokenTransferV1(msg.tokenTransfer) : Buffer.alloc(0);
  return Buffer.concat([
    Buffer.from([1]), // MESSAGE_V1_VERSION
    u64Be(msg.sourceChainSelector),
    u64Be(msg.destChainSelector),
    u64Be(msg.messageNumber),
    gas,
    finality,
    msg.ccvAndExecutorHash,
    tlvU8(msg.onRampAddress),
    tlvU8(msg.offRampAddress),
    tlvU8(msg.sender),
    tlvU8(msg.receiver),
    tlvU16(msg.destBlob),
    tlvU16(tokenTransfer),
    tlvU16(msg.data)
  ]);
}

export enum SvmTokenReceiverUsage {
  DeriveAtaAndCreate = 0,
  DeriveAtaDontCreate = 1,
  UseAsIs = 2
}

/// `SVMDestBlob` in its abi.encodePacked form (big-endian 0x1a2b3c4d tag).
export function encodeSvmDestBlob(
  useAta: SvmTokenReceiverUsage,
  accountIsWritableBitmap: BN = new BN(0),
  accounts: PublicKey[] = []
): Buffer {
  return Buffer.concat([
    Buffer.from([0x1a, 0x2b, 0x3c, 0x4d]),
    Buffer.from([useAta]),
    accountIsWritableBitmap.toArrayLike(Buffer, "be", 8),
    Buffer.from([accounts.length]),
    ...accounts.map(a => a.toBuffer())
  ]);
}

export function ccipMessageId(encodedMessage: Buffer): Buffer {
  return Buffer.from(keccak256(encodedMessage).slice(2), "hex");
}

/// keccak256("LombardVerifier 2.1.0")[..4], matching `lombard_verifier_version_tag()`.
export function lombardVerifierVersionTag(): Buffer {
  return Buffer.from(keccak256(toUtf8Bytes("LombardVerifier 2.1.0")).slice(2), "hex").subarray(0, 4);
}

/// versionTag (4 bytes) || messageId (32 bytes), matching `pack_message_binding`.
export function packMessageBinding(messageId: Buffer): Buffer {
  if (messageId.length !== 32) throw new Error("messageId must be 32 bytes");
  return Buffer.concat([lombardVerifierVersionTag(), messageId]);
}

/// The borsh/IDL-shaped `MessageV1` object for anchor instruction args, built from the same
/// source as the wire encoding so both stay consistent.
export function toAnchorMessageV1(msg: CcipMessageV1) {
  return {
    sourceChainSelector: msg.sourceChainSelector,
    destChainSelector: msg.destChainSelector,
    messageNumber: msg.messageNumber,
    executionGasLimit: [msg.executionGasLimit] as [number],
    ccipReceiveGasLimit: [msg.ccipReceiveGasLimit] as [number],
    finality: { flags: msg.finalityFlags, blockDepth: msg.finalityBlockDepth },
    ccvAndExecutorHash: Array.from(msg.ccvAndExecutorHash),
    onRampAddress: msg.onRampAddress,
    offRampAddress: msg.offRampAddress,
    sender: msg.sender,
    receiver: msg.receiver,
    destBlob: msg.destBlob,
    tokenTransfer: msg.tokenTransfer
      ? {
          version: 1,
          amount: { beBytes: Array.from(msg.tokenTransfer.amountBe) },
          sourcePoolAddress: msg.tokenTransfer.sourcePoolAddress,
          sourceTokenAddress: msg.tokenTransfer.sourceTokenAddress,
          destTokenAddress: msg.tokenTransfer.destTokenAddress,
          tokenReceiver: msg.tokenTransfer.tokenReceiver,
          extraData: msg.tokenTransfer.extraData
        }
      : null,
    data: msg.data
  };
}
