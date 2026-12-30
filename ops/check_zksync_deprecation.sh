#!/usr/bin/env bash
# Canary for the zkSync legacy-Mailbox deprecation
# (https://github.com/zkSync-Community-Hub/zksync-developers/discussions/1147).
#
# Reports the Era protocol version, whether the deprecated
# Mailbox.requestL2Transaction entrypoint still accepts calls, and whether the
# Bridgehub path the new L1Bridge uses works. Suitable for a cron/CI schedule:
#
#   ./ops/check_zksync_deprecation.sh mainnet
#   ./ops/check_zksync_deprecation.sh testnet   # ZKsync Era Testnet, chain 312 (alias: sepolia)
#
# Exit status: 0 healthy, 1 enforcement or a broken Bridgehub path, 2 usage,
# 3 inconclusive (the RPC failed, which says nothing about the contracts).
#
# Optional: override the L1 RPC with L1_RPC.
#
# The testnet is chain 312 since Nov 2026
# (https://www.zksync.io/blog/zksync-era-testnet-chain-312); chain 300 is shut down. Chain 312 is
# a fresh ZK chain, so the legacy entrypoint has always reverted there with OnlyEraSupported():
# that revert is the healthy baseline, not enforcement.

set -euo pipefail

NETWORK="${1:-mainnet}"

LEGACY_SELECTOR=0xeb672419          # requestL2Transaction(address,uint256,bytes,uint256,uint256,bytes[],address)
ONLY_ERA_SUPPORTED=0xf3ed9dfa       # OnlyEraSupported()

case "$NETWORK" in
    mainnet)
        RPC="${L1_RPC:-https://ethereum-rpc.publicnode.com}"
        DIAMOND="0x32400084C286CF3E17e7B677ea9583e60a000324"
        BRIDGEHUB="0x303a465B659cBB0ab36eE643eA362c509EEb5213"
        CHAIN_ID=324
        ;;
    testnet|sepolia)
        NETWORK=testnet
        RPC="${L1_RPC:-https://sepolia.gateway.tenderly.co}"
        DIAMOND="0xbB94d8F4080d5CD34d6215399f26771990f38A1d"
        BRIDGEHUB="0xF49C690785b9fE5261d786237348A66896e2F477"
        CHAIN_ID=312
        ;;
    *)
        echo "Usage: $0 [mainnet|testnet]" >&2
        exit 2
        ;;
esac

ZERO=0x0000000000000000000000000000000000000000
ONE=0x0000000000000000000000000000000000000001

STATUS=0

# A contract failure always reads "execution reverted". Anything else (timeout, rate limit, fee below
# the base fee) is the RPC's doing.
is_revert() { grep -qi "execution reverted" <<< "$1"; }

# Read a value the next check depends on: a revert exits 1, an RPC failure exits 3, or 1 if an earlier
# check already failed.
read_call() {
    local out
    if out=$(cast "$@" --rpc-url "$RPC" 2>&1); then echo "$out" | awk 'NR == 1 {print $1}'; return; fi
    echo "$out" | head -1 >&2
    if is_revert "$out"; then echo "REVERTED: cast $1 $2 ${3:-}" >&2; exit 1; fi
    echo "INCONCLUSIVE (RPC error) - retry with another L1_RPC" >&2
    [ "$STATUS" -eq 1 ] && exit 1
    exit 3
}

echo "Network:  $NETWORK (chain $CHAIN_ID)"
echo "Diamond:  $DIAMOND"

ROUTED=$(read_call call "$BRIDGEHUB" "getZKChain(uint256)(address)" "$CHAIN_ID")
if [ "$(echo "$ROUTED" | tr 'A-F' 'a-f')" != "$(echo "$DIAMOND" | tr 'A-F' 'a-f')" ]; then
    echo "Bridgehub routes chain $CHAIN_ID to $ROUTED, not $DIAMOND - addresses are stale, fix this script" >&2
    exit 1
fi

PACKED=$(read_call call "$DIAMOND" "getProtocolVersion()(uint256)")
echo "Protocol: v$((PACKED >> 32)).$((PACKED & 0xFFFFFFFF))"

# The Bridgehub path the new L1Bridge deposits through must work on both networks.
# Price it at twice the current gas price: the RPC rejects a call priced below the base fee, which can
# rise between the two requests.
GAS_PRICE=$(read_call gas-price)
GAS_PRICE=$((GAS_PRICE * 2))
BH_COST=$(read_call call "$BRIDGEHUB" "l2TransactionBaseCost(uint256,uint256,uint256,uint256)(uint256)" \
    "$CHAIN_ID" "$GAS_PRICE" 750000 800)
if OUT=$(cast call "$BRIDGEHUB" \
    "requestL2TransactionDirect((uint256,uint256,address,uint256,bytes,uint256,uint256,bytes[],address))(bytes32)" \
    "($CHAIN_ID,$BH_COST,$ONE,0,0x,750000,800,[],$ONE)" \
    --value "$BH_COST" --gas-price "$GAS_PRICE" --from "$ZERO" --rpc-url "$RPC" 2>&1); then
    echo "Bridgehub requestL2TransactionDirect: WORKS"
elif ! is_revert "$OUT"; then
    echo "Bridgehub requestL2TransactionDirect: INCONCLUSIVE (RPC error) - retry with another L1_RPC" >&2
    echo "$OUT" | head -1 >&2
    STATUS=3
else
    echo "Bridgehub requestL2TransactionDirect: REVERTED - the new bridge's deposit path is broken on $NETWORK!"
    echo "$OUT" | tail -1
    STATUS=1
fi

FACET=$(read_call call "$DIAMOND" "facetAddress(bytes4)(address)" "$LEGACY_SELECTOR")
if [ "$FACET" = "$ZERO" ]; then
    echo "Legacy requestL2Transaction: REMOVED from the diamond - deprecation enforced on $NETWORK!"
    echo "Verify manually, then follow ops/bridgehub-migration-cutover.md"
    exit 1
fi

# Simulate the deprecated deposit entrypoint with a minimal request. The zero
# address is used as the caller because eth_call requires the sender to hold
# the attached value, and address(0) always does.
BASE_COST=$(read_call call "$DIAMOND" "l2TransactionBaseCost(uint256,uint256,uint256)(uint256)" \
    30000000000 750000 800)

if OUT=$(cast call "$DIAMOND" \
    "requestL2Transaction(address,uint256,bytes,uint256,uint256,bytes[],address)(bytes32)" \
    "$ONE" 0 0x 750000 800 '[]' "$ONE" \
    --value "$BASE_COST" --from "$ZERO" --rpc-url "$RPC" 2>&1); then
    if [ "$NETWORK" = "testnet" ]; then
        echo "Legacy requestL2Transaction: ACCEPTED on chain 312 - unexpected, investigate"
        exit 1
    fi
    echo "Legacy requestL2Transaction: still ACCEPTED - deprecation not yet enforced"
elif [ "$NETWORK" = "testnet" ] && echo "$OUT" | grep -q "$ONLY_ERA_SUPPORTED"; then
    echo "Legacy requestL2Transaction: reverts OnlyEraSupported() - expected on chain 312, not enforcement"
elif ! is_revert "$OUT"; then
    echo "Legacy requestL2Transaction: INCONCLUSIVE (RPC error) - retry with another L1_RPC" >&2
    echo "$OUT" | head -1 >&2
    # A broken Bridgehub path found above still wins.
    [ "$STATUS" -eq 1 ] || STATUS=3
else
    echo "Legacy requestL2Transaction: REVERTED - deprecation may now be enforced on $NETWORK!"
    echo "$OUT" | tail -1
    echo "Verify manually, then follow ops/bridgehub-migration-cutover.md"
    exit 1
fi

exit "$STATUS"
