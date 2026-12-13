// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

contract WeeklyYacht {
    uint256 public constant ENTRY_FEE = 0.001 ether;
    uint256 public constant BASE_REWARD = 0.005 ether;
    uint256 public constant SEED_LIFETIME = 256;
    uint256 public constant LEADERBOARD_SIZE = 10;

    uint256 public immutable startedAt;
    uint256 public immutable weekLength;
    uint256 public immutable startCutoff;
    uint256 public reserve;
    uint256 private latestActiveWeek;
    bool private hasActiveWeek;

    struct Game {
        uint256 number;
        uint256 week;
        uint256 seedBlock;
        bool active;
    }

    struct Player {
        uint16 score;
        bool submitted;
        bool claimed;
    }

    struct Leader {
        address player;
        uint16 score;
    }

    struct Week {
        uint256 pool;
        uint16 bestScore;
        uint256 winnerCount;
        mapping(address => Player) players;
        Leader[] leaders;
    }

    mapping(uint256 => Week) private weeklyResults;
    mapping(address => Game) public games;
    mapping(uint256 => mapping(address => bool)) public freeUsed;

    error InvalidSchedule();
    error StartClosed();
    error IncorrectFee(uint256 expected);
    error NoActiveGame();
    error SeedPending();
    error GameExpired();
    error InvalidTurn(uint256 turn);
    error WeekOpen();
    error NothingToClaim();
    error TransferFailed();
    error EmptyDeposit();
    error InvalidRecipient();

    event GameStarted(address indexed player, uint256 indexed week, uint256 game, uint256 seedBlock);
    event ScoreSubmitted(address indexed player, uint256 indexed week, uint16 score);
    event Claimed(address indexed player, uint256 indexed week, uint256 amount);
    event ReserveFunded(address indexed contributor, uint256 amount);

    constructor(uint256 duration, uint256 cutoff) {
        if (cutoff == 0 || cutoff >= duration) revert InvalidSchedule();
        startedAt = block.timestamp;
        weekLength = duration;
        startCutoff = cutoff;
    }

    function currentWeek() public view returns (uint256) {
        return (block.timestamp - startedAt) / weekLength;
    }

    function weekEndsAt(uint256 week) public view returns (uint256) {
        return startedAt + (week + 1) * weekLength;
    }

    function weekInfo(uint256 week) external view returns (uint256 pool, uint16 bestScore, uint256 winnerCount) {
        Week storage data = weeklyResults[week];
        return (data.pool, data.bestScore, data.winnerCount);
    }

    function getTop(uint256 week, uint256 count) external view returns (Leader[] memory top) {
        Leader[] storage leaders = weeklyResults[week].leaders;
        if (count > leaders.length) count = leaders.length;
        top = new Leader[](count);
        for (uint256 i; i < count; ++i) top[i] = leaders[i];
    }

    function fundReserve() external payable {
        if (msg.value == 0) revert EmptyDeposit();
        reserve += msg.value;
        emit ReserveFunded(msg.sender, msg.value);
    }

    function startGame() external payable virtual {
        _openGame(block.number + 1, false);
    }

    function _openGame(uint256 seedBlock, bool holdFee) internal {
        uint256 week = currentWeek();
        if (weekEndsAt(week) - block.timestamp <= startCutoff) revert StartClosed();

        uint256 expected = freeUsed[week][msg.sender] ? ENTRY_FEE : 0;
        if (msg.value != expected) revert IncorrectFee(expected);
        freeUsed[week][msg.sender] = true;

        Week storage data = weeklyResults[week];
        if (!hasActiveWeek || week != latestActiveWeek) {
            if (hasActiveWeek) {
                Week storage prior = weeklyResults[latestActiveWeek];
                // Leave every winner's share available even if they claim after rollover.
                data.pool = prior.winnerCount == 0 ? prior.pool : prior.pool % prior.winnerCount;
            }
            uint256 allocation = reserve < BASE_REWARD ? reserve : BASE_REWARD;
            reserve -= allocation;
            data.pool += allocation;
            hasActiveWeek = true;
            latestActiveWeek = week;
        }
        if (!holdFee) data.pool += msg.value;

        Game storage game = games[msg.sender];
        ++game.number;
        game.week = week;
        game.seedBlock = seedBlock;
        game.active = true;
        emit GameStarted(msg.sender, week, game.number, game.seedBlock);
    }

    function _creditPool(uint256 week, uint256 amount) internal {
        weeklyResults[week].pool += amount;
    }

    function gameSeed(address player) public view virtual returns (bytes32) {
        return _legacySeed(player);
    }

    function _legacySeed(address player) private view returns (bytes32) {
        Game storage game = games[player];
        if (!game.active) revert NoActiveGame();
        if (currentWeek() != game.week || block.number > game.seedBlock + SEED_LIFETIME) revert GameExpired();
        if (block.number <= game.seedBlock) revert SeedPending();
        return keccak256(abi.encodePacked(blockhash(game.seedBlock), player, game.number));
    }

    function submitGame(uint8[36] calldata moves) external virtual {
        _recordScore(calculateScore(_legacySeed(msg.sender), moves));
    }

    function _recordScore(uint16 score) internal {
        Game storage game = games[msg.sender];
        game.active = false;

        Week storage data = weeklyResults[game.week];
        Player storage player = data.players[msg.sender];
        if (!player.submitted || score > player.score) {
            if (data.winnerCount == 0 || score > data.bestScore) {
                data.bestScore = score;
                data.winnerCount = 1;
            } else if (score == data.bestScore) {
                ++data.winnerCount;
            }
            player.score = score;
            player.submitted = true;
            updateLeaders(data.leaders, msg.sender, score);
        }
        emit ScoreSubmitted(msg.sender, game.week, score);
    }

    function claimable(uint256 week, address player) public view returns (uint256) {
        if (week >= currentWeek()) return 0;
        Week storage data = weeklyResults[week];
        Player storage record = data.players[player];
        if (!record.submitted || record.claimed || record.score != data.bestScore) return 0;
        return data.pool / data.winnerCount;
    }

    function claim(uint256 week) external {
        _claim(week, payable(msg.sender));
    }

    function claimTo(uint256 week, address payable recipient) external {
        _claim(week, recipient);
    }

    function _claim(uint256 week, address payable recipient) private {
        if (week >= currentWeek()) revert WeekOpen();
        uint256 amount = claimable(week, msg.sender);
        if (amount == 0) revert NothingToClaim();
        weeklyResults[week].players[msg.sender].claimed = true;
        _pay(recipient, amount);
        emit Claimed(msg.sender, week, amount);
    }

    function _pay(address payable recipient, uint256 amount) internal {
        if (recipient == address(0) || recipient == address(this)) revert InvalidRecipient();
        (bool success,) = recipient.call{value: amount}("");
        if (!success) revert TransferFailed();
    }

    function updateLeaders(Leader[] storage leaders, address player, uint16 score) private {
        uint256 length = leaders.length;
        for (uint256 i; i < length; ++i) {
            if (leaders[i].player != player) continue;
            for (uint256 j = i; j + 1 < length; ++j) leaders[j] = leaders[j + 1];
            leaders.pop();
            --length;
            break;
        }

        uint256 position;
        while (position < length && leaders[position].score >= score) ++position;
        if (position == LEADERBOARD_SIZE) return;
        if (length < LEADERBOARD_SIZE) {
            leaders.push();
            ++length;
        }
        for (uint256 i = length - 1; i > position; --i) leaders[i] = leaders[i - 1];
        leaders[position] = Leader(player, score);
    }

    function calculateScore(bytes32 seed, uint8[36] calldata moves) public pure returns (uint16) {
        uint16 used;
        uint16 upper;
        uint16 total;
        for (uint8 turn; turn < 12; ++turn) {
            uint256 offset = uint256(turn) * 3;
            uint8 first = moves[offset];
            uint8 second = moves[offset + 1];
            uint8 category = moves[offset + 2];
            if (first > 31 || second > 31 || category >= 12) revert InvalidTurn(turn);
            uint16 bit = uint16(1) << category;
            if (used & bit != 0) revert InvalidTurn(turn);
            used |= bit;

            uint16 points = categoryScore(diceCounts(seed, turn, first, second), category);
            total += points;
            if (category < 6) upper += points;
        }
        return total + (upper >= 63 ? 35 : 0);
    }

    function diceCounts(bytes32 seed, uint8 turn, uint8 first, uint8 second)
        private pure returns (uint8[7] memory counts)
    {
        for (uint8 die; die < 5; ++die) {
            uint8 dieBit = uint8(1) << die;
            uint8 roll = first & dieBit == 0 ? 1 : 0;
            if (second & dieBit == 0) roll = 2;
            uint8 face = uint8(uint256(keccak256(abi.encodePacked(seed, turn, roll, die))) % 6) + 1;
            ++counts[face];
        }
    }

    function categoryScore(uint8[7] memory counts, uint8 category) internal pure returns (uint16) {
        if (category < 6) return uint16(category + 1) * counts[category + 1];

        uint16 sum;
        uint8 most;
        uint8 run;
        uint8 longest;
        bool pair;
        for (uint8 face = 1; face <= 6; ++face) {
            uint8 count = counts[face];
            sum += uint16(face) * count;
            if (count > most) most = count;
            if (count == 2) pair = true;
            run = count == 0 ? 0 : run + 1;
            if (run > longest) longest = run;
        }
        if (category == 6) return sum;
        if (category == 7) return most >= 4 ? sum : 0;
        if (category == 8) return most == 5 || (most == 3 && pair) ? sum : 0;
        if (category == 9) return longest >= 4 ? 15 : 0;
        if (category == 10) return longest == 5 ? 30 : 0;
        return most == 5 ? 50 : 0;
    }
}
