// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Settlement} from "../src/Settlement.sol";
import {IntentLib} from "../src/lib/IntentLib.sol";
import {IQorePQC, PQC_VERIFY} from "../src/interfaces/IQorePQC.sol";
import {BatchTestBase} from "./mocks/BatchTestBase.sol";
import {MockQorePQC} from "./mocks/MockQorePQC.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

contract SettlementBatchFixtureTest is BatchTestBase {
    Settlement private settlement;
    address private solver;
    uint256[3] private deposits = [uint256(12), 8, 10];

    function test_SettlesTypeScriptSolverFixture() public {
        vm.chainId(9800);
        vm.warp(100);
        string memory fixture = vm.readFile("contracts/test/fixtures/batch.json");
        address target = vm.parseJsonAddress(fixture, ".settlement");
        solver = vm.parseJsonAddress(fixture, ".solver");
        vm.etch(target, address(new Settlement()).code);
        settlement = Settlement(target);
        bytes memory data = vm.parseJsonBytes(fixture, ".data");
        (IntentLib.BatchIntent[] memory intents, bytes[] memory signatures, Settlement.Fill[] memory fills) =
            this.decodeBatch(data);
        assert(intents.length == 3);
        prepareFixture(fixture, intents, signatures);
        expectFixtureEvents(intents, fills);
        vm.prank(solver);
        (bool ok, bytes memory errorData) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") { revert(add(errorData, 0x20), mload(errorData)) }
        }
        assertFixtureBalances(intents);
    }

    function prepareFixture(string memory fixture, IntentLib.BatchIntent[] memory intents, bytes[] memory signatures)
        private
    {
        MockQorePQC keys = installQorePQCMocks();
        bytes memory tokenCode = address(new MockERC20()).code;
        bytes[] memory pubkeys = vm.parseJsonBytesArray(fixture, ".publicKeys");
        bytes[] memory messages = vm.parseJsonBytesArray(fixture, ".messages");
        for (uint256 i; i < 3; ++i) {
            IntentLib.Intent memory order = intents[i].order;
            if (order.sellToken != address(0)) vm.etch(order.sellToken, tokenCode);
            deposit(settlement, order.trader, order.sellToken, deposits[i]);
            assert(signatures[i].length == 4627 && pubkeys[i].length == 2592);
            assert(keccak256(messages[i]) == keccak256(IntentLib.batchIntentMessageBytes(intents[i])));
            keys.setKeyStatus(order.trader, MockQorePQC.KeyStatus(true, 1, pubkeys[i], true));
            // Exact call matching binds the real TS signature to its registered key and V2 message.
            vm.mockCall(
                PQC_VERIFY,
                abi.encodeCall(IQorePQC.pqcVerify, (pubkeys[i], signatures[i], messages[i])),
                abi.encode(true)
            );
        }
    }

    function expectFixtureEvents(IntentLib.BatchIntent[] memory intents, Settlement.Fill[] memory fills) private {
        uint256[3] memory sold = [uint256(10), 8, 10];
        uint256[3] memory bought = [uint256(8), 8, 10];
        for (uint256 i; i < 3; ++i) {
            IntentLib.Intent memory order = intents[i].order;
            assert(fills[i].sellAmount == sold[i] && fills[i].buyAmount == bought[i]);
            vm.expectEmit(true, true, true, true, address(settlement));
            emit Settlement.BatchIntentFilled(
                order.trader, order.nonce, solver, order.sellToken, order.buyToken, sold[i], bought[i], i == 1 ? 2 : 0
            );
        }
        vm.expectEmit(true, false, false, true, address(settlement));
        emit Settlement.BatchSettled(solver, 3);
    }

    function assertFixtureBalances(IntentLib.BatchIntent[] memory intents) private view {
        uint256[3] memory sold = [uint256(10), 8, 10];
        uint256[3] memory bought = [uint256(8), 8, 10];
        for (uint256 i; i < 3; ++i) {
            IntentLib.Intent memory order = intents[i].order;
            uint256 remaining = settlement.escrowBalance(order.trader, order.sellToken);
            uint256 proceeds = settlement.escrowBalance(order.trader, order.buyToken);
            uint256 fee = settlement.escrowBalance(solver, order.buyToken);
            assert(remaining == deposits[i] - sold[i]);
            assert(proceeds == bought[i] && fee == (i == 1 ? 2 : 0));
            uint256 next = (i + 1) % 3;
            assert(
                proceeds + fee + settlement.escrowBalance(intents[next].order.trader, order.buyToken) == deposits[next]
            );
            assert(settlement.nonceUsed(order.trader, order.nonce));
        }
    }

    function decodeBatch(bytes calldata data)
        external
        pure
        returns (IntentLib.BatchIntent[] memory, bytes[] memory, Settlement.Fill[] memory)
    {
        assert(bytes4(data) == Settlement.settleBatch.selector);
        return abi.decode(data[4:], (IntentLib.BatchIntent[], bytes[], Settlement.Fill[]));
    }
}
