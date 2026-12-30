#!/usr/bin/env bash
# Orchestrates the complete deployment of NODL bridge system on L1 and L2
#
# Prerequisites:
# - .env file with required environment variables (NODL_ADMIN, NODL_MINTER, L2_BRIDGE_OWNER, etc.)
# - ETHERSCAN_API_KEY environment variable for contract verification
# - foundry and zkforge installed
# - Private key available for interactive signing (-i flag)
#
# Usage: deploy_L1L2_bridge.sh
#        ENV_FILE=.env-testnet312 deploy_L1L2_bridge.sh   # keep a rehearsal's state out of .env

set -euo pipefail

ENV_FILE="${ENV_FILE:-.env}"
ZERO_ADDRESS=0x0000000000000000000000000000000000000000

# L1-only sources that do not compile for zkSync (EXTCODECOPY via solady SSTORE2).
ZK_SKIP=(--skip src/swarms/SwarmRegistryL1Upgradeable.sol --skip test)
# Signing: prompts for the raw key by default. SIGNER="--account <name>" uses a foundry keystore instead.
read -r -a FORGE_SIGN <<< "${SIGNER:---interactives 1}"
read -r -a CAST_SIGN <<< "${SIGNER:--i}"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

print_step() {
    echo -e "${BLUE}==== STEP $1: $2 ====${NC}"
}

print_success() {
    echo -e "${GREEN}✅ $1${NC}"
}

print_warning() {
    echo -e "${YELLOW}⚠️  $1${NC}"
}

print_error() {
    echo -e "${RED}❌ $1${NC}"
}

print_info() {
    echo -e "${BLUE}ℹ️  $1${NC}"
}

# Function to extract contract address from forge output
extract_address() {
    local log_file="$1"
    local contract_name="$2"
    grep "Deployed $contract_name at" "$log_file" | grep -o "0x[a-fA-F0-9]\{40\}" | tail -1
}

# Function to update .env file
update_env() {
    local key="$1"
    local value="$2"
    
    if grep -q "^$key=" "$ENV_FILE"; then
        # Update existing line (cross-platform sed)
        if [[ "$OSTYPE" == "darwin"* ]]; then
            sed -i '' "s/^$key=.*/$key=$value/" "$ENV_FILE"
        else
            sed -i "s/^$key=.*/$key=$value/" "$ENV_FILE"
        fi
    else
        # Add new line
        echo "$key=$value" >> "$ENV_FILE"
    fi
    print_info "Updated $ENV_FILE: $key=$value"
}

# Export everything: forge only auto-loads a file literally named .env, so with any other ENV_FILE an
# unexported optional variable (LEGACY_BRIDGE) would silently fall back to its default.
load_env() { set -a; source "$ENV_FILE"; set +a; }

# Function to verify L1 contract
verify_l1_contract() {
    local address="$1"
    local contract_path="$2"
    local contract_name="$3"
    local constructor_args="${4:-}"
    
    print_info "Verifying L1 contract $contract_name at $address..."
    
    # First attempt without API key (sometimes required)
    print_info "Attempting verification without API key..."
    if forge verify-contract --chain-id $L1_CHAIN_ID "$address" "$contract_path:$contract_name" $constructor_args 2>/dev/null; then
        print_success "Verification successful without API key"
    fi
    
    # Second attempt with API key
    print_info "Attempting verification with API key..."
    if [ -n "${ETHERSCAN_API_KEY:-}" ]; then
        if forge verify-contract --chain-id $L1_CHAIN_ID "$address" "$contract_path:$contract_name" --etherscan-api-key "$ETHERSCAN_API_KEY" $constructor_args; then
            print_success "Verification successful with API key"
        else
            print_warning "Verification failed, but continuing deployment"
        fi
    else
        print_warning "ETHERSCAN_API_KEY not set, skipping verification"
    fi
}

# Function to verify L2 contract
verify_l2_contract() {
    local address="$1"
    local contract_path="$2"
    local contract_name="$3"
    local constructor_args="$4"
    
    print_info "Verifying L2 contract $contract_name at $address..."
    
    # Not `forge verify-contract`: the zkSync verifier rejects the remappings in its standard JSON.
    if python3 ops/verify_zksync_contracts.py --address "$address" \
        --contract "$contract_path:$contract_name" --constructor-args "$constructor_args" \
        --verifier-url "$L2_VERIFIER_URL"; then
        print_success "L2 contract verification successful"
    else
        print_warning "L2 verification failed, but continuing deployment"
    fi
}

main() {
    print_info "Starting NODL Bridge deployment orchestration..."
    echo
    
    if [ ! -f "$ENV_FILE" ]; then
        print_error "$ENV_FILE file not found!"
        exit 1
    fi
    
    load_env
    
    L1_RPC="${L1_RPC:?Please set L1_RPC in .env}"
    L2_RPC="${L2_RPC:?Please set L2_RPC in .env}"
    L2_VERIFIER_URL="${L2_VERIFIER_URL:?Please set L2_VERIFIER_URL in .env}"
    
    # Check required environment variables
    required_vars=("NODL_ADMIN" "NODL_MINTER" "L2_BRIDGE_OWNER" "L1_MAILBOX" "BRIDGEHUB" "L2_CHAIN_ID" "L1_BRIDGE_OWNER" "L1_CHAIN_ID")
    for var in "${required_vars[@]}"; do
        if [ -z "${!var:-}" ]; then
            print_error "Required environment variable $var is not set!"
            exit 1
        fi
    done

    # Cutover guards. Set REDEPLOY=1 when replacing a live bridge; see
    # ops/bridgehub-migration-cutover.md.
    if [ "${REDEPLOY:-0}" = "1" ]; then
        # Without LEGACY_BRIDGE the new instance will happily re-finalize every withdrawal the old
        # one already paid out. Refuse rather than warn.
        if [ -z "${LEGACY_BRIDGE:-}" ] || [ "$LEGACY_BRIDGE" = "$ZERO_ADDRESS" ]; then
            print_error "REDEPLOY=1 requires LEGACY_BRIDGE (the current live L1 bridge address)."
            print_error "Deploying without it disables the withdrawal replay guard."
            exit 1
        fi
        # Steps 3 and 5 skip deployment when L2_BRIDGE / L1_BRIDGE are set. That is right for a
        # resumed run, but silently does nothing on a cutover where both point at the LIVE bridges.
        if [ -n "${L1_BRIDGE:-}" ] || [ -n "${L2_BRIDGE:-}" ]; then
            print_error "REDEPLOY=1 but L1_BRIDGE/L2_BRIDGE are set - the deploy steps would be skipped."
            print_error "Clear both in $ENV_FILE (keep LEGACY_BRIDGE pointing at the old L1 bridge)."
            print_error "To resume a partly failed cutover, keep the new addresses and rerun without REDEPLOY=1."
            exit 1
        fi
    fi
    
    # Create logs directory
    mkdir -p logs
    
    # =================================================================
    # STEP 0: Deploy L2 NODL Token
    # =================================================================
    print_step "0" "Deploy L2 NODL Token"
    
    if [ -n "${NODL:-}" ] && [ "$NODL" != "" ]; then
        print_info "NODL already set to: $NODL"
        print_info "Skipping L2 NODL deployment"
        NODL_ADDR="$NODL"
    else
        LOG_FILE="logs/deploy_l2_nodl.log"
        print_info "Deploying L2 NODL token..."
        print_info "Admin: $NODL_ADMIN"
        print_info "Minter: $NODL_MINTER"
        
        if forge script script/DeployL2Nodl.s.sol --zksync "${ZK_SKIP[@]}" --rpc-url "$L2_RPC" --zk-optimizer "${FORGE_SIGN[@]}" --broadcast | tee "$LOG_FILE"; then
            NODL_ADDR=$(extract_address "$LOG_FILE" "NODL")
            if [ -n "$NODL_ADDR" ]; then
                update_env "NODL" "$NODL_ADDR"
                print_success "L2 NODL deployed at: $NODL_ADDR"
            else
                print_error "Failed to extract L2 NODL address from deployment"
                exit 1
            fi
        else
            print_error "L2 NODL deployment failed"
            exit 1
        fi
    fi
    
    # =================================================================
    # STEP 0.1: Verify L2 NODL Token
    # =================================================================
    print_step "0.1" "Verify L2 NODL Token"
    
    CONSTRUCTOR_ARGS=$(cast abi-encode "constructor(address)" "$NODL_ADMIN")
    verify_l2_contract "$NODL_ADDR" "src/NODL.sol" "NODL" "$CONSTRUCTOR_ARGS"
    
    # Re-source .env to get updated NODL
    load_env
    
    # =================================================================
    # STEP 1: Deploy L1 NODL Token
    # =================================================================
    print_step "1" "Deploy L1 NODL Token"
    
    if [ -n "${L1_NODL:-}" ] && [ "$L1_NODL" != "" ]; then
        print_info "L1_NODL already set to: $L1_NODL"
        print_info "Skipping L1 NODL deployment"
        L1_NODL_ADDR="$L1_NODL"
    else
        LOG_FILE="logs/deploy_l1_nodl.log"
        print_info "Deploying L1 NODL token..."
        print_info "Admin: $NODL_ADMIN"
        print_info "Minter: $NODL_MINTER"
        
        if forge script script/DeployL1NODL.s.sol "${FORGE_SIGN[@]}" --broadcast --skip-simulation --rpc-url "$L1_RPC" | tee "$LOG_FILE"; then
            L1_NODL_ADDR=$(extract_address "$LOG_FILE" "L1Nodl")
            if [ -n "$L1_NODL_ADDR" ]; then
                update_env "L1_NODL" "$L1_NODL_ADDR"
                print_success "L1 NODL deployed at: $L1_NODL_ADDR"
            else
                print_error "Failed to extract L1 NODL address from deployment"
                exit 1
            fi
        else
            print_error "L1 NODL deployment failed"
            exit 1
        fi
    fi
    
    # =================================================================
    # STEP 2: Verify L1 NODL Token
    # =================================================================
    print_step "2" "Verify L1 NODL Token"

    CONSTRUCTOR_ARGS=$(cast abi-encode "constructor(address,address)" "$NODL_ADMIN" "$NODL_MINTER")
    verify_l1_contract "$L1_NODL_ADDR" "src/L1NODL.sol" "L1NODL" "--constructor-args $CONSTRUCTOR_ARGS"
    
    # =================================================================
    # STEP 3: Deploy L2 Bridge
    # =================================================================
    print_step "3" "Deploy L2 Bridge"
    
    if [ -n "${L2_BRIDGE:-}" ] && [ "$L2_BRIDGE" != "" ]; then
        print_info "L2_BRIDGE already set to: $L2_BRIDGE"
        print_info "Skipping L2 Bridge deployment"
        L2_BRIDGE_ADDR="$L2_BRIDGE"
    else
        LOG_FILE="logs/deploy_l2_bridge.log"
        print_info "Deploying L2 Bridge..."
        print_info "Owner: $L2_BRIDGE_OWNER"
        print_info "NODL Token: $NODL"
        
        if forge script script/DeployL2Bridge.s.sol --zksync "${ZK_SKIP[@]}" --rpc-url "$L2_RPC" --zk-optimizer "${FORGE_SIGN[@]}" --broadcast | tee "$LOG_FILE"; then
            L2_BRIDGE_ADDR=$(extract_address "$LOG_FILE" "L2Bridge")
            if [ -n "$L2_BRIDGE_ADDR" ]; then
                update_env "L2_BRIDGE" "$L2_BRIDGE_ADDR"
                print_success "L2 Bridge deployed at: $L2_BRIDGE_ADDR"
                print_warning "MINTER_ROLE is NOT granted by this script - see the Safe calldata above"
            else
                print_error "Failed to extract L2 Bridge address from deployment"
                exit 1
            fi
        else
            print_error "L2 Bridge deployment failed"
            exit 1
        fi
    fi
    
    # =================================================================
    # STEP 4: Verify L2 Bridge
    # =================================================================
    print_step "4" "Verify L2 Bridge"
    
    CONSTRUCTOR_ARGS=$(cast abi-encode "constructor(address,address)" "$L2_BRIDGE_OWNER" "$NODL")
    verify_l2_contract "$L2_BRIDGE_ADDR" "src/bridge/L2Bridge.sol" "L2Bridge" "$CONSTRUCTOR_ARGS"
    
    # Re-source .env to get updated L2_BRIDGE
    load_env
    
    # =================================================================
    # STEP 5: Deploy L1 Bridge
    # =================================================================
    print_step "5" "Deploy L1 Bridge"
    
    if [ -n "${L1_BRIDGE:-}" ] && [ "$L1_BRIDGE" != "" ]; then
        print_info "L1_BRIDGE already set to: $L1_BRIDGE"
        print_info "Skipping L1 Bridge deployment"
        L1_BRIDGE_ADDR="$L1_BRIDGE"
    else
        LOG_FILE="logs/deploy_l1_bridge.log"
        print_info "Deploying L1 Bridge..."
        print_info "Owner: $L1_BRIDGE_OWNER"
        print_info "Mailbox (proofs): $L1_MAILBOX"
        print_info "Bridgehub: $BRIDGEHUB"
        print_info "L2 Chain ID: $L2_CHAIN_ID"
        print_info "L1 Token: $L1_NODL_ADDR"
        print_info "L2 Bridge: $L2_BRIDGE_ADDR"
        if [ -n "${LEGACY_BRIDGE:-}" ]; then
            print_info "Legacy bridge (withdrawal replays rejected): $LEGACY_BRIDGE"
        else
            print_warning "LEGACY_BRIDGE not set — only correct for a first-ever deployment; see ops/bridgehub-migration-cutover.md"
        fi
        
        # --skip-simulation: let the L1 node estimate gas. Forge's local EVM can lag the chain's fork
        # (Sepolia, late 2026) and underprice code deposit, so the deploy runs out of gas.
        if forge script script/DeployL1Bridge.s.sol "${FORGE_SIGN[@]}" --broadcast --skip-simulation --rpc-url "$L1_RPC" | tee "$LOG_FILE"; then
            L1_BRIDGE_ADDR=$(extract_address "$LOG_FILE" "L1Bridge")
            if [ -n "$L1_BRIDGE_ADDR" ]; then
                update_env "L1_BRIDGE" "$L1_BRIDGE_ADDR"
                print_success "L1 Bridge deployed at: $L1_BRIDGE_ADDR"
            else
                print_error "Failed to extract L1 Bridge address from deployment"
                exit 1
            fi
        else
            print_error "L1 Bridge deployment failed"
            exit 1
        fi
    fi
    
    # LEGACY_BRIDGE is immutable, so catch a wrong value before the L2 bridge is initialized to this one.
    if [ -n "${LEGACY_BRIDGE:-}" ]; then
        ONCHAIN_LEGACY=$(cast call "$L1_BRIDGE_ADDR" "LEGACY_BRIDGE()(address)" --rpc-url "$L1_RPC")
        if [ "$(cast to-check-sum-address "$ONCHAIN_LEGACY")" != "$(cast to-check-sum-address "$LEGACY_BRIDGE")" ]; then
            print_error "L1 bridge $L1_BRIDGE_ADDR has LEGACY_BRIDGE=$ONCHAIN_LEGACY, expected $LEGACY_BRIDGE."
            print_error "Do not use it: clear L1_BRIDGE in $ENV_FILE (keep L2_BRIDGE) and rerun without REDEPLOY=1."
            exit 1
        fi
        print_success "On-chain LEGACY_BRIDGE: $ONCHAIN_LEGACY"
    fi

    # =================================================================
    # STEP 6: Verify L1 Bridge
    # =================================================================
    print_step "6" "Verify L1 Bridge"

    CONSTRUCTOR_ARGS=$(cast abi-encode "constructor(address,address,address,uint256,address,address,address)" \
        "$L1_BRIDGE_OWNER" "$L1_MAILBOX" "$BRIDGEHUB" "$L2_CHAIN_ID" "$L1_NODL_ADDR" "$L2_BRIDGE_ADDR" \
        "${LEGACY_BRIDGE:-$ZERO_ADDRESS}")
    verify_l1_contract "$L1_BRIDGE_ADDR" "src/bridge/L1Bridge.sol" "L1Bridge" "--constructor-args $CONSTRUCTOR_ARGS"
    
    # =================================================================
    # STEP 7: Initialize L2 Bridge
    # =================================================================
    print_step "7" "Initialize L2 Bridge"
    
    print_info "L2 Bridge: $L2_BRIDGE_ADDR"
    print_info "L1 Bridge: $L1_BRIDGE_ADDR"

    # initialize() is one-shot, so a resumed run may find it done.
    CURRENT_L1=$(cast call "$L2_BRIDGE_ADDR" "l1Bridge()(address)" --rpc-url "$L2_RPC")
    if [ "$CURRENT_L1" = "$(cast to-check-sum-address "$L1_BRIDGE_ADDR")" ]; then
        print_success "L2 Bridge already initialized to $CURRENT_L1"
    elif [ "$CURRENT_L1" != "$ZERO_ADDRESS" ]; then
        print_error "L2 bridge $L2_BRIDGE_ADDR is already initialized to $CURRENT_L1, not $L1_BRIDGE_ADDR."
        print_error "It cannot be repointed: these two bridges are not a pair."
        exit 1
    # initialize() is also onlyOwner. When L2_BRIDGE_OWNER is a Safe (mainnet) the
    # deployer key cannot make this call - emit the calldata for the Safe instead of reverting.
    elif [ "$(cast code "$L2_BRIDGE_OWNER" --rpc-url "$L2_RPC")" != "0x" ]; then
        print_warning "L2_BRIDGE_OWNER $L2_BRIDGE_OWNER is a contract (Safe) - cannot initialize from the deployer key."
        print_info "Execute this from the Safe, to $L2_BRIDGE_ADDR:"
        cast calldata "initialize(address)" "$L1_BRIDGE_ADDR"
        print_warning "The L2 bridge is INERT until the Safe executes it."
    elif cast send "${CAST_SIGN[@]}" "$L2_BRIDGE_ADDR" "initialize(address)" "$L1_BRIDGE_ADDR" --rpc-url "$L2_RPC"; then
        print_success "L2 Bridge initialized successfully"
    else
        print_error "L2 Bridge initialization failed"
        exit 1
    fi
    
    # =================================================================
    # DEPLOYMENT SUMMARY
    # =================================================================
    echo
    print_info "=== DEPLOYMENT SUMMARY ==="
    echo -e "${GREEN}✅ L1 NODL Token:${NC} $L1_NODL_ADDR"
    echo -e "${GREEN}✅ L2 Bridge:${NC}     $L2_BRIDGE_ADDR"
    echo -e "${GREEN}✅ L1 Bridge:${NC}     $L1_BRIDGE_ADDR"
    echo
    print_info "Contracts deployed. Updated .env file with new contract addresses."
    echo
    print_warning "The bridges are NOT live yet - they hold no MINTER_ROLE and may be uninitialized."
    print_info "Next steps:"
    echo "  1. Execute the Safe transactions printed above (grant MINTER_ROLE on both tokens,"
    echo "     initialize the L2 bridge) - see ops/bridgehub-migration-cutover.md"
    echo "  2. Confirm both explorer verifications succeeded"
    echo "  3. Test bridge functionality with small amounts"
    echo "  4. Neutralize the old bridges per the cutover runbook"
    echo
}

# Run main function
main "$@"
