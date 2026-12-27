#!/usr/bin/env bash
# Deploys a general-purpose Payment instance (the payouts contract) on zkSync (testnet or mainnet)
# with forge --zksync. zksolc cannot compile the L1-only SwarmRegistryL1Upgradeable (EXTCODECOPY), so
# the L1-only files are moved aside for the compile and restored on exit, exactly as
# ops/deploy_collection_factory_zksync.sh and ops/upgrade_collection_factory_zksync.sh do.
#
# Usage:
#   DEPLOYER_PRIVATE_KEY=0x… N_TOKEN_ADDR=0x… N_PAYMENT_ADMIN=0x… N_PAYMENT_ORACLE=0x… \
#   N_PAYMENT_QUOTA=… \
#     ops/deploy_payment_zksync.sh <testnet|mainnet> [--broadcast]
#
# N_PAYMENT_QUOTA is in wei. N_PAYMENT_PERIOD (seconds, default 1 day) is optional. See
# script/DeployPaymentZkSync.s.sol for the input checks it applies before it broadcasts.
#
# Without --broadcast the script simulates only. The broadcast JSON lands in
# broadcast/DeployPaymentZkSync.s.sol/<chainId>/run-latest.json; verify afterwards with
# python3 ops/verify_zksync_contracts.py --broadcast <that file>.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=ops/zksync_testnet.sh
source ops/zksync_testnet.sh

NETWORK="${1:-}"; BROADCAST="${2:-}"
case "$BROADCAST" in
  ""|--broadcast) ;;
  *) echo "usage: $0 <testnet|mainnet> [--broadcast]  (second argument must be exactly --broadcast or omitted)"; exit 1 ;;
esac
case "$NETWORK" in
  testnet) RPC_URL="${L2_RPC:-$ERA_TESTNET_RPC}" ;;
  mainnet) RPC_URL="${L2_RPC:-https://mainnet.era.zksync.io}" ;;
  *) echo "usage: $0 <testnet|mainnet> [--broadcast]"; exit 1 ;;
esac
: "${DEPLOYER_PRIVATE_KEY:?}" "${N_TOKEN_ADDR:?}" "${N_PAYMENT_ADMIN:?}" "${N_PAYMENT_ORACLE:?}" "${N_PAYMENT_QUOTA:?}"
[[ "$DEPLOYER_PRIVATE_KEY" == 0x* ]] || export DEPLOYER_PRIVATE_KEY="0x${DEPLOYER_PRIVATE_KEY}"
if [[ "$NETWORK" == "mainnet" && "$BROADCAST" == "--broadcast" && "${CONFIRM_MAINNET:-}" != "YES" ]]; then
  echo "mainnet broadcast requires CONFIRM_MAINNET=YES"; exit 1
fi
case "$NETWORK" in
  testnet) EXPECTED_CHAIN_ID="$ERA_TESTNET_CHAIN_ID" ;;
  mainnet) EXPECTED_CHAIN_ID=324 ;;
esac
ACTUAL_CHAIN_ID="$(cast chain-id --rpc-url "$RPC_URL")"
if [[ "$ACTUAL_CHAIN_ID" != "$EXPECTED_CHAIN_ID" ]]; then
  echo "RPC chain ID $ACTUAL_CHAIN_ID does not match $NETWORK ($EXPECTED_CHAIN_ID)"; exit 1
fi

L1_BACKUP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rollup-l1-backup-payment.XXXXXX")"
restore_l1_contracts() {
  [ -d "$L1_BACKUP_DIR" ] || return 0
  [ -f "$L1_BACKUP_DIR/SwarmRegistryL1Upgradeable.sol" ] && mv "$L1_BACKUP_DIR/SwarmRegistryL1Upgradeable.sol" src/swarms/
  [ -f "$L1_BACKUP_DIR/SwarmRegistryL1.t.sol" ] && mv "$L1_BACKUP_DIR/SwarmRegistryL1.t.sol" test/
  [ -d "$L1_BACKUP_DIR/upgrade-demo" ] && mv "$L1_BACKUP_DIR/upgrade-demo" test/
  [ -f "$L1_BACKUP_DIR/DeploySwarmUpgradeable.s.sol" ] && mv "$L1_BACKUP_DIR/DeploySwarmUpgradeable.s.sol" script/
  [ -f "$L1_BACKUP_DIR/UpgradeSwarm.s.sol" ] && mv "$L1_BACKUP_DIR/UpgradeSwarm.s.sol" script/
  rm -rf "$L1_BACKUP_DIR"
  echo "L1-only contracts restored"
}
move_l1_contracts() {
  [ -f src/swarms/SwarmRegistryL1Upgradeable.sol ] && mv src/swarms/SwarmRegistryL1Upgradeable.sol "$L1_BACKUP_DIR/"
  [ -f test/SwarmRegistryL1.t.sol ] && mv test/SwarmRegistryL1.t.sol "$L1_BACKUP_DIR/"
  [ -d test/upgrade-demo ] && mv test/upgrade-demo "$L1_BACKUP_DIR/"
  [ -f script/DeploySwarmUpgradeable.s.sol ] && mv script/DeploySwarmUpgradeable.s.sol "$L1_BACKUP_DIR/"
  [ -f script/UpgradeSwarm.s.sol ] && mv script/UpgradeSwarm.s.sol "$L1_BACKUP_DIR/"
  echo "L1-only contracts moved aside for the zksync compile"
}
trap restore_l1_contracts EXIT
move_l1_contracts

echo "network=$NETWORK rpc=$RPC_URL admin=$N_PAYMENT_ADMIN oracle=$N_PAYMENT_ORACLE broadcast=${BROADCAST:-no}"
forge script script/DeployPaymentZkSync.s.sol --rpc-url "$RPC_URL" --zksync --skip test ${BROADCAST:+--broadcast --slow}
