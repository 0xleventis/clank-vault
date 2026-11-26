// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IClankerV5Factory} from "./IClankerV5.sol";
import {ClankVault} from "./ClankVault.sol";

/// @title  Clank Launcher
/// @notice Launches a Clanker v5 token with a first buy, and can lock or vest part of the bought supply in
///         {ClankVault} for 1-3 months. The locked tokens keep earning the token's holder dividends, which the
///         creator claims from the vault.
/// @dev    The factory sees this contract as the caller, so token salts are mined for this address. The
///         creatorSalt is bound to msg.sender so nobody can front-run a creator's mined salt.
contract ClankLauncher is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint32 public constant PERCENTAGE_SCALE = 100_000_000; // Clanker v5: 1e8 = 100%
    uint32 public constant MAX_INTEGRATOR_SHARE = 20_000_000; // 20% of the post-protocol tax
    uint64 public constant MIN_LOCK = 30 days;
    uint64 public constant MAX_LOCK = 90 days;
    uint16 public constant BPS = 10_000;

    IClankerV5Factory public immutable factory;
    ClankVault public immutable vault;
    address public immutable integratorFeeRecipient; // platform; address(0) = no platform cut
    uint32 public immutable integratorShare;

    struct LaunchInput {
        string tokenName;
        string symbol;
        string tokenContractURI;
        bytes32 salt; // mined so the token address ends in cccc (see {scopedCreatorSalt})
        uint64 expectedConfigVersion;
        uint64 deadline;
        string[] metadataKeys;
        string[] metadataValues;
        uint32 buyTaxRate;
        uint32 sellTaxRate;
        uint32 holderShare; // dividend share of the post-protocol tax
        uint32 burnShare;
        uint256 minimumDividendHolding;
    }

    struct LockInput {
        uint16 bps; // share of the first buy to lock, 0 = none
        bool vesting; // false = cliff unlock at the end, true = linear unlock
        uint64 duration; // MIN_LOCK..MAX_LOCK
    }

    event Launched(address indexed token, address indexed creator, uint256 bought, uint256 locked, uint256 lockId);

    error BadLock();
    error NoHolderShare();
    error SharesTooHigh();
    error UnsupportedFundingToken();
    error EthRefundFailed();

    constructor(IClankerV5Factory factory_, ClankVault vault_, address integratorFeeRecipient_, uint32 integratorShare_) {
        require(integratorShare_ <= MAX_INTEGRATOR_SHARE, "integrator share");
        require(address(vault_.factory()) == address(factory_), "vault factory");
        factory = factory_;
        vault = vault_;
        integratorFeeRecipient = integratorFeeRecipient_;
        integratorShare = integratorFeeRecipient_ == address(0) ? 0 : integratorShare_;
    }

    receive() external payable {}

    /// @notice Launches the token. With `buy.amountIn > 0` the first buy is made at launch; `lockIn.bps` of the
    ///         bought tokens go into the vault for msg.sender, the rest to msg.sender. Excess ETH is refunded.
    function launch(LaunchInput calldata input, IClankerV5Factory.LaunchBuyParams calldata buy, LockInput calldata lockIn)
        external
        payable
        nonReentrant
        returns (address token, uint256 lockId)
    {
        if (lockIn.bps != 0) {
            if (lockIn.bps > BPS || buy.amountIn == 0) revert BadLock();
            if (lockIn.duration < MIN_LOCK || lockIn.duration > MAX_LOCK) revert BadLock();
            if (input.holderShare == 0) revert NoHolderShare(); // a lock would earn nothing
        }
        IClankerV5Factory.LaunchParams memory params = previewLaunchParams(input, msg.sender);

        uint256 bought;
        uint256 locked;
        lockId = type(uint256).max;
        if (buy.amountIn == 0) {
            (token,) = factory.createLaunch{value: msg.value}(params);
        } else {
            if (buy.fundingToken != address(0)) revert UnsupportedFundingToken();
            (token,,) = factory.createLaunchAndBuy{value: msg.value}(params, buy);
            bought = IERC20(token).balanceOf(address(this));
            locked = bought * lockIn.bps / BPS;
            if (locked != 0) {
                IERC20(token).forceApprove(address(vault), locked);
                lockId =
                    vault.lock(token, locked, msg.sender, uint64(block.timestamp) + lockIn.duration, lockIn.vesting);
            }
            if (bought > locked) IERC20(token).safeTransfer(msg.sender, bought - locked);
        }
        emit Launched(token, msg.sender, bought, locked, lockId);

        if (address(this).balance != 0) {
            (bool ok,) = msg.sender.call{value: address(this).balance}("");
            if (!ok) revert EthRefundFailed();
        }
    }

    /// @notice The creatorSalt sent to Clanker for `creator`'s `salt`.
    function scopedCreatorSalt(address creator, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(creator, salt));
    }

    /// @notice The exact Clanker launch params {launch} sends. Use with `launchTokenInitCodeHash` to mine salts.
    function previewLaunchParams(LaunchInput calldata input, address creator)
        public
        view
        returns (IClankerV5Factory.LaunchParams memory p)
    {
        uint256 allocated = uint256(input.holderShare) + input.burnShare + integratorShare;
        if (allocated > PERCENTAGE_SCALE) revert SharesTooHigh();

        p.creator = creator;
        p.feeSlots = new IClankerV5Factory.FeeSlot[](0);
        p.tokenName = input.tokenName;
        p.tokenSymbol = input.symbol;
        p.tokenContractURI = input.tokenContractURI;
        p.creatorSalt = scopedCreatorSalt(creator, input.salt);
        p.quoteToken = address(0); // ETH pair
        p.expectedConfigVersion = input.expectedConfigVersion;
        p.deadline = input.deadline;
        p.metadataEditable = true;
        p.metadataKeys = input.metadataKeys;
        p.metadataValues = input.metadataValues;
        p.taxConfiguration = IClankerV5Factory.TaxConfiguration({
            buyTaxRate: input.buyTaxRate,
            sellTaxRate: input.sellTaxRate,
            creatorAllocationShare: uint32(PERCENTAGE_SCALE - allocated),
            burnAllocationShare: input.burnShare,
            dividendAllocationShare: input.holderShare,
            integratorAllocationShare: integratorShare,
            minimumDividendHolding: input.minimumDividendHolding
        });
        p.creatorFeeRecipient = creator;
        p.integratorFeeRecipient = integratorFeeRecipient;
        p.antiSnipeEnabled = true;
    }
}
