// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

import {IWETH} from "./IClankerV5.sol";
import {
    IBankrFeeLedger,
    IDopplerAirlock,
    IHolderRewardsDeployer,
    IHolderRewardsDistributor
} from "./IBankr.sol";

/// @title  Bankr Vault (Clank Vault for Bankr coins)
/// @notice Locks and vests Bankr coins. Coins launched on the Bankr Hook keep earning their holder rewards while
///         locked; bankrbot's Doppler coins (which pay holders nothing) can be locked too.
///
///         Bankr Hook coins pay every holder by balance on three legs: the coin itself, the pool's quote (WETH for
///         most) and BNKR. In an ordinary locker those rewards go to the locker contract and are lost. Here the vault
///         is the holder: it claims its own rewards from the coin's distributor and splits each asset pro rata over
///         the tokens still locked, so every lock owner claims the rewards on their locked supply at any time.
///
///         - Locks release everything at `end`. Vests release linearly from `start` to `end`.
///         - Rewards accrue on tokens still in the vault (amount - released). WETH is paid out as ETH.
///         - Only Bankr coins: Bankr Hook coins (registered with Bankr's holder rewards deployer) and Doppler coins
///           whose Airlock integrator is Bankr.
///         - Ownerless and immutable: no admin, no fee, no pause, no way to move locked tokens early.
///
/// @dev    Accounting is per token and per reward asset, MasterChef style. Credits are measured from what actually
///         arrives (balance before and after the vault's own claim), never from what a distributor reports. The vault
///         restricts its claim policy on Bankr's fee ledger at deploy, so nobody else can claim for it and every
///         arrival is attributed to the right coin.
contract BankrVault is ReentrancyGuard {
    using SafeERC20 for IERC20;
    using EnumerableSet for EnumerableSet.UintSet;

    uint256 private constant PRECISION = 1e36;
    /// @notice Shortest lock. Stops lock-and-exit games that use the pooled vault balance to farm rewards.
    uint64 public constant MIN_DURATION = 1 days;
    /// @notice Most reward assets tracked per coin (three legs, plus room for BNKR changing address over epochs).
    uint256 public constant MAX_ASSETS = 6;
    /// @notice Gas required before claiming from a distributor: its claim hands each payout 1,000,000 gas and reverts
    ///         when it can't, so a starved call could otherwise skip a claim and let a new locker share old rewards.
    uint256 public constant SYNC_GAS = 3_600_000;

    enum Kind {
        None,
        Hook, // Bankr Hook coin: holder rewards
        Doppler // bankrbot's Doppler coin: no holder rewards
    }

    struct Lock {
        address owner;
        address token;
        uint64 start;
        uint64 end;
        bool vesting;
        uint256 amount; // tokens locked at creation
        uint256 released; // tokens already withdrawn
    }

    struct Pool {
        Kind kind;
        IHolderRewardsDistributor distributor; // Hook coins only
        address quote; // the primary reward asset (WETH for ETH pairs, keyed as WETH and paid as ETH); 0 for Doppler
        uint256 totalShares; // tokens locked and not yet released
        address[] assets; // reward assets seen so far
    }

    struct Reward {
        uint256 debt; // shares * accPerShare at the last settle
        uint256 unclaimed; // settled, not yet paid
        uint256 claimed; // paid so far
    }

    IHolderRewardsDeployer public immutable hookRewards;
    IDopplerAirlock public immutable airlock;
    address public immutable bankrIntegrator;
    IBankrFeeLedger public immutable ledger;
    address public immutable weth;

    Lock[] internal _locks;
    mapping(address token => Pool) internal _pools;
    mapping(address token => mapping(address asset => uint256)) public accPerShare; // scaled by PRECISION
    mapping(address token => mapping(address asset => uint256)) public totalCredited; // all time
    mapping(uint256 id => mapping(address asset => Reward)) internal _rewards;
    mapping(address owner => EnumerableSet.UintSet) internal _locksOf;
    mapping(address token => uint256[]) internal _locksOfToken;

    event Locked(
        uint256 indexed id, address indexed token, address indexed owner, uint256 amount, uint64 start, uint64 end, bool vesting
    );
    event Extended(uint256 indexed id, uint64 newEnd);
    event Released(uint256 indexed id, address indexed to, uint256 amount);
    event Claimed(uint256 indexed id, address indexed to, address asset, uint256 amount);
    event LockTransferred(uint256 indexed id, address indexed from, address indexed to);
    event PoolRegistered(address indexed token, Kind kind, address distributor, address quote);
    event RewardsCredited(address indexed token, address indexed asset, uint256 amount, uint256 totalShares);
    /// @dev A reward asset beyond MAX_ASSETS arrived; it stays in the vault, uncredited. Not expected in practice.
    event Uncredited(address indexed token, address indexed asset, uint256 amount);

    error NotBankrCoin();
    error ExcludedFromRewards();
    error ZeroAmount();
    error BadSchedule();
    error NotLockOwner();
    error NothingToRelease();
    error NothingToClaim();
    error CannotExtendVest();
    error ZeroAddress();
    error EthTransferFailed();
    error LowGas();

    constructor(
        IHolderRewardsDeployer hookRewards_,
        IDopplerAirlock airlock_,
        address bankrIntegrator_,
        IBankrFeeLedger ledger_,
        address weth_
    ) {
        if (
            address(hookRewards_) == address(0) || address(airlock_) == address(0) || bankrIntegrator_ == address(0)
                || address(ledger_) == address(0) || weth_ == address(0)
        ) revert ZeroAddress();
        hookRewards = hookRewards_;
        airlock = airlock_;
        bankrIntegrator = bankrIntegrator_;
        ledger = ledger_;
        weth = weth_;
        // Only the vault may claim its own holder rewards, on every Bankr distributor, so arrivals are attributable.
        ledger_.setClaimRestricted(true);
    }

    receive() external payable {} // native quote payouts and WETH unwraps

    // ------------------------------------------------------------------ locking

    /// @notice Locks (or vests) `amount` of Bankr coin `token` from msg.sender for `owner`, from now until `end`.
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
        _locks.push(Lock(owner, token, uint64(block.timestamp), end, vesting, amount, 0));
        uint256 n = p.assets.length;
        for (uint256 i; i < n; ++i) {
            address a = p.assets[i];
            _rewards[id][a].debt = Math.mulDiv(amount, accPerShare[token][a], PRECISION);
        }
        p.totalShares += amount;
        _locksOf[owner].add(id);
        _locksOfToken[token].push(id);
        emit Locked(id, token, owner, amount, uint64(block.timestamp), end, vesting);
    }

    /// @notice Pushes a lock's end date later. Only for locks, not vests (that would re-lock vested tokens).
    function extend(uint256 id, uint64 newEnd) external {
        Lock storage l = _ownedLock(id);
        if (l.vesting) revert CannotExtendVest();
        if (newEnd <= l.end) revert BadSchedule();
        l.end = newEnd;
        emit Extended(id, newEnd);
    }

    /// @notice Withdraws every unlocked token of lock `id` to `to`. Rewards earned so far stay claimable.
    function release(uint256 id, address to) external nonReentrant returns (uint256 amount) {
        if (to == address(0)) revert ZeroAddress();
        Lock storage l = _ownedLock(id);
        amount = releasable(id);
        if (amount == 0) revert NothingToRelease();
        Pool storage p = _pools[l.token];
        _sync(l.token, p);
        _settle(id, l, p);
        l.released += amount;
        p.totalShares -= amount;
        _resetDebt(id, l, p);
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

    // ------------------------------------------------------------------ rewards

    /// @notice Pays lock `id`'s rewards in the coin's primary asset (its pool's quote; ETH for WETH pairs) to `to`.
    function claim(uint256 id, address to) external nonReentrant returns (uint256 amount) {
        if (to == address(0)) revert ZeroAddress();
        Lock storage l = _ownedLock(id);
        Pool storage p = _pools[l.token];
        _sync(l.token, p);
        _settle(id, l, p);
        amount = p.quote == address(0) ? 0 : _payOut(id, p.quote, to);
        if (amount == 0) revert NothingToClaim();
    }

    /// @notice Pays lock `id`'s rewards in every asset (ETH, BNKR, the coin, …) to `to`. This is the Claim button.
    function claimAll(uint256 id, address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (!_claimAll(id, to)) revert NothingToClaim();
    }

    /// @notice Claims every asset of several locks to `to`; locks with nothing to claim are skipped.
    function claimMany(uint256[] calldata ids, address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        bool any;
        for (uint256 i; i < ids.length; ++i) {
            if (_claimAll(ids[i], to)) any = true;
        }
        if (!any) revert NothingToClaim();
    }

    /// @notice Claims the vault's rewards for `token` and credits them to its lockers. Anyone can call it.
    function sync(address token) external nonReentrant {
        Pool storage p = _pools[token];
        if (p.kind == Kind.Hook) _sync(token, p);
    }

    /// @notice Claims BNKR the vault earned in a closed BNKR epoch (Bankr can move the BNKR leg to a new token) and
    ///         credits it to `token`'s lockers. Anyone can call it.
    function syncPastBnkr(address token, uint256 epoch) external nonReentrant {
        Pool storage p = _pools[token];
        if (p.kind != Kind.Hook || p.totalShares == 0) return;
        (address asset,, uint256 due) = p.distributor.pastBnkr(epoch, address(this));
        if (due == 0 || asset == address(0)) return;
        uint256 before = IERC20(asset).balanceOf(address(this));
        p.distributor.claimPastBnkr(address(this), epoch);
        uint256 got = IERC20(asset).balanceOf(address(this)) - before;
        if (got != 0) _credit(token, p, asset, got);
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

    /// @notice How `token` is handled: kind (0 none yet / not Bankr, 1 Hook, 2 Doppler), distributor, primary
    ///         reward asset, whether it's paid as ETH, and the tokens locked.
    function poolOf(address token)
        external
        view
        returns (Kind kind, address distributor, address quote, bool native, uint256 totalShares)
    {
        Pool storage p = _pools[token];
        return (p.kind, address(p.distributor), p.quote, p.quote != address(0) && p.quote == weth, p.totalShares);
    }

    /// @notice Whether `token` can be locked here, and how (without registering it).
    function kindOf(address token) public view returns (Kind) {
        Pool storage p = _pools[token];
        if (p.kind != Kind.None) return p.kind;
        (Kind k,) = _classify(token);
        return k;
    }

    function rewardAssets(address token) external view returns (address[] memory) {
        return _pools[token].assets;
    }

    /// @notice Lock `id`'s claimable rewards in the coin's primary asset, including rewards the vault has earned
    ///         at the distributor but not claimed yet.
    function claimable(uint256 id) external view returns (uint256) {
        Pool storage p = _pools[_locks[id].token];
        if (p.quote == address(0)) return 0;
        return _claimableOf(id, p.quote);
    }

    /// @notice Lock `id`'s claimable rewards in every asset (WETH means ETH), including unclaimed earnings.
    function claimableAll(uint256 id) external view returns (address[] memory assets, uint256[] memory amounts) {
        Pool storage p = _pools[_locks[id].token];
        address[] memory cand = new address[](p.assets.length + 3);
        uint256 n;
        for (uint256 i; i < p.assets.length; ++i) {
            cand[n++] = p.assets[i];
        }
        if (p.kind == Kind.Hook) {
            for (uint8 leg; leg < 3; ++leg) {
                address a = _legAsset(p.distributor, leg);
                if (a == address(0)) continue;
                bool seen;
                for (uint256 j; j < n; ++j) {
                    if (cand[j] == a) seen = true;
                }
                if (!seen) cand[n++] = a;
            }
        }
        assets = new address[](n);
        amounts = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            assets[i] = cand[i];
            amounts[i] = _claimableOf(id, cand[i]);
        }
    }

    /// @notice Lock `id`'s settled rewards in `asset` (excluding earnings not yet claimed from the distributor).
    function rewardOf(uint256 id, address asset) external view returns (uint256 unclaimed, uint256 claimed) {
        Reward storage r = _rewards[id][asset];
        Lock storage l = _locks[id];
        uint256 accrued = Math.mulDiv(l.amount - l.released, accPerShare[l.token][asset], PRECISION);
        return (r.unclaimed + accrued - r.debt, r.claimed);
    }

    // ------------------------------------------------------------------ internals

    function _ownedLock(uint256 id) internal view returns (Lock storage l) {
        l = _locks[id];
        if (l.owner != msg.sender) revert NotLockOwner();
    }

    /// @dev Hook coin: a distributor registered for it that doesn't exclude the vault. Doppler: launched through the
    ///      Airlock with Bankr as integrator. Anything else isn't a Bankr coin.
    function _classify(address token) internal view returns (Kind, address) {
        if (token.code.length == 0) return (Kind.None, address(0));
        address d = hookRewards.distributorOfToken(token);
        if (d != address(0)) {
            if (IHolderRewardsDistributor(d).token() != token) return (Kind.None, address(0));
            return (Kind.Hook, d);
        }
        try airlock.getAssetData(token) returns (
            address, address, address, address, address, address, address, uint256, uint256, address integrator
        ) {
            if (integrator == bankrIntegrator) return (Kind.Doppler, address(0));
        } catch {}
        return (Kind.None, address(0));
    }

    /// @dev Registers `token` on its first lock.
    function _pool(address token) internal returns (Pool storage p) {
        p = _pools[token];
        if (p.kind != Kind.None) return p;
        (Kind k, address d) = _classify(token);
        if (k == Kind.None) revert NotBankrCoin();
        p.kind = k;
        if (k == Kind.Hook) {
            IHolderRewardsDistributor dist = IHolderRewardsDistributor(d);
            if (dist.rewardExcluded(address(this))) revert ExcludedFromRewards();
            p.distributor = dist;
            address q = dist.quote();
            p.quote = q == address(0) ? weth : q; // a native-ETH quote is credited as WETH and paid as ETH
        }
        emit PoolRegistered(token, k, d, p.quote);
    }

    /// @dev A leg's reward asset, keyed the way the vault credits it (native ETH as WETH). 0 = leg not live.
    function _legAsset(IHolderRewardsDistributor d, uint8 leg) internal view returns (address) {
        try d.assetOf(leg) returns (address a) {
            if (a == address(0)) {
                // The quote leg of a native-ETH pool pays ETH; the BNKR leg reads 0 until BNKR is set.
                return leg == 1 ? weth : address(0);
            }
            return a;
        } catch {
            return address(0);
        }
    }

    function _earned(IHolderRewardsDistributor d, uint8 leg) internal view returns (uint256) {
        try d.earned(leg, address(this)) returns (uint256 e) {
            return e;
        } catch {
            return 0;
        }
    }

    /// @dev What the vault holds of `asset` (ETH + WETH for WETH), minus coins of that address still locked here.
    function _held(address asset) internal view returns (uint256 bal) {
        bal = IERC20(asset).balanceOf(address(this));
        if (asset == weth) bal += address(this).balance;
        uint256 locked = _pools[asset].totalShares;
        bal = bal > locked ? bal - locked : 0;
    }

    /// @dev Claims the vault's holder rewards for `token` and credits what arrived, per asset.
    function _sync(address token, Pool storage p) internal {
        if (p.kind != Kind.Hook || p.totalShares == 0) return; // with no lockers, leave it for the next ones
        IHolderRewardsDistributor d = p.distributor;
        address[3] memory legs;
        bool any;
        for (uint8 leg; leg < 3; ++leg) {
            legs[leg] = _legAsset(d, leg);
            if (legs[leg] != address(0) && _earned(d, leg) != 0) any = true;
        }
        if (!any) return;
        if (gasleft() < SYNC_GAS) revert LowGas();

        uint256[3] memory before;
        for (uint256 i; i < 3; ++i) {
            if (legs[i] != address(0)) before[i] = _rawHeld(legs[i]);
        }
        // Never let a failing payout block locks, releases or claims; what doesn't arrive stays at the distributor.
        try d.claim() {} catch {}
        for (uint256 i; i < 3; ++i) {
            address a = legs[i];
            if (a == address(0)) continue;
            bool dup;
            for (uint256 j; j < i; ++j) {
                if (legs[j] == a) dup = true;
            }
            if (dup) continue; // legs sharing an asset (a BNKR-quoted coin) are measured once
            uint256 now_ = _rawHeld(a);
            if (now_ > before[i]) _credit(token, p, a, now_ - before[i]);
        }
    }

    /// @dev Raw holdings of `asset` (ETH + WETH for WETH), for before/after measurement.
    function _rawHeld(address asset) internal view returns (uint256 bal) {
        bal = IERC20(asset).balanceOf(address(this));
        if (asset == weth) bal += address(this).balance;
    }

    function _credit(address token, Pool storage p, address asset, uint256 amount) internal {
        bool known;
        uint256 n = p.assets.length;
        for (uint256 i; i < n; ++i) {
            if (p.assets[i] == asset) {
                known = true;
                break;
            }
        }
        if (!known) {
            if (n >= MAX_ASSETS) {
                emit Uncredited(token, asset, amount);
                return;
            }
            p.assets.push(asset);
        }
        accPerShare[token][asset] += Math.mulDiv(amount, PRECISION, p.totalShares);
        totalCredited[token][asset] += amount;
        emit RewardsCredited(token, asset, amount, p.totalShares);
    }

    function _settle(uint256 id, Lock storage l, Pool storage p) internal {
        uint256 shares = l.amount - l.released;
        uint256 n = p.assets.length;
        for (uint256 i; i < n; ++i) {
            address a = p.assets[i];
            Reward storage r = _rewards[id][a];
            uint256 accrued = Math.mulDiv(shares, accPerShare[l.token][a], PRECISION);
            r.unclaimed += accrued - r.debt;
            r.debt = accrued;
        }
    }

    function _resetDebt(uint256 id, Lock storage l, Pool storage p) internal {
        uint256 shares = l.amount - l.released;
        uint256 n = p.assets.length;
        for (uint256 i; i < n; ++i) {
            address a = p.assets[i];
            _rewards[id][a].debt = Math.mulDiv(shares, accPerShare[l.token][a], PRECISION);
        }
    }

    /// @dev Requires msg.sender to own lock `id`. Returns true if anything was paid.
    function _claimAll(uint256 id, address to) internal returns (bool any) {
        Lock storage l = _ownedLock(id);
        Pool storage p = _pools[l.token];
        _sync(l.token, p);
        _settle(id, l, p);
        uint256 n = p.assets.length;
        for (uint256 i; i < n; ++i) {
            if (_payOut(id, p.assets[i], to) != 0) any = true;
        }
    }

    /// @dev Pays lock `id`'s settled `asset` rewards to `to`. WETH is paid as ETH. Capped at what the vault holds
    ///      (never touching locked coins), so per-lock rounding can never block a claim.
    function _payOut(uint256 id, address asset, address to) internal returns (uint256 amount) {
        Reward storage r = _rewards[id][asset];
        amount = r.unclaimed;
        if (amount == 0) return 0;
        uint256 held = _held(asset);
        if (amount > held) amount = held;
        if (amount == 0) return 0;
        r.unclaimed -= amount;
        r.claimed += amount;
        if (asset == weth) {
            uint256 eth = address(this).balance;
            if (eth < amount) IWETH(weth).withdraw(amount - eth);
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert EthTransferFailed();
        } else {
            IERC20(asset).safeTransfer(to, amount);
        }
        emit Claimed(id, to, asset, amount);
    }

    function _claimableOf(uint256 id, address asset) internal view returns (uint256) {
        Lock storage l = _locks[id];
        Pool storage p = _pools[l.token];
        uint256 acc = accPerShare[l.token][asset];
        if (p.kind == Kind.Hook && p.totalShares != 0) {
            uint256 pending;
            for (uint8 leg; leg < 3; ++leg) {
                if (_legAsset(p.distributor, leg) == asset) pending += _earned(p.distributor, leg);
            }
            if (pending != 0) acc += Math.mulDiv(pending, PRECISION, p.totalShares);
        }
        Reward storage r = _rewards[id][asset];
        uint256 accrued = Math.mulDiv(l.amount - l.released, acc, PRECISION);
        // An asset first credited after this lock was made has debt 0 and accPerShare starting from 0: correct.
        return r.unclaimed + (accrued > r.debt ? accrued - r.debt : 0);
    }
}
