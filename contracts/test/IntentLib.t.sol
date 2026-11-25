// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IntentLib} from "../src/lib/IntentLib.sol";
import {MockQorePQC, QorePQCMockTest} from "./mocks/MockQorePQC.sol";

contract IntentLibTest is QorePQCMockTest {
    MockQorePQC private keys;
    bytes private constant PUBKEY = hex"c0ffee";
    string private fixture;
    IntentLib.Intent private intent;

    function setUp() public {
        keys = installQorePQCMocks();
        fixture = vm.readFile("contracts/test/fixtures/intent.json");
        intent = IntentLib.Intent({
            trader: vm.parseJsonAddress(fixture, ".intent.trader"),
            sellToken: vm.parseJsonAddress(fixture, ".intent.sellToken"),
            buyToken: vm.parseJsonAddress(fixture, ".intent.buyToken"),
            sellAmount: fixtureUint(".intent.sellAmount"),
            minBuyAmount: fixtureUint(".intent.minBuyAmount"),
            deadline: uint64(fixtureUint(".intent.deadline")),
            nonce: uint64(fixtureUint(".intent.nonce")),
            settlement: vm.parseJsonAddress(fixture, ".intent.settlement"),
            chainId: fixtureUint(".intent.chainId")
        });
    }

    function test_EncodingMatchesTypeScript() public view {
        assert(keccak256(IntentLib.encodeIntent(intent)) == keccak256(vm.parseJsonBytes(fixture, ".encoded")));
        assert(keccak256(IntentLib.intentMessageBytes(intent)) == keccak256(vm.parseJsonBytes(fixture, ".message")));
    }

    function test_VerifiesOnlyTheSignedIntentWithTheRegisteredKey() public {
        keys.setKeyStatus(intent.trader, MockQorePQC.KeyStatus(true, 1, PUBKEY, true));
        bytes memory signature = abi.encodePacked(keccak256(abi.encode(PUBKEY, IntentLib.intentMessageBytes(intent))));
        assert(this.verify(intent, signature));

        IntentLib.Intent memory tampered = intent;
        tampered.sellAmount += 1;
        assert(!this.verify(tampered, signature));
    }

    function test_RequiresRegistrationAndProofOfPossession() public {
        vm.expectRevert(abi.encodeWithSelector(IntentLib.PqcKeyNotProven.selector));
        this.verify(intent, hex"");

        keys.setKeyStatus(intent.trader, MockQorePQC.KeyStatus(true, 1, PUBKEY, false));
        vm.expectRevert(abi.encodeWithSelector(IntentLib.PqcKeyNotProven.selector));
        this.verify(intent, hex"");
    }

    function test_RejectsOtherAlgorithms() public {
        keys.setKeyStatus(intent.trader, MockQorePQC.KeyStatus(true, 2, PUBKEY, true));
        vm.expectRevert(abi.encodeWithSelector(IntentLib.UnsupportedPqcAlgorithm.selector));
        this.verify(intent, hex"");
    }

    function verify(IntentLib.Intent calldata candidate, bytes calldata signature) external view returns (bool) {
        return IntentLib.verifyIntentSignature(candidate, signature);
    }

    function fixtureUint(string memory key) private view returns (uint256) {
        return vm.parseUint(vm.parseJsonString(fixture, key));
    }
}
