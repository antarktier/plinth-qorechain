// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Settlement} from "../src/Settlement.sol";
import {IntentLib} from "../src/lib/IntentLib.sol";
import {PQC_VERIFY, PQC_KEY_STATUS} from "../src/interfaces/IQorePQC.sol";
import {MockQorePQC, QorePQCMockTest} from "./mocks/MockQorePQC.sol";

contract SettlementTest is QorePQCMockTest {
    bytes private constant TRADER_KEY = hex"c0ffee";
    address private constant TRADER = address(0xa11ce);
    address private constant BUY_TOKEN = address(0x20);

    Settlement private settlement;
    MockQorePQC private keys;
    IntentLib.Intent private order;

    function setUp() public {
        vm.chainId(9800);
        vm.warp(100);
        keys = installQorePQCMocks();
        keys.setKeyStatus(TRADER, MockQorePQC.KeyStatus(true, 1, TRADER_KEY, true));
        settlement = new Settlement();
        order = IntentLib.Intent(TRADER, address(0), BUY_TOKEN, 10, 20, 200, 255, address(settlement), 9800);
    }

    function test_RejectsWrongSettlement() public {
        order.settlement = address(this);
        expectFillRevert(Settlement.WrongSettlement.selector, 20);
    }

    function test_RejectsWrongSignedChain() public {
        order.chainId = 9801;
        expectFillRevert(Settlement.WrongChain.selector, 20);
    }

    function test_RejectsWrongExecutionChain() public {
        vm.chainId(9801);
        expectFillRevert(Settlement.WrongChain.selector, 20);
    }

    function test_RejectsExpiredIntent() public {
        vm.warp(order.deadline + 1);
        expectFillRevert(Settlement.Expired.selector, 20);
    }

    function test_RejectsSameAsset() public {
        order.buyToken = order.sellToken;
        expectFillRevert(Settlement.InvalidAssets.selector, 20);
    }

    function test_RejectsZeroSellQuantity() public {
        order.sellAmount = 0;
        expectFillRevert(Settlement.InvalidQuantity.selector, 20);
    }

    function test_RejectsZeroBuyQuantityEvenWithZeroMinimum() public {
        order.minBuyAmount = 0;
        expectFillRevert(Settlement.InvalidQuantity.selector, 0);
    }

    function testFuzz_RejectsPriceBelowMinimum(uint128 offered) public {
        order.minBuyAmount = uint256(offered) + 2;
        expectFillRevert(Settlement.PriceBelowMinimum.selector, uint256(offered) + 1);
    }

    function test_RejectsTamperedIntent() public {
        bytes memory signature = sign(order, TRADER_KEY);
        order.sellAmount += 1;
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvalidSignature.selector));
        settlement.settle(order, signature, 20);
    }

    function test_RejectsRotatedKey() public {
        keys.setKeyStatus(TRADER, MockQorePQC.KeyStatus(true, 1, hex"beef", true));
        expectFillRevert(Settlement.InvalidSignature.selector, 20);
    }

    function test_RejectsUnavailableKeyStatus() public {
        vm.etch(PQC_KEY_STATUS, hex"");
        vm.expectRevert(abi.encodeWithSelector(IntentLib.PqcPrecompileUnavailable.selector, PQC_KEY_STATUS));
        settlement.settle(order, sign(order, TRADER_KEY), 20);
    }

    function test_RejectsUnavailableVerifier() public {
        vm.etch(PQC_VERIFY, hex"");
        vm.expectRevert(abi.encodeWithSelector(IntentLib.PqcPrecompileUnavailable.selector, PQC_VERIFY));
        settlement.settle(order, sign(order, TRADER_KEY), 20);
    }

    function test_UnfundedFillLeavesNonceFree() public {
        expectFillRevert(Settlement.InsufficientEscrow.selector, 20);
        assert(!settlement.nonceUsed(TRADER, order.nonce));
    }

    function expectFillRevert(bytes4 selector, uint256 buyAmount) private {
        vm.expectRevert(abi.encodeWithSelector(selector));
        settlement.settle(order, sign(order, TRADER_KEY), buyAmount);
    }

    function sign(IntentLib.Intent memory intent, bytes memory pubkey) private pure returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encode(pubkey, IntentLib.intentMessageBytes(intent))));
    }
}
