// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Settlement} from "../src/Settlement.sol";
import {IntentLib} from "../src/lib/IntentLib.sol";
import {MockQorePQC} from "./mocks/MockQorePQC.sol";
import {BatchTestBase} from "./mocks/BatchTestBase.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

contract SettlementBatchTest is BatchTestBase {
    address private constant SOLVER = address(0xdead);
    Settlement private settlement;
    MockQorePQC private keys;
    IntentLib.BatchIntent[] private intents;
    bytes[] private signatures;
    Settlement.Fill[] private fills;

    function setUp() public {
        vm.chainId(9800);
        vm.warp(100);
        keys = installQorePQCMocks();
        settlement = new Settlement();
        address[3] memory tokens = [address(0), address(new MockERC20()), address(new MockERC20())];
        for (uint256 i; i < tokens.length; ++i) {
            address trader = address(uint160(0x1000 + i));
            keys.setKeyStatus(trader, MockQorePQC.KeyStatus(true, 1, key(i), true));
            IntentLib.BatchIntent memory intent = IntentLib.BatchIntent(
                IntentLib.Intent(trader, tokens[i], tokens[(i + 1) % 3], 20, 16, 200, 1, address(settlement), 9800), 4
            );
            intents.push(intent);
            signatures.push(sign(intent, key(i)));
            fills.push(Settlement.Fill(10, 8, 2));
            deposit(settlement, trader, tokens[i], 9 + uint128(i));
        }
    }

    function test_AnySolverCanSettlePartialRingAndCollectFees() public {
        fundFirstOrder();
        for (uint256 i; i < 3; ++i) {
            IntentLib.Intent memory order = intents[i].order;
            vm.expectEmit(true, true, true, true, address(settlement));
            emit Settlement.BatchIntentFilled(order.trader, 1, SOLVER, order.sellToken, order.buyToken, 10, 8, 2);
        }
        vm.expectEmit(true, false, false, true, address(settlement));
        emit Settlement.BatchSettled(SOLVER, 3);
        submit();
        for (uint256 i; i < 3; ++i) {
            IntentLib.Intent memory order = intents[i].order;
            assert(settlement.nonceUsed(order.trader, 1));
            assert(settlement.escrowBalance(order.trader, order.sellToken) == (i == 2 ? 1 : 0));
            assert(settlement.escrowBalance(order.trader, order.buyToken) == 8);
            assert(settlement.escrowBalance(SOLVER, order.buyToken) == 2);
        }
        reject(Settlement.NonceUsed.selector);
    }

    function test_NetsCreditsAgainstSameTraderDebits() public {
        // The first trader routes the middle asset through a second order with no escrow in that asset.
        fundFirstOrder();
        address first = intents[0].order.trader;
        address intermediate = intents[1].order.sellToken;
        intents[1].order.trader = first;
        intents[1].order.nonce = 2;
        signatures[1] = sign(intents[1], key(0));
        for (uint256 i; i < 3; ++i) {
            fills[i].buyAmount = 10;
            fills[i].solverFee = 0;
        }
        submit();
        assert(settlement.escrowBalance(first, intermediate) == 0);
        assert(settlement.escrowBalance(first, intents[1].order.buyToken) == 10);
        assert(settlement.nonceUsed(first, 2));
    }

    function test_FullWidthPriceAndFeeProducts() public {
        // These signed limits overflow a 256-bit multiply even with a fill of ten.
        fundFirstOrder();
        for (uint256 i; i < 3; ++i) {
            intents[i].order.sellAmount = type(uint256).max;
            intents[i].order.minBuyAmount = type(uint256).max / 2;
            intents[i].maxSolverFee = type(uint256).max / 2;
            signatures[i] = sign(intents[i], key(i));
        }
        submit();
    }

    function test_RejectsBelowMinimumEvenIfConserved() public {
        fills[0].buyAmount = 7;
        fills[0].solverFee = 3;
        reject(Settlement.PriceBelowMinimum.selector);
        assertUnchanged();
    }

    function test_RoundsPriceUpAndFeeDownForPartialFills() public {
        fills[0] = Settlement.Fill(9, 7, 1);
        reject(Settlement.PriceBelowMinimum.selector);
        fills[0] = Settlement.Fill(9, 8, 2);
        reject(Settlement.FeeAboveMaximum.selector);
        assertUnchanged();
    }

    function test_RejectsFeeAboveSignedCap() public {
        intents[2].maxSolverFee = 2;
        signatures[2] = sign(intents[2], key(2));
        reject(Settlement.FeeAboveMaximum.selector);
        assertUnchanged();
    }

    function test_RejectsUnbackedBuyCreditEvenWithUnchangedAggregateAcrossAssets() public {
        fills[0].buyAmount += 1;
        fills[1].solverFee -= 1;
        fundFirstOrder();
        vm.prank(SOLVER);
        vm.expectPartialRevert(Settlement.UnbalancedToken.selector);
        settlement.settleBatch(intents, signatures, fills);
        assertUnchanged();
        assert(settlement.escrowBalance(intents[0].order.trader, address(0)) == 10);
    }

    function test_RejectsUnfundedDebitAndRollsBack() public {
        reject(Settlement.InsufficientEscrow.selector);
        assertUnchanged();
        assert(settlement.escrowBalance(intents[0].order.trader, address(0)) == 9);
        fundFirstOrder();
        submit();
    }

    function test_RejectsOversizedDebit() public {
        fills[0].sellAmount = 21;
        reject(Settlement.InvalidQuantity.selector);
        assertUnchanged();
    }

    function test_RejectsTamperedIntentAndFeeCap() public {
        intents[2].order.deadline += 1;
        reject(Settlement.InvalidSignature.selector);
        intents[2].order.deadline -= 1;
        intents[2].maxSolverFee += 1;
        reject(Settlement.InvalidSignature.selector);
        assertUnchanged();
    }

    function test_RejectsWrongTraderKeyAndInvalidSignature() public {
        signatures[2] = sign(intents[2], key(1));
        reject(Settlement.InvalidSignature.selector);
        signatures[2] = hex"00";
        reject(Settlement.InvalidSignature.selector);
        assertUnchanged();
    }

    function test_RejectsV1SignatureInBatch() public {
        signatures[2] = abi.encodePacked(keccak256(abi.encode(key(2), IntentLib.intentMessageBytes(intents[2].order))));
        reject(Settlement.InvalidSignature.selector);
    }

    function test_RejectsDuplicateNonceInsideBatch() public {
        address original = intents[2].order.trader;
        intents[2].order.trader = intents[0].order.trader;
        signatures[2] = sign(intents[2], key(0));
        reject(Settlement.NonceUsed.selector);
        intents[2].order.trader = original;
        assertUnchanged();
    }

    function test_RejectsReplayAcrossV1AndV2() public {
        fundFirstOrder();
        submit();
        IntentLib.Intent memory order = intents[0].order;
        bytes memory v1 = abi.encodePacked(keccak256(abi.encode(key(0), IntentLib.intentMessageBytes(order))));
        vm.expectRevert(abi.encodeWithSelector(Settlement.NonceUsed.selector));
        settlement.settle(order, v1, 16);
    }

    function test_RejectsExpiredAndSameAsset() public {
        intents[2].order.deadline = 99;
        reject(Settlement.Expired.selector);
        intents[2].order.deadline = 200;
        address original = intents[2].order.buyToken;
        intents[2].order.buyToken = intents[2].order.sellToken;
        reject(Settlement.InvalidAssets.selector);
        intents[2].order.buyToken = original;
        assertUnchanged();
    }

    function test_RejectsWrongDomainAndZeroAmounts() public {
        intents[2].order.settlement = SOLVER;
        reject(Settlement.WrongSettlement.selector);
        intents[2].order.settlement = address(settlement);
        intents[2].order.chainId = 9801;
        reject(Settlement.WrongChain.selector);
        intents[2].order.chainId = 9800;
        intents[2].order.minBuyAmount = 0;
        reject(Settlement.InvalidQuantity.selector);
        intents[2].order.minBuyAmount = 16;
        fills[2].buyAmount = 0;
        reject(Settlement.InvalidQuantity.selector);
        assertUnchanged();
    }

    function test_RejectsUnregisteredUnprovenAndWrongAlgorithmKeys() public {
        address trader = intents[2].order.trader;
        keys.setKeyStatus(trader, MockQorePQC.KeyStatus(false, 1, key(2), true));
        reject(IntentLib.PqcKeyNotProven.selector);
        keys.setKeyStatus(trader, MockQorePQC.KeyStatus(true, 1, key(2), false));
        reject(IntentLib.PqcKeyNotProven.selector);
        keys.setKeyStatus(trader, MockQorePQC.KeyStatus(true, 2, key(2), true));
        reject(IntentLib.UnsupportedPqcAlgorithm.selector);
        assertUnchanged();
    }

    function test_RejectsExtraFillWithoutSignedOrder() public {
        fills.push(Settlement.Fill(1, 1, 0));
        reject(Settlement.InvalidBatch.selector);
        assertUnchanged();
    }

    function assertUnchanged() private view {
        for (uint256 i; i < 3; ++i) {
            IntentLib.Intent memory order = intents[i].order;
            assert(!settlement.nonceUsed(order.trader, 1));
            assert(settlement.escrowBalance(order.trader, order.buyToken) == 0);
            assert(settlement.escrowBalance(SOLVER, order.buyToken) == 0);
        }
    }

    function fundFirstOrder() private {
        deposit(settlement, intents[0].order.trader, address(0), 1);
    }

    function submit() private {
        vm.prank(SOLVER);
        settlement.settleBatch(intents, signatures, fills);
    }

    function reject(bytes4 selector) private {
        vm.expectRevert(abi.encodeWithSelector(selector));
        submit();
    }

    function key(uint256 i) private pure returns (bytes memory) {
        return abi.encode(i);
    }

    function sign(IntentLib.BatchIntent memory intent, bytes memory pubkey) private pure returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encode(pubkey, IntentLib.batchIntentMessageBytes(intent))));
    }
}
