// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ClankVault} from "../../src/ClankVault.sol";
import {ClankVaultMarket, ISablierLockup, LockBox} from "../../src/ClankVaultMarket.sol";
import {IClankerV5Factory} from "../../src/IClankerV5.sol";
import {MockWETH, MockToken, MockDividend, MockFactory} from "../ClankVault.t.sol";

/// An ERC-20 whose transfers out of chosen addresses can be frozen (like a paused or blocklisting token).
contract FreezableToken is MockToken {
    mapping(address => bool) public frozen;

    constructor(string memory s) MockToken(s) {}

    function freeze(address a, bool f) external {
        frozen[a] = f;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!frozen[from], "frozen");
        super._update(from, to, value);
    }
}

/// Dividends paid in an ERC-20 that isn't WETH (like a CLANKER-paired coin).
contract MockDividendErc20 {
    MockWETH public immutable weth;
    FreezableToken public immutable reward;
    address public immutable taxToken;
    mapping(address => uint256) public withdrawableDividendOf;
    mapping(address => uint256) public withdrawnDividends;
    mapping(address => bool) public excludedFromDividends;
    mapping(address => address) public receiverOf;

    constructor(MockWETH weth_, address token_) {
        weth = weth_;
        taxToken = token_;
        reward = new FreezableToken("RWD");
    }

    function credit(address holder, uint256 amount) external {
        withdrawableDividendOf[holder] += amount;
    }

    function withdrawDividendsFor(address holder, bool) external returns (bool) {
        require(msg.sender == holder, "Unauthorized");
        uint256 a = withdrawableDividendOf[holder];
        if (a == 0) return false;
        withdrawableDividendOf[holder] = 0;
        withdrawnDividends[holder] += a;
        reward.transfer(holder, a);
        return true;
    }

    function rewardToken() external view returns (address) {
        return address(reward);
    }

    function wrappedNative() external view returns (address) {
        return address(weth);
    }
}

/// The parts of Sablier Lockup the market reads, with Sablier's rules: anyone can withdraw a stream's
/// streamed tokens to its NFT owner, and non-transferable streams can't move.
contract MockSablier is ERC721("Sablier Lockup", "SAB") {
    struct S {
        IERC20 token;
        uint128 deposited;
        uint128 withdrawn;
        uint128 refunded;
        uint40 end;
        bool cancelable;
        bool transferable;
    }

    mapping(uint256 => S) public s;
    uint256 public next = 1;

    function create(address to, IERC20 token, uint128 amount, bool cancelable_, bool transferable_)
        external
        returns (uint256 id)
    {
        token.transferFrom(msg.sender, address(this), amount);
        id = next++;
        s[id] = S(token, amount, 0, 0, uint40(block.timestamp + 30 days), cancelable_, transferable_);
        _mint(to, id);
    }

    /// Everything counts as streamed (enough for these tests).
    function withdraw(uint256 id, uint128 amount) external {
        S storage x = s[id];
        require(x.withdrawn + x.refunded + amount <= x.deposited, "overdraw");
        x.withdrawn += amount;
        x.token.transfer(ownerOf(id), amount);
    }

    function cancel(uint256 id) external {
        S storage x = s[id];
        require(x.cancelable, "not cancelable");
        x.refunded = x.deposited - x.withdrawn;
        x.cancelable = false;
    }

    function isStream(uint256 id) external view returns (bool) {
        return _ownerOf(id) != address(0);
    }

    function isCancelable(uint256 id) external view returns (bool) {
        return s[id].cancelable;
    }

    function isTransferable(uint256 id) external view returns (bool) {
        return s[id].transferable;
    }

    function isDepleted(uint256 id) external view returns (bool) {
        return s[id].withdrawn + s[id].refunded >= s[id].deposited;
    }

    function getDepositedAmount(uint256 id) external view returns (uint128) {
        return s[id].deposited;
    }

    function getWithdrawnAmount(uint256 id) external view returns (uint128) {
        return s[id].withdrawn;
    }

    function getRefundedAmount(uint256 id) external view returns (uint128) {
        return s[id].refunded;
    }

    function getUnderlyingToken(uint256 id) external view returns (IERC20) {
        return s[id].token;
    }

    function getEndTime(uint256 id) external view returns (uint40) {
        return s[id].end;
    }

    function _update(address to, uint256 id, address auth) internal override returns (address) {
        address from = _ownerOf(id);
        if (from != address(0) && to != address(0)) require(s[id].transferable, "not transferable");
        return super._update(to, id, auth);
    }
}

