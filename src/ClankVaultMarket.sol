// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

import {ClankVault} from "./ClankVault.sol";

/// @dev The read-only part of Sablier Lockup v2.0 / v3.0 / v4.0 the market uses (identical across those versions).
interface ISablierLockup is IERC721 {
    function isStream(uint256 streamId) external view returns (bool);
    function isCancelable(uint256 streamId) external view returns (bool);
    function isTransferable(uint256 streamId) external view returns (bool);
    function isDepleted(uint256 streamId) external view returns (bool);
    function getDepositedAmount(uint256 streamId) external view returns (uint128);
    function getWithdrawnAmount(uint256 streamId) external view returns (uint128);
    function getRefundedAmount(uint256 streamId) external view returns (uint128);
    function getUnderlyingToken(uint256 streamId) external view returns (IERC20);
    function getEndTime(uint256 streamId) external view returns (uint40);
}

/// @notice Holds Clank Vault locks for one user on their way into the market. A user moves a lock here with
///         `vault.transferLock(id, market.boxOf(user))`; only the market can move it on, and only for that user.
///         This makes listing a vault lock safe from front-running (the vault has no approve).
contract LockBox {
    address public immutable market;
    ClankVault public immutable vault;

    constructor(ClankVault vault_) {
        market = msg.sender;
        vault = vault_;
    }

    function move(uint256 id, address to) external {
        require(msg.sender == market, "only market");
        vault.transferLock(id, to);
    }
}

/// @title  Clank Vault Market
/// @notice Buy and sell locked token positions for ETH. A seller lists a position at a fixed ETH price (often below
///         what the tokens are worth today, since they're still locked); a buyer pays it and receives the position,
///         unlock schedule and all. 10% of the price goes to the treasury.
///
///         Positions can be Clank Vault locks, or Sablier Lockup stream NFTs (v2.0, v3.0, v4.0 on this chain) that
///         are non-cancelable and transferable. The supported contracts are fixed at deploy; there is no owner.
///
/// @dev    - Buyers pay the exact current price, so a price change while a purchase is pending makes it revert
///           instead of charging a different amount. A listed position can't be changed (no extend) for the same
///           reason: what the buyer saw is what they get.
///         - Dividends a vault lock earns while listed are the seller's, paid out on sale.
///         - Tokens anyone withdraws from an escrowed Sablier stream land here (the market is the recipient). They
///           are tracked per stream from Sablier's own `getWithdrawnAmount` and go with the NFT when it leaves.
///         - ETH payouts are pushed with a gas cap; a recipient that rejects ETH is credited and calls `withdraw`.
contract ClankVaultMarket is ReentrancyGuard {
    using SafeERC20 for IERC20;
    using EnumerableSet for EnumerableSet.UintSet;

    uint256 public constant FEE_BPS = 1_000; // 10% of each sale
    /// @dev Enough for smart wallets (Safe, Coinbase Smart Wallet, 7702 accounts) to accept ETH; not enough to grief.
    uint256 internal constant PAYOUT_GAS = 60_000;
    /// @dev Gas required before claiming a lock's dividends during a listing or sale (a Clanker claim uses ~200k).
    uint256 internal constant CLAIM_GAS = 500_000;

    enum Status {
        None,
        Open,
        Sold,
        Cancelled
    }

    struct Listing {
        address seller;
        address collection; // the vault, or a Sablier Lockup contract
        uint256 assetId; // lock id or stream id
        uint256 price; // wei
        Status status;
        uint64 listedAt;
        address buyer;
        uint128 baseWithdrawn; // Sablier: getWithdrawnAmount when listed
    }

    ClankVault public immutable vault;
    ISablierLockup public immutable sablierV2;
    ISablierLockup public immutable sablierV3;
    ISablierLockup public immutable sablierV4;
    address public immutable treasury;

    Listing[] internal _listings;
    EnumerableSet.UintSet internal _open;
    mapping(address => uint256) public credits; // ETH a recipient refused; claim with withdraw()
    mapping(address => mapping(address => uint256)) public tokenCredits; // stream tokens that failed to send

    event Listed(uint256 indexed listingId, address indexed seller, address indexed collection, uint256 assetId, uint256 price);
    event PriceChanged(uint256 indexed listingId, uint256 price);
    event Cancelled(uint256 indexed listingId);
    event Sold(uint256 indexed listingId, address indexed buyer, uint256 price, uint256 fee);
    event Credited(address indexed to, uint256 amount);
    event TokensCredited(address indexed to, address indexed token, uint256 amount);

    error UnsupportedCollection();
    error StreamNotEligible();
    error ZeroPrice();
    error NotSeller();
    error NotOpen();
    error WrongAmount();
    error NothingToWithdraw();
    error EthTransferFailed();
    error ZeroAddress();
    error EmptyLock();
    error LowGas();
    error NotSelf();

    constructor(
        ClankVault vault_,
        ISablierLockup sablierV2_,
        ISablierLockup sablierV3_,
        ISablierLockup sablierV4_,
        address treasury_
    ) {
        if (address(vault_) == address(0) || treasury_ == address(0)) revert ZeroAddress();
        vault = vault_;
        sablierV2 = sablierV2_;
        sablierV3 = sablierV3_;
        sablierV4 = sablierV4_;
        treasury = treasury_;
    }

    receive() external payable {} // the vault pays a lock's dividends as ETH when they're claimed through here

    // ------------------------------------------------------------------ selling

    /// @notice Lists a position for `price` wei.
    /// @dev    Vault lock: first `vault.transferLock(id, boxOf(msg.sender))`. Sablier: first approve this contract.
    function list(address collection, uint256 assetId, uint256 price) external nonReentrant returns (uint256 id) {
        if (price == 0) revert ZeroPrice();
        uint128 base;
        if (collection == address(vault)) {
            ClankVault.Lock memory lk = vault.getLock(assetId);
            if (lk.amount <= lk.released) revert EmptyLock(); // nothing left to sell
            // Moves the lock out of the caller's box; reverts unless the caller put it there.
            _box(msg.sender).move(assetId, address(this));
            _claimVaultTo(assetId, msg.sender); // dividends earned before listing are the seller's
        } else if (_isSablier(collection)) {
            ISablierLockup s = ISablierLockup(collection);
            if (
                !s.isStream(assetId) || s.isCancelable(assetId) || !s.isTransferable(assetId) || s.isDepleted(assetId)
                    || s.getDepositedAmount(assetId) <= s.getWithdrawnAmount(assetId) + s.getRefundedAmount(assetId)
            ) revert StreamNotEligible();
            base = s.getWithdrawnAmount(assetId);
            s.transferFrom(msg.sender, address(this), assetId); // caller must own it
        } else {
            revert UnsupportedCollection();
        }

        id = _listings.length;
        _listings.push(Listing(msg.sender, collection, assetId, price, Status.Open, uint64(block.timestamp), address(0), base));
        _open.add(id);
        emit Listed(id, msg.sender, collection, assetId, price);
    }

    /// @notice Changes an open listing's price.
    function setPrice(uint256 id, uint256 price) external {
        Listing storage l = _openListing(id);
        if (l.seller != msg.sender) revert NotSeller();
        if (price == 0) revert ZeroPrice();
        l.price = price;
        emit PriceChanged(id, price);
    }

    /// @notice Takes a listing down and returns the position (with any dividends or streamed tokens it picked up).
    function cancel(uint256 id) external nonReentrant {
        Listing storage l = _openListing(id);
        if (l.seller != msg.sender) revert NotSeller();
        l.status = Status.Cancelled;
        _open.remove(id);
        _release(l, msg.sender);
        emit Cancelled(id);
    }

    /// @notice Returns a vault lock that was sent to your box but never listed.
    function rescueFromBox(uint256 lockId) external nonReentrant {
        _box(msg.sender).move(lockId, msg.sender);
    }

    // ------------------------------------------------------------------ buying

    /// @notice Buys a listing. Send exactly its current price.
    function buy(uint256 id) external payable nonReentrant {
        Listing storage l = _openListing(id);
        if (msg.value != l.price) revert WrongAmount();
        l.status = Status.Sold;
        l.buyer = msg.sender;
        _open.remove(id);
        address seller = l.seller;
        if (l.collection == address(vault)) _claimVaultTo(l.assetId, seller); // listing-period dividends
        _release(l, msg.sender);
        uint256 fee = (msg.value * FEE_BPS) / 10_000;
        _send(treasury, fee);
        _send(seller, msg.value - fee);
        emit Sold(id, msg.sender, msg.value, fee);
    }

    /// @notice Retries sending tokens that couldn't be delivered with a Sablier stream (e.g. the token was paused).
    function withdrawTokens(IERC20 token) external nonReentrant {
        uint256 a = tokenCredits[msg.sender][address(token)];
        if (a == 0) revert NothingToWithdraw();
        tokenCredits[msg.sender][address(token)] = 0;
        token.safeTransfer(msg.sender, a);
    }

    /// @notice ETH that couldn't be pushed to you.
    function withdraw() external nonReentrant {
        uint256 a = credits[msg.sender];
        if (a == 0) revert NothingToWithdraw();
        credits[msg.sender] = 0;
        (bool ok,) = msg.sender.call{value: a}("");
        if (!ok) revert EthTransferFailed();
    }

    // ------------------------------------------------------------------ views

    function listingCount() external view returns (uint256) {
        return _listings.length;
    }

    function getListing(uint256 id) external view returns (Listing memory) {
        return _listings[id];
    }

    function openCount() external view returns (uint256) {
        return _open.length();
    }

    /// @notice Open listing ids, `count` from index `from` (unordered).
    function openListings(uint256 from, uint256 count) external view returns (uint256[] memory ids) {
        uint256 n = _open.length();
        if (from >= n) return ids;
        uint256 to = from + count > n ? n : from + count;
        ids = new uint256[](to - from);
        for (uint256 i = from; i < to; ++i) {
            ids[i - from] = _open.at(i);
        }
    }

    /// @notice Where a user sends a vault lock before listing it (deterministic; deployed on first use).
    function boxOf(address user) public view returns (address) {
        bytes32 h = keccak256(
            abi.encodePacked(
                bytes1(0xff),
                address(this),
                bytes32(uint256(uint160(user))),
                keccak256(abi.encodePacked(type(LockBox).creationCode, abi.encode(vault)))
            )
        );
        return address(uint160(uint256(h)));
    }

    function isSupported(address collection) external view returns (bool) {
        return collection == address(vault) || _isSablier(collection);
    }

    // ------------------------------------------------------------------ internals

    function _openListing(uint256 id) internal view returns (Listing storage l) {
        l = _listings[id];
        if (l.status != Status.Open) revert NotOpen();
    }

    /// @dev Hands the position (and, for Sablier, the tokens withdrawn to us while listed) to `to`.
    function _release(Listing storage l, address to) internal {
        if (l.collection == address(vault)) {
            vault.transferLock(l.assetId, to);
            return;
        }
        ISablierLockup s = ISablierLockup(l.collection);
        uint256 out = s.getWithdrawnAmount(l.assetId) - l.baseWithdrawn;
        s.transferFrom(address(this), to, l.assetId);
        if (out != 0) {
            // A token that refuses the transfer (paused, blocklisted) must never trap the NFT: credit it instead.
            IERC20 token = s.getUnderlyingToken(l.assetId);
            uint256 bal = token.balanceOf(address(this));
            uint256 amount = out < bal ? out : bal;
            if (amount != 0 && !token.trySafeTransfer(to, amount)) {
                tokenCredits[to][address(token)] += amount;
                emit TokensCredited(to, address(token), amount);
            }
        }
    }

    /// @dev Pays a lock's pending dividends to `to`, best effort: if anything about it fails (a broken dividend
    ///      contract, a reward token that won't transfer), the whole attempt is undone and the dividends simply
    ///      stay on the lock. A sale or listing is never blocked by it.
    function _claimVaultTo(uint256 lockId, address to) internal {
        // Enough gas that the claim can't be starved on purpose so its dividends slip to the buyer.
        if (gasleft() < CLAIM_GAS) revert LowGas();
        try this.claimAndForward(lockId, to) {} catch {}
    }

    /// @notice Internal step of a sale or listing; only callable by this contract.
    /// @dev    External so a failure can be caught and rolled back as a whole. Claims the lock's dividends here,
    ///         then forwards them: ETH with the payout gas cap, other reward tokens by transfer.
    function claimAndForward(uint256 lockId, address to) external {
        if (msg.sender != address(this)) revert NotSelf();
        if (vault.claimable(lockId) == 0) return;
        (, address rewardToken, bool native,,,,) = vault.pools(vault.getLock(lockId).token);
        if (native) {
            uint256 before = address(this).balance;
            vault.claim(lockId, address(this));
            _send(to, address(this).balance - before);
        } else {
            uint256 before = IERC20(rewardToken).balanceOf(address(this));
            vault.claim(lockId, address(this));
            uint256 got = IERC20(rewardToken).balanceOf(address(this)) - before;
            if (got != 0) IERC20(rewardToken).safeTransfer(to, got);
        }
    }

    function _box(address user) internal returns (LockBox box) {
        box = LockBox(boxOf(user));
        if (address(box).code.length == 0) {
            box = new LockBox{salt: bytes32(uint256(uint160(user)))}(vault);
        }
    }

    function _isSablier(address c) internal view returns (bool) {
        return c != address(0) && (c == address(sablierV2) || c == address(sablierV3) || c == address(sablierV4));
    }

    /// @dev Pushes ETH with a gas cap and no returndata copy, so a recipient can't block a sale by reverting or
    ///      burning gas. Anything that doesn't go through is credited for `withdraw`.
    function _send(address to, uint256 amount) internal {
        if (amount == 0) return;
        bool ok;
        assembly ("memory-safe") {
            ok := call(PAYOUT_GAS, to, amount, 0, 0, 0, 0)
        }
        if (!ok) {
            credits[to] += amount;
            emit Credited(to, amount);
        }
    }
}
