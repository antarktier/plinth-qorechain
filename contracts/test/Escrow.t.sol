// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Settlement} from "../src/Settlement.sol";
import {IntentLib} from "../src/lib/IntentLib.sol";
import {QorePQCMockTest} from "./mocks/MockQorePQC.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

contract EscrowTest is QorePQCMockTest {
    Settlement private settlement;
    MockERC20 private fUSD;
    bool private reenter;
    bool private rejectQor;

    error UnexpectedCallbackResult();
    error RejectQor();

    function setUp() public {
        settlement = new Settlement();
        fUSD = new MockERC20();
    }

    receive() external payable {
        if (rejectQor) revert RejectQor();
        if (reenter) {
            expectGuard(abi.encodeCall(Settlement.withdraw, (address(0), 1)));
            expectGuard(abi.encodeCall(Settlement.depositNative, ()));
            expectGuard(abi.encodeCall(Settlement.depositToken, (address(fUSD), 1)));
            IntentLib.Intent memory intent;
            expectGuard(abi.encodeCall(Settlement.settle, (intent, hex"", 1)));
            expectGuard(abi.encodeCall(Settlement.settleBilateral, (intent, hex"", intent, hex"")));
        }
    }

    function testFuzz_NativeDepositAndWithdraw(uint128 received, uint128 requested) public {
        uint256 amount = uint256(received) + 1;
        uint256 withdrawal = uint256(requested) % amount + 1;
        vm.deal(address(this), amount);

        vm.expectEmit(true, true, false, true, address(settlement));
        emit Settlement.Deposited(address(this), address(0), amount);
        settlement.depositNative{value: amount}();

        vm.expectEmit(true, true, false, true, address(settlement));
        emit Settlement.Withdrawn(address(this), address(0), withdrawal);
        settlement.withdraw(address(0), withdrawal);
        assert(address(this).balance == withdrawal);
        assert(address(settlement).balance == amount - withdrawal);
        assert(settlement.escrowBalance(address(this), address(0)) == amount - withdrawal);
    }

    function testFuzz_TokenDepositAndWithdraw(uint128 received, uint128 requested) public {
        uint256 amount = uint256(received) + 1;
        uint256 withdrawal = uint256(requested) % amount + 1;
        depositToken(amount);
        settlement.withdraw(address(fUSD), withdrawal);
        assert(fUSD.balanceOf(address(this)) == withdrawal);
        assert(fUSD.balanceOf(address(settlement)) == amount - withdrawal);
        assert(settlement.escrowBalance(address(this), address(fUSD)) == amount - withdrawal);
    }

    function test_TokenCallbacksCannotReenterEscrowOrSettlement() public {
        CallbackToken token = new CallbackToken(settlement);
        token.mint(address(this), 10);
        token.approve(address(settlement), 10);

        settlement.depositToken(address(token), 10);
        assert(token.callbacks() == 1);
        assert(settlement.escrowBalance(address(this), address(token)) == 10);

        settlement.withdraw(address(token), 4);
        assert(token.callbacks() == 2);
        assert(settlement.escrowBalance(address(this), address(token)) == 6);
        assert(settlement.escrowBalance(address(token), address(token)) == 0);
        assert(token.balanceOf(address(settlement)) == 6);
        assert(token.balanceOf(address(this)) == 4);
    }

    function test_RejectsZeroAmounts() public {
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvalidQuantity.selector));
        settlement.depositNative();
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvalidQuantity.selector));
        settlement.depositToken(address(fUSD), 0);
        vm.expectRevert(abi.encodeWithSelector(Settlement.InvalidQuantity.selector));
        settlement.withdraw(address(fUSD), 0);
    }

    function test_RejectsUnapprovedTokenPull() public {
        fUSD.mint(address(this), 10);
        vm.expectRevert(abi.encodeWithSelector(Settlement.TransferFailed.selector));
        settlement.depositToken(address(fUSD), 10);
    }

    function test_RejectsNonToken() public {
        vm.expectRevert(abi.encodeWithSelector(Settlement.TransferFailed.selector));
        settlement.depositToken(address(0xbeef), 10);
    }

    function test_WithdrawalRejectsMissingTokenCode() public {
        depositToken(10);
        vm.etch(address(fUSD), hex"");
        vm.expectRevert(abi.encodeWithSelector(Settlement.TransferFailed.selector));
        settlement.withdraw(address(fUSD), 10);
        assert(settlement.escrowBalance(address(this), address(fUSD)) == 10);
    }

    function test_RejectsFalseReturnWithoutCreditingEscrow() public {
        fUSD.setBehavior(MockERC20.Behavior.ReturnFalse);
        fUSD.mint(address(this), 10);
        fUSD.approve(address(settlement), 10);
        vm.expectRevert(abi.encodeWithSelector(Settlement.TransferFailed.selector));
        settlement.depositToken(address(fUSD), 10);
        assert(settlement.escrowBalance(address(this), address(fUSD)) == 0);
    }

    function test_RejectsNonCanonicalReturnAndRollsBackTransfer() public {
        fUSD.setBehavior(MockERC20.Behavior.NonCanonicalTrue);
        fUSD.mint(address(this), 10);
        fUSD.approve(address(settlement), 10);
        vm.expectRevert(abi.encodeWithSelector(Settlement.TransferFailed.selector));
        settlement.depositToken(address(fUSD), 10);
        assert(fUSD.balanceOf(address(this)) == 10);
        assert(settlement.escrowBalance(address(this), address(fUSD)) == 0);
    }

    function test_AcceptsNoReturnWhenTransferIsExact() public {
        fUSD.setBehavior(MockERC20.Behavior.NoReturn);
        depositToken(10);
        settlement.withdraw(address(fUSD), 10);
        assert(fUSD.balanceOf(address(this)) == 10);
        assert(settlement.escrowBalance(address(this), address(fUSD)) == 0);
    }

    function test_RejectsInexactDeposit() public {
        fUSD.mint(address(this), 10);
        fUSD.approve(address(settlement), 10);
        fUSD.setBehavior(MockERC20.Behavior.Fee);
        vm.expectRevert(abi.encodeWithSelector(Settlement.InexactTransfer.selector));
        settlement.depositToken(address(fUSD), 10);
        assert(fUSD.balanceOf(address(this)) == 10);
        assert(settlement.escrowBalance(address(this), address(fUSD)) == 0);
    }

    function test_InexactWithdrawalRestoresEscrow() public {
        depositToken(10);
        fUSD.setBehavior(MockERC20.Behavior.Fee);
        vm.expectRevert(abi.encodeWithSelector(Settlement.InexactTransfer.selector));
        settlement.withdraw(address(fUSD), 10);
        assert(fUSD.balanceOf(address(settlement)) == 10);
        assert(settlement.escrowBalance(address(this), address(fUSD)) == 10);
    }

    function test_CannotWithdrawAboveBalanceOrFromAnotherAccount() public {
        depositToken(10);
        vm.expectRevert(abi.encodeWithSelector(Settlement.InsufficientEscrow.selector));
        settlement.withdraw(address(fUSD), 11);
        vm.prank(address(0xbeef));
        vm.expectRevert(abi.encodeWithSelector(Settlement.InsufficientEscrow.selector));
        settlement.withdraw(address(fUSD), 1);
    }

    function test_FailedNativeWithdrawalRestoresEscrow() public {
        vm.deal(address(this), 10);
        settlement.depositNative{value: 10}();
        rejectQor = true;
        vm.expectRevert(abi.encodeWithSelector(Settlement.TransferFailed.selector));
        settlement.withdraw(address(0), 10);
        assert(settlement.escrowBalance(address(this), address(0)) == 10);
    }

    function test_NativeCallbackCannotReenter() public {
        vm.deal(address(this), 10);
        settlement.depositNative{value: 10}();
        reenter = true;
        settlement.withdraw(address(0), 5);
        assert(settlement.escrowBalance(address(this), address(0)) == 5);
    }

    function depositToken(uint256 amount) private {
        fUSD.mint(address(this), amount);
        fUSD.approve(address(settlement), amount);
        settlement.depositToken(address(fUSD), amount);
    }

    function expectGuard(bytes memory data) private {
        (bool ok, bytes memory result) = address(settlement).call(data);
        if (ok || keccak256(result) != keccak256(abi.encodeWithSelector(Settlement.Reentrancy.selector))) {
            revert UnexpectedCallbackResult();
        }
    }
}

contract CallbackToken is MockERC20 {
    Settlement private immutable settlement;
    uint256 public callbacks;

    constructor(Settlement target) {
        settlement = target;
    }

    function _transfer(address from, address to, uint256 amount) internal override returns (bool) {
        bool transferred = super._transfer(from, to, amount);
        ++callbacks;

        expectGuard(abi.encodeCall(Settlement.depositNative, ()));
        expectGuard(abi.encodeCall(Settlement.depositToken, (address(this), 1)));
        expectGuard(abi.encodeCall(Settlement.withdraw, (address(this), 1)));
        IntentLib.Intent memory order;
        expectGuard(abi.encodeCall(Settlement.settle, (order, hex"", 1)));
        expectGuard(abi.encodeCall(Settlement.settleBilateral, (order, hex"", order, hex"")));
        expectGuard(
            abi.encodeCall(
                Settlement.settleBatch, (new IntentLib.BatchIntent[](0), new bytes[](0), new Settlement.Fill[](0))
            )
        );
        return transferred;
    }

    function expectGuard(bytes memory data) private {
        (bool ok, bytes memory result) = address(settlement).call(data);
        assert(!ok && keccak256(result) == keccak256(abi.encodeWithSelector(Settlement.Reentrancy.selector)));
    }
}
