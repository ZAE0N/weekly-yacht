// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {WeeklyYacht} from "../contracts/WeeklyYacht.sol";

interface Vm {
    function deal(address account, uint256 balance) external;
    function roll(uint256 height) external;
    function setBlockhash(uint256 height, bytes32 blockHash) external;
    function warp(uint256 timestamp) external;
}

contract ClaimReentrancyTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    WeeklyYacht private yacht;
    bool private attempted;
    bool private rejectPayment;

    function testClaimCannotBeRepeatedDuringTransfer() public {
        _prepareWinner();
        yacht.claim(0);

        require(attempted, "receiver did not run");
        require(address(this).balance == 0.005 ether, "incorrect payout");
        require(yacht.claimable(0, address(this)) == 0, "claim still available");
    }

    function testRecipientCanBeChangedAfterRejectedPayout() public {
        _prepareWinner();
        rejectPayment = true;
        try yacht.claim(0) {
            revert("rejecting wallet received a payout");
        } catch (bytes memory reason) {
            require(bytes4(reason) == WeeklyYacht.TransferFailed.selector, "wrong failure");
        }
        require(yacht.claimable(0, address(this)) == 0.005 ether, "claim lost after failed payment");
        address payable alternative = payable(address(0xbeef));
        uint256 before = alternative.balance;
        yacht.claimTo(0, alternative);
        require(alternative.balance == before + 0.005 ether, "incorrect alternative payout");
        require(yacht.claimable(0, address(this)) == 0, "claim still available");
    }

    function _prepareWinner() private {
        yacht = new WeeklyYacht(7 days, 1 hours);
        vm.deal(address(this), 0.005 ether);
        yacht.fundReserve{value: 0.005 ether}();
        yacht.startGame();
        uint256 seedBlock = block.number + 1;
        vm.roll(seedBlock + 1);
        vm.setBlockhash(seedBlock, bytes32(uint256(1)));

        uint8[36] memory moves;
        for (uint8 category; category < 12; ++category) moves[uint256(category) * 3 + 2] = category;
        yacht.submitGame(moves);
        vm.warp(yacht.weekEndsAt(0));
    }

    receive() external payable {
        if (rejectPayment) revert("cannot receive ETH");
        if (attempted) return;
        attempted = true;
        (bool success, bytes memory reason) = address(yacht).call(abi.encodeCall(WeeklyYacht.claim, (0)));
        require(!success && bytes4(reason) == WeeklyYacht.NothingToClaim.selector, "duplicate payout");
    }
}
