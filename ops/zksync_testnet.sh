#!/usr/bin/env bash
# ZKsync Era Testnet settings and guards, sourced by the testnet mode of the other ops scripts.
#
# ZKsync shut down its Sepolia testnet (chain 300) and replaced it with chain 312, a fresh chain:
# https://www.zksync.io/blog/zksync-era-testnet-chain-312
#
# Nothing deployed on chain 300 exists on chain 312, so .env-test values that hold a chain 300
# contract (NODL, BOND_TOKEN, FACTORY_PROXY, a Safe used as admin, ...) are stale until they are
# redeployed. NODL on chain 312 is 0x2c1B65dA72d5Cf19b41dE6eDcCFB7DD83d1B529E. The same address on
# mainnet is the old L2 bridge, so never copy it into .env-prod.

# shellcheck disable=SC2034  # used by the scripts that source this file
ERA_TESTNET_CHAIN_ID=312
ERA_TESTNET_RPC="https://rpc.zksync-era-testnet.zksync.dev"
ERA_TESTNET_EXPLORER="https://block-explorer.zksync-era-testnet.zksync.dev"
# Source: https://docs.zksync.io/zksync-network/zksync-era/network-details
ERA_TESTNET_VERIFIER="https://explorer-api.zksync-era-testnet.zksync.dev/contract_verification"

# require_testnet_chain <rpc-url>: exit unless the RPC serves chain 312.
require_testnet_chain() {
  local actual
  actual="$(cast chain-id --rpc-url "$1")" || { echo "Could not read the chain ID from $1" >&2; exit 1; }
  if [ "$actual" != "$ERA_TESTNET_CHAIN_ID" ]; then
    echo "RPC chain ID $actual does not match testnet ($ERA_TESTNET_CHAIN_ID). Check L2_RPC." >&2
    exit 1
  fi
}

# require_testnet_code <name> <address> <rpc-url>: exit unless a contract exists at the address.
require_testnet_code() {
  local code
  code="$(cast code "$2" --rpc-url "$3")" || { echo "Could not read the code of $1 ($2)" >&2; exit 1; }
  if [ "$code" = "0x" ]; then
    echo "$1 ($2) has no code on chain $ERA_TESTNET_CHAIN_ID. Chain 300 addresses do not exist there." >&2
    exit 1
  fi
}
