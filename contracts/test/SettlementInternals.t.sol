// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Settlement} from "../src/Settlement.sol";
import {QorePQCMockTest} from "./mocks/MockQorePQC.sol";

contract SettlementInternalsTest is Settlement, QorePQCMockTest {
    function test_ProductLessAtWordBoundary() public pure {
        uint256 max = type(uint256).max;
        uint256 half = uint256(1) << 255;
        assert(_productLess(max, 1, half, 2));
        assert(!_productLess(half, 2, max, 1));
        assert(_productLess(max, max - 2, max - 1, max - 1));
        assert(!_productLess(max - 1, max - 1, max, max - 2));
        assert(!_productLess(max, max - 1, max - 1, max));
    }

    function testFuzz_ProductLessMatchesLimbMultiplication(uint256 a, uint256 b, uint256 c, uint256 d) public pure {
        checkProductLess(a, b, c, d);

        uint256 max = type(uint256).max;
        checkProductLess(max - uint128(a), max - uint128(b), max - uint128(c), max - uint128(d));
    }

    function test_RecordProbesCollisionAndAccumulates() public pure {
        Movement[] memory movements = new Movement[](3);
        address token = address(1);
        address first = address(2);
        address second = address(4);
        uint256 slot = uint256(keccak256(abi.encode(first, token))) % movements.length;
        assert(uint256(keccak256(abi.encode(second, token))) % movements.length == slot);

        _record(movements, first, token, 3, 0);
        _record(movements, second, token, 7, 0);
        _record(movements, second, token, 0, 5);
        assert(movements[slot].account == first && movements[slot].debits == 3);
        Movement memory item = movements[(slot + 1) % movements.length];
        assert(item.occupied && item.account == second && item.token == token);
        assert(item.debits == 7 && item.credits == 5);
    }

    function test_RecordRejectsFullTable() public {
        Movement[] memory movements = new Movement[](1);
        _record(movements, address(1), address(0), 2, 0);
        vm.expectRevert(abi.encodeWithSelector(InvalidBatch.selector));
        this.recordIntoFullTable(movements);
    }

    function recordIntoFullTable(Movement[] memory movements) external pure {
        _record(movements, address(2), address(0), 3, 0);
    }

    function checkProductLess(uint256 a, uint256 b, uint256 c, uint256 d) private pure {
        uint128[4] memory left = multiply(a, b);
        uint128[4] memory right = multiply(c, d);
        bool expected;
        for (uint256 i = 4; i > 0; --i) {
            if (left[i - 1] != right[i - 1]) {
                expected = left[i - 1] < right[i - 1];
                break;
            }
        }
        assert(_productLess(a, b, c, d) == expected);
    }

    function multiply(uint256 a, uint256 b) private pure returns (uint128[4] memory product) {
        uint128[2] memory left = [uint128(a), uint128(a >> 128)];
        uint128[2] memory right = [uint128(b), uint128(b >> 128)];
        for (uint256 i; i < 2; ++i) {
            uint256 carry;
            for (uint256 j; j < 2; ++j) {
                uint256 column = uint256(left[i]) * right[j] + product[i + j] + carry;
                product[i + j] = uint128(column);
                carry = column >> 128;
            }
            product[i + 2] = uint128(carry);
        }
    }
}
