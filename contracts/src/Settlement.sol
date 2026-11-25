// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IntentLib} from "./lib/IntentLib.sol";

interface IERC20Escrow {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

contract Settlement {
    uint256 private constant DIANA_CHAIN_ID = 9800;

    mapping(address account => mapping(address token => uint256 amount)) public escrowBalance;
    mapping(address trader => mapping(uint256 word => uint256 bitmap)) private usedNonces;
    bool private entered;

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
        _transferToken(token, abi.encodeCall(IERC20Escrow.transferFrom, (msg.sender, address(this), amount)));
        uint256 afterBalance = _tokenBalance(token, address(this));
        if (afterBalance < beforeBalance || afterBalance - beforeBalance != amount) revert InexactTransfer();

        escrowBalance[msg.sender][token] += amount;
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

    function _exchange(IntentLib.Intent calldata intent, address counterparty, uint256 buyAmount) private {
        _debit(intent.trader, intent.sellToken, intent.sellAmount);
        _debit(counterparty, intent.buyToken, buyAmount);
        escrowBalance[counterparty][intent.sellToken] += intent.sellAmount;
        escrowBalance[intent.trader][intent.buyToken] += buyAmount;
        _emitFill(intent, counterparty, buyAmount);
    }

    function _consume(IntentLib.Intent calldata intent, bytes calldata signature, uint256 buyAmount) private {
        if (intent.settlement != address(this)) revert WrongSettlement();
        if (intent.chainId != DIANA_CHAIN_ID || intent.chainId != block.chainid) revert WrongChain();
        if (block.timestamp > intent.deadline) revert Expired();
        if (intent.sellToken == intent.buyToken) revert InvalidAssets();
        if (intent.sellAmount == 0 || buyAmount == 0) revert InvalidQuantity();
        if (buyAmount < intent.minBuyAmount) revert PriceBelowMinimum();
        if (nonceUsed(intent.trader, intent.nonce)) revert NonceUsed();
        if (!IntentLib.verifyIntentSignature(intent, signature)) revert InvalidSignature();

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
