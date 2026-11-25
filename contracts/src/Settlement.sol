// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IntentLib} from "./lib/IntentLib.sol";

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
    error InvalidQuantity();
    error PriceBelowMinimum();
    error NonceUsed();
    error InvalidSignature();
    error InsufficientEscrow();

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

    /// @notice Fill the entire signed sell amount. The caller supplies buyAmount from their escrow.
    function settle(IntentLib.Intent calldata intent, bytes calldata signature, uint256 buyAmount)
        external
        nonReentrant
    {
        _consume(intent, signature, buyAmount);
        _debit(intent.trader, intent.sellToken, intent.sellAmount);
        _debit(msg.sender, intent.buyToken, buyAmount);
        escrowBalance[msg.sender][intent.sellToken] += intent.sellAmount;
        escrowBalance[intent.trader][intent.buyToken] += buyAmount;
        _emitFill(intent, msg.sender, buyAmount);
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

    function _emitFill(IntentLib.Intent calldata intent, address counterparty, uint256 buyAmount) private {
        emit IntentFilled(
            intent.trader, intent.nonce, counterparty, intent.sellToken, intent.buyToken, intent.sellAmount, buyAmount
        );
    }
}
