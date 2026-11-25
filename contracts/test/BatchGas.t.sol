// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Settlement} from "../src/Settlement.sol";
import {IntentLib} from "../src/lib/IntentLib.sol";
import {IQorePQC, PQC_KEY_STATUS, PQC_VERIFY} from "../src/interfaces/IQorePQC.sol";
import {BatchTestBase} from "./mocks/BatchTestBase.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

abstract contract BatchGas is BatchTestBase {
    address private constant SOLVER = address(0xdead);
    uint256 private constant SELL = 1000;
    uint256 private constant FEE = 1;
    Settlement private settlement;

    event BatchGasMeasured(uint256 intentCount, uint256 mockGas, uint256 calldataGas, uint256 liveEstimate);

    function batchSize() internal pure virtual returns (uint256);

    function setUp() public {
        vm.chainId(9800);
        vm.warp(100);
        installQorePQCMocks();
        vm.mockCall(
            PQC_KEY_STATUS,
            abi.encodeWithSelector(IQorePQC.pqcKeyStatus.selector),
            abi.encode(true, uint8(1), new bytes(2592), true)
        );
        vm.mockCall(PQC_VERIFY, abi.encodeWithSelector(IQorePQC.pqcVerify.selector), abi.encode(true));
        settlement = new Settlement();
        bytes memory code = address(new MockERC20()).code;
        for (uint256 i; i < batchSize(); ++i) {
            vm.etch(token(i), code);
            deposit(settlement, trader(i), token(i), SELL);
        }
    }

    function test_MeasureBatchGas() public {
        uint256 size = batchSize();
        IntentLib.BatchIntent[] memory intents = new IntentLib.BatchIntent[](size);
        bytes[] memory signatures = new bytes[](size);
        Settlement.Fill[] memory fills = new Settlement.Fill[](size);
        bytes memory signature = new bytes(4627);
        // Use nonzero bytes to bound signature calldata cost.
        for (uint256 i; i < signature.length; ++i) signature[i] = 0xff;

        for (uint256 i; i < size; ++i) {
            intents[i] = IntentLib.BatchIntent(
                IntentLib.Intent(
                    trader(i), token(i), token((i + 1) % size), SELL, SELL - FEE, 200, 1, address(settlement), 9800
                ),
                FEE
            );
            signatures[i] = signature;
            fills[i] = Settlement.Fill(SELL, SELL - FEE, FEE);
        }

        bytes memory data = abi.encodeCall(Settlement.settleBatch, (intents, signatures, fills));
        vm.prank(SOLVER);
        uint256 start = gasleft();
        bool ok;
        address target = address(settlement);
        assembly ("memory-safe") {
            ok := call(gas(), target, 0, add(data, 0x20), mload(data), 0, 0)
        }
        uint256 mockGas = start - gasleft();
        assert(ok);
        assert(settlement.escrowBalance(trader(0), token(1)) == SELL - FEE);
        assert(settlement.escrowBalance(SOLVER, token(1)) == FEE);

        uint256 calldataGas;
        for (uint256 i; i < data.length; ++i) calldataGas += data[i] == 0 ? 4 : 16;
        bytes memory message = IntentLib.batchIntentMessageBytes(intents[0]);
        uint256 verifyBytes = abi.encodeCall(IQorePQC.pqcVerify, (new bytes(2592), signature, message)).length;
        uint256 liveEstimate = mockGas + 21_000 + calldataGas + size * (25_000 + 8 * verifyBytes + 2_500);
        emit BatchGasMeasured(size, mockGas, calldataGas, liveEstimate);
    }

    function trader(uint256 i) private pure returns (address) {
        return address(bytes20(keccak256(abi.encode("trader", i))));
    }

    function token(uint256 i) private pure returns (address) {
        return address(bytes20(keccak256(abi.encode("token", i))));
    }
}

contract BatchGas3 is BatchGas {
    function batchSize() internal pure override returns (uint256) {
        return 3;
    }
}

contract BatchGas10 is BatchGas {
    function batchSize() internal pure override returns (uint256) {
        return 10;
    }
}

contract BatchGas25 is BatchGas {
    function batchSize() internal pure override returns (uint256) {
        return 25;
    }
}

contract BatchGas69 is BatchGas {
    function batchSize() internal pure override returns (uint256) {
        return 69;
    }
}

contract BatchGas70 is BatchGas {
    function batchSize() internal pure override returns (uint256) {
        return 70;
    }
}
