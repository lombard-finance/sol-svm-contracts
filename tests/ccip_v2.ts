import "dotenv/config";
import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  AddressLookupTableAccount,
  AddressLookupTableProgram,
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction
} from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import { Consortium } from "../target/types/consortium";
import { Mailbox } from "../target/types/mailbox";
import { sha256 } from "js-sha256";
import chai from "chai";
import chaiAsPromised from "chai-as-promised";
import { ConsortiumUtility } from "./utils/consortium_utilities";
import { keccak256 } from "ethers";
import { MailboxUtilities, messageV1 } from "./utils/mailbox_utilities";
import { Bridge } from "../target/types/bridge";
import { LombardTokenPool } from "../target/types/lombard_token_pool";
import { MockCcipOfframp } from "../target/types/mock_ccip_offramp";
import { MockCcipRmn } from "../target/types/mock_ccip_rmn";
import { waitForEvents, withBlockhashRetry } from "./utils/utils";
import {
  CcipMessageV1,
  ccipMessageId,
  encodeCcipMessageV1,
  encodeSvmDestBlob,
  packMessageBinding,
  protocolAmountBe,
  SvmTokenReceiverUsage,
  toAnchorMessageV1
} from "./utils/ccip_v2_utilities";

chai.use(chaiAsPromised);
const expect = chai.expect;

// Same wire format as tests/ccip.ts's BridgePayload; duplicated so this suite doesn't import
// ccip.ts (importing it would register the v1 describe block into this mocha run too).
class BridgePayload {
  version: string;
  token: string;
  sender: string;
  recipient: string;
  amount: string;
  optionalMessage: string;

  constructor(
    token: Uint8Array,
    sender: Uint8Array,
    recipient: Uint8Array,
    amount: number,
    optionalMessage: Uint8Array | null = null,
    version: number = optionalMessage ? 2 : 1
  ) {
    const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
    this.version = ("00" + version.toString(16)).slice(-2);
    this.token = hex(token);
    this.sender = hex(sender);
    this.recipient = hex(recipient);
    this.amount = ("0000000000000000000000000000000000000000000000000000000000000000" + amount.toString(16)).slice(-64);
    this.optionalMessage = optionalMessage ? hex(optionalMessage) : "";
  }

  bytes(): Buffer {
    return Buffer.from(
      this.version + this.token + this.sender + this.recipient + this.amount + this.optionalMessage,
      "hex"
    );
  }
}

describe("CCIP Token Pool v2 mode", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const consortium = anchor.workspace.Consortium as Program<Consortium>;
  const mailbox = anchor.workspace.Mailbox as Program<Mailbox>;
  const bridge = anchor.workspace.Bridge as Program<Bridge>;
  const tokenPool = anchor.workspace.LombardTokenPool as Program<LombardTokenPool>;
  const mockCcipOfframp = anchor.workspace.MockCcipOfframp as Program<MockCcipOfframp>;
  const mockCcipRmn = anchor.workspace.mockCcipRmn as Program<MockCcipRmn>;

  let nonceForeignChain = 0;
  let mailboxUtilities: MailboxUtilities;
  let consortiumUtility: ConsortiumUtility;

  const payer = Keypair.generate();
  const treasury = Keypair.generate();
  const user = Keypair.generate();
  const admin = Keypair.generate();
  const minter = Keypair.generate();
  const mintKeys = Keypair.fromSeed(Uint8Array.from(Array(32).fill(9)));

  let mint: PublicKey;
  let multisig: PublicKey;
  let userTA: PublicKey;
  let payerTA: PublicKey;

  let bridgeConfigPDA: PublicKey;
  let mailboxConfigPDA: PublicKey;
  let tokenPoolConfigPDA: PublicKey;
  let tokenPoolStatePDA: PublicKey;
  let tokenPoolSignerPDA: PublicKey;
  let tokenPoolSignerTA: PublicKey;
  let tokenPoolChainConfigPDA: PublicKey;
  let tokenPoolChainConfigV2PDA: PublicKey;
  let tokenPoolChainConfigOverridePDA: PublicKey;
  let tokenPoolSenderConfigPDA: PublicKey;
  let bridgeSenderConfigPDA: PublicKey;
  let bridgeLocalTokenConfigPDA: PublicKey;
  let bridgeRemoteTokenConfigPDA: PublicKey;
  let verifierConfigPDA: PublicKey;
  let verifierStorageLocationsPDA: PublicKey;
  let verifierRemoteChainConfigPDA: PublicKey;

  let mockCcipOfframpConfigPDA: PublicKey;
  let cpiSignerPDA: PublicKey;
  let ccvSignerPDA: PublicKey;
  let ccipAllowedOfframpPDA: PublicKey;
  let mockCcipRmnConfigPDA: PublicKey;
  let rmnCursesPDA: PublicKey;

  const tokenAuth = PublicKey.findProgramAddressSync([Buffer.from("token_authority")], bridge.programId)[0];

  const lchainId = Buffer.from("02296998a6f8e2a784db5d9f95e18fc23f70441a1039446801089879b08c7ef0", "hex");
  const foreignLchainId = Buffer.from(sha256("v2-foreign-lchain-id"), "hex");
  const foreignLchainIdBytes = Array.from(Uint8Array.from(foreignLchainId));
  const foreignMailboxAddress = Buffer.from(sha256("v2-foreign-mailbox-address"), "hex");
  const foreignMailboxAddressBytes = Array.from(Uint8Array.from(foreignMailboxAddress));
  const foreignBridgeAddress = Buffer.from(sha256("v2-foreign-bridge-address"), "hex");
  const foreignBridgeAddressBytes = Array.from(Uint8Array.from(foreignBridgeAddress));
  const foreignToken = Buffer.from(sha256("v2-foreign-token"), "hex");
  const foreignTokenBytes = Array.from(Uint8Array.from(foreignToken));
  const foreignAllowedCaller = Buffer.from(sha256("v2-foreign-allowed-caller"), "hex");
  const foreignPoolAddress = Buffer.from(sha256("v2-foreign-source-pool"), "hex");
  const foreignPoolAddressBytes = Array.from(Uint8Array.from(foreignPoolAddress));
  const foreignSender = Buffer.from(sha256("v2-foreign-sender"), "hex");

  const inboundMessagePath = Buffer.from(
    keccak256(Buffer.concat([foreignMailboxAddress, foreignLchainId, lchainId])).slice(2),
    "hex"
  );
  const [inboundMessagePathPDA] = PublicKey.findProgramAddressSync(
    [Buffer.from("inbound_message_path"), foreignLchainId],
    mailbox.programId
  );
  const [outboundMessagePathPDA] = PublicKey.findProgramAddressSync(
    [Buffer.from("outbound_message_path"), foreignLchainId],
    mailbox.programId
  );
  const outboundMessagePath = Buffer.from(
    keccak256(Buffer.concat([mailbox.programId.toBuffer(), lchainId, foreignLchainId])).slice(2),
    "hex"
  );
  const bridgeRemoteBridgeConfigPDA = PublicKey.findProgramAddressSync(
    [Buffer.from("remote_bridge_config"), foreignLchainId],
    bridge.programId
  )[0];

  const foreignChainSelector = new BN("7654321");
  const tokenPoolProgramData = PublicKey.findProgramAddressSync(
    [tokenPool.programId.toBuffer()],
    new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111")
  )[0];
  const mockCcipOfframpProgramData = PublicKey.findProgramAddressSync(
    [mockCcipOfframp.programId.toBuffer()],
    new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111")
  )[0];
  const mockCcipRmnProgramData = PublicKey.findProgramAddressSync(
    [mockCcipRmn.programId.toBuffer()],
    new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111")
  )[0];

  const defaultMaxPayloadSize = 1000;
  const feePerByte = new BN(1000000);

  // Randomly generated CCVs for the chain_config_v2 threshold-escalation checks
  const ordinaryOutboundCcv = Keypair.generate().publicKey;
  const thresholdOutboundCcv = Keypair.generate().publicKey;
  const ccvThresholdAmount = 5000;

  let altAccount: AddressLookupTableAccount;
  const v2Events: { returnData: Buffer }[] = [];
  let v2Listener: number;

  async function fundWallet(account: Keypair | PublicKey, amount: number) {
    const publicKey = account instanceof Keypair ? account.publicKey : account;
    const tx = await provider.connection.requestAirdrop(publicKey, amount);
    const lastBlockHash = await provider.connection.getLatestBlockhash();
    await provider.connection.confirmTransaction({
      blockhash: lastBlockHash.blockhash,
      lastValidBlockHeight: lastBlockHash.lastValidBlockHeight,
      signature: tx
    });
  }

  // Wraps a pre-built pool instruction into the mock's generic v2 trampoline: the mock re-signs
  // its cpi_signer/ccv_signer PDAs, exactly as the real router/offramp/executor would.
  async function executeV2ViaMock(innerIx: TransactionInstruction): Promise<void> {
    const mockIx = await mockCcipOfframp.methods
      .executeV2(innerIx.data)
      .accountsPartial({
        authority: payer.publicKey,
        tokenPool: tokenPool.programId,
        cpiSigner: cpiSignerPDA,
        ccvSigner: ccvSignerPDA
      })
      .remainingAccounts(innerIx.keys.map(k => ({ pubkey: k.pubkey, isWritable: k.isWritable, isSigner: false })))
      .instruction();

    const computeIx = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 });
    const { blockhash, lastValidBlockHeight } = await provider.connection.getLatestBlockhash();
    const message = new anchor.web3.TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: blockhash,
      instructions: [computeIx, mockIx]
    }).compileToV0Message(altAccount ? [altAccount] : []);
    const transaction = new anchor.web3.VersionedTransaction(message);
    transaction.sign([payer]);
    const signature = await provider.connection.sendRawTransaction(transaction.serialize());
    const confirmation = await provider.connection.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      "confirmed"
    );
    if (confirmation.value.err) {
      throw new Error(`transaction ${signature} failed: ${JSON.stringify(confirmation.value.err)}`);
    }
  }

  function decodeLockOrBurnOutV2(data: Buffer) {
    let offset = 0;
    const destTokenAddressLen = data.readUInt32LE(offset);
    offset += 4;
    const destTokenAddress = data.subarray(offset, offset + destTokenAddressLen);
    offset += destTokenAddressLen;
    const destPoolDataLen = data.readUInt32LE(offset);
    offset += 4;
    const destPoolData = data.subarray(offset, offset + destPoolDataLen);
    offset += destPoolDataLen;
    const destTokenAmount = new BN(data.subarray(offset, offset + 8), "le");
    return { destTokenAddress, destPoolData, destTokenAmount };
  }

  function outboundCcipMessage(netAmount: number, finalityFlags: number): CcipMessageV1 {
    return {
      sourceChainSelector: new BN(1), // local chain's own selector; opaque to the verifier
      destChainSelector: foreignChainSelector,
      messageNumber: new BN(nonceForeignChain),
      executionGasLimit: 500000,
      ccipReceiveGasLimit: 0,
      finalityFlags,
      finalityBlockDepth: 0,
      ccvAndExecutorHash: Buffer.alloc(32),
      onRampAddress: Buffer.alloc(0),
      offRampAddress: Buffer.alloc(0),
      sender: user.publicKey.toBuffer(),
      receiver: Buffer.alloc(0),
      destBlob: Buffer.alloc(0),
      tokenTransfer: {
        amountBe: protocolAmountBe(netAmount),
        sourcePoolAddress: tokenPoolStatePDA.toBuffer(),
        sourceTokenAddress: mint.toBuffer(),
        destTokenAddress: foreignToken,
        tokenReceiver: foreignSender, // any 32-byte dest-chain recipient
        extraData: Buffer.alloc(0)
      },
      data: Buffer.alloc(0)
    };
  }

  function inboundCcipMessage(amount: number, finalityFlags: number): CcipMessageV1 {
    return {
      sourceChainSelector: foreignChainSelector,
      destChainSelector: new BN(1),
      messageNumber: new BN(nonceForeignChain),
      executionGasLimit: 500000,
      ccipReceiveGasLimit: 0,
      finalityFlags,
      finalityBlockDepth: 0,
      ccvAndExecutorHash: Buffer.alloc(32),
      onRampAddress: Buffer.alloc(0),
      offRampAddress: Buffer.alloc(0),
      sender: foreignSender,
      receiver: Buffer.alloc(0),
      destBlob: encodeSvmDestBlob(SvmTokenReceiverUsage.UseAsIs),
      tokenTransfer: {
        amountBe: protocolAmountBe(amount),
        sourcePoolAddress: foreignPoolAddress,
        sourceTokenAddress: foreignToken,
        destTokenAddress: mint.toBuffer(),
        tokenReceiver: userTA.toBuffer(),
        extraData: Buffer.alloc(0)
      },
      data: Buffer.alloc(0)
    };
  }

  // Delivers a Lombard GMP message carrying `bridgeAmount` tokens for userTA, bound to
  // `messageId` via the optional-message binding. Returns the delivered payload hash.
  async function deliverBoundPayload(bridgeAmount: number, messageId: Buffer): Promise<Buffer> {
    const payload = new BridgePayload(
      mint.toBytes(),
      foreignSender,
      userTA.toBytes(),
      bridgeAmount,
      packMessageBinding(messageId)
    );
    const message = messageV1(
      inboundMessagePath,
      nonceForeignChain++,
      foreignBridgeAddress,
      bridge.programId.toBuffer(),
      verifierConfigPDA.toBuffer(),
      payload.bytes()
    );
    const { payloadHash } = await mailboxUtilities.deliverMessage(
      foreignMailboxAddress,
      foreignLchainId,
      payer,
      message
    );
    return payloadHash;
  }

  async function verifyInstruction(messageId: Buffer, encodedMessage: Buffer, payloadHash: Buffer) {
    const messageInfoPDA = PublicKey.findProgramAddressSync(
      [Buffer.from("message"), payloadHash],
      mailbox.programId
    )[0];
    const messageHandledPDA = PublicKey.findProgramAddressSync(
      [Buffer.from("message_handled"), payloadHash],
      bridge.programId
    )[0];
    return tokenPool.methods
      .verify({
        messageId: Array.from(messageId),
        encodedMessage,
        verifierResults: payloadHash
      })
      .accountsPartial({
        verifierConfig: verifierConfigPDA,
        remoteChainConfig: verifierRemoteChainConfigPDA,
        authority: ccvSignerPDA,
        offrampProgram: mockCcipOfframp.programId,
        allowedOfframp: ccipAllowedOfframpPDA,
        state: tokenPoolStatePDA,
        tokenProgram: spl.TOKEN_PROGRAM_ID,
        mint,
        poolSigner: tokenPoolSignerPDA,
        receiverTokenAccount: userTA,
        mintAuthority: multisig,
        tokenAuthority: tokenAuth,
        bridge: bridge.programId,
        bridgeConfig: bridgeConfigPDA,
        mailbox: mailbox.programId,
        mailboxConfig: mailboxConfigPDA,
        localTokenConfig: bridgeLocalTokenConfigPDA,
        systemProgram: SystemProgram.programId,
        remoteBridgeConfig: bridgeRemoteBridgeConfigPDA,
        remoteTokenConfig: bridgeRemoteTokenConfigPDA,
        chainConfig: tokenPoolChainConfigPDA,
        inboundMessagePath: inboundMessagePathPDA,
        messageInfo: messageInfoPDA,
        messageHandled: messageHandledPDA
      })
      .instruction();
  }

  async function releaseOrMintV2Instruction(amount: number, finalityFlags: number) {
    return tokenPool.methods
      .releaseOrMintTokensV2({
        originalSender: { address: foreignSender },
        remoteChainSelector: foreignChainSelector,
        receiver: userTA,
        amount: { beBytes: Array.from(protocolAmountBe(amount)) },
        localToken: mint,
        sourcePoolAddress: { address: foreignPoolAddress },
        sourcePoolData: Buffer.alloc(0),
        requestedFinalityConfig: { flags: finalityFlags, blockDepth: 0 },
        receiverUsage: { useAsIs: {} }
      })
      .accountsPartial({
        authority: cpiSignerPDA,
        offrampProgram: mockCcipOfframp.programId,
        allowedOfframp: ccipAllowedOfframpPDA,
        state: tokenPoolStatePDA,
        tokenProgram: spl.TOKEN_PROGRAM_ID,
        mint,
        poolSigner: tokenPoolSignerPDA,
        poolTokenAccount: tokenPoolSignerTA,
        chainConfig: tokenPoolChainConfigPDA,
        chainConfigOverride: tokenPoolChainConfigOverridePDA,
        receiverTokenAccount: userTA
      })
      .instruction();
  }

  before("fund wallets, deploy infra programs and configure the bridge path", async () => {
    await fundWallet(payer, 25 * LAMPORTS_PER_SOL);
    await fundWallet(user, 25 * LAMPORTS_PER_SOL);
    await fundWallet(admin, 25 * LAMPORTS_PER_SOL);
    await fundWallet(minter, 25 * LAMPORTS_PER_SOL);

    multisig = await spl.createMultisig(provider.connection, admin, [tokenAuth, minter.publicKey], 1);
    mint = await spl.createMint(provider.connection, admin, multisig, admin.publicKey, 8, mintKeys);

    [bridgeConfigPDA] = PublicKey.findProgramAddressSync([Buffer.from("bridge_config")], bridge.programId);
    [mailboxConfigPDA] = PublicKey.findProgramAddressSync([Buffer.from("mailbox_config")], mailbox.programId);
    [tokenPoolConfigPDA] = PublicKey.findProgramAddressSync([Buffer.from("lombard_pool_config")], tokenPool.programId);
    [tokenPoolStatePDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("ccip_tokenpool_config"), mint.toBytes()],
      tokenPool.programId
    );
    [tokenPoolSignerPDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("ccip_tokenpool_signer"), mint.toBytes()],
      tokenPool.programId
    );
    [tokenPoolChainConfigPDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("ccip_tokenpool_chainconfig"), foreignChainSelector.toBuffer("le", 8), mint.toBytes()],
      tokenPool.programId
    );
    [tokenPoolChainConfigV2PDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("ccip_tokenpool_chainconfig_2_0"), foreignChainSelector.toBuffer("le", 8), mint.toBytes()],
      tokenPool.programId
    );
    [tokenPoolChainConfigOverridePDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("chainconfig_override"), foreignChainSelector.toBuffer("le", 8), mint.toBytes(), Buffer.from("ftf")],
      tokenPool.programId
    );
    [verifierConfigPDA] = PublicKey.findProgramAddressSync([Buffer.from("config")], tokenPool.programId);
    [verifierStorageLocationsPDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("lombard_verifier_storage_locs")],
      tokenPool.programId
    );
    [verifierRemoteChainConfigPDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("lombard_verifier_remote_chain"), foreignChainSelector.toBuffer("le", 8)],
      tokenPool.programId
    );
    tokenPoolSenderConfigPDA = PublicKey.findProgramAddressSync(
      [Buffer.from("sender_config"), tokenPoolSignerPDA.toBuffer()],
      bridge.programId
    )[0];
    bridgeSenderConfigPDA = PublicKey.findProgramAddressSync(
      [Buffer.from("sender_config"), bridgeConfigPDA.toBuffer()],
      mailbox.programId
    )[0];
    bridgeLocalTokenConfigPDA = PublicKey.findProgramAddressSync(
      [Buffer.from("local_token_config"), mint.toBytes()],
      bridge.programId
    )[0];
    bridgeRemoteTokenConfigPDA = PublicKey.findProgramAddressSync(
      [Buffer.from("remote_token_config"), mint.toBytes(), foreignLchainId],
      bridge.programId
    )[0];

    [mockCcipOfframpConfigPDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("ccip_mock_config")],
      mockCcipOfframp.programId
    );
    [rmnCursesPDA] = PublicKey.findProgramAddressSync([Buffer.from("curses")], mockCcipRmn.programId);
    [mockCcipRmnConfigPDA] = PublicKey.findProgramAddressSync([Buffer.from("config")], mockCcipRmn.programId);
    [cpiSignerPDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("external_token_pools_signer"), tokenPool.programId.toBytes()],
      mockCcipOfframp.programId
    );
    [ccvSignerPDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("ccv_signer"), tokenPool.programId.toBytes()],
      mockCcipOfframp.programId
    );
    [ccipAllowedOfframpPDA] = PublicKey.findProgramAddressSync(
      [Buffer.from("allowed_offramp"), foreignChainSelector.toBuffer("le", 8), mockCcipOfframp.programId.toBytes()],
      mockCcipOfframp.programId
    );

    tokenPoolSignerTA = await spl.createAssociatedTokenAccount(
      provider.connection,
      admin,
      mint,
      tokenPoolSignerPDA,
      undefined,
      spl.TOKEN_PROGRAM_ID,
      spl.ASSOCIATED_TOKEN_PROGRAM_ID,
      true
    );
    userTA = await spl.createAssociatedTokenAccount(provider.connection, user, mint, user.publicKey);
    payerTA = await spl.createAssociatedTokenAccount(provider.connection, payer, mint, payer.publicKey);

    await fundWallet(tokenPoolSignerPDA, 25 * LAMPORTS_PER_SOL);
    await fundWallet(cpiSignerPDA, 25 * LAMPORTS_PER_SOL);

    consortiumUtility = new ConsortiumUtility(consortium);
    consortiumUtility.generateAndAddKeypairs(3);
    await consortiumUtility.initializeConsortiumProgram(admin);

    mailboxUtilities = new MailboxUtilities(consortiumUtility, lchainId, admin, treasury.publicKey);

    await withBlockhashRetry(() =>
      mailbox.methods
        .initialize(admin.publicKey, consortium.programId, treasury.publicKey, defaultMaxPayloadSize, feePerByte)
        .accounts({ deployer: provider.wallet.publicKey })
        .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
        .rpc({ commitment: "confirmed" })
    );
    await withBlockhashRetry(() =>
      bridge.methods
        .initialize(admin.publicKey, mailbox.programId)
        .accounts({ deployer: provider.wallet.publicKey, mint })
        .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
        .rpc({ commitment: "confirmed" })
    );

    // Lombard bridge/mailbox path config, both directions (mirrors ccip.ts's per-suite befores)
    await withBlockhashRetry(() =>
      mailbox.methods
        .enableInboundMessagePath(foreignLchainIdBytes, foreignMailboxAddressBytes)
        .accounts({ admin: admin.publicKey })
        .signers([admin])
        .rpc({ commitment: "confirmed" })
    );
    await withBlockhashRetry(() =>
      mailbox.methods
        .enableOutboundMessagePath(foreignLchainIdBytes)
        .accounts({ admin: admin.publicKey })
        .signers([admin])
        .rpc({ commitment: "confirmed" })
    );
    await withBlockhashRetry(() =>
      mailbox.methods
        .setSenderConfig(bridgeConfigPDA, defaultMaxPayloadSize + 100, true, bridge.programId)
        .accounts({ admin: admin.publicKey })
        .signers([admin])
        .rpc({ commitment: "confirmed" })
    );
    await withBlockhashRetry(() =>
      bridge.methods
        .setRemoteBridgeConfig(foreignLchainIdBytes, foreignBridgeAddressBytes)
        .accounts({ admin: admin.publicKey })
        .signers([admin])
        .rpc({ commitment: "confirmed" })
    );
    await withBlockhashRetry(() =>
      bridge.methods
        .setLocalTokenConfig(mint)
        .accounts({ admin: admin.publicKey })
        .signers([admin])
        .rpc({ commitment: "confirmed" })
    );
    await withBlockhashRetry(() =>
      bridge.methods
        .setRemoteTokenConfig(mint, foreignLchainIdBytes, foreignTokenBytes, 3)
        .accounts({ admin: admin.publicKey })
        .signers([admin])
        .rpc({ commitment: "confirmed" })
    );
    await withBlockhashRetry(() =>
      bridge.methods
        .setSenderConfig(tokenPoolSignerPDA, new BN(10000), true)
        .accounts({ admin: admin.publicKey })
        .signers([admin])
        .rpc({ commitment: "confirmed" })
    );

    await withBlockhashRetry(() =>
      mockCcipOfframp.methods
        .initialize(tokenPool.programId)
        .accountsPartial({
          deployer: provider.wallet.publicKey,
          programData: mockCcipOfframpProgramData,
          config: mockCcipOfframpConfigPDA
        })
        .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
        .rpc({ commitment: "confirmed" })
    );
    await withBlockhashRetry(() =>
      mockCcipOfframp.methods
        .addOfframp(foreignChainSelector, mockCcipOfframp.programId)
        .accounts({ authority: admin.publicKey })
        .signers([admin])
        .rpc({ commitment: "confirmed" })
    );
    await withBlockhashRetry(() =>
      mockCcipRmn.methods
        .initialize()
        .accountsPartial({
          deployer: provider.wallet.publicKey,
          programData: mockCcipRmnProgramData,
          config: mockCcipRmnConfigPDA,
          curses: rmnCursesPDA
        })
        .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
        .rpc({ commitment: "confirmed" })
    );

    await spl.mintTo(provider.connection, minter, mint, payerTA, multisig, 100000000, [minter]);
  });

  describe("initialize token pool", () => {
    it("initGlobalConfig + initialize: successful", async () => {
      await withBlockhashRetry(() =>
        tokenPool.methods
          .initGlobalConfig()
          .accountsPartial({
            programData: tokenPoolProgramData,
            config: tokenPoolConfigPDA,
            authority: provider.wallet.publicKey
          })
          .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
          .rpc({ commitment: "confirmed" })
      );
      await withBlockhashRetry(() =>
        tokenPool.methods
          .initialize(mockCcipOfframp.programId, mockCcipRmn.programId, bridge.programId)
          .accountsPartial({
            state: tokenPoolStatePDA,
            mint,
            programData: tokenPoolProgramData,
            config: tokenPoolConfigPDA
          })
          .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
          .rpc({ commitment: "confirmed" })
      );
      const state = await tokenPool.account.state.fetch(tokenPoolStatePDA);
      expect(state.config.router.toBase58()).to.eq(mockCcipOfframp.programId.toBase58());
    });

    it("init chain remote config + append remote pool address: successful", async () => {
      await withBlockhashRetry(() =>
        tokenPool.methods
          .initChainRemoteConfig(
            foreignChainSelector,
            mint,
            {
              poolAddresses: [],
              tokenAddress: { address: foreignToken },
              decimals: 8
            },
            foreignLchainIdBytes,
            foreignPoolAddressBytes
          )
          .accountsPartial({
            state: tokenPoolStatePDA,
            chainConfig: tokenPoolChainConfigPDA,
            authority: provider.wallet.publicKey
          })
          .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
          .rpc({ commitment: "confirmed" })
      );
      await withBlockhashRetry(() =>
        tokenPool.methods
          .appendRemotePoolAddresses(foreignChainSelector, mint, [{ address: foreignPoolAddress }])
          .accountsPartial({
            state: tokenPoolStatePDA,
            chainConfig: tokenPoolChainConfigPDA,
            authority: provider.wallet.publicKey
          })
          .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
          .rpc({ commitment: "confirmed" })
      );
    });
  });

  describe("initialize verifier", () => {
    it("initialize_verifier: successful", async () => {
      await withBlockhashRetry(() =>
        tokenPool.methods
          .initializeVerifier()
          .accountsPartial({
            verifierConfig: verifierConfigPDA,
            verifierStorageLocations: verifierStorageLocationsPDA,
            authority: provider.wallet.publicKey,
            programData: tokenPoolProgramData
          })
          .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
          .rpc({ commitment: "confirmed" })
      );
      const cfg = await tokenPool.account.verifierConfig.fetch(verifierConfigPDA);
      expect(cfg.owner.toBase58()).to.eq(provider.wallet.publicKey.toBase58());
      expect(cfg.supportedTokens).to.be.empty;
    });

    it("init_verifier_chain_config: successful", async () => {
      await withBlockhashRetry(() =>
        tokenPool.methods
          .initVerifierChainConfig({
            remoteChainSelector: foreignChainSelector,
            chainConfig: {
              routerSigner: ccvSignerPDA,
              fee: [0],
              gasForVerification: [100000],
              payloadSizeBytes: 1000
            }
          })
          .accountsPartial({
            verifierConfig: verifierConfigPDA,
            authority: provider.wallet.publicKey,
            remoteChainConfig: verifierRemoteChainConfigPDA
          })
          .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
          .rpc({ commitment: "confirmed" })
      );
      const cfg = await tokenPool.account.verifierRemoteChainConfig.fetch(verifierRemoteChainConfigPDA);
      expect(cfg.adminConfig.routerSigner.toBase58()).to.eq(ccvSignerPDA.toBase58());
    });

    it("set_verifier_path: successful", async () => {
      await withBlockhashRetry(() =>
        tokenPool.methods
          .setVerifierPath(
            foreignChainSelector,
            Array.from(foreignLchainId),
            Array.from(foreignAllowedCaller),
            Array.from(foreignBridgeAddress)
          )
          .accountsPartial({
            verifierConfig: verifierConfigPDA,
            authority: provider.wallet.publicKey,
            remoteChainConfig: verifierRemoteChainConfigPDA
          })
          .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
          .rpc({ commitment: "confirmed" })
      );
      const cfg = await tokenPool.account.verifierRemoteChainConfig.fetch(verifierRemoteChainConfigPDA);
      expect(Buffer.from(cfg.path.lChainId)).to.deep.eq(foreignLchainId);
      expect(Buffer.from(cfg.path.remoteBridgeSender)).to.deep.eq(foreignBridgeAddress);
    });

    it("set_verifier_supported_tokens: successful", async () => {
      await withBlockhashRetry(() =>
        tokenPool.methods
          .setVerifierSupportedTokens([], [{ localToken: mint, localAdapter: null }])
          .accountsPartial({
            verifierConfig: verifierConfigPDA,
            authority: provider.wallet.publicKey
          })
          .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
          .rpc({ commitment: "confirmed" })
      );
      const cfg = await tokenPool.account.verifierConfig.fetch(verifierConfigPDA);
      expect(cfg.supportedTokens.map(t => t.localToken.toBase58())).to.deep.eq([mint.toBase58()]);
    });
  });

  describe("chain config v2 and overrides", () => {
    async function requiredCcvs(
      amount: number,
      direction: { outbound: Record<string, never> } | { inbound: Record<string, never> },
      finalityFlags = 0
    ): Promise<string[]> {
      const out = await tokenPool.methods
        .getRequiredCcvs({
          remoteChainSelector: foreignChainSelector,
          amount: { beBytes: Array.from(protocolAmountBe(amount)) },
          localToken: mint,
          direction,
          requestedFinalityConfig: { flags: finalityFlags, blockDepth: 0 }
        })
        .accountsPartial({
          state: tokenPoolStatePDA,
          chainConfig: tokenPoolChainConfigPDA,
          chainConfigV2: tokenPoolChainConfigV2PDA
        })
        .view();
      return out.requiredCcvs.map((k: PublicKey) => k.toBase58());
    }

    it("get_required_ccvs without chain_config_v2 returns the fixed base", async () => {
      expect(await requiredCcvs(1000, { outbound: {} })).to.deep.eq([
        tokenPool.programId.toBase58(),
        PublicKey.default.toBase58()
      ]);
    });

    it("init_chain_config_v2: successful", async () => {
      await withBlockhashRetry(() =>
        tokenPool.methods
          .initChainConfigV2({
            mint,
            remoteChainSelector: foreignChainSelector,
            allowedFinalityConfig: { flags: 1, blockDepth: 0 },
            tokenTransferFeeConfig: {
              destGasOverhead: [90000],
              destBytesOverhead: 64,
              finalityFee: [10],
              fastFinalityFee: [20],
              finalityBpsFee: 0, // this pool rejects non-zero BPS fees (UnsupportedBpsFee)
              fastFinalityBpsFee: 0,
              isEnabled: true
            },
            ccvConfig: {
              thresholdAmount: new BN(ccvThresholdAmount),
              outboundCcvs: [ordinaryOutboundCcv],
              thresholdOutboundCcvs: [thresholdOutboundCcv],
              inboundCcvs: [],
              thresholdInboundCcvs: []
            }
          })
          .accountsPartial({
            state: tokenPoolStatePDA,
            chainConfigV2: tokenPoolChainConfigV2PDA,
            authority: provider.wallet.publicKey
          })
          .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
          .rpc({ commitment: "confirmed" })
      );
      const cfg = await tokenPool.account.chainConfigV2.fetch(tokenPoolChainConfigV2PDA);
      expect(cfg.allowedFinalityConfig.flags).to.eq(1);
      expect(cfg.tokenTransferFeeConfig.isEnabled).to.be.true;
    });

    it("get_required_ccvs applies the configured CCVs and threshold escalation", async () => {
      const base = [tokenPool.programId.toBase58(), PublicKey.default.toBase58()];
      expect(await requiredCcvs(1000, { outbound: {} })).to.deep.eq([...base, ordinaryOutboundCcv.toBase58()]);
      expect(await requiredCcvs(ccvThresholdAmount, { outbound: {} })).to.deep.eq([
        ...base,
        ordinaryOutboundCcv.toBase58(),
        thresholdOutboundCcv.toBase58()
      ]);
      expect(await requiredCcvs(2000, { inbound: {} })).to.deep.eq(base);
    });

    it("init_chain_config_override: successful", async () => {
      await withBlockhashRetry(() =>
        tokenPool.methods
          .initChainConfigOverride({
            remoteChainSelector: foreignChainSelector,
            mint,
            overrideType: { ftf: {} },
            inbound: { enabled: true, capacity: new BN(100000), rate: new BN(100) },
            outbound: { enabled: true, capacity: new BN(100000), rate: new BN(100) }
          })
          .accountsPartial({
            state: tokenPoolStatePDA,
            chainConfigOverride: tokenPoolChainConfigOverridePDA,
            authority: provider.wallet.publicKey
          })
          .signers([Keypair.fromSecretKey(provider.wallet.payer.secretKey)])
          .rpc({ commitment: "confirmed" })
      );
      const cfg = await tokenPool.account.chainConfigOverride.fetch(tokenPoolChainConfigOverridePDA);
      expect(cfg.base.outboundRateLimit.cfg.enabled).to.be.true;
      expect(cfg.base.outboundRateLimit.cfg.capacity.toNumber()).to.eq(100000);
    });
  });

  describe("v2 token transfers", () => {
    before("create ALT and subscribe to mock events", async () => {
      v2Listener = mockCcipOfframp.addEventListener("mockCcipV2Executed", event => {
        v2Events.push({ returnData: Buffer.from(event.returnData as Uint8Array) });
      });

      const currentSlot = await provider.connection.getSlot();
      const validBlocks = await provider.connection.getBlocks(Math.max(0, currentSlot - 20), undefined, "confirmed");
      if (validBlocks.length === 0) {
        throw new Error("No valid blocks found for ALT creation");
      }
      const [lookupTableInst, lookupTableAddress] = AddressLookupTableProgram.createLookupTable({
        authority: payer.publicKey,
        payer: payer.publicKey,
        recentSlot: validBlocks[0]
      });
      await provider.sendAndConfirm(new anchor.web3.Transaction().add(lookupTableInst), [payer]);
      const altAddresses = [
        mint,
        multisig,
        tokenAuth,
        userTA,
        tokenPoolStatePDA,
        tokenPoolSignerPDA,
        tokenPoolSignerTA,
        tokenPoolChainConfigPDA,
        tokenPoolChainConfigV2PDA,
        tokenPoolChainConfigOverridePDA,
        verifierConfigPDA,
        verifierRemoteChainConfigPDA,
        tokenPool.programId,
        bridge.programId,
        bridgeConfigPDA,
        tokenPoolSenderConfigPDA,
        bridgeLocalTokenConfigPDA,
        bridgeRemoteBridgeConfigPDA,
        bridgeRemoteTokenConfigPDA,
        mailbox.programId,
        mailboxConfigPDA,
        inboundMessagePathPDA,
        outboundMessagePathPDA,
        bridgeSenderConfigPDA,
        SystemProgram.programId,
        spl.TOKEN_PROGRAM_ID,
        mockCcipOfframp.programId,
        cpiSignerPDA,
        ccvSignerPDA,
        ccipAllowedOfframpPDA
      ];
      // Two extend txs: all 30 addresses in one would exceed the 1232-byte packet limit
      for (let i = 0; i < altAddresses.length; i += 15) {
        const extendInstruction = AddressLookupTableProgram.extendLookupTable({
          payer: payer.publicKey,
          authority: payer.publicKey,
          lookupTable: lookupTableAddress,
          addresses: altAddresses.slice(i, i + 15)
        });
        await provider.sendAndConfirm(new anchor.web3.Transaction().add(extendInstruction), [payer]);
      }
      // ALT activates on the next slot
      await new Promise(resolve => setTimeout(resolve, 2000));
      altAccount = (await provider.connection.getAddressLookupTable(lookupTableAddress)).value!;
    });

    after(async () => {
      await mockCcipOfframp.removeEventListener(v2Listener);
    });

    async function sendTokensV2(amountToSend: number, finalityFlags: number) {
      await spl.transfer(provider.connection, payer, payerTA, tokenPoolSignerTA, payer, amountToSend);

      const eventsBefore = v2Events.length;
      const lockOrBurnIx = await tokenPool.methods
        .lockOrBurnTokensV2({
          receiver: foreignSender,
          remoteChainSelector: foreignChainSelector,
          originalSender: user.publicKey,
          amount: new BN(amountToSend),
          localToken: mint,
          requestedFinalityConfig: { flags: finalityFlags, blockDepth: 0 },
          tokenArgs: Buffer.alloc(0)
        })
        .accountsPartial({
          authority: cpiSignerPDA,
          state: tokenPoolStatePDA,
          tokenProgram: spl.TOKEN_PROGRAM_ID,
          mint,
          poolSigner: tokenPoolSignerPDA,
          poolTokenAccount: tokenPoolSignerTA,
          chainConfig: tokenPoolChainConfigPDA,
          chainConfigV2: tokenPoolChainConfigV2PDA,
          chainConfigOverride: tokenPoolChainConfigOverridePDA
        })
        .instruction();
      await executeV2ViaMock(lockOrBurnIx);
      await waitForEvents(v2Events, eventsBefore + 1);
      const lockOrBurnOut = decodeLockOrBurnOutV2(v2Events[eventsBefore].returnData);
      // No BPS fees on this pool, so the full amount goes cross-chain
      expect(lockOrBurnOut.destTokenAmount.toNumber()).to.eq(amountToSend);
      expect(lockOrBurnOut.destTokenAddress).to.deep.eq(foreignToken);

      const ccipMessage = outboundCcipMessage(amountToSend, finalityFlags);
      const encodedMessage = encodeCcipMessageV1(ccipMessage);
      const messageId = ccipMessageId(encodedMessage);

      const mailboxCfg = await mailbox.account.config.fetch(mailboxConfigPDA);
      const outboundMessagePDA = PublicKey.findProgramAddressSync(
        [Buffer.from("outbound_message"), mailboxCfg.globalNonce.toArrayLike(Buffer, "be", 8)],
        mailbox.programId
      )[0];

      const startVerificationIx = await tokenPool.methods
        .startVerificationAtSource({
          message: toAnchorMessageV1(ccipMessage),
          messageId: Array.from(messageId),
          feeToken: { token: PublicKey.default, amount: new BN(0) },
          verifierArgs: Buffer.alloc(0)
        })
        .accountsPartial({
          verifierConfig: verifierConfigPDA,
          authority: ccvSignerPDA,
          remoteChainConfig: verifierRemoteChainConfigPDA,
          tokenProgram: spl.TOKEN_PROGRAM_ID,
          mint,
          poolSigner: tokenPoolSignerPDA,
          poolTokenAccount: tokenPoolSignerTA,
          bridge: bridge.programId,
          bridgeConfig: bridgeConfigPDA,
          bridgeSenderConfig: tokenPoolSenderConfigPDA,
          remoteBridgeConfig: bridgeRemoteBridgeConfigPDA,
          localTokenConfig: bridgeLocalTokenConfigPDA,
          remoteTokenConfig: bridgeRemoteTokenConfigPDA,
          mailbox: mailbox.programId,
          mailboxConfig: mailboxConfigPDA,
          outboundMessagePath: outboundMessagePathPDA,
          outboundMessage: outboundMessagePDA,
          mailboxSenderConfig: bridgeSenderConfigPDA,
          treasury: null,
          systemProgram: SystemProgram.programId
        })
        .instruction();
      await executeV2ViaMock(startVerificationIx);
      await waitForEvents(v2Events, eventsBefore + 2);

      const expectedBody = new BridgePayload(
        foreignToken,
        user.publicKey.toBytes(),
        foreignSender,
        amountToSend,
        packMessageBinding(messageId)
      );
      const expectedGmpMessage = messageV1(
        outboundMessagePath,
        mailboxCfg.globalNonce.toNumber(),
        bridge.programId.toBuffer(),
        foreignBridgeAddress,
        foreignAllowedCaller,
        expectedBody.bytes()
      );
      const outboundMessageAccount = await provider.connection.getAccountInfo(outboundMessagePDA);
      expect(outboundMessageAccount!.data).to.deep.eq(expectedGmpMessage);

      // start_verification_at_source returns the payload hash (borsh Vec<u8>: 4-byte LE length + data)
      const returned = v2Events[eventsBefore + 1].returnData;
      expect(returned.readUInt32LE(0)).to.eq(32);
      expect(returned.subarray(4).toString("hex")).to.eq(sha256(outboundMessageAccount!.data));
    }

    describe("outgoing CCIP v2 transfer", () => {
      it("sends tokens with full finality (lock_or_burn_tokens_v2 + start_verification_at_source)", async () => {
        const supplyBefore = (await spl.getMint(provider.connection, mint)).supply;
        await sendTokensV2(1000, 0);
        // bridge::deposit burns the custody balance, so the pool ATA drains and supply shrinks
        const poolBalance = await spl.getAccount(provider.connection, tokenPoolSignerTA);
        expect(poolBalance.amount).to.eq(BigInt(0));
        const supplyAfter = (await spl.getMint(provider.connection, mint)).supply;
        expect(supplyAfter).to.eq(supplyBefore - BigInt(1000));
      });

      it("sends tokens with fast finality, consuming the FTF override rate limit", async () => {
        const overrideBefore = await tokenPool.account.chainConfigOverride.fetch(tokenPoolChainConfigOverridePDA);
        await sendTokensV2(500, 1);
        const overrideAfter = await tokenPool.account.chainConfigOverride.fetch(tokenPoolChainConfigOverridePDA);
        // tokens is only rewritten on consume; the bucket was full, so the result is exact
        expect(overrideBefore.base.outboundRateLimit.tokens.toNumber()).to.eq(100000);
        expect(overrideAfter.base.outboundRateLimit.tokens.toNumber()).to.eq(100000 - 500);
      });
    });

    describe("incoming CCIP v2 transfer", () => {
      async function receiveTokensV2(amount: number, finalityFlags: number) {
        const ccipMessage = inboundCcipMessage(amount, finalityFlags);
        const encodedMessage = encodeCcipMessageV1(ccipMessage);
        const messageId = ccipMessageId(encodedMessage);
        const payloadHash = await deliverBoundPayload(amount, messageId);

        const balanceBefore = (await spl.getAccount(provider.connection, userTA)).amount;
        const eventsBefore = v2Events.length;

        await executeV2ViaMock(await verifyInstruction(messageId, encodedMessage, payloadHash));
        const balanceAfterVerify = (await spl.getAccount(provider.connection, userTA)).amount;
        expect(balanceAfterVerify).to.eq(balanceBefore + BigInt(amount));

        await executeV2ViaMock(await releaseOrMintV2Instruction(amount, finalityFlags));
        await waitForEvents(v2Events, eventsBefore + 2);
        // ReleaseOrMintOutV2 return data: destination_amount as u64 LE
        const releaseOut = v2Events[eventsBefore + 1].returnData;
        expect(new BN(releaseOut.subarray(0, 8), "le").toNumber()).to.eq(amount);
      }

      it("receives tokens (verify + release_or_mint_tokens_v2)", async () => {
        await receiveTokensV2(2000, 0);
      });

      it("receives a fast-finality transfer, consuming the FTF inbound override", async () => {
        const overrideBefore = await tokenPool.account.chainConfigOverride.fetch(tokenPoolChainConfigOverridePDA);
        await receiveTokensV2(700, 1);
        const overrideAfter = await tokenPool.account.chainConfigOverride.fetch(tokenPoolChainConfigOverridePDA);
        // tokens is only rewritten on consume; the bucket was full, so the result is exact
        expect(overrideBefore.base.inboundRateLimit.tokens.toNumber()).to.eq(100000);
        expect(overrideAfter.base.inboundRateLimit.tokens.toNumber()).to.eq(100000 - 700);
      });

      it("rejects a payload bound to a different message id", async () => {
        const amount = 300;
        const ccipMessage = inboundCcipMessage(amount, 0);
        const encodedMessage = encodeCcipMessageV1(ccipMessage);
        const messageId = ccipMessageId(encodedMessage);
        const wrongId = Buffer.from(sha256("some-unrelated-message-id"), "hex");
        const payloadHash = await deliverBoundPayload(amount, wrongId);

        const balanceBefore = (await spl.getAccount(provider.connection, userTA)).amount;
        const rejection: unknown = await expect(
          executeV2ViaMock(await verifyInstruction(messageId, encodedMessage, payloadHash))
        ).to.be.rejected;
        const rejectionText = `${rejection}\n${((rejection as { logs?: string[] }).logs ?? []).join("\n")}`;
        expect(rejectionText).to.include("InvalidPayload");
        const balanceAfter = (await spl.getAccount(provider.connection, userTA)).amount;
        expect(balanceAfter).to.eq(balanceBefore);
      });
    });
  });
});
