// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Settlement} from "../../src/Settlement.sol";
import {QorePQCMockTest} from "./MockQorePQC.sol";
import {MockERC20} from "./MockERC20.sol";

abstract contract BatchTestBase is QorePQCMockTest {
    function deposit(Settlement settlement, address trader, address token, uint256 amount) internal {
        if (token == address(0)) {
            vm.deal(trader, amount);
            vm.prank(trader);
            settlement.depositNative{value: amount}();
        } else {
            MockERC20(token).mint(trader, amount);
            vm.prank(trader);
            MockERC20(token).approve(address(settlement), amount);
            vm.prank(trader);
            settlement.depositToken(token, amount);
        }
    }
}
