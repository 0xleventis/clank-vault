// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

import {ClankVault} from "./ClankVault.sol";
import {ISablierLockup, LockBox} from "./ClankVaultMarket.sol";

/// @title  Clank Vault Loans
/// @notice Borrow ETH against a locked position, peer to peer, with no price oracle and no liquidations.
///
///         - A borrower puts up a Clank Vault lock, or a non-cancelable transferable Sablier Lockup stream
///           (v2.0 / v3.0 / v4.0), and asks for `principal` ETH for `duration`, owing `repayment` in total.
///         - A lender funds it by sending exactly the principal; the borrower receives it at once.
///         - Anyone may repay (in parts) before the deadline; once `repayment` is covered the position goes back to
///           the borrower. After the deadline the lender may take the position plus everything paid so far.
///         - Self-repaying: while a Clank Vault lock of a coin that pays dividends in ETH is on loan, anyone can call
///           `collect`, which claims the lock's dividends straight into the debt.
///         - 10% of the interest goes to the treasury. Loans are capped at 1 ETH each for the first 90 days after
///           deploy, then uncapped. No owner, no admin, supported contracts fixed at deploy.
///
/// @dev    Hardening (from the market's review): ETH payouts are gas-capped and fall back to `credits`; stream tokens
///         that won't transfer fall back to `tokenCredits` so an NFT can never be trapped; dividend claims run as a
///         self-call inside try/catch so a broken dividend contract or reward token can never block funding,
///         repayment or a default; claims need a gas floor so they can't be starved on purpose; empty locks are
///         rejected. Terms of a request can't change (cancel and request again), and collateral can't be modified
///         while it's here (no extend), so a lender always gets what they funded.
contract ClankVaultLoans is ReentrancyGuard {
    using SafeERC20 for IERC20;
    using EnumerableSet for EnumerableSet.UintSet;

    uint256 public constant FEE_BPS = 1_000; // 10% of interest
    uint256 public constant LOAN_CAP = 1 ether;
    uint256 public constant CAP_PERIOD = 90 days;
    uint64 public constant MIN_DURATION = 1 days;
    uint64 public constant MAX_DURATION = 365 days;
    /// @dev Enough for smart wallets (Safe, Coinbase Smart Wallet, 7702 accounts) to accept ETH; not enough to grief.
    uint256 internal constant PAYOUT_GAS = 60_000;
    /// @dev Gas required before claiming a lock's dividends (a Clanker claim uses ~200k).
    uint256 internal constant CLAIM_GAS = 500_000;

    enum Status {
        None,
        Open, // requested, waiting for a lender
        Active, // funded
        Repaid,
        Defaulted,
        Cancelled
    }

    struct Loan {
        address borrower;
        address collection; // the vault, or a Sablier Lockup contract
        uint256 assetId; // lock id or stream id
        uint256 principal;
        uint256 repayment; // total owed: principal + interest
        uint64 duration;
        uint64 createdAt;
        uint64 deadline; // set when funded
        Status status;
        address lender;
        uint256 paid; // ETH paid toward the loan so far (repayments + collected dividends)
        uint128 baseWithdrawn; // Sablier: getWithdrawnAmount at deposit
    }

    ClankVault public immutable vault;
    ISablierLockup public immutable sablierV2;
    ISablierLockup public immutable sablierV3;
    ISablierLockup public immutable sablierV4;
    address public immutable treasury;
    uint256 public immutable capEndsAt;

    Loan[] internal _loans;
    EnumerableSet.UintSet internal _live; // Open or Active
    mapping(address => uint256) public credits; // ETH a recipient refused; claim with withdraw()
    mapping(address => mapping(address => uint256)) public tokenCredits; // stream tokens that failed to send

    event Requested(
        uint256 indexed loanId,
        address indexed borrower,
        address indexed collection,
        uint256 assetId,
        uint256 principal,
        uint256 repayment,
        uint64 duration
    );
    event Cancelled(uint256 indexed loanId);
    event Funded(uint256 indexed loanId, address indexed lender, uint256 principal, uint64 deadline);
    event Payment(uint256 indexed loanId, address indexed payer, uint256 amount, bool fromDividends);
    event Repaid(uint256 indexed loanId, uint256 toLender, uint256 fee, uint256 refund);
    event Defaulted(uint256 indexed loanId, address indexed lender, uint256 toLender, uint256 fee);
    event Credited(address indexed to, uint256 amount);
    event TokensCredited(address indexed to, address indexed token, uint256 amount);

    error UnsupportedCollection();
    error StreamNotEligible();
    error EmptyLock();
    error BadTerms();
    error OverCap();
    error NotBorrower();
    error NotLender();
    error WrongStatus();
    error WrongAmount();
    error PastDeadline();
    error NotDue();
    error NothingToWithdraw();
    error EthTransferFailed();
    error ZeroAddress();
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
        capEndsAt = block.timestamp + CAP_PERIOD;
    }

    receive() external payable {} // dividends claimed from the vault

    // ------------------------------------------------------------------ borrower

    /// @notice Puts a position up as collateral and asks to borrow `principal` wei for `duration` seconds,
    ///         repaying `repayment` wei in total.
    /// @dev    Vault lock: first `vault.transferLock(id, boxOf(msg.sender))`. Sablier: first approve this contract.
    function request(address collection, uint256 assetId, uint256 principal, uint256 repayment, uint64 duration)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (principal == 0 || repayment < principal || duration < MIN_DURATION || duration > MAX_DURATION) {
            revert BadTerms();
        }
        if (block.timestamp < capEndsAt && principal > LOAN_CAP) revert OverCap();

        uint128 base;
        if (collection == address(vault)) {
            ClankVault.Lock memory lk = vault.getLock(assetId);
            if (lk.amount <= lk.released) revert EmptyLock();
            // Moves the lock out of the caller's box; reverts unless the caller put it there.
            _box(msg.sender).move(assetId, address(this));
            _claimVaultTo(assetId, msg.sender); // dividends earned before now are the borrower's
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

        id = _loans.length;
        Loan storage l = _loans.push();
        l.borrower = msg.sender;
        l.collection = collection;
        l.assetId = assetId;
        l.principal = principal;
        l.repayment = repayment;
        l.duration = duration;
        l.createdAt = uint64(block.timestamp);
        l.status = Status.Open;
        l.baseWithdrawn = base;
        _live.add(id);
        emit Requested(id, msg.sender, collection, assetId, principal, repayment, duration);
    }

    /// @notice Withdraws an unfunded request and returns the position.
    function cancel(uint256 id) external nonReentrant {
        Loan storage l = _loans[id];
        if (l.borrower != msg.sender) revert NotBorrower();
        if (l.status != Status.Open) revert WrongStatus();
        l.status = Status.Cancelled;
        _live.remove(id);
        _release(l, msg.sender);
        emit Cancelled(id);
    }

    /// @notice Returns a vault lock that was sent to your box but never put up.
    function rescueFromBox(uint256 lockId) external nonReentrant {
        _box(msg.sender).move(lockId, msg.sender);
    }

    // ------------------------------------------------------------------ lender

    /// @notice Funds a request: send exactly its principal. The borrower receives it at once.
    function fund(uint256 id) external payable nonReentrant {
        Loan storage l = _loans[id];
        if (l.status != Status.Open) revert WrongStatus();
        if (msg.value != l.principal) revert WrongAmount();
        if (block.timestamp < capEndsAt && msg.value > LOAN_CAP) revert OverCap();
        l.status = Status.Active;
        l.lender = msg.sender;
        l.deadline = uint64(block.timestamp) + l.duration;
        if (l.collection == address(vault)) _claimVaultTo(l.assetId, l.borrower); // dividends from before the loan
        _send(l.borrower, msg.value);
        emit Funded(id, msg.sender, msg.value, l.deadline);
    }

    /// @notice After the deadline, the lender takes the position plus everything paid so far (less the fee).
    ///         Dividends that already cover the debt settle it as repaid instead.
    function claimDefault(uint256 id) external nonReentrant {
        Loan storage l = _active(id);
        if (msg.sender != l.lender) revert NotLender();
        if (block.timestamp <= l.deadline) revert NotDue();
        _collect(id, l);
        if (l.status != Status.Active) return;
        l.status = Status.Defaulted;
        _live.remove(id);
        uint256 fee = l.paid > l.principal ? ((l.paid - l.principal) * FEE_BPS) / 10_000 : 0;
        uint256 toLender = l.paid - fee;
        _release(l, l.lender);
        _send(treasury, fee);
        _send(l.lender, toLender);
        emit Defaulted(id, l.lender, toLender, fee);
    }

    // ------------------------------------------------------------------ repaying

    /// @notice Pays toward an active loan before its deadline. Anyone may pay; the position always goes back to the
    ///         borrower. Paying more than is owed refunds the excess to the borrower.
    function repay(uint256 id) external payable nonReentrant {
        Loan storage l = _active(id);
        if (block.timestamp > l.deadline) revert PastDeadline();
        if (msg.value == 0) revert WrongAmount();
        _collect(id, l);
        if (l.status != Status.Active) {
            _send(msg.sender, msg.value); // dividends already settled it
            return;
        }
        l.paid += msg.value;
        emit Payment(id, msg.sender, msg.value, false);
        if (l.paid >= l.repayment) _settleRepaid(id, l);
    }

    /// @notice Claims a lent vault lock's ETH dividends into its debt. Anyone may call it.
    function collect(uint256 id) external nonReentrant returns (uint256 amount) {
        amount = _collect(id, _active(id));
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

    // ------------------------------------------------------------------ self-calls (internal steps)

    /// @notice Internal step; only callable by this contract. Claims a lock's dividends and forwards them to `to`.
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

    /// @notice Internal step; only callable by this contract. Claims an ETH-paying lock's dividends to itself.
    function claimEthToSelf(uint256 lockId) external returns (uint256 got) {
        if (msg.sender != address(this)) revert NotSelf();
        if (vault.claimable(lockId) == 0) return 0;
        uint256 before = address(this).balance;
        vault.claim(lockId, address(this));
        got = address(this).balance - before;
    }

    // ------------------------------------------------------------------ views

    function loanCount() external view returns (uint256) {
        return _loans.length;
    }

    function getLoan(uint256 id) external view returns (Loan memory) {
        return _loans[id];
    }

    function liveCount() external view returns (uint256) {
        return _live.length();
    }

    /// @notice Open and active loan ids, `count` from index `from` (unordered).
    function liveLoans(uint256 from, uint256 count) external view returns (uint256[] memory ids) {
        uint256 n = _live.length();
        if (from >= n) return ids;
        uint256 to = from + count > n ? n : from + count;
        ids = new uint256[](to - from);
        for (uint256 i = from; i < to; ++i) {
            ids[i - from] = _live.at(i);
        }
    }

    /// @notice Total still owed on an active loan (0 otherwise).
    function owed(uint256 id) external view returns (uint256) {
        Loan storage l = _loans[id];
        if (l.status != Status.Active) return 0;
        return l.repayment > l.paid ? l.repayment - l.paid : 0;
    }

    /// @notice True if the loan pays down from its collateral's dividends (vault lock of a coin paying in ETH).
    function selfRepaying(uint256 id) public view returns (bool) {
        Loan storage l = _loans[id];
        if (l.collection != address(vault)) return false;
        (,, bool native,,,,) = vault.pools(vault.getLock(l.assetId).token);
        return native;
    }

    /// @notice Where a user sends a vault lock before requesting a loan (deterministic; deployed on first use).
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

    function _active(uint256 id) internal view returns (Loan storage l) {
        l = _loans[id];
        if (l.status != Status.Active) revert WrongStatus();
    }

    /// @dev Claims a lent ETH-paying lock's dividends into the debt (best effort); settles it if that covers it.
    function _collect(uint256 id, Loan storage l) internal returns (uint256 amount) {
        if (!selfRepaying(id)) return 0;
        if (gasleft() < CLAIM_GAS) revert LowGas();
        try this.claimEthToSelf(l.assetId) returns (uint256 got) {
            amount = got;
        } catch {
            return 0; // a failing claim must never block repaying or a default
        }
        if (amount == 0) return 0;
        l.paid += amount;
        emit Payment(id, address(0), amount, true);
        if (l.paid >= l.repayment) _settleRepaid(id, l);
    }

    function _settleRepaid(uint256 id, Loan storage l) internal {
        l.status = Status.Repaid;
        _live.remove(id);
        uint256 fee = ((l.repayment - l.principal) * FEE_BPS) / 10_000;
        uint256 toLender = l.repayment - fee;
        uint256 refund = l.paid - l.repayment;
        _release(l, l.borrower);
        _send(treasury, fee);
        _send(l.lender, toLender);
        _send(l.borrower, refund);
        emit Repaid(id, toLender, fee, refund);
    }

    /// @dev Hands the position (and, for Sablier, the tokens withdrawn to us while held) to `to`.
    function _release(Loan storage l, address to) internal {
        if (l.collection == address(vault)) {
            vault.transferLock(l.assetId, to);
            return;
        }
        ISablierLockup s = ISablierLockup(l.collection);
        uint256 out = s.getWithdrawnAmount(l.assetId) - l.baseWithdrawn;
        s.transferFrom(address(this), to, l.assetId);
        if (out != 0) {
            IERC20 token = s.getUnderlyingToken(l.assetId);
            uint256 bal = token.balanceOf(address(this));
            uint256 amount = out < bal ? out : bal;
            if (amount != 0 && !token.trySafeTransfer(to, amount)) {
                tokenCredits[to][address(token)] += amount;
                emit TokensCredited(to, address(token), amount);
            }
        }
    }

    /// @dev Pays a lock's pending dividends to `to`, best effort: on any failure they stay on the lock.
    function _claimVaultTo(uint256 lockId, address to) internal {
        if (gasleft() < CLAIM_GAS) revert LowGas();
        try this.claimAndForward(lockId, to) {} catch {}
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

    /// @dev Pushes ETH with a gas cap and no returndata copy, so a recipient can't block a repayment, a default or
    ///      a funding by reverting or burning gas. Anything that doesn't go through is credited for `withdraw`.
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
