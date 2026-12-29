# Chain 312 cutover rehearsal — PASSED

Dates: 2026-12-22 to 2026-12-27. ZKsync Era Testnet (chain 312, protocol v34.0), settling on Sepolia.
Steps and learnings: [bridgehub-migration-cutover.md](bridgehub-migration-cutover.md), "Testnet rehearsal".

## Deployed

| Contract | Address |
| --- | --- |
| Bridgehub | `0xF49C690785b9fE5261d786237348A66896e2F477` |
| Diamond proxy | `0xbB94d8F4080d5CD34d6215399f26771990f38A1d` |
| L1 NODL (existing) | `0xE057bF2EAa2A53e8b942Fc9bE327b16088Ac0baC` |
| L2 NODL (new) | `0x2c1B65dA72d5Cf19b41dE6eDcCFB7DD83d1B529E` |
| Pair A, stand-in for the live bridge | L1 `0xb12f6B5bF8571770119DCb1a02ef4b54E698500a` / L2 `0xAD4360c87275C7De1229A8c3C0567f921c9302b1` |
| Pair B, cutover deployment | L1 `0x0571700a5BC5Be1CeEE803bBD101a9e111209B57` / L2 `0x6aac68102f9096d42aB302cc6b66Dd57CE7b1E79` |
| Discarded pair B, `LEGACY_BRIDGE` = 0 | L1 `0x19cAE7d24C891457Ccdb3b0B239E205f4906fECe` / L2 `0x76f03aD8AA376385e45221d45371DeB51D597c43` |

The discarded pair still holds `MINTER_ROLE` on the testnet tokens. Do not use it.

## Checklist

| Step | Result | Evidence |
| --- | --- | --- |
| Bridge ETH to L2 | ✅ ~160 s | L1 `0x038933eb02d50cab21df4e09b940d611649a79b1cd6149c1de1501712f7b81cf` / L2 `0x7373efb90a3fc186568bcf6e0c718829cab714eab00d02a4feb23e9c9d7e5558` |
| Deploy L1 bridge A, first try | ❌ out of gas | L1 `0x9c632c5d21a7f1cf4a79f5df41203dbe1adb522e5d986ea66a6be871a3c36a4c`, fixed with `--skip-simulation` |
| Deploy and wire pair A | ✅ | L2 `0xc5ef4ecb3b76508bbff58aad6baad74f162dcf422a7a60e725a21cb81c3f69e2`, L1 `0x6da38aa95aa471925b98578ff0ef458d0d637c97a9b7a2119993afbc5ec7432c` (8,166,461 gas), initialize `0x9a959a4840748e3135a4e2f0d7d59ac4bd1d47d3fe394c2033b0636c48a7beda` |
| Deposit 10 on A → L2 mint | ✅ | L1 `0x9b914259e1aaa77c67f01aaf18e0f5ae10a9c8694326f0eaed7aba2f2999616c` / L2 `0xf146deca868b1c9d85327d2f35f685e591d68fc425445583162cb9e45e5e46e7` |
| Withdraw 5 on A → finalize on A | ✅ 371,440 gas | L2 `0xae61df1c46a480c08fa916e722f0601317d0cea904dfa32bc479a0c2b4d9dc5a` (batch 936, index 14) → L1 `0xec4d1e2722e0edf5e43179e3061f329b765f960bcc7c50cefef0761d25b13dd1` |
| Cutover deploy, first try | ❌ `LEGACY_BRIDGE` = 0 | L1 `0x000ff52259d37089c256a827881c226669a30a86f0bc4c847ccc2ffc1bbfcd06`, fixed by exporting `ENV_FILE` and checking on-chain |
| Deposit 10 on the discarded B → L2 mint | ✅ ~2.5 min | L1 `0xbf6df31c19b9f119d90e42023eff11a760c91af275eaa8d51d0984cbb7d6286e` / L2 `0xd4344697dbbde0164fdcce240af25842b365034c406a3fb5db858469f433186f` |
| Replay A's withdrawal on the discarded B | ✅ `InvalidProof` | Simulated. Blocked by the L2 sender pin alone, with no legacy guard |
| Cutover deploy, second try | ✅ guard set on-chain | L2 `0x18661548b424a859e0028680024e42efae3fde4cd983ab85d05a44d1350a9ad3`, L1 `0x65da74593822b5cb8c3f7422020a685cb39c166832cf63ddd912dcb8f0bfeea7` (8,166,701 gas), initialize `0x36184161c4b1f9042671ae6c9c3aae706260c26cc93e26b466c0807465d1fd41` |
| L2 source verification, B and L2 NODL | ✅ | Run after the rehearsal with `ops/verify_zksync_contracts.py`, no API key. `forge verify-contract` was rejected |
| Grant roles to B | ✅ | L1 `0xfb2a69377d79b88ababe54b7292635650206dbb7d4d9cee1433f4ce37e6fc042` / L2 `0xb93d5498f162d38c86407c50e96bed66810bc4d96fb5d4d7cb47f95ec6ab77e6` |
| Deposit 10 on B → L2 mint | ✅ | L1 `0x2de63050c2a2d880a4e114e80a51d4966b5d7696b3147ec2f5a1c6da586663a9` / L2 `0xb4fd55ea8c41152537a80b8d12e2180b37858bf460c79878c6b9eb37e5d5543b` |
| Replay A's paid withdrawal on B | ✅ `WithdrawalFinalizedOnLegacyBridge` | Simulated, batch 936 / index 14 |
| Replay A's unpaid withdrawal on B | ✅ `InvalidProof` | Simulated, the 3 NODL withdrawal below |
| Pause L2 A | ✅ | L2 `0x280f0ee5ae1249b9afec06e54d37a46d4c17910e8ad62a9753f336d46f05702d` |
| Drain: withdraw 3 on A → finalize on A after the pause | ✅ 371,451 gas | L2 `0x7cad8c5936602877c0a8609ba230a134f2b8b470f2556791c30ad8e91c4a9719` (batch 936, index 15) → L1 `0x253a8e58bec7d788417c9defc8446671621f4c997a305bd68c5aabb4e2ae110f` |
| Deposit 1 on A after the pause → fails on L2 | ✅ `EnforcedPause` (`0xd93c0665`), all 750,000 gas used | L1 `0x52c185dd8a0e5460ce8fae3fdb21cc096ae4c07fa1eb6443d04a4fc6bec9c416` / L2 `0x81b2f26ec7190ec5071869bf472600b5e7bc15cd481d3b44f72be78a20653b90` |
| Claim the failed deposit on A | ✅ 259,193 gas | L1 `0xec42365d80a19fea1c4a00dcd17c695e64647593979e5ab0f8e9b62c7da522d4` (batch 948, index 22) |
| Pause L1 A, revoke A's roles | ✅ | Pause L1 `0xc207335b867810e9da115dc12fa2ed3a980992835af939f8eee05086cc572789`, revoke L1 `0x1fcfb41f16b00875a6c6bc8fe08dea50d91ab77784818ecdf50b912abfb12807` / L2 `0x26e6e6564e69c27b14782a9c69267f2b66daba93ec23fe10263e577918cfada6` |
| Withdraw 2 on B → finalize on B, after A is gone | ✅ 377,387 gas | L2 `0x2222a027ab133a3dca78f131a40e9d1b6af322b34d81fa354cf627912499d789` (batch 947, index 1) → L1 `0x654087a7d132268b2b94dbc1c5c2c8235d1f0896ffebafd1483d6849388e32b6` |
