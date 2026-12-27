#!/usr/bin/env bash
# Deploys the immutable ArcadeEscrow contract on zkSync (testnet or mainnet) with forge --zksync.
# zksolc cannot compile the L1-only SwarmRegistryL1Upgradeable (EXTCODECOPY), so the L1-only
# files are moved aside for the compile and restored on exit, exactly as
# ops/deploy_collection_factory_zksync.sh and ops/upgrade_collection_factory_zksync.sh do.
#
# Usage:
#   DEPLOYER_PRIVATE_KEY=0x… N_TOKEN_ADDR=0x… N_ARCADE_ADMIN=0x… N_ARCADE_ORACLE=0x… \
#   N_ARCADE_QUOTA=… N_ARCADE_MIN_DEPOSIT=… N_ARCADE_MAX_CHARGE=… \
#     ops/deploy_arcade_escrow_zksync.sh <testnet|mainnet> [--broadcast]
#
# Amounts are in wei. See script/DeployArcadeEscrow.s.sol for the optional N_ARCADE_PERIOD and
# N_ARCADE_WITHDRAW_DELAY.
#
# Without --broadcast the script simulates only. The broadcast JSON lands in
# broadcast/DeployArcadeEscrow.s.sol/<chainId>/run-latest.json; verify afterwards with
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
: "${DEPLOYER_PRIVATE_KEY:?}" "${N_TOKEN_ADDR:?}" "${N_ARCADE_ADMIN:?}" "${N_ARCADE_ORACLE:?}"
: "${N_ARCADE_QUOTA:?}" "${N_ARCADE_MIN_DEPOSIT:?}" "${N_ARCADE_MAX_CHARGE:?}"
[[ "$DEPLOYER_PRIVATE_KEY" == 0x* ]] || export DEPLOYER_PRIVATE_KEY="0x${DEPLOYER_PRIVATE_KEY}"
if [[ "$NETWORK" == "mainnet" && "$BROADCAST" == "--broadcast" && "${CONFIRM_MAINNET:-}" != "YES" ]]; then
  echo "mainnet broadcast requires CONFIRM_MAINNET=YES"; exit 1
fi
if [[ "$NETWORK" == "testnet" ]]; then
  require_testnet_chain "$RPC_URL"
  require_testnet_code N_TOKEN_ADDR "$N_TOKEN_ADDR" "$RPC_URL"
fi

L1_BACKUP_DIR="/tmp/rollup-l1-backup-arcade-escrow"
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
  [ -d "$L1_BACKUP_DIR" ] && restore_l1_contracts
  mkdir -p "$L1_BACKUP_DIR"
  [ -f src/swarms/SwarmRegistryL1Upgradeable.sol ] && mv src/swarms/SwarmRegistryL1Upgradeable.sol "$L1_BACKUP_DIR/"
  [ -f test/SwarmRegistryL1.t.sol ] && mv test/SwarmRegistryL1.t.sol "$L1_BACKUP_DIR/"
  [ -d test/upgrade-demo ] && mv test/upgrade-demo "$L1_BACKUP_DIR/"
  [ -f script/DeploySwarmUpgradeable.s.sol ] && mv script/DeploySwarmUpgradeable.s.sol "$L1_BACKUP_DIR/"
  [ -f script/UpgradeSwarm.s.sol ] && mv script/UpgradeSwarm.s.sol "$L1_BACKUP_DIR/"
  echo "L1-only contracts moved aside for the zksync compile"
}
trap restore_l1_contracts EXIT
move_l1_contracts

echo "network=$NETWORK rpc=$RPC_URL admin=$N_ARCADE_ADMIN oracle=$N_ARCADE_ORACLE broadcast=${BROADCAST:-no}"
forge script script/DeployArcadeEscrow.s.sol --rpc-url "$RPC_URL" --zksync --skip test ${BROADCAST:+--broadcast --slow}
