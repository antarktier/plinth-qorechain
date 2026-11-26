// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IntentLib} from "./lib/IntentLib.sol";

interface IERC20Escrow {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @dev Escrow is self-service. Any caller can submit settlement with valid signed intents.
contract Settlement {
    uint256 private constant DIANA_CHAIN_ID = 9800;

    mapping(address account => mapping(address token => uint256 amount)) public escrowBalance;
    mapping(address trader => mapping(uint256 word => uint256 bitmap)) private usedNonces;
    bool private entered;

    struct Fill {
        uint256 sellAmount;
        uint256 buyAmount;
        uint256 solverFee;
    }

    struct Movement {
        address account;
        address token;
        uint256 debits;
        uint256 credits;
        bool occupied;
    }

    error InvalidBatch();
    error FeeAboveMaximum();
    error UnbalancedToken(address token);
    error Reentrancy();
    error WrongSettlement();
    error WrongChain();
    error Expired();
    error InvalidAssets();
    error IncompatiblePair();
    error InvalidQuantity();
    error PriceBelowMinimum();
    error NonceUsed();
    error InvalidSignature();
    error InsufficientEscrow();
    error TransferFailed();
    error InexactTransfer();

    event Deposited(address indexed account, address indexed token, uint256 amount);
    event Withdrawn(address indexed account, address indexed token, uint256 amount);

    event IntentFilled(
        address indexed trader,
        uint64 indexed nonce,
        address indexed counterparty,
        address sellToken,
        address buyToken,
        uint256 sellAmount,
        uint256 buyAmount
    );

    event BatchSettled(address indexed solver, uint256 intentCount);
    event BatchIntentFilled(
        address indexed trader,
        uint64 indexed nonce,
        address indexed solver,
        address sellToken,
        address buyToken,
        uint256 sellAmount,
        uint256 buyAmount,
        uint256 solverFee
    );

    modifier nonReentrant() {
        if (entered) revert Reentrancy();
        entered = true;
        _;
        entered = false;
    }

    function nonceUsed(address trader, uint64 nonce) public view returns (bool) {
        return usedNonces[trader][nonce >> 8] & (uint256(1) << uint8(nonce)) != 0;
    }

    function depositNative() external payable nonReentrant {
        if (msg.value == 0) revert InvalidQuantity();
        escrowBalance[msg.sender][address(0)] += msg.value;
        emit Deposited(msg.sender, address(0), msg.value);
    }

    function depositToken(address token, uint256 amount) external nonReentrant {
        if (amount == 0) revert InvalidQuantity();
        uint256 beforeBalance = _tokenBalance(token, address(this));
        escrowBalance[msg.sender][token] += amount;
        _transferToken(token, abi.encodeCall(IERC20Escrow.transferFrom, (msg.sender, address(this), amount)));
        uint256 afterBalance = _tokenBalance(token, address(this));
        if (afterBalance < beforeBalance || afterBalance - beforeBalance != amount) revert InexactTransfer();

        emit Deposited(msg.sender, token, amount);
    }

    /// @notice Withdraw the caller's available escrow. Use address(0) for native QOR.
    function withdraw(address token, uint256 amount) external nonReentrant {
        if (amount == 0) revert InvalidQuantity();
        _debit(msg.sender, token, amount);
        emit Withdrawn(msg.sender, token, amount);

        if (token == address(0)) {
            (bool ok,) = msg.sender.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            uint256 beforeBalance = _tokenBalance(token, address(this));
            uint256 beforeRecipient = _tokenBalance(token, msg.sender);
            _transferToken(token, abi.encodeCall(IERC20Escrow.transfer, (msg.sender, amount)));
            uint256 afterBalance = _tokenBalance(token, address(this));
            uint256 afterRecipient = _tokenBalance(token, msg.sender);
            if (
                afterBalance > beforeBalance || beforeBalance - afterBalance != amount
                    || afterRecipient < beforeRecipient || afterRecipient - beforeRecipient != amount
            ) revert InexactTransfer();
        }
    }

    /// @notice Fill the entire signed sell amount. The caller supplies buyAmount from their escrow.
    function settle(IntentLib.Intent calldata intent, bytes calldata signature, uint256 buyAmount)
        external
        nonReentrant
    {
        _consume(intent, signature, buyAmount);
        _exchange(intent, msg.sender, buyAmount);
    }

    /// @notice Fill two signed intents against each other using only their traders' escrow.
    function settleBilateral(
        IntentLib.Intent calldata first,
        bytes calldata firstSignature,
        IntentLib.Intent calldata second,
        bytes calldata secondSignature
    ) external nonReentrant {
        if (first.sellToken != second.buyToken || first.buyToken != second.sellToken) {
            revert IncompatiblePair();
        }

        _consume(first, firstSignature, second.sellAmount);
        _consume(second, secondSignature, first.sellAmount);
        _exchange(first, second.trader, second.sellAmount);
        _emitFill(second, first.trader, first.sellAmount);
    }

    /// @notice Settle V2 orders using net escrow. A partial fill consumes its nonce.
    /// @dev The sell debit funds other orders. The buy credit is net of the buy-token solver fee.
    function settleBatch(IntentLib.BatchIntent[] calldata intents, bytes[] calldata signatures, Fill[] calldata fills)
        external
        nonReentrant
    {
        uint256 count = intents.length;
        if (count < 2 || signatures.length != count || fills.length != count) revert InvalidBatch();

        // Each fill touches at most two assets and three account/asset pairs.
        Movement[] memory totals = new Movement[](count * 4 + 1);
        Movement[] memory movements = new Movement[](count * 6 + 1);
        for (uint256 i; i < count; ++i) {
            _consumeBatchIntent(intents[i], signatures[i], fills[i]);
            _recordFill(totals, movements, intents[i].order, fills[i]);
        }
        for (uint256 i; i < totals.length; ++i) {
            Movement memory total = totals[i];
            if (total.debits != total.credits) revert UnbalancedToken(total.token);
        }
        for (uint256 i; i < movements.length; ++i) {
            Movement memory item = movements[i];
            if (item.debits > item.credits) {
                _debit(item.account, item.token, item.debits - item.credits);
            } else if (item.credits > item.debits) {
                escrowBalance[item.account][item.token] += item.credits - item.debits;
            }
        }
        emit BatchSettled(msg.sender, count);
    }

    function _consumeBatchIntent(IntentLib.BatchIntent calldata intent, bytes calldata signature, Fill calldata fill)
        private
    {
        IntentLib.Intent calldata order = intent.order;
        _validate(order);
        if (
            order.trader == address(0) || order.minBuyAmount == 0 || fill.sellAmount == 0
                || fill.sellAmount > order.sellAmount || fill.buyAmount == 0
        ) revert InvalidQuantity();

        if (_productLess(fill.buyAmount, order.sellAmount, order.minBuyAmount, fill.sellAmount)) {
            revert PriceBelowMinimum();
        }
        if (_productLess(intent.maxSolverFee, fill.sellAmount, fill.solverFee, order.sellAmount)) {
            revert FeeAboveMaximum();
        }

        if (!IntentLib.verifyBatchIntentSignature(intent, signature)) revert InvalidSignature();
        _markUsed(order);
    }

    function _recordFill(
        Movement[] memory totals,
        Movement[] memory movements,
        IntentLib.Intent calldata order,
        Fill calldata fill
    ) private {
        _record(movements, order.trader, order.sellToken, fill.sellAmount, 0);
        _record(movements, order.trader, order.buyToken, 0, fill.buyAmount);
        if (fill.solverFee != 0) _record(movements, msg.sender, order.buyToken, 0, fill.solverFee);

        _record(totals, address(0), order.sellToken, fill.sellAmount, 0);
        _record(totals, address(0), order.buyToken, 0, fill.buyAmount + fill.solverFee);
        emit BatchIntentFilled(
            order.trader,
            order.nonce,
            msg.sender,
            order.sellToken,
            order.buyToken,
            fill.sellAmount,
            fill.buyAmount,
            fill.solverFee
        );
    }

    function _record(Movement[] memory movements, address account, address token, uint256 debit, uint256 credit)
        internal
        pure
    {
        uint256 index = uint256(keccak256(abi.encode(account, token))) % movements.length;
        for (uint256 probes; probes < movements.length; ++probes) {
            Movement memory item = movements[index];
            if (!item.occupied || (item.account == account && item.token == token)) {
                movements[index] = Movement(account, token, item.debits + debit, item.credits + credit, true);
                return;
            }
            index = (index + 1) % movements.length;
        }
        revert InvalidBatch();
    }

    // Compare the full 512-bit products so uint256 orders retain exact price and fee bounds.
    function _productLess(uint256 a, uint256 b, uint256 c, uint256 d) internal pure returns (bool less) {
        assembly ("memory-safe") {
            let lhs := mul(a, b)
            let rhs := mul(c, d)
            let lhsMod := mulmod(a, b, not(0))
            let rhsMod := mulmod(c, d, not(0))
            let lhsHigh := sub(sub(lhsMod, lhs), lt(lhsMod, lhs))
            let rhsHigh := sub(sub(rhsMod, rhs), lt(rhsMod, rhs))
            less := or(lt(lhsHigh, rhsHigh), and(eq(lhsHigh, rhsHigh), lt(lhs, rhs)))
        }
    }

    function _exchange(IntentLib.Intent calldata intent, address counterparty, uint256 buyAmount) private {
        _debit(intent.trader, intent.sellToken, intent.sellAmount);
        _debit(counterparty, intent.buyToken, buyAmount);
        escrowBalance[counterparty][intent.sellToken] += intent.sellAmount;
        escrowBalance[intent.trader][intent.buyToken] += buyAmount;
        _emitFill(intent, counterparty, buyAmount);
    }

    function _consume(IntentLib.Intent calldata intent, bytes calldata signature, uint256 buyAmount) private {
        _validate(intent);
        if (intent.sellAmount == 0 || buyAmount == 0) revert InvalidQuantity();
        if (buyAmount < intent.minBuyAmount) revert PriceBelowMinimum();
        if (!IntentLib.verifyIntentSignature(intent, signature)) revert InvalidSignature();
        _markUsed(intent);
    }

    function _validate(IntentLib.Intent calldata intent) private view {
        if (intent.settlement != address(this)) revert WrongSettlement();
        if (intent.chainId != DIANA_CHAIN_ID || intent.chainId != block.chainid) revert WrongChain();
        if (block.timestamp > intent.deadline) revert Expired();
        if (intent.sellToken == intent.buyToken) revert InvalidAssets();
        if (nonceUsed(intent.trader, intent.nonce)) revert NonceUsed();
    }

    function _markUsed(IntentLib.Intent calldata intent) private {
        usedNonces[intent.trader][intent.nonce >> 8] |= uint256(1) << uint8(intent.nonce);
    }

    function _debit(address account, address token, uint256 amount) private {
        uint256 balance = escrowBalance[account][token];
        if (balance < amount) revert InsufficientEscrow();
        escrowBalance[account][token] = balance - amount;
    }

    function _tokenBalance(address token, address account) private view returns (uint256) {
        (bool ok, bytes memory result) = token.staticcall(abi.encodeCall(IERC20Escrow.balanceOf, (account)));
        if (!ok || result.length != 32) revert TransferFailed();
        return abi.decode(result, (uint256));
    }

    function _transferToken(address token, bytes memory data) private {
        if (token.code.length == 0) revert TransferFailed();
        (bool ok, bytes memory result) = token.call(data);
        if (!ok || (result.length != 0 && (result.length != 32 || abi.decode(result, (uint256)) != 1))) {
            revert TransferFailed();
        }
    }

    function _emitFill(IntentLib.Intent calldata intent, address counterparty, uint256 buyAmount) private {
        emit IntentFilled(
            intent.trader, intent.nonce, counterparty, intent.sellToken, intent.buyToken, intent.sellAmount, buyAmount
        );
    }
}
