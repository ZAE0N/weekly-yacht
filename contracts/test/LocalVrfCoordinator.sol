// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import "../WeeklyYachtVrf.sol";

interface IVrfReceiver {
    function rawFulfillRandomWords(uint256 id, uint256[] calldata words) external;
}

contract LocalVrfCoordinator is IVrfCoordinator {
    struct Pending {
        address consumer;
        uint256 eligibleBlock;
        uint32 gasLimit;
    }

    address private immutable operator;
    uint256 private latestId;
    bool private rejecting;
    mapping(uint256 => Pending) public pending;

    error LocalOnly();
    error Unauthorized();
    error NotReady();
    error ServiceUnavailable();

    constructor() {
        if (block.chainid != 31337) revert LocalOnly();
        operator = msg.sender;
    }

    function requestRandomWords(Request calldata request) external returns (uint256 id) {
        if (rejecting) revert ServiceUnavailable();
        id = ++latestId;
        pending[id] = Pending(msg.sender, block.number + request.requestConfirmations, request.callbackGasLimit);
    }

    function setRejecting(bool value) external {
        if (msg.sender != operator) revert Unauthorized();
        rejecting = value;
    }

    function fulfill(uint256 id, uint256 word) external {
        if (msg.sender != operator) revert Unauthorized();
        Pending memory request = pending[id];
        if (request.consumer == address(0) || block.number < request.eligibleBlock) revert NotReady();
        delete pending[id];
        uint256[] memory words = new uint256[](1);
        words[0] = word;
        IVrfReceiver(request.consumer).rawFulfillRandomWords{gas: request.gasLimit}(id, words);
    }
}
