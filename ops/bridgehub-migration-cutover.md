# NODL Bridge — Bridgehub Migration & Cutover Runbook

zkSync deprecated the legacy Mailbox entrypoints our L1 bridge uses for deposits
([announcement, 2026-03-19](https://github.com/zkSync-Community-Hub/zksync-developers/discussions/1147)).
The announced 6-month window ended on 2026-09-19 without enforcement: as of 2026-12-27 mainnet still
accepts the legacy `requestL2Transaction`, and no new date has been published. Separately, the
[EraVM security update](https://www.zksync.io/blog/eravm-security-update) (2026-09-04) says EraVM
chains begin a transition within six months, so **by about 2027-03-04**. Treat that as the outer
bound for this cutover and watch for its steps for funds held in contracts. The new `L1Bridge` routes deposits and base-cost quotes through the
Bridgehub. The L2→L1 proof paths (`proveL2MessageInclusion`, `proveL1ToL2TransactionStatus`) are
**not** deprecated and stay on the Diamond proxy.

`L1_MAILBOX` is immutable on a non-proxy contract, so this ships as a **new deployment**. This
document is the sequencing for that cutover.

## Why the new deployment must know its predecessor (`LEGACY_BRIDGE`)

Withdrawal messages carry no nonce — they are `(selector, l1Receiver, amount)`. Replay protection
is each bridge instance's own `isWithdrawalFinalized[batch][index]` map, and inclusion proofs for
historical messages verify on the Diamond forever. A fresh deployment therefore starts willing to
finalize **every historical withdrawal again**, including ones the old bridge already paid out
(verified against mainnet state via the fork suite — see below). Passing the old bridge as
`LEGACY_BRIDGE` makes the new bridge reject any `(batch, index)` the old instance already
finalized.

Equally important in the other direction: after cutover the **old bridge must not keep minting**,
or new withdrawals could be finalized on both instances. Hence the pause/revoke steps below.

**Nuance since the L2 redeploy became mandatory (see next section):** `finalizeWithdrawal` pins
the message sender to the immutable `L2_BRIDGE_ADDR`. Because the cutover deploys a *new* L2
bridge, a historical withdrawal (sender = old L2 bridge) fails its inclusion proof on the new L1
bridge even without the `LEGACY_BRIDGE` guard. With the guard set, it is checked first, so a
withdrawal already paid on the old bridge reverts `WithdrawalFinalizedOnLegacyBridge`, and one that
was never finalized there reverts `InvalidProof`. Both paths are proven on a mainnet
fork — same real proof, unguarded deployment, only `L2_BRIDGE_ADDR` differing:
`test_Fork_ProofPathWorks_UnguardedDeploymentWouldDoubleMint` (old L2 → double mint) vs
`test_Fork_NewL2Wiring_BlocksOldL2WithdrawalEvenUnguarded` (new L2 → `InvalidProof`).

Keep `LEGACY_BRIDGE` set regardless: it is cheap defense-in-depth, and it is the only guard left
if a future cutover ever reuses an L2 bridge address.

## L2 bridge must also be redeployed

`L2Bridge.initialize(address)` is **one-shot** — once `l1Bridge` is set it cannot be repointed.
Deposits enqueue an L2 call to `finalizeDeposit`, which accepts only the aliased L1 bridge
address stored at initialization (`onlyL1Bridge`).

**Deploying a new L1Bridge against the existing L2Bridge will not mint on L2.** Mainnet cutover
must therefore either:

1. **Redeploy L2Bridge** (same NODL token), call `initialize(newL1Bridge)`, and pass the new L2
   address into the new L1Bridge constructor — this is what the Sepolia rehearsal did; or
2. Ship a contract change (e.g. `setL1Bridge`) before cutover — not available today.

Withdrawal **proofs** still reference the L2 bridge contract address as message sender; a new L2
deployment is fine as long as the new L1Bridge constructor points at the new `L2_BRIDGE_ADDR`.
The `LEGACY_BRIDGE` guard keys off `(batch, index)` finalized on the **old L1** bridge, not the
L2 address in the proof.

## Addresses

| Contract | Ethereum mainnet | ZKsync Era Testnet (chain 312, L1 Sepolia) |
| --- | --- | --- |
| Bridgehub (`BRIDGEHUB`) | `0x303a465B659cBB0ab36eE643eA362c509EEb5213` | `0xF49C690785b9fE5261d786237348A66896e2F477` |
| Era Diamond proxy (`L1_MAILBOX`) | `0x32400084C286CF3E17e7B677ea9583e60a000324` | `0xbB94d8F4080d5CD34d6215399f26771990f38A1d` |
| Era chain id (`L2_CHAIN_ID`) | `324` | `312` |
| L2 RPC | `https://mainnet.era.zksync.io` | `https://rpc.zksync-era-testnet.zksync.dev` |
| L1Bridge (`LEGACY_BRIDGE`) | `0x2D02b651Ea9630351719c8c55210e042e940d69a` | see the rehearsal record |
| L1 NODL (`L1_NODL`) | `0x6dd0E17ec6fE56c5f58a0Fe2Bb813B9b5cc25990` | `0xE057bF2EAa2A53e8b942Fc9bE327b16088Ac0baC` |
| L2 NODL (`NODL`) | `0xBD4372e44c5eE654dd838304006E1f0f69983154` | `0x2c1B65dA72d5Cf19b41dE6eDcCFB7DD83d1B529E` |
| Old L2 Bridge | `0x2c1B65dA72d5Cf19b41dE6eDcCFB7DD83d1B529E` | see the rehearsal record |

> **Same address, different contract.** `0x2c1B…529E` is the old L2 *bridge* on mainnet and the NODL
> *token* on chain 312. Check the chain before pasting it into a Safe transaction.

Chain 300 (the previous Sepolia testnet) is [shut down](https://www.zksync.io/blog/zksync-era-testnet-chain-312).
Its addresses are kept in [sepolia-rehearsal-status.md](sepolia-rehearsal-status.md).

## Pre-deployment validation

1. Unit suite: `forge test` (must be green, fork tests self-skip without an RPC).
2. Mainnet fork suite against live state (repeat shortly before the mainnet deployment):

   ```bash
   MAINNET_RPC_URL=https://ethereum-rpc.publicnode.com forge test --match-contract L1BridgeMainnetForkTest -vv
   ```

   This exercises the real Bridgehub (deposit + quotes), simulates the Mailbox cutoff, and
   verifies a real historical withdrawal proof against the legacy guard.
3. Deprecation status check (also usable as a cron canary):

   ```bash
   ./ops/check_zksync_deprecation.sh mainnet
   ./ops/check_zksync_deprecation.sh testnet
   ```
4. Testnet fork suite, against the chain 312 Bridgehub:

   ```bash
   SEPOLIA_RPC_URL=https://sepolia.gateway.tenderly.co forge test --match-contract L1BridgeTestnetForkTest -vv
   ```

## Testnet rehearsal

Rehearsed on chain 312 with the evidence in
[testnet-312-rehearsal-status.md](testnet-312-rehearsal-status.md). An earlier rehearsal passed on
chain 300 on 2026-07-17 ([record](sepolia-rehearsal-status.md)).

`ops/rehearse_bridge_testnet.sh` drives each step and keeps its state in `.env-testnet312`, never in
`.env`. Pair A stands in for today's live bridge, pair B is the cutover deployment.

```bash
export SIGNER="--account <foundry keystore>"   # otherwise every transaction prompts for a raw key
./ops/rehearse_bridge_testnet.sh init <deployer>
```

| # | Step | Proves |
| --- | --- | --- |
| 1 | `fund-l2 0.05` | Direct Bridgehub path delivers ETH to L2 |
| 2 | `deploy`, `grant A`, `deposit A 10`, `withdraw A 5`, `withdraw A 3` | The bridge being replaced works, with one withdrawal to finalize and one left in flight |
| 3 | `finalize A <5 NODL tx>` | Withdrawal pays out on the old bridge |
| 4 | `cutover-deploy`, `grant B`, `deposit B 10`, `withdraw B 2` | `REDEPLOY=1` path, `LEGACY_BRIDGE` set on-chain, new pair mints |
| 5 | `replay <5 NODL tx>`, `replay <3 NODL tx>` | B rejects A's withdrawals, whether or not A already paid them |
| 6 | `pause L2 A`, `finalize A <3 NODL tx>` | Drain: an in-flight withdrawal still pays out after the pause |
| 7 | `deposit A 1`, then `claim A <L2 tx>` | A deposit made after the pause fails on L2 and is refunded |
| 8 | `pause L1 A`, `revoke A` | Old bridge neutralized, last |
| 9 | `finalize B <2 NODL tx>` | Withdrawal pays out on the new bridge, after A is gone |

`finalize` and `claim` need the L2 batch to be **executed** on L1, anywhere from 40 minutes to 4.5 hours on chain 312.
A proof can be returned before that, but the L1 call still reverts.

**Testnet cannot rehearse enforcement.** Chain 312 rejects the legacy `requestL2Transaction` for every
caller with `OnlyEraSupported()`, by design, and never accepted it. The new bridge working there shows
that it does not depend on the legacy path. It says nothing about when mainnet will enforce, so the
mainnet canary is the only signal for that, and the cutover should not wait for a testnet one.

### Learnings that apply to mainnet

- **Read `LEGACY_BRIDGE()` back from the chain.** The first pair B was deployed with it set to zero
  while the script's log showed the right address. Forge only auto-loads a file named `.env`, and the
  value from another `ENV_FILE` was not exported. The script now exports the whole file and stops
  before `initialize` if the on-chain value differs. The value is immutable, so the fix is a redeploy.
- **Forge can underestimate L1 deploy gas.** On Sepolia the `L1Bridge` deploy used 8,166,461 gas while
  forge budgeted 1,535,452, so it ran out of gas. Sepolia's current fork appears to charge far more
  for code storage than forge's local EVM. The script passes `--skip-simulation` so that the node
  estimates instead. Budget for the higher figure on mainnet too.
- **Forge overestimates zkSync deploy cost.** It quoted 0.037 ETH for the L2 bridge, which cost
  under 0.0001 ETH. Do not top up the deployer to match its estimate.
- **A deposit that hits a paused L2 bridge loses its L2 fee.** It reverted with `EnforcedPause` and
  consumed its entire 750,000 gas limit. `claimFailedDeposit` returns the NODL, not the ETH fee,
  which is another reason to repoint the app before pausing.
- **Use a dedicated RPC.** A free Sepolia endpoint began returning Cloudflare `403` pages mid-rehearsal.
- **`-i 1` no longer parses** in foundry-zksync 1.3.5 (`encode length mismatch`). The scripts use
  `--interactives 1`, or a keystore through `SIGNER`.
- **Verify L2 source with `ops/verify_zksync_contracts.py`, not `forge verify-contract`.** The zkSync
  verifier rejects forge's input (`settings.remappings` is not supported). The deploy script now uses
  the helper. Set `L2_VERIFIER_URL` to
  `https://zksync2-mainnet-explorer.zksync.io/contract_verification` on mainnet, or
  `https://explorer-api.zksync-era-testnet.zksync.dev/contract_verification` on chain 312.
- **For L1, "Verification successful" only means the source was submitted.** Check the explorer page.

### What the rehearsal did not cover

- **Safe-mediated grants.** The testnet deployer holds `DEFAULT_ADMIN_ROLE` on the testnet tokens,
  so the rehearsal granted `MINTER_ROLE` straight from the deployer key. On mainnet that role is
  Safe-held and the deployer holds nothing, so the whole privileged path below is unrehearsed.
  Dry-run each Safe transaction (Tenderly or a fork) before executing it.
- **Draining under load.** The drain was exercised with a single in-flight withdrawal, not a backlog
  from many users.

## Mainnet cutover sequence

The ordering below exists to stop users being stranded mid-transfer, in either direction. Pausing the
old **L2** bridge blocks `finalizeDeposit` as well as `withdraw`, while the old L1 bridge has to stay
unpaused for the drain and so keeps accepting deposits. Any old-bridge deposit that reaches L2 after
that pause **fails** and needs `claimFailedDeposit`.

The deploy scripts **only deploy**. Every privileged call is a Safe transaction, because
`DEFAULT_ADMIN_ROLE` on both NODL tokens and ownership of both bridges are Safe-held on mainnet —
the deployer EOA holds nothing. The scripts print the required calldata; execute it from the Safe.

| Safe | Chain | Holds |
| --- | --- | --- |
| `0x55f5E48A1d30d67ac13751b523Ca1b3cB5838AD8` | Ethereum | L1 NODL `DEFAULT_ADMIN_ROLE`, old L1 bridge owner |
| `0x5e097AC1BCF81E7Ff2657045F72cAa6cF06486C9` | zkSync Era | L2 NODL `DEFAULT_ADMIN_ROLE`, old L2 bridge owner |

1. **Pre-checks**
   - Rerun the fork suite and the canary (above).
   - Enumerate old-bridge deposits (`DepositInitiated` events) and confirm every L2 tx executed
     successfully — any that failed should be `claimFailedDeposit`-ed on the old bridge *before*
     cutover, while it still has `MINTER_ROLE`.

     **This requires an authenticated archive endpoint, and a free one will lie to you.** The
     bridge deployed at block 23579563, so any full-history scan is an archive request. Free
     public endpoints reject those — but not always as an error you will notice:

     | Endpoint | Behavior on an archive `eth_getLogs` |
     | --- | --- |
     | `ethereum-rpc.publicnode.com` | `-32602 Archive requests require a personal token`, which **`cast logs` reports as `[]` with exit 0** |
     | `eth.drpc.org` | serves single requests, then `403` on sustained scanning |
     | `cloudflare-eth.com`, `rpc.ankr.com/eth`, `eth.merkle.io` | internal error / unauthorized / method not found |

     An empty result here is indistinguishable from "no deposits", and concluding the latter would
     silently skip refundable failed deposits. Sanity-check any scan against a known-present log
     before trusting a zero: block 23579563 must return the constructor's `OwnershipTransferred`
     (`0x8be0079c...`). If it returns nothing, your endpoint is not answering — stop.

     With an Etherscan key:

     ```bash
     curl -s "https://api.etherscan.io/v2/api?chainid=1&module=logs&action=getLogs\
&address=0x2D02b651Ea9630351719c8c55210e042e940d69a\
&topic0=0x5c8b4b222ae9120808577bfefeb97f913b4a7160435dcf81eb32a273dd41ad05\
&fromBlock=23579563&toBlock=latest&apikey=$ETHERSCAN_API_KEY" | jq '.result | length'
     ```

     Then for each `l2DepositTxHash` (topic 1), check the L2 status via
     `zks_getTransactionReceipt` on `https://mainnet.era.zksync.io`; anything failed or missing
     needs `claimFailedDeposit` on the old bridge before it loses `MINTER_ROLE`.
   - Confirm deployer funding: L1 deployment took ~8.2M gas on Sepolia (~1.4M under the older
     gas schedule), which is 0.08 ETH at 10 gwei. Budget **≥0.15 ETH** on L1 for headroom against
     a gas spike mid-cutover, plus ~0.02 ETH on zkSync.
   - Set `BRIDGEHUB`, `L2_CHAIN_ID=324`, `LEGACY_BRIDGE=0x2D02b651Ea9630351719c8c55210e042e940d69a`,
     and **clear `L1_BRIDGE` / `L2_BRIDGE`** so both are redeployed. Run with `REDEPLOY=1`, which
     enforces exactly these conditions instead of warning. If the run fails partway, keep the
     addresses it saved and rerun **without** `REDEPLOY=1` to resume.
2. **Deploy L2Bridge** (new instance, same L2 NODL token). Then, from the zkSync Safe:
   `grantRole(MINTER_ROLE, newL2Bridge)` on L2 NODL `0xBD4372e44c5eE654dd838304006E1f0f69983154`.
   `initialize(newL1Bridge)` is deferred to step 4 — the L1 address does not exist yet.
3. **Deploy L1Bridge** with `LEGACY_BRIDGE`, `BRIDGEHUB`, `L2_CHAIN_ID=324`, and `L2_BRIDGE` set
   to the **new** L2 deployment from step 2. Then, from the Ethereum Safe:
   `grantRole(MINTER_ROLE, newL1Bridge)` on L1 NODL `0x6dd0E17ec6fE56c5f58a0Fe2Bb813B9b5cc25990`.
4. **Initialize + verify.** From the zkSync Safe, `initialize(newL1Bridge)` on the new L2 bridge
   (one-shot, `onlyOwner`). Confirm explorer verification succeeded on both contracts and that
   constructor wiring, `LEGACY_BRIDGE()` included, reads back correctly, then run one small smoke deposit (L1 approve +
   Bridgehub fee) and confirm it mints on L2.
5. **Repoint** the frontend/app and any off-chain services to the new L1 and L2 bridge addresses, so
   that no new deposit goes to the old L1 bridge once its L2 side is paused. The indexers in this repo
   hardcode the old addresses: `subquery/mainnet-complete.ts` and
   `subquery-multichain/project-{ethereum,zksync}.{ts,yaml}`. **Add** the new bridges there as extra
   data sources and keep the old ones, which still emit events during the drain.
6. **Neutralize the old bridges — ordered, not rushed.** Read the in-flight section below first;
   the old L1 bridge is paused **last**, after a drain, not in the same breath as the deploy.
   1. Wait until every old-bridge deposit has executed on L2 (minutes), then zkSync Safe: `pause()`
      the old L2 bridge `0x2c1B65dA72d5Cf19b41dE6eDcCFB7DD83d1B529E`. Stops new burns into a path
      only the old L1 bridge can settle.
   2. **Drain.** Finalize every already-initiated old-L2 withdrawal on the **old L1 bridge**, and
      `claimFailedDeposit` any deposit that failed because it arrived after the pause (scan
      `DepositInitiated` again). Wait out Era's L2→L1 execute latency until neither remains.
   3. Ethereum Safe: `pause()` the old L1 bridge `0x2D02b651Ea9630351719c8c55210e042e940d69a`,
      then scan `DepositInitiated` once more for deposits that landed just before it.
   4. Ethereum Safe: `revokeRole(MINTER_ROLE, oldL1Bridge)` on L1 NODL.
   5. zkSync Safe: `revokeRole(MINTER_ROLE, oldL2Bridge)` on L2 NODL.

   The drain in 6.2 may run for hours without stranding anyone new.
7. **Post-checks**: new-bridge deposit mints on L2; a fresh L2 withdrawal finalizes on the new
   bridge; replaying an old finalized withdrawal reverts `WithdrawalFinalizedOnLegacyBridge`.

### In-flight withdrawals — drain before pausing the old L1 bridge

Every withdrawal in flight at cutover was necessarily initiated on the **old L2 bridge**, so it
carries the old L2 sender in its inclusion proof. The new L1 bridge pins `L2_BRIDGE_ADDR` to the
*new* L2 bridge, so **none of them can finalize on the new bridge** — they revert `InvalidProof`.
They can only ever be finalized on the old L1 bridge.

Pausing the old L1 bridge therefore **strands every in-flight withdrawal**: burned on L2, with no
L1 instance that will pay out. This is the opposite of the "keep the gap short" instinct that
applies when the L2 bridge address is reused, and it drives the ordering in step 6 above.

The counter-risk that motivated a short gap — the same withdrawal finalizing on both instances —
does not apply here, again because of the sender pin: while the old L1 bridge is still live, the
only withdrawals it can finalize are old-L2 ones, and those are exactly the ones the new bridge
rejects. There is no overlap to race.

Draining is bounded work: pausing the old **L2** bridge first stops new burns into the dead path,
after which the set of stranded-in-waiting withdrawals is finite and shrinks as batches execute.

### Rollback / stragglers

If an old-bridge deposit fails on L2 *after* the old bridge was paused, the Safe can temporarily
`unpause()` it (and re-grant `MINTER_ROLE` if revoked) to serve that specific
`claimFailedDeposit`, then re-pause. Refunds live in the old bridge's `depositAmount` map and are
not portable to the new deployment.

The same escape hatch covers a withdrawal missed by the step 6.2 drain: unpause the old L1 bridge,
re-grant `MINTER_ROLE`, `finalizeWithdrawal`, then re-pause and re-revoke. Keep this in mind before
revoking the role — a straggler is recoverable, but only through a multi-signature round trip.

## Monitoring until the cutoff

- Run `ops/check_zksync_deprecation.sh` on a cron/CI schedule, with `mainnet` as the signal that matters. It reports the
  Era protocol version and whether the deprecated entrypoint still accepts calls; it exits
  1 the moment enforcement is detected. Exit 3 means that the RPC failed and says nothing about the
  contracts: retry, or set `L1_RPC`.
- Watch the [zksync-developers announcements](https://github.com/zkSync-Community-Hub/zksync-developers/discussions)
  for the enforcement upgrade notice.
- As of 2026-12-27: mainnet is protocol v34.2 (v33.0 on 2026-12-21) and still accepts the legacy
  entrypoint. Chain 312 is v34.0 and rejects it by design, which is not enforcement (see "Testnet rehearsal").
