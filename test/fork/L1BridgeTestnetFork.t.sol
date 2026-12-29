// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {L1Bridge} from "src/bridge/L1Bridge.sol";
import {L1Nodl} from "src/L1Nodl.sol";
import {IMailbox} from "lib/era-contracts/l1-contracts/contracts/state-transition/chain-interfaces/IMailbox.sol";

/// @dev Validates the bridge against LIVE ZKsync Era Testnet (chain 312, settling on Sepolia).
///
/// Skipped unless SEPOLIA_RPC_URL is set:
///   SEPOLIA_RPC_URL=https://sepolia.gateway.tenderly.co forge test --match-contract L1BridgeTestnetForkTest
///
/// Chain 312 replaced the Era Sepolia testnet (chain 300) in Nov 2026
/// (https://www.zksync.io/blog/zksync-era-testnet-chain-312). It is a fresh ZK chain on its own
/// Bridgehub, so the legacy Mailbox entrypoint never worked there: it reverts OnlyEraSupported()
/// by design. The testnet can therefore rehearse the Bridgehub path, but it can no longer show the
/// legacy deprecation being enforced.
contract L1BridgeTestnetForkTest is Test {
    // Live Sepolia addresses for chain 312 (zks_getBridgehubContract / zks_getMainContract)
    address internal constant BRIDGEHUB = 0xF49C690785b9fE5261d786237348A66896e2F477;
    address internal constant ERA_DIAMOND = 0xbB94d8F4080d5CD34d6215399f26771990f38A1d;
    uint256 internal constant CHAIN_ID = 312;
    /// @dev Sepolia L1 NODL, reused from the chain 300 rehearsal. The rehearsal deployer holds its
    ///      DEFAULT_ADMIN_ROLE.
    address internal constant NODL_L1 = 0xE057bF2EAa2A53e8b942Fc9bE327b16088Ac0baC;
    address internal constant NODL_ADMIN = 0x49dDBe122B410d4C4A5b1A77030903e6CD391c62;
    /// @dev Stand-in L2 bridge: only the deposit path is exercised here.
    address internal constant L2_BRIDGE = address(0xBEEF02);

    bytes4 internal constant ONLY_ERA_SUPPORTED = bytes4(keccak256("OnlyEraSupported()"));

    address internal constant USER = address(0xBEEF01);

    bool internal skipAll;
    L1Bridge internal bridge;
    L1Nodl internal nodl;

    function setUp() public {
        string memory rpc = vm.envOr("SEPOLIA_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            skipAll = true;
            return;
        }
        vm.createSelectFork(rpc);

        nodl = L1Nodl(NODL_L1);
        bridge = new L1Bridge(NODL_ADMIN, ERA_DIAMOND, BRIDGEHUB, CHAIN_ID, NODL_L1, L2_BRIDGE, address(0));

        bytes32 minterRole = keccak256("MINTER_ROLE");
        vm.startPrank(NODL_ADMIN);
        nodl.grantRole(minterRole, address(bridge));
        nodl.grantRole(minterRole, address(this));
        vm.stopPrank();

        nodl.mint(USER, 1_000 ether);
        vm.deal(USER, 10 ether);
    }

    function test_TestnetFork_DiamondIsRegisteredForChain312() public {
        vm.skip(skipAll);
        (bool ok, bytes memory ret) = BRIDGEHUB.staticcall(abi.encodeWithSignature("getZKChain(uint256)", CHAIN_ID));
        assertTrue(ok, "getZKChain call");
        assertEq(abi.decode(ret, (address)), ERA_DIAMOND, "Bridgehub routes chain 312 to the diamond");
    }

    function test_TestnetFork_DepositViaRealBridgehub_EnqueuesPriorityOp() public {
        vm.skip(skipAll);
        uint256 fee = bridge.quoteL2BaseCostAtGasPrice(100 gwei, 750_000, 800);
        assertGt(fee, 0, "quote is non-zero");

        vm.recordLogs();
        vm.startPrank(USER);
        nodl.approve(address(bridge), 100 ether);
        bytes32 txHash = bridge.deposit{value: fee}(USER, 100 ether, 750_000, 800, USER);
        vm.stopPrank();

        assertTrue(txHash != bytes32(0), "canonical L2 tx hash returned");
        assertEq(bridge.depositAmount(USER, txHash), 100 ether, "deposit recorded");
        assertEq(nodl.balanceOf(USER), 900 ether, "NODL burned on L1");

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool diamondEmitted = false;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == ERA_DIAMOND) diamondEmitted = true;
        }
        assertTrue(diamondEmitted, "priority op enqueued on the chain 312 diamond");
    }

    /// @dev The pre-Bridgehub bridge design cannot work on chain 312 at all: the legacy entrypoint
    ///      only ever served the original Era chain id.
    function test_TestnetFork_LegacyMailboxRejectsNonEraChain() public {
        vm.skip(skipAll);
        uint256 baseCost = IMailbox(ERA_DIAMOND).l2TransactionBaseCost(30 gwei, 750_000, 800);
        vm.prank(USER);
        vm.expectRevert(ONLY_ERA_SUPPORTED);
        IMailbox(ERA_DIAMOND).requestL2Transaction{value: baseCost}(
            address(1), 0, "", 750_000, 800, new bytes[](0), address(1)
        );
    }
}
