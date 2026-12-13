// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import "./WeeklyYacht.sol";

interface IVrfCoordinator {
    struct Request {
        bytes32 keyHash;
        uint256 subId;
        uint16 requestConfirmations;
        uint32 callbackGasLimit;
        uint32 numWords;
        bytes extraArgs;
    }

    function requestRandomWords(Request calldata request) external returns (uint256);
}

contract WeeklyYachtVrf is WeeklyYacht {
    struct VrfSettings {
        address coordinator;
        bytes32 keyHash;
        uint256 subscription;
        uint16 confirmations;
        uint32 callbackGas;
        bool payNative;
        uint16 paidGamesPerWeek;
        uint32 responseTimeout;
    }

    struct Round {
        uint256 requestId;
        uint16 dice;
        uint16 used;
        uint16 upper;
        uint16 total;
        uint8 turn;
        uint8 rolls;
        uint8 held;
        uint8[12] scores;
        uint256 responseBy;
        bool requestFailed;
        bool outage;
        uint256 entryFee;
    }

    bytes4 private constant EXTRA_ARGS_V1_TAG = bytes4(keccak256("VRF ExtraArgsV1"));
    VrfSettings private settings;
    mapping(address => Round) private rounds;
    mapping(uint256 => address) private requestPlayer;
    mapping(uint256 => uint256) public gamesStarted;
    mapping(address => bool) public registered;
    mapping(uint256 => uint256) public paidGamesStarted;
    mapping(uint256 => mapping(address => bool)) public paidUsed;
    mapping(address => uint256) public refunds;

    error InvalidVrfSettings();
    error UseRoundActions();
    error RoundInProgress();
    error RandomnessPending();
    error InvalidRoll();
    error StaleAction();
    error UnauthorizedCoordinator();
    error PlayerNotRegistered();
    error PaidEntryUnavailable();
    error RollWindowClosed();
    error InitialRollUnavailable();
    error RetryUnavailable();
    error SettlementUnavailable();
    error NothingToRefund();

    event RollRequested(address indexed player, uint256 indexed requestId, uint8 turn, uint8 roll, uint8 held);
    event RollReady(address indexed player, uint256 indexed requestId, uint16 dice);
    event RollUnavailable(address indexed player, uint8 turn, uint8 roll, uint8 held);
    event GameSettled(address indexed player, uint256 indexed game, bool outage, uint256 refund);
    event Refunded(address indexed player, address indexed recipient, uint256 amount);

    constructor(uint256 duration, uint256 cutoff, VrfSettings memory config, address[] memory players)
        WeeklyYacht(duration, cutoff)
    {
        if (config.coordinator.code.length == 0 || config.confirmations == 0 || config.callbackGas == 0
            || config.subscription == 0 || config.responseTimeout == 0 || config.responseTimeout > cutoff
            || players.length == 0) revert InvalidVrfSettings();
        settings = config;
        for (uint256 i; i < players.length; ++i) {
            address player = players[i];
            if (player == address(0) || registered[player]) revert InvalidVrfSettings();
            registered[player] = true;
        }
    }

    function startGame() external payable override {
        uint256 week = currentWeek();
        if (!registered[msg.sender]) revert PlayerNotRegistered();
        Game storage game = games[msg.sender];
        if (game.active && game.week == week) revert RoundInProgress();
        Round storage round = rounds[msg.sender];
        if (game.active) _settle(game, round);
        if (freeUsed[week][msg.sender]) {
            if (!canBuy(week, msg.sender)) revert PaidEntryUnavailable();
            ++paidGamesStarted[week];
            paidUsed[week][msg.sender] = true;
        }
        ++gamesStarted[week];
        _openGame(0, true);
        delete rounds[msg.sender];
        round.entryFee = msg.value;
        _requestRoll(round, 0, false);
        if (round.requestId == 0) revert InitialRollUnavailable();
    }

    function gameSeed(address) public pure override returns (bytes32) {
        revert UseRoundActions();
    }

    function submitGame(uint8[36] calldata) external pure override {
        revert UseRoundActions();
    }

    function roundState(address player) external view returns (Round memory) {
        return rounds[player];
    }

    function vrfCoordinator() external view returns (address) {
        return settings.coordinator;
    }

    function vrfSettings() external view returns (VrfSettings memory) {
        return settings;
    }

    function canBuy(uint256 week, address player) public view returns (bool) {
        return registered[player] && !paidUsed[week][player] && paidGamesStarted[week] < settings.paidGamesPerWeek;
    }

    function reroll(uint256 game, uint8 turn, uint8 roll, uint8 held) external {
        Round storage round = _readyRound(game, turn, roll);
        if (round.rolls >= 3 || held >= 31) revert InvalidRoll();
        if (!_rollWindowOpen()) revert RollWindowClosed();
        _requestRoll(round, held, false);
    }

    function recordScore(uint256 game, uint8 turn, uint8 roll, uint8 category) external {
        Round storage round = _readyRound(game, turn, roll);
        if (category >= 12 || (round.used & (uint16(1) << category)) != 0) revert InvalidTurn(round.turn);
        uint8[7] memory counts;
        for (uint8 die; die < 5; ++die) {
            ++counts[uint8(round.dice >> (die * 3)) & 7];
        }
        uint16 score = categoryScore(counts, category);
        round.used |= uint16(1) << category;
        round.scores[category] = uint8(score);
        round.total += score;
        if (category < 6) round.upper += score;
        if (++round.turn == 12) {
            if (round.entryFee != 0) {
                _creditPool(games[msg.sender].week, round.entryFee);
                round.entryFee = 0;
            }
            _recordScore(round.total + (round.upper >= 63 ? 35 : 0));
        } else {
            round.rolls = 0;
            round.dice = 0;
            round.held = 0;
            if (_rollWindowOpen()) _requestRoll(round, 0, false);
        }
    }

    function retryRoll(uint256 number, uint8 turn, uint8 roll) external {
        Round storage round = _checkedRound(number, turn, roll);
        if (!round.requestFailed || block.timestamp >= round.responseBy) revert RetryUnavailable();
        if (!_rollWindowOpen()) revert RollWindowClosed();
        _requestRoll(round, round.held, true);
    }

    function settleGame(uint256 number) external {
        Game storage game = games[msg.sender];
        if (!game.active || game.number != number) revert StaleAction();
        Round storage round = rounds[msg.sender];
        if (game.week == currentWeek() && (!round.requestFailed || block.timestamp < round.responseBy)) {
            revert SettlementUnavailable();
        }
        _settle(game, round);
    }

    function refundTo(address payable recipient) external {
        uint256 amount = refunds[msg.sender];
        if (amount == 0) revert NothingToRefund();
        delete refunds[msg.sender];
        _pay(recipient, amount);
        emit Refunded(msg.sender, recipient, amount);
    }

    function rawFulfillRandomWords(uint256 requestId, uint256[] calldata words) external {
        if (msg.sender != settings.coordinator) revert UnauthorizedCoordinator();
        address player = requestPlayer[requestId];
        if (player == address(0) || words.length != 1) return;
        delete requestPlayer[requestId];
        Round storage round = rounds[player];
        Game storage game = games[player];
        if (round.requestId != requestId || !game.active || game.week != currentWeek()) return;

        uint16 dice = round.dice;
        for (uint8 die; die < 5; ++die) {
            if (round.held & (uint8(1) << die) != 0) continue;
            uint256 shift = uint256(die) * 3;
            uint16 face = uint16(uint256(keccak256(abi.encode(words[0], requestId, die))) % 6 + 1);
            dice = uint16((uint256(dice) & ~(uint256(7) << shift)) | (uint256(face) << shift));
        }
        round.dice = dice;
        ++round.rolls;
        round.requestId = 0;
        round.responseBy = 0;
        emit RollReady(player, requestId, dice);
    }

    function _readyRound(uint256 number, uint8 turn, uint8 roll) private view returns (Round storage round) {
        round = _checkedRound(number, turn, roll);
        if (round.responseBy != 0 || round.rolls == 0) revert RandomnessPending();
    }

    function _checkedRound(uint256 number, uint8 turn, uint8 roll) private view returns (Round storage round) {
        Game storage game = games[msg.sender];
        if (!game.active) revert NoActiveGame();
        if (currentWeek() != game.week) revert GameExpired();
        round = rounds[msg.sender];
        if (game.number != number || round.turn != turn || round.rolls != roll) revert StaleAction();
    }

    function _rollWindowOpen() private view returns (bool) {
        return block.timestamp + settings.responseTimeout <= weekEndsAt(currentWeek());
    }

    function _requestRoll(Round storage round, uint8 held, bool retry) private {
        round.held = held;
        if (!retry) round.responseBy = block.timestamp + settings.responseTimeout;
        try IVrfCoordinator(settings.coordinator).requestRandomWords(IVrfCoordinator.Request({
            keyHash: settings.keyHash,
            subId: settings.subscription,
            requestConfirmations: settings.confirmations,
            callbackGasLimit: settings.callbackGas,
            numWords: 1,
            extraArgs: abi.encodeWithSelector(EXTRA_ARGS_V1_TAG, settings.payNative)
        })) returns (uint256 requestId) {
            round.requestFailed = false;
            if (requestId == 0 || requestPlayer[requestId] != address(0)) {
                emit RollUnavailable(msg.sender, round.turn, round.rolls, held);
                return;
            }
            round.responseBy = block.timestamp + settings.responseTimeout;
            round.requestId = requestId;
            requestPlayer[requestId] = msg.sender;
            emit RollRequested(msg.sender, requestId, round.turn, round.rolls, held);
        } catch {
            round.requestFailed = true;
            emit RollUnavailable(msg.sender, round.turn, round.rolls, held);
        }
    }

    function _settle(Game storage game, Round storage round) private {
        game.active = false;
        uint256 refund;
        bool outage = round.responseBy != 0 && block.timestamp >= round.responseBy;
        if (outage) {
            delete requestPlayer[round.requestId];
            round.requestId = 0;
            round.responseBy = 0;
            round.requestFailed = false;
            round.outage = true;
            refund = round.entryFee;
            if (refund != 0) refunds[msg.sender] += refund;
        } else {
            reserve += round.entryFee;
        }
        round.entryFee = 0;
        emit GameSettled(msg.sender, game.number, outage, refund);
    }
}
