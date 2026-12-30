#!/usr/bin/env bash
# Step driver for the Bridgehub cutover rehearsal on ZKsync Era Testnet (chain 312, L1 Sepolia).
# See ops/bridgehub-migration-cutover.md ("Testnet rehearsal") for the order and what each step proves.
#
# State lives in $ENV_FILE (default .env-testnet312, gitignored), never in .env.
# Every transaction is signed with $SIGNER (default `-i`: prompts for the key). Use e.g.
# SIGNER="--account rehearsal" for a foundry keystore.
#
# Usage: ops/rehearse_bridge_testnet.sh <step> [args]
#   init <deployer>          write $ENV_FILE with the chain 312 addresses
#   fund-l2 <eth>            bridge ETH from Sepolia to the deployer on chain 312
#   deploy                   first-ever pair (stand-in for today's live bridge), recorded as *_A
#   cutover-deploy           REDEPLOY=1 pair with LEGACY_BRIDGE=L1_BRIDGE_A, recorded as *_B
#                            (rerun it to resume a partly failed deployment)
#   grant <A|B>              MINTER_ROLE on both tokens for that pair (deployer holds admin on testnet)
#   deposit <A|B> <nodl>     approve + deposit through the Bridgehub, prints the L2 tx hash
#   withdraw <A|B> <nodl>    approve + withdraw on L2, prints the L2 tx hash
#   finalize <A|B> <l2tx>    finalizeWithdrawal on that pair's L1 bridge (ops/finalize_withdrawal.sh)
#   claim <A|B> <l2tx>       claimFailedDeposit for the deployer (ops/claim_failed_deposit.sh)
#   pause|unpause <L1|L2> <A|B>
#   revoke <A>               revoke MINTER_ROLE from the old pair on both tokens
#   replay <l2tx>            simulate finalizing an A withdrawal on L1_BRIDGE_B (must revert, and why)
#   status                   addresses, roles, balances

set -euo pipefail

ENV_FILE="${ENV_FILE:-.env-testnet312}"
read -r -a SIGN <<< "${SIGNER:--i}"
MINTER_ROLE=$(cast keccak "MINTER_ROLE")

die() { echo "❌ $*" >&2; exit 1; }
load() { [ -f "$ENV_FILE" ] || die "$ENV_FILE missing - run: $0 init <deployer>"; set -a; source "$ENV_FILE"; set +a; }
put() {
    if grep -q "^$1=" "$ENV_FILE"; then sed -i.bak "s|^$1=.*|$1=$2|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
    else echo "$1=$2" >> "$ENV_FILE"; fi
}
pair() { case "${1:-}" in A|B) ;; *) die "pair must be A or B";; esac
    L1B_VAR="L1_BRIDGE_$1"; L2B_VAR="L2_BRIDGE_$1"
    L1B="${!L1B_VAR:?$L1B_VAR not set - deploy pair $1 first}"; L2B="${!L2B_VAR:?$L2B_VAR not set}"; }
l1() { cast send "${SIGN[@]}" --rpc-url "$L1_RPC" "$@"; }
l2() { cast send "${SIGN[@]}" --rpc-url "$L2_RPC" "$@"; }
wei() { cast to-wei "$1" ether; }
# Gas price to quote the Bridgehub base cost at. The quote must cover tx.gasprice at inclusion, so
# quote high (>= 1 gwei) and let cast pick the actual fees: Sepolia often sits at tens of wei, and
# pinning --gas-price there makes maxFeePerGas fall below cast's default priority fee.
quote_gp() { local gp; gp=$(cast gas-price --rpc-url "$L1_RPC"); gp=$((gp * 2)); [ "$gp" -lt 1000000000 ] && gp=1000000000; echo "$gp"; }
# The helper scripts source their env file themselves, so hand them a copy pointing at this pair.
pair_env() { PAIR_ENV="$ENV_FILE.pair"; sed "s|^L1_BRIDGE=.*|L1_BRIDGE=$L1B|" "$ENV_FILE" > "$PAIR_ENV"; }

step="${1:-}"; shift || true
case "$step" in
init)
    DEP="${1:?usage: init <deployer address>}"
    [ -f "$ENV_FILE" ] && die "$ENV_FILE already exists"
    cat > "$ENV_FILE" <<EOF
# ZKsync Era Testnet (chain 312) bridge rehearsal - written by ops/rehearse_bridge_testnet.sh
DEPLOYER=$DEP
L1_RPC=https://sepolia.gateway.tenderly.co
L2_RPC=https://rpc.zksync-era-testnet.zksync.dev
L1_CHAIN_ID=11155111
L2_CHAIN_ID=312
L2_VERIFIER_URL=https://explorer-api.zksync-era-testnet.zksync.dev/contract_verification
BRIDGEHUB=0xF49C690785b9fE5261d786237348A66896e2F477
L1_MAILBOX=0xbB94d8F4080d5CD34d6215399f26771990f38A1d
L1_NODL=0xE057bF2EAa2A53e8b942Fc9bE327b16088Ac0baC
NODL=
NODL_ADMIN=$DEP
NODL_MINTER=$DEP
L1_BRIDGE_OWNER=$DEP
L2_BRIDGE_OWNER=$DEP
L1_BRIDGE=
L2_BRIDGE=
EOF
    echo "✅ wrote $ENV_FILE (L2 NODL is empty: chain 312 is a fresh chain, the deploy creates it)"
    ;;
fund-l2)
    load; AMT=$(wei "${1:?usage: fund-l2 <eth>}")
    GP=$(quote_gp)
    BASE=$(cast call "$BRIDGEHUB" "l2TransactionBaseCost(uint256,uint256,uint256,uint256)(uint256)" \
        312 "$GP" 750000 800 --rpc-url "$L1_RPC" | awk '{print $1}')
    MINT=$((AMT + BASE))
    l1 "$BRIDGEHUB" \
        "requestL2TransactionDirect((uint256,uint256,address,uint256,bytes,uint256,uint256,bytes[],address))" \
        "(312,$MINT,$DEPLOYER,$AMT,0x,750000,800,[],$DEPLOYER)" --value "$MINT"
    echo "⏳ ETH lands on chain 312 in a few minutes: cast balance $DEPLOYER --ether --rpc-url $L2_RPC"
    ;;
deploy)
    load; [ -z "${L1_BRIDGE_A:-}" ] || die "pair A already deployed: $L1_BRIDGE_A"
    # Explicit zero: forge also auto-loads .env, whose LEGACY_BRIDGE may be the mainnet bridge.
    put LEGACY_BRIDGE 0x0000000000000000000000000000000000000000
    ENV_FILE="$ENV_FILE" ./ops/deploy_L1L2_bridge.sh
    load; put L1_BRIDGE_A "$L1_BRIDGE"; put L2_BRIDGE_A "$L2_BRIDGE"
    echo "✅ pair A: L1 $L1_BRIDGE / L2 $L2_BRIDGE"
    ;;
cutover-deploy)
    load; [ -n "${L1_BRIDGE_A:-}" ] || die "deploy pair A first"; [ -z "${L1_BRIDGE_B:-}" ] || die "pair B already deployed"
    # LEGACY_BRIDGE is written last, so once it names A, L1_BRIDGE/L2_BRIDGE can only be B's: keep them.
    if [ "${LEGACY_BRIDGE:-}" != "$L1_BRIDGE_A" ]; then
        put L1_BRIDGE ""; put L2_BRIDGE ""; put LEGACY_BRIDGE "$L1_BRIDGE_A"
        load
    fi
    if [ -n "${L1_BRIDGE:-}${L2_BRIDGE:-}" ]; then
        echo "Resuming pair B: L1 ${L1_BRIDGE:-(not deployed)} / L2 ${L2_BRIDGE:-(not deployed)}"
        REDEPLOY=0
    else
        REDEPLOY=1
    fi
    REDEPLOY="$REDEPLOY" ENV_FILE="$ENV_FILE" ./ops/deploy_L1L2_bridge.sh
    load; put L1_BRIDGE_B "$L1_BRIDGE"; put L2_BRIDGE_B "$L2_BRIDGE"
    echo "✅ pair B: L1 $L1_BRIDGE / L2 $L2_BRIDGE (LEGACY_BRIDGE=$L1_BRIDGE_A)"
    ;;
grant)
    load; pair "${1:-}"
    l1 "$L1_NODL" "grantRole(bytes32,address)" "$MINTER_ROLE" "$L1B"
    l2 "$NODL" "grantRole(bytes32,address)" "$MINTER_ROLE" "$L2B"
    ;;
deposit)
    load; pair "${1:-}"; AMT=$(wei "${2:?usage: deposit <A|B> <nodl>}")
    GP=$(quote_gp)
    FEE=$(cast call "$L1B" "quoteL2BaseCostAtGasPrice(uint256,uint256,uint256)(uint256)" "$GP" 750000 800 \
        --rpc-url "$L1_RPC" | awk '{print $1}')
    l1 "$L1_NODL" "approve(address,uint256)" "$L1B" "$AMT"
    OUT=$(l1 "$L1B" "deposit(address,uint256,uint256,uint256)" "$DEPLOYER" "$AMT" 750000 800 \
        --value "$FEE" --json)
    echo "L1 tx: $(echo "$OUT" | jq -r .transactionHash)"
    # DepositInitiated(bytes32 indexed l2DepositTxHash, ...) - topic 1 is the canonical L2 tx hash
    echo "L2 tx: $(echo "$OUT" | jq -r --arg b "$(echo "$L1B" | tr 'A-F' 'a-f')" \
        '[.logs[] | select(.address == $b)][0].topics[1]')"
    ;;
withdraw)
    load; pair "${1:-}"; AMT=$(wei "${2:?usage: withdraw <A|B> <nodl>}")
    l2 "$NODL" "approve(address,uint256)" "$L2B" "$AMT"
    OUT=$(l2 "$L2B" "withdraw(address,uint256)" "$DEPLOYER" "$AMT" --json)
    echo "L2 tx: $(echo "$OUT" | jq -r .transactionHash)  (finalizable once its batch executes on L1, ~40min-4.5h)"
    ;;
finalize)
    load; pair "${1:-}"; pair_env; ENV_FILE="$PAIR_ENV" ./ops/finalize_withdrawal.sh "${2:?l2 tx hash}"
    ;;
claim)
    load; pair "${1:-}"; pair_env; ENV_FILE="$PAIR_ENV" ./ops/claim_failed_deposit.sh "$DEPLOYER" "${2:?l2 tx hash}"
    ;;
pause|unpause)
    load; pair "${2:-}"
    case "${1:-}" in L1) l1 "$L1B" "$step()";; L2) l2 "$L2B" "$step()";; *) die "usage: $step <L1|L2> <A|B>";; esac
    ;;
revoke)
    load; [ "${1:-}" = "A" ] || die "only the old pair (A) is revoked"; pair A
    l1 "$L1_NODL" "revokeRole(bytes32,address)" "$MINTER_ROLE" "$L1B"
    l2 "$NODL" "revokeRole(bytes32,address)" "$MINTER_ROLE" "$L2B"
    ;;
replay)
    load; pair B; TX="${1:?usage: replay <l2 tx of a withdrawal finalized on A>}"
    # Reuse finalize_withdrawal.sh's derivation, but only simulate against the new bridge.
    ARGS=$(ENV_FILE="$ENV_FILE" bash -c '
        set -euo pipefail; source "$ENV_FILE"
        R=$(curl -s -X POST "$L2_RPC" -H "Content-Type: application/json" --data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"eth_getTransactionReceipt\",\"params\":[\"'"$TX"'\"]}")
        I=$(curl -s -X POST "$L2_RPC" -H "Content-Type: application/json" --data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"eth_getTransactionByHash\",\"params\":[\"'"$TX"'\"]}" | jq -r .result.input)
        P=$(curl -s -X POST "$L2_RPC" -H "Content-Type: application/json" --data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"zks_getL2ToL1LogProof\",\"params\":[\"'"$TX"'\"]}")
        D=${I#0x}; MSG="$(cast sig "finalizeWithdrawal(address,uint256)")${D:32:40}${D:72:64}"
        echo "$(cast to-dec $(echo "$R" | jq -r .result.l1BatchNumber)) $(echo "$P" | jq -r .result.id) $(cast to-dec $(echo "$R" | jq -r .result.l1BatchTxIndex)) $MSG $(echo "$P" | jq -r "[.result.proof[]] | \"[\" + join(\",\") + \"]\"")"')
    read -r BATCH IDX TXN MSG PROOF <<< "$ARGS"
    # B checks LEGACY_BRIDGE first, then the proof, which pins L2_BRIDGE_B as the message sender.
    ON_A=$(cast call "$L1_BRIDGE_A" "isWithdrawalFinalized(uint256,uint256)(bool)" "$BATCH" "$IDX" --rpc-url "$L1_RPC")
    if [ "$ON_A" = "true" ]; then WANT=$(cast sig "WithdrawalFinalizedOnLegacyBridge()"); else WANT=$(cast sig "InvalidProof()"); fi
    if OUT=$(cast call "$L1_BRIDGE_B" "finalizeWithdrawal(uint256,uint256,uint16,bytes,bytes32[])" \
        "$BATCH" "$IDX" "$TXN" "$MSG" "$PROOF" --from "$DEPLOYER" --rpc-url "$L1_RPC" 2>&1); then
        die "replay of an A withdrawal SUCCEEDED on B - double mint!"
    fi
    echo "$OUT" | grep -q "$WANT" || die "finalized on A: $ON_A - expected revert $WANT, got: $OUT"
    echo "✅ finalized on A: $ON_A - B rejects it with $WANT as expected"
    ;;
status)
    load
    for v in L1_BRIDGE_A L2_BRIDGE_A L1_BRIDGE_B L2_BRIDGE_B NODL L1_NODL LEGACY_BRIDGE; do printf '%-14s %s\n' "$v" "${!v:-}"; done
    echo "deployer ETH   L1 $(cast balance "$DEPLOYER" --ether --rpc-url "$L1_RPC") / L2 $(cast balance "$DEPLOYER" --ether --rpc-url "$L2_RPC")"
    echo "deployer NODL  L1 $(cast call "$L1_NODL" "balanceOf(address)(uint256)" "$DEPLOYER" --rpc-url "$L1_RPC")${NODL:+ / L2 $(cast call "$NODL" "balanceOf(address)(uint256)" "$DEPLOYER" --rpc-url "$L2_RPC")}"
    for p in A B; do
        a="L1_BRIDGE_$p"; b="L2_BRIDGE_$p"; [ -n "${!a:-}" ] || continue
        echo "pair $p minter L1 $(cast call "$L1_NODL" "hasRole(bytes32,address)(bool)" "$MINTER_ROLE" "${!a}" --rpc-url "$L1_RPC") / L2 $(cast call "$NODL" "hasRole(bytes32,address)(bool)" "$MINTER_ROLE" "${!b}" --rpc-url "$L2_RPC")" \
            "  paused L1 $(cast call "${!a}" "paused()(bool)" --rpc-url "$L1_RPC") / L2 $(cast call "${!b}" "paused()(bool)" --rpc-url "$L2_RPC")"
    done
    ;;
*)
    sed -n '2,25p' "$0"; exit 2
    ;;
esac
