// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

import {ClankVault} from "../src/ClankVault.sol";
import {IClankerV5Factory} from "../src/IClankerV5.sol";

contract MockWETH is ERC20("Wrapped Ether", "WETH") {
    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external {
        _burn(msg.sender, amount);
        payable(msg.sender).transfer(amount);
    }
}

contract MockToken is ERC20 {
    constructor(string memory s) ERC20(s, s) {
        _mint(msg.sender, 1e30);
    }
}

/// Minimal TaxDividend: the test credits dividends to a holder; only the holder may withdraw (like Clanker).
contract MockDividend {
    MockWETH public immutable weth;
    address public immutable taxToken;
    mapping(address => uint256) public withdrawableDividendOf;
    mapping(address => uint256) public withdrawnDividends;
    mapping(address => bool) public excludedFromDividends;
    mapping(address => address) public receiverOf;
    bool public fail;

    constructor(MockWETH weth_, address token_) {
        weth = weth_;
        taxToken = token_;
    }

    function credit(address holder) external payable {
        weth.deposit{value: msg.value}();
        withdrawableDividendOf[holder] += msg.value;
    }

    function setExcluded(address h, bool e) external {
        excludedFromDividends[h] = e;
    }

    function setReceiver(address h, address r) external {
        receiverOf[h] = r;
    }

    function setFail(bool f) external {
        fail = f;
    }

    function withdrawDividendsFor(address holder, bool unwrap) external returns (bool) {
        require(msg.sender == holder, "Unauthorized");
        require(!fail, "broken");
        uint256 a = withdrawableDividendOf[holder];
        if (a == 0) return false;
        withdrawableDividendOf[holder] = 0;
        withdrawnDividends[holder] += a;
        address to = receiverOf[holder] == address(0) ? holder : receiverOf[holder];
        if (unwrap) {
            weth.withdraw(a);
            payable(to).transfer(a);
        } else {
            weth.transfer(to, a);
        }
        return true;
    }

    function rewardToken() external view returns (address) {
        return address(weth);
    }

    function wrappedNative() external view returns (address) {
        return address(weth);
    }

    receive() external payable {}
}

contract MockFactory {
    mapping(address => address) public dividendOf;

    function set(address token, address d) external {
        dividendOf[token] = d;
    }
}

contract ClankVaultTest is Test {
    MockWETH weth;
    MockFactory factory;
    ClankVault vault;
    MockToken token;
    MockDividend div;
    MockToken token2;
    MockDividend div2;

    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");

    function setUp() public {
        weth = new MockWETH();
        factory = new MockFactory();
        vault = new ClankVault(IClankerV5Factory(address(factory)));
        token = new MockToken("TKN");
        div = new MockDividend(weth, address(token));
        factory.set(address(token), address(div));
        token2 = new MockToken("TKN2");
        div2 = new MockDividend(weth, address(token2));
        factory.set(address(token2), address(div2));
        address[3] memory users = [alice, bob, carol];
        for (uint256 i; i < 3; ++i) {
            token.transfer(users[i], 1e27);
            token2.transfer(users[i], 1e27);
            vm.prank(users[i]);
            token.approve(address(vault), type(uint256).max);
            vm.prank(users[i]);
            token2.approve(address(vault), type(uint256).max);
        }
        vm.deal(address(this), 1e30);
    }

    function _lock(address who, MockToken t, uint256 amount, uint64 dur, bool vest) internal returns (uint256) {
        vm.prank(who);
        return vault.lock(address(t), amount, who, uint64(block.timestamp) + dur, vest);
    }

    function test_proRataClaimInEth() public {
        uint256 a = _lock(alice, token, 100e18, 30 days, false);
        uint256 b = _lock(bob, token, 300e18, 30 days, false);
        div.credit{value: 4 ether}(address(vault));
        assertEq(vault.claimable(a), 1 ether);
        assertEq(vault.claimable(b), 3 ether);
        vm.prank(alice);
        assertEq(vault.claim(a, alice), 1 ether);
        assertEq(alice.balance, 1 ether);
        vm.prank(bob);
        vault.claim(b, bob);
        assertEq(bob.balance, 3 ether);
    }

    function test_lateLockerNoBackpay() public {
        uint256 a = _lock(alice, token, 100e18, 30 days, false);
        div.credit{value: 1 ether}(address(vault));
        uint256 b = _lock(bob, token, 100e18, 30 days, false);
        assertEq(vault.claimable(b), 0);
        div.credit{value: 2 ether}(address(vault));
        assertEq(vault.claimable(a), 2 ether);
        assertEq(vault.claimable(b), 1 ether);
    }

    function test_minDuration() public {
        vm.prank(alice);
        vm.expectRevert(ClankVault.BadSchedule.selector);
        vault.lock(address(token), 1e18, alice, uint64(block.timestamp + 1 days - 1), false);
        _lock(alice, token, 1e18, 1 days, false);
    }

    function test_rejectsNonClankerAndExcluded() public {
        MockToken rogue = new MockToken("ROGUE");
        vm.expectRevert(ClankVault.NotClankerV5Token.selector);
        vault.lock(address(rogue), 1, address(this), uint64(block.timestamp + 2 days), false);

        // a dividend contract that belongs to another token
        factory.set(address(rogue), address(div));
        vm.expectRevert(ClankVault.NotClankerV5Token.selector);
        vault.lock(address(rogue), 1, address(this), uint64(block.timestamp + 2 days), false);

        div.setExcluded(address(vault), true);
        vm.prank(alice);
        vm.expectRevert(ClankVault.ExcludedFromDividends.selector);
        vault.lock(address(token), 1e18, alice, uint64(block.timestamp + 2 days), false);
    }

    function test_tokensSeparate_noCrossSubsidy() public {
        uint256 a = _lock(alice, token, 100e18, 30 days, false);
        uint256 b = _lock(bob, token2, 100e18, 30 days, false);
        div.credit{value: 1 ether}(address(vault));
        assertEq(vault.claimable(a), 1 ether);
        assertEq(vault.claimable(b), 0);
        vm.prank(bob);
        vm.expectRevert(ClankVault.NothingToClaim.selector);
        vault.claim(b, bob);
    }

    function test_redirectedReceiverCreditsNothing() public {
        uint256 a = _lock(alice, token, 100e18, 30 days, false);
        div.setReceiver(address(vault), carol);
        div.credit{value: 1 ether}(address(vault));
        assertEq(vault.claimable(a), 0);
        vault.sync(address(token));
        vm.prank(alice);
        vm.expectRevert(ClankVault.NothingToClaim.selector);
        vault.claim(a, alice);
    }

    function test_brokenDividendNeverBlocksRelease() public {
        uint256 a = _lock(alice, token, 100e18, 2 days, false);
        div.credit{value: 1 ether}(address(vault));
        div.setFail(true);
        vm.warp(block.timestamp + 2 days);
        vm.prank(alice);
        vault.release(a, alice);
        assertEq(token.balanceOf(alice), 1e27);
    }

    function test_vestLinearAndRewardsFollowRemaining() public {
        uint256 a = _lock(alice, token, 100e18, 100 days, true);
        uint256 b = _lock(bob, token, 100e18, 100 days, false);
        vm.warp(block.timestamp + 50 days);
        assertEq(vault.releasable(a), 50e18);
        assertEq(vault.releasable(b), 0);
        vm.prank(alice);
        vault.release(a, alice);
        div.credit{value: 3 ether}(address(vault));
        assertEq(vault.claimable(a), 1 ether);
        assertEq(vault.claimable(b), 2 ether);
    }

    function test_transferLockAndPagination() public {
        uint256 a = _lock(alice, token, 1e18, 30 days, false);
        _lock(alice, token, 1e18, 30 days, false);
        _lock(alice, token2, 1e18, 30 days, false);
        assertEq(vault.lockCountOf(alice), 3);
        vm.prank(alice);
        vault.transferLock(a, bob);
        assertEq(vault.lockCountOf(alice), 2);
        assertEq(vault.locksOf(bob, 0, 10)[0], a);
        vm.prank(bob);
        vault.transferLock(a, alice);
        assertEq(vault.lockCountOf(alice), 3, "no duplicates");
        assertEq(vault.locksOf(alice, 1, 10).length, 2);
        assertEq(vault.locksOf(alice, 5, 10).length, 0);
        assertEq(vault.locksOfToken(address(token), 0, 10).length, 2);

        vm.prank(carol);
        vm.expectRevert(ClankVault.NotLockOwner.selector);
        vault.transferLock(a, carol);
    }

    function test_extendOnlyLaterAndNotVest() public {
        uint256 a = _lock(alice, token, 1e18, 30 days, false);
        vm.startPrank(alice);
        vm.expectRevert(ClankVault.BadSchedule.selector);
        vault.extend(a, uint64(block.timestamp + 10 days));
        vault.extend(a, uint64(block.timestamp + 60 days));
        vm.stopPrank();
        assertEq(vault.getLock(a).end, block.timestamp + 60 days);
    }

    function test_wethPayoutFallback() public {
        // dividends that arrived as WETH (not unwrapped) still pay out as ETH
        uint256 a = _lock(alice, token, 1e18, 30 days, false);
        div.credit{value: 1 ether}(address(vault));
        vm.prank(address(vault));
        div.withdrawDividendsFor(address(vault), false);
        assertEq(weth.balanceOf(address(vault)), 1 ether);
        vm.prank(alice);
        vault.claim(a, alice);
        assertEq(alice.balance, 1 ether);
    }

    /// Random lock/credit/release/claim sequences: every claim succeeds and the vault never pays out more than
    /// the dividends it received.
    function testFuzz_solvent(uint256 seed) public {
        address[3] memory users = [alice, bob, carol];
        uint256[] memory ids = new uint256[](12);
        uint256 n;
        uint256 credited;
        uint256 paid;
        for (uint256 step; step < 40; ++step) {
            uint256 r = uint256(keccak256(abi.encode(seed, step)));
            uint256 op = r % 5;
            address u = users[(r >> 8) % 3];
            if (op == 0 && n < ids.length) {
                uint256 amt = ((r >> 16) % 1e24) + 1;
                ids[n++] = _lock(u, token, amt, uint64(1 days + (r >> 100) % 60 days), (r >> 200) % 2 == 0);
            } else if (op == 1) {
                uint256 v = (r >> 16) % 10 ether + 1;
                div.credit{value: v}(address(vault));
                credited += v;
            } else if (op == 2) {
                vm.warp(block.timestamp + (r >> 16) % 20 days);
            } else if (op == 3 && n != 0) {
                uint256 id = ids[(r >> 16) % n];
                address o = vault.getLock(id).owner;
                if (vault.releasable(id) != 0) {
                    vm.prank(o);
                    vault.release(id, o);
                }
            } else if (n != 0) {
                uint256 id = ids[(r >> 16) % n];
                address o = vault.getLock(id).owner;
                uint256 c = vault.claimable(id);
                if (c != 0) {
                    uint256 b0 = o.balance;
                    vm.prank(o);
                    vault.claim(id, o);
                    paid += o.balance - b0;
                }
            }
        }
        // everyone claims the rest
        for (uint256 i; i < n; ++i) {
            address o = vault.getLock(ids[i]).owner;
            if (vault.claimable(ids[i]) != 0) {
                uint256 b0 = o.balance;
                vm.prank(o);
                vault.claim(ids[i], o);
                paid += o.balance - b0;
            }
        }
        assertLe(paid, credited, "never pays more than received");
        (,,,,,, uint256 totalCredited) = vault.pools(address(token));
        if (n != 0) assertApproxEqAbs(paid, totalCredited, n * 50, "lockers get what was credited, minus dust");
    }

    receive() external payable {}
}
