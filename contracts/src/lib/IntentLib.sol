// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IQorePQC, PQC_VERIFY, PQC_KEY_STATUS, ML_DSA_87} from "../interfaces/IQorePQC.sol";

library IntentLib {
    error PqcPrecompileUnavailable(address precompile);
    error PqcKeyNotProven();
    error UnsupportedPqcAlgorithm();

    string internal constant TYPE_TAG = "PLINTH_INTENT_V1";
    string internal constant BATCH_TYPE_TAG = "PLINTH_INTENT_V2";
    string internal constant MESSAGE_PREFIX = "qorechain-msg-v1|qorechain-diana|";

    struct Intent {
        address trader;
        address sellToken;
        address buyToken;
        uint256 sellAmount;
        uint256 minBuyAmount;
        uint64 deadline;
        uint64 nonce;
        address settlement;
        uint256 chainId;
    }

    struct BatchIntent {
        Intent order;
        uint256 maxSolverFee;
    }

    function batchIntentMessageBytes(BatchIntent memory intent) internal pure returns (bytes memory) {
        return abi.encodePacked(MESSAGE_PREFIX, abi.encode(BATCH_TYPE_TAG, intent));
    }

    function encodeIntent(Intent memory intent) internal pure returns (bytes memory) {
        return abi.encode(TYPE_TAG, intent);
    }

    function intentMessageBytes(Intent memory intent) internal pure returns (bytes memory) {
        return abi.encodePacked(MESSAGE_PREFIX, encodeIntent(intent));
    }

    /// @dev Settlement must separately enforce the signed execution constraints.
    function verifyIntentSignature(Intent memory intent, bytes calldata signature) internal view returns (bool) {
        return _verify(intent.trader, signature, intentMessageBytes(intent));
    }

    function verifyBatchIntentSignature(BatchIntent calldata intent, bytes calldata signature)
        internal
        view
        returns (bool)
    {
        return _verify(intent.order.trader, signature, batchIntentMessageBytes(intent));
    }

    function _verify(address trader, bytes calldata signature, bytes memory message) private view returns (bool) {
        (bool ok, bytes memory result) = PQC_KEY_STATUS.staticcall(abi.encodeCall(IQorePQC.pqcKeyStatus, (trader)));
        if (!ok || result.length < 160) revert PqcPrecompileUnavailable(PQC_KEY_STATUS);
        (bool registered, uint8 algorithmId, bytes memory pubkey, bool possessionProven) =
            abi.decode(result, (bool, uint8, bytes, bool));
        if (!registered || !possessionProven) revert PqcKeyNotProven();
        if (algorithmId != ML_DSA_87) revert UnsupportedPqcAlgorithm();

        (ok, result) = PQC_VERIFY.staticcall(abi.encodeCall(IQorePQC.pqcVerify, (pubkey, signature, message)));
        if (!ok || result.length != 32) revert PqcPrecompileUnavailable(PQC_VERIFY);
        return abi.decode(result, (bool));
    }
}
