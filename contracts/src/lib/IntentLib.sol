// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IQorePQC, PQC_VERIFY, PQC_KEY_STATUS, ML_DSA_87} from "../interfaces/IQorePQC.sol";

library IntentLib {
    string internal constant TYPE_TAG = "PLINTH_INTENT_V1";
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

    function encodeIntent(Intent memory intent) internal pure returns (bytes memory) {
        return abi.encode(TYPE_TAG, intent);
    }

    function intentMessageBytes(Intent memory intent) internal pure returns (bytes memory) {
        return abi.encodePacked(MESSAGE_PREFIX, encodeIntent(intent));
    }

    /// @dev Settlement must separately enforce the signed execution constraints.
    function verifyIntentSignature(Intent memory intent, bytes calldata signature) internal view returns (bool) {
        (bool registered, uint8 algorithmId, bytes memory pubkey, bool possessionProven) =
            IQorePQC(PQC_KEY_STATUS).pqcKeyStatus(intent.trader);
        require(registered && possessionProven, "PQC key not proven");
        require(algorithmId == ML_DSA_87, "Unsupported PQC algorithm");
        return IQorePQC(PQC_VERIFY).pqcVerify(pubkey, signature, intentMessageBytes(intent));
    }
}
