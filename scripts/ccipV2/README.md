# CCIP 2.0 in-place migration of the Lombard token pool

Scripts for each step of upgrading the Lombard token pool from CCIP 1.6 to the CCIP 2.0 pool and
verifier program. They work like `scripts/crosschain`:

- Run them from the repository root.
- Set `PROGRAM_ID`, `ANCHOR_PROVIDER_URL` and `ANCHOR_WALLET`.
- Pass `--help` for usage.
- Append `--populate` to print the base58 transaction message for Squads. The fee payer is the
  authority in the first argument (the multisig vault).

The 2.0 IDL is in `./idl`, copied from chainlink-ccip-solana `contracts/target/{idl,types}`. The
scripts replace its address with `PROGRAM_ID`. Copy it again from the build you deploy in step 1.

Write scripts check on-chain state first. Steps that are done are skipped, and `init_*` switches
to `edit_*` when the account exists. `yarn ccipV2_status` prints which steps are done.

Add these to `package.json`:

```
    "ccipV2_status": "ts-node -T scripts/ccipV2/status.ts",
    "ccipV2_poolInitGlobalConfig": "ts-node -T scripts/ccipV2/poolInitGlobalConfig.ts",
    "ccipV2_verifierInitialize": "ts-node -T scripts/ccipV2/verifierInitialize.ts",
    "ccipV2_poolSetChainConfigV2": "ts-node -T scripts/ccipV2/poolSetChainConfigV2.ts",
    "ccipV2_verifierSetChainConfig": "ts-node -T scripts/ccipV2/verifierSetChainConfig.ts",
    "ccipV2_verifierSetPath": "ts-node -T scripts/ccipV2/verifierSetPath.ts",
    "ccipV2_verifierCreateLookupTable": "ts-node -T scripts/ccipV2/verifierCreateLookupTable.ts",
    "ccipV2_verifierExtendLookupTable": "ts-node -T scripts/ccipV2/verifierExtendLookupTable.ts",
    "ccipV2_verifierSetLookupTable": "ts-node -T scripts/ccipV2/verifierSetLookupTable.ts",
    "ccipV2_verifierSetSupportedTokens": "ts-node -T scripts/ccipV2/verifierSetSupportedTokens.ts",
    "ccipV2_verifierSetFeeAggregator": "ts-node -T scripts/ccipV2/verifierSetFeeAggregator.ts",
    "ccipV2_createFeeVaults": "ts-node -T scripts/ccipV2/createFeeVaults.ts",
    "ccipV2_routerSetPoolInterfaceImplementation": "ts-node -T scripts/ccipV2/routerSetPoolInterfaceImplementation.ts"
```

## Steps

| # | Step | Script | Signer |
|---|------|--------|--------|
| 1 | Extend program data, upgrade the program | `yarn buildExtendProgram`, `solana program deploy`/Squads | upgrade authority |
| 2 | Pool global config | `ccipV2_poolInitGlobalConfig` | upgrade authority |
| 3 | Verifier config (migrates the 1.6 `config` PDA) | `ccipV2_verifierInitialize` | upgrade authority |
| 4 | Pool `ChainConfigV2`, per token per lane | `ccipV2_poolSetChainConfigV2` | pool owner |
| 5 | Verifier chain config, per lane | `ccipV2_verifierSetChainConfig` | verifier owner |
| 6 | Verifier path, per lane | `ccipV2_verifierSetPath` | verifier owner |
| 7 | Verifier lookup table, per lane | `ccipV2_verifierCreateLookupTable`, `ccipV2_verifierExtendLookupTable`, `ccipV2_verifierSetLookupTable` | anyone / LUT authority / verifier owner |
| 8 | Verifier supported tokens | `ccipV2_verifierSetSupportedTokens` | verifier owner |
| 9 | Rate limits (optional, same as 1.6) | `crosschain_tokenPoolSetRateLimits` | pool owner / rate limit admin |
| - | Fee vault token accounts | `ccipV2_createFeeVaults` | anyone |
| - | Verifier fee aggregator | `ccipV2_verifierSetFeeAggregator` | verifier owner |
| 10 | Register the pool as v2 in the TokenAdminRegistry, per token | `ccipV2_routerSetPoolInterfaceImplementation` | TAR administrator |

The signer of step 3 becomes the verifier owner.

Run step 10 last. It moves 2.0 lanes to the new pool flow. It also needs the CCIP 2.0 router
(coordinate with Chainlink), because the 1.6 router can't upgrade the registry entry to v3.

## Mainnet

State on 2026-11-04 (`yarn ccipV2_status LBTCgU4b3wsFKsPwBn1rRZDx5DoFutM6RPiEt1TPDsY 5009297550715157269`):

- Program `Lomb8TTCwJKEhZrJ1J8UbsCRjNSf7NNQUEr4qo3dkSk`. Upgrade authority and pool owner
  `HzCyQqcAoxAHeqHAWH1RQbfw7GNUzinqSWideGj7ZtEE`. Program data is 687,784 bytes and the 2.0
  binary is about 1.1 MB. Extend before upgrading.
- One token, LBTC (`LBTCgU4b3wsFKsPwBn1rRZDx5DoFutM6RPiEt1TPDsY`). BTC.b has no pool state in this
  program and is out of scope for now; it would need the full pool setup (initialize, remote chain
  config, TAR) first.
- One lane: Ethereum, selector `5009297550715157269`, Lombard chain ID `1`.
- Router `Ccip842gzYHhvdDkSyi2YVCoAWPbYJoApMFzSxQroE9C`, upgraded to 2.0 on 2026-11-17 (verified
  2026-11-24: config decodes with the 2.0 IDL, fee quoter `FeeQPGkKDeRV1MgoYfMH6L8o3KeuYjwUZrgn4LRKfjHi`).
  LBTC's TokenAdminRegistry entry is v2 with administrator
  `CuyPF5P5ZgAVKqiUTF29XiD76bUkG4jD71KuiJrLiwCt`, also the rate limit admin.
- Bridge `Lomva5kTftuXE8992qRufkaeq3XrXV47qv3C1W9xW6Z`, mailbox `Lomsq4ZNkZQGysC1pQc2NqNiAbXQm6C8nLmKcUoESEA`.
- Ethereum 2.1 deployment (verified on-chain 2026-11-24): LombardVerifier 2.1.0
  `0xEFE78f75c563173a46c1CE5317207fCF79f02f00`, BridgeV2 proxy
  `0x451c54981C7DA5d95901b770C540547cF5FE0A2D` (returned by the verifier's `i_bridge()`). All 11
  lanes from Ethereum charge zero Lombard fees (gas 450000, payload 1000).
- No fee vault accounts yet (wSOL and LINK `LinkhB3afbBKb2EQQu7s7umdZceV3wcvAUJhQAfQ23L`). Not
  needed while all fees are zero.

```sh
export PROGRAM_ID=Lomb8TTCwJKEhZrJ1J8UbsCRjNSf7NNQUEr4qo3dkSk ANCHOR_PROVIDER_URL=<mainnet rpc> ANCHOR_WALLET=<hot wallet>
ADMIN=HzCyQqcAoxAHeqHAWH1RQbfw7GNUzinqSWideGj7ZtEE
TAR_ADMIN=CuyPF5P5ZgAVKqiUTF29XiD76bUkG4jD71KuiJrLiwCt
LBTC=LBTCgU4b3wsFKsPwBn1rRZDx5DoFutM6RPiEt1TPDsY
ETH=5009297550715157269
ROUTER=Ccip842gzYHhvdDkSyi2YVCoAWPbYJoApMFzSxQroE9C

# 1. extend by the new .so size minus 687,784 bytes, plus headroom, then upgrade
yarn buildExtendProgram $PROGRAM_ID $ADMIN <additional bytes> --populate
# 2, 3
yarn ccipV2_poolInitGlobalConfig $ADMIN --populate
yarn ccipV2_verifierInitialize $ADMIN --populate
# 4. gas/bytes overhead per CCIP recommendation for lanes into Ethereum; zero fees, as on all
#    EVM lanes (staging used 32000 32 50 75)
yarn ccipV2_poolSetChainConfigV2 $ADMIN $LBTC $ETH 90000 32 0 0 --populate
# 5. zero fee; gas 750000, not the PDF's 450000: with prod payload 1000, Gastald executions took
#    ~930k gas and CCIP asked to raise it (2026-11-23)
yarn ccipV2_verifierSetChainConfig $ADMIN $ROUTER $ETH 0 750000 1000 --populate
# 6. the Ethereum LombardVerifier and BridgeV2 above
yarn ccipV2_verifierSetPath $ADMIN $ETH 1 0xEFE78f75c563173a46c1CE5317207fCF79f02f00 0x451c54981C7DA5d95901b770C540547cF5FE0A2D --populate
# 7
yarn ccipV2_verifierCreateLookupTable $ADMIN
yarn ccipV2_verifierExtendLookupTable $ADMIN <table> $ETH Lomva5kTftuXE8992qRufkaeq3XrXV47qv3C1W9xW6Z Lomsq4ZNkZQGysC1pQc2NqNiAbXQm6C8nLmKcUoESEA $LBTC [committee verifier] --populate
yarn ccipV2_verifierSetLookupTable $ADMIN $ETH <table> --populate
# 8
yarn ccipV2_verifierSetSupportedTokens $ADMIN $LBTC --populate
# fee vaults and fee aggregator: skip while all fees are zero
# yarn ccipV2_createFeeVaults $LBTC
# yarn ccipV2_verifierSetFeeAggregator $ADMIN <fee aggregator> --populate
# 10, last; the router is on 2.0 since 2026-11-17
yarn ccipV2_routerSetPoolInterfaceImplementation $TAR_ADMIN $LBTC --populate
```

`verifierExtendLookupTable` adds the bridge, mailbox, verifier and pool PDAs, the router and fee
quoter accounts, and the wSOL and LINK fee vaults, in one transaction per 20 addresses. It reads the
fee quoter and LINK mint from the router config. Run it after the CCIP 2.0 router and fee quoter
are deployed, or set `FEE_QUOTER` and `LINK_MINT`. The committee verifier argument adds that
program's remote chain config PDA.
