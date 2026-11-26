// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

import {IClankerV5Factory, ITaxDividend, IWETH} from "./IClankerV5.sol";

/// @title  Clank Vault
/// @notice Locks and vests Clanker v5 tokens **without giving up holder dividends**.
///
///         Clanker v5 pays a share of every trade's tax to the token's holders. In an ordinary locker those dividends
///         are earned by the locker contract and nobody can claim them. Here the vault is the holder: it pulls
///         its own dividends from the token's TaxDividend contract and splits them pro-rata over the tokens still
///         locked, so every lock owner can claim the dividends on their locked supply at any time.
///
///         - Locks release everything at `end`. Vests release linearly from `start` to `end`.
///         - Dividends accrue on tokens still in the vault (amount - released).
///         - The vault's balance counts as one holder for Clanker's `minimumDividendHolding`, so locks smaller than
///           the minimum still earn while the vault's total is above it.
///         - Ownerless and immutable: no admin, no fee, no pause, no way to move locked tokens early.
///
/// @dev    Accounting is per token, MasterChef style. The amount credited to lockers is read from the dividend
///         contract's `withdrawnDividends(vault)`, which only grows when dividends are actually paid to the vault
///         (by us or by anyone calling `withdrawDividendsFor(vault, …)`). So rewards are only ever credited once
///         the money has arrived, and one token's rewards can never be paid from another token's.
contract ClankVault is ReentrancyGuard {
    using SafeERC20 for IERC20;
    using EnumerableSet for EnumerableSet.UintSet;

    uint256 private constant PRECISION = 1e36;
    /// @notice Shortest lock. Stops lock-and-exit games that use the pooled vault balance to farm dividends.
    uint64 public constant MIN_DURATION = 1 days;

    IClankerV5Factory public immutable factory;

    struct Lock {
        address owner;
        address token;
        uint64 start;
        uint64 end;
        bool vesting;
        uint256 amount; // tokens locked at creation (after any extension top-ups)
        uint256 released; // tokens already withdrawn
        uint256 rewardDebt; // share * accPerShare at the last settle
        uint256 unclaimed; // settled dividends not yet paid
        uint256 claimed; // dividends paid so far
    }

    struct Pool {
        ITaxDividend dividend;
        address rewardToken; // currency dividends are paid in (WETH for ETH pairs; paid out as ETH)
        bool native; // rewardToken is the wrapped native coin
        uint256 totalShares; // tokens locked and not yet released
        uint256 accPerShare; // scaled by PRECISION
        uint256 seenWithdrawn; // dividend.withdrawnDividends(vault) already credited
        uint256 totalCredited; // dividends credited to lockers, all time
    }

    Lock[] internal _locks;
    mapping(address token => Pool) public pools;
    mapping(address owner => EnumerableSet.UintSet) internal _locksOf;
    mapping(address token => uint256[]) internal _locksOfToken;

    event Locked(
        uint256 indexed id, address indexed token, address indexed owner, uint256 amount, uint64 start, uint64 end, bool vesting
    );
    event Extended(uint256 indexed id, uint64 newEnd);
    event Released(uint256 indexed id, address indexed to, uint256 amount);
    event Claimed(uint256 indexed id, address indexed to, address rewardToken, uint256 amount);
    event LockTransferred(uint256 indexed id, address indexed from, address indexed to);
    event DividendsCredited(address indexed token, uint256 amount, uint256 totalShares);

    error NotClankerV5Token();
    error ExcludedFromDividends();
    error ZeroAmount();
    error BadSchedule();
    error NotLockOwner();
    error NothingToRelease();
    error NothingToClaim();
    error CannotExtendVest();
    error ZeroAddress();
    error EthTransferFailed();

    constructor(IClankerV5Factory factory_) {
        factory = factory_;
    }

    receive() external payable {} // dividends paid out unwrapped, and WETH unwraps

    // ------------------------------------------------------------------ locking

    /// @notice Locks (or vests) `amount` of `token` from msg.sender for `owner`, from now until `end`.
    /// @param  vesting false = everything unlocks at `end`; true = unlocks linearly from now to `end`.
    function lock(address token, uint256 amount, address owner, uint64 end, bool vesting)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (owner == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (end < block.timestamp + MIN_DURATION) revert BadSchedule();
        Pool storage p = _pool(token);
        _sync(token, p);

        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        amount = IERC20(token).balanceOf(address(this)) - before;
        if (amount == 0) revert ZeroAmount();

        id = _locks.length;
        Lock storage l = _locks.push();
        l.owner = owner;
        l.token = token;
        l.start = uint64(block.timestamp);
        l.end = end;
        l.vesting = vesting;
        l.amount = amount;
        l.rewardDebt = Math.mulDiv(amount, p.accPerShare, PRECISION);
        p.totalShares += amount;
        _locksOf[owner].add(id);
        _locksOfToken[token].push(id);
        emit Locked(id, token, owner, amount, l.start, end, vesting);
    }

    /// @notice Pushes a lock's end date later. Only for locks, not vests (that would re-lock vested tokens).
    function extend(uint256 id, uint64 newEnd) external {
        Lock storage l = _ownedLock(id);
        if (l.vesting) revert CannotExtendVest();
        if (newEnd <= l.end) revert BadSchedule();
        l.end = newEnd;
        emit Extended(id, newEnd);
    }

    /// @notice Withdraws every unlocked token of lock `id` to `to`. Dividends earned so far stay claimable.
    function release(uint256 id, address to) external nonReentrant returns (uint256 amount) {
        if (to == address(0)) revert ZeroAddress();
        Lock storage l = _ownedLock(id);
        amount = releasable(id);
        if (amount == 0) revert NothingToRelease();
        Pool storage p = pools[l.token];
        _sync(l.token, p);
        _settle(l, p);
        l.released += amount;
        p.totalShares -= amount;
        l.rewardDebt = Math.mulDiv(l.amount - l.released, p.accPerShare, PRECISION);
        IERC20(l.token).safeTransfer(to, amount);
        emit Released(id, to, amount);
    }

    function transferLock(uint256 id, address to) external {
        if (to == address(0)) revert ZeroAddress();
        Lock storage l = _ownedLock(id);
        l.owner = to;
        _locksOf[msg.sender].remove(id);
        _locksOf[to].add(id);
        emit LockTransferred(id, msg.sender, to);
    }

    // ------------------------------------------------------------------ dividends

    /// @notice Pays lock `id`'s dividends to `to` (in ETH for ETH-paired tokens). This is the Claim button.
    function claim(uint256 id, address to) public nonReentrant returns (uint256 amount) {
        if (to == address(0)) revert ZeroAddress();
        Lock storage l = _ownedLock(id);
        Pool storage p = pools[l.token];
        _sync(l.token, p);
        _settle(l, p);
        amount = l.unclaimed;
        if (amount == 0) revert NothingToClaim();
        l.unclaimed = 0;
        amount = _pay(p, to, amount);
        l.claimed += amount;
        emit Claimed(id, to, p.rewardToken, amount);
    }

    /// @notice Claims several locks at once to `to`; locks with nothing to claim are skipped.
    function claimMany(uint256[] calldata ids, address to) external nonReentrant returns (uint256 total) {
        if (to == address(0)) revert ZeroAddress();
        for (uint256 i; i < ids.length; ++i) {
            Lock storage l = _ownedLock(ids[i]);
            Pool storage p = pools[l.token];
            _sync(l.token, p);
            _settle(l, p);
            uint256 amount = l.unclaimed;
            if (amount == 0) continue;
            l.unclaimed = 0;
            amount = _pay(p, to, amount);
            l.claimed += amount;
            total += amount;
            emit Claimed(ids[i], to, p.rewardToken, amount);
        }
        if (total == 0) revert NothingToClaim();
    }

    /// @notice Pulls the vault's dividends for `token` and credits them to its lockers. Anyone can call it.
    function sync(address token) external nonReentrant {
        Pool storage p = pools[token];
        if (address(p.dividend) != address(0)) _sync(token, p);
    }

    // ------------------------------------------------------------------ views

    function lockCount() external view returns (uint256) {
        return _locks.length;
    }

    function getLock(uint256 id) external view returns (Lock memory) {
        return _locks[id];
    }

    function lockCountOf(address owner) external view returns (uint256) {
        return _locksOf[owner].length();
    }

    /// @notice Lock ids owned by `owner`, up to `count` from index `from`. Paginated because anyone can create
    ///         locks for anyone, so a list can be spammed.
    function locksOf(address owner, uint256 from, uint256 count) external view returns (uint256[] memory ids) {
        EnumerableSet.UintSet storage set = _locksOf[owner];
        uint256 n = set.length();
        if (from >= n) return new uint256[](0);
        if (count > n - from) count = n - from;
        ids = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            ids[i] = set.at(from + i);
        }
    }

    function lockCountOfToken(address token) external view returns (uint256) {
        return _locksOfToken[token].length;
    }

    function locksOfToken(address token, uint256 from, uint256 count) external view returns (uint256[] memory ids) {
        uint256[] storage all = _locksOfToken[token];
        uint256 n = all.length;
        if (from >= n) return new uint256[](0);
        if (count > n - from) count = n - from;
        ids = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            ids[i] = all[from + i];
        }
    }

    /// @notice Tokens unlocked by now.
    function vested(uint256 id) public view returns (uint256) {
        Lock storage l = _locks[id];
        if (block.timestamp >= l.end) return l.amount;
        if (!l.vesting) return 0;
        return Math.mulDiv(l.amount, block.timestamp - l.start, l.end - l.start);
    }

    /// @notice Tokens that can be withdrawn now.
    function releasable(uint256 id) public view returns (uint256) {
        return vested(id) - _locks[id].released;
    }

    /// @notice Dividends lock `id` could claim right now, including dividends the vault has earned but not pulled.
    function claimable(uint256 id) external view returns (uint256) {
        Lock storage l = _locks[id];
        Pool storage p = pools[l.token];
        uint256 acc = p.accPerShare;
        if (p.totalShares != 0 && _receivesOwnDividends(p.dividend)) {
            uint256 earned = p.dividend.withdrawnDividends(address(this))
                + p.dividend.withdrawableDividendOf(address(this)) - p.seenWithdrawn;
            acc += Math.mulDiv(earned, PRECISION, p.totalShares);
        }
        return l.unclaimed + Math.mulDiv(l.amount - l.released, acc, PRECISION) - l.rewardDebt;
    }

    // ------------------------------------------------------------------ internals

    function _ownedLock(uint256 id) internal view returns (Lock storage l) {
        l = _locks[id];
        if (l.owner != msg.sender) revert NotLockOwner();
    }

    /// @dev Registers `token` on its first lock. Must be a Clanker v5 token whose dividends the vault can earn.
    function _pool(address token) internal returns (Pool storage p) {
        p = pools[token];
        if (address(p.dividend) != address(0)) return p;
        address d = factory.dividendOf(token);
        if (d == address(0) || ITaxDividend(d).taxToken() != token) revert NotClankerV5Token();
        if (ITaxDividend(d).excludedFromDividends(address(this))) revert ExcludedFromDividends();
        p.dividend = ITaxDividend(d);
        address reward = ITaxDividend(d).rewardToken();
        address wrapped = ITaxDividend(d).wrappedNative();
        p.rewardToken = reward == address(0) ? wrapped : reward;
        p.native = p.rewardToken == wrapped;
    }

    /// @dev True unless Clanker's admin pointed the vault's dividends at another receiver.
    function _receivesOwnDividends(ITaxDividend d) internal view returns (bool) {
        address r = d.receiverOf(address(this));
        return r == address(0) || r == address(this);
    }

    /// @dev Pulls the vault's dividends and credits what has been paid to it since the last sync.
    function _sync(address token, Pool storage p) internal {
        ITaxDividend d = p.dividend;
        if (!_receivesOwnDividends(d)) {
            // Paid somewhere else: nothing arrives here, so nothing can be credited.
            p.seenWithdrawn = d.withdrawnDividends(address(this));
            return;
        }
        if (d.withdrawableDividendOf(address(this)) != 0) {
            // Never let a failing payout block locks, releases or claims.
            try d.withdrawDividendsFor(address(this), p.native) {} catch {}
        }
        uint256 withdrawn = d.withdrawnDividends(address(this));
        uint256 fresh = withdrawn - p.seenWithdrawn;
        if (fresh == 0 || p.totalShares == 0) return; // with no lockers, carry it to the next ones
        p.seenWithdrawn = withdrawn;
        p.accPerShare += Math.mulDiv(fresh, PRECISION, p.totalShares);
        p.totalCredited += fresh;
        emit DividendsCredited(token, fresh, p.totalShares);
    }

    function _settle(Lock storage l, Pool storage p) internal {
        uint256 accrued = Math.mulDiv(l.amount - l.released, p.accPerShare, PRECISION);
        l.unclaimed += accrued - l.rewardDebt;
        l.rewardDebt = accrued;
    }

    /// @dev Native rewards are paid in ETH (they may have arrived as ETH or WETH); others in the reward token.
    ///      Capped at what the vault holds, so per-lock rounding (at most 1 wei per settle) can never block a claim.
    function _pay(Pool storage p, address to, uint256 amount) internal returns (uint256) {
        if (!p.native) {
            uint256 bal = IERC20(p.rewardToken).balanceOf(address(this));
            if (amount > bal) amount = bal;
            IERC20(p.rewardToken).safeTransfer(to, amount);
            return amount;
        }
        uint256 eth = address(this).balance;
        if (eth < amount) {
            uint256 need = amount - eth;
            uint256 weth = IWETH(p.rewardToken).balanceOf(address(this));
            if (need > weth) {
                need = weth;
                amount = eth + weth;
            }
            if (need != 0) IWETH(p.rewardToken).withdraw(need);
        }
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
        return amount;
    }
}
