// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ClankVault} from "../src/ClankVault.sol";
import {ClankVaultLoans} from "../src/ClankVaultLoans.sol";
import {ISablierLockup} from "../src/ClankVaultMarket.sol";
import {IClankerV5Factory} from "../src/IClankerV5.sol";
import {MockWETH, MockToken, MockDividend, MockFactory} from "./ClankVault.t.sol";
import {MockDividendErc20, MockSablier, FreezableToken} from "./mocks/MarketMocks.sol";

/// Burns all gas it's sent with ETH (tries to block payouts).
contract Burner {
    function fund(ClankVaultLoans m, uint256 id) external payable {
        m.fund{value: msg.value}(id);
    }

    function claimDefault(ClankVaultLoans m, uint256 id) external {
        m.claimDefault(id);
    }

    function withdrawFrom(ClankVaultLoans m) external {
        m.withdraw();
    }

    receive() external payable {
        if (gasleft() < 100_000) {
            while (true) {}
        }
    }
}

contract ClankVaultLoansTest is Test {
    MockWETH weth;
    MockFactory factory;
    ClankVault vault;
    MockToken token; // pays dividends in ETH
    MockDividend div;
    MockToken token2; // pays dividends in an ERC-20
    MockDividendErc20 div2;
    MockSablier sab;
    ClankVaultLoans loans;

    address treasury = makeAddr("treasury");
    address alice = makeAddr("alice"); // borrower
    address bob = makeAddr("bob"); // lender
    address carol = makeAddr("carol"); // third party

    function setUp() public {
        weth = new MockWETH();
        factory = new MockFactory();
        vault = new ClankVault(IClankerV5Factory(address(factory)));
        token = new MockToken("TKN");
        div = new MockDividend(weth, address(token));
        factory.set(address(token), address(div));
        token2 = new MockToken("TK2");
        div2 = new MockDividendErc20(weth, address(token2));
        factory.set(address(token2), address(div2));
        sab = new MockSablier();
        loans = new ClankVaultLoans(
            vault, ISablierLockup(address(0)), ISablierLockup(address(0)), ISablierLockup(address(sab)), treasury
        );
        address[3] memory users = [alice, bob, carol];
        for (uint256 i; i < 3; ++i) {
            token.transfer(users[i], 1e27);
            token2.transfer(users[i], 1e27);
            vm.startPrank(users[i]);
            token.approve(address(vault), type(uint256).max);
            token2.approve(address(vault), type(uint256).max);
            token.approve(address(sab), type(uint256).max);
            vm.stopPrank();
            vm.deal(users[i], 100 ether);
        }
        vm.deal(address(this), 1e30);
    }

    // ------------------------------------------------------------------ helpers

    function _lock(address who, MockToken t, uint256 amount) internal returns (uint256) {
        vm.prank(who);
        return vault.lock(address(t), amount, who, uint64(block.timestamp) + 60 days, false);
    }

    function _toBox(address who, uint256 lockId) internal {
        address box = loans.boxOf(who);
        vm.prank(who);
        vault.transferLock(lockId, box);
    }

    function _request(address who, uint256 lockId, uint256 principal, uint256 repayment, uint64 dur)
        internal
        returns (uint256)
    {
        _toBox(who, lockId);
        vm.prank(who);
        return loans.request(address(vault), lockId, principal, repayment, dur);
    }

    function _funded(MockToken t, uint256 principal, uint256 repayment) internal returns (uint256 lockId, uint256 id) {
        lockId = _lock(alice, t, 100e18);
        id = _request(alice, lockId, principal, repayment, 30 days);
        vm.prank(bob);
        loans.fund{value: principal}(id);
    }

    // ------------------------------------------------------------------ happy paths

    function test_fundThenRepay() public {
        uint256 lockId = _lock(alice, token2, 100e18);
        uint256 id = _request(alice, lockId, 1 ether, 1.1 ether, 30 days);
        assertEq(vault.getLock(lockId).owner, address(loans));
        assertFalse(loans.selfRepaying(id));

        uint256 a0 = alice.balance;
        uint256 b0 = bob.balance;
        vm.prank(bob);
        loans.fund{value: 1 ether}(id);
        assertEq(alice.balance - a0, 1 ether, "borrower gets the principal");
        assertEq(loans.owed(id), 1.1 ether);

        vm.warp(block.timestamp + 10 days);
        vm.prank(alice);
        loans.repay{value: 1.1 ether}(id);
        assertEq(vault.getLock(lockId).owner, alice, "collateral back");
        assertEq(treasury.balance, 0.01 ether, "10% of 0.1 interest");
        assertEq(bob.balance, b0 - 1 ether + 1.09 ether, "lender: repayment - fee");
        assertEq(uint8(loans.getLoan(id).status), uint8(ClankVaultLoans.Status.Repaid));
        assertEq(loans.liveCount(), 0);
        assertEq(address(loans).balance, 0);
    }

    function test_partialRepaysThenRefund() public {
        (uint256 lockId, uint256 id) = _funded(token2, 1 ether, 1.2 ether);
        vm.prank(alice);
        loans.repay{value: 0.5 ether}(id);
        assertEq(loans.owed(id), 0.7 ether);
        uint256 a0 = alice.balance;
        vm.prank(carol); // anyone may pay; collateral still goes to the borrower
        loans.repay{value: 1 ether}(id);
        assertEq(vault.getLock(lockId).owner, alice);
        assertEq(alice.balance - a0, 0.3 ether, "excess refunded to the borrower");
    }

    function test_selfRepayingFromDividends() public {
        (uint256 lockId, uint256 id) = _funded(token, 1 ether, 1.5 ether);
        assertTrue(loans.selfRepaying(id));
        div.credit{value: 1 ether}(address(vault));
        vm.prank(carol);
        assertEq(loans.collect(id), 1 ether);
        assertEq(loans.owed(id), 0.5 ether);

        uint256 a0 = alice.balance;
        uint256 b0 = bob.balance;
        div.credit{value: 0.8 ether}(address(vault));
        loans.collect(id);
        assertEq(vault.getLock(lockId).owner, alice, "paid off by its own dividends");
        assertEq(alice.balance - a0, 0.3 ether, "surplus to the borrower");
        assertEq(bob.balance - b0, 1.45 ether, "1.5 - 10% of 0.5");
        assertEq(treasury.balance, 0.05 ether);
    }

    function test_repayUsesDividendsFirst() public {
        (uint256 lockId, uint256 id) = _funded(token, 1 ether, 1.5 ether);
        div.credit{value: 2 ether}(address(vault)); // already enough
        uint256 a0 = alice.balance;
        vm.prank(alice);
        loans.repay{value: 1 ether}(id);
        assertEq(vault.getLock(lockId).owner, alice);
        assertEq(alice.balance, a0 + 0.5 ether, "payment returned + 0.5 surplus");
    }

    function test_dividendsBeforeFundingGoToBorrower() public {
        uint256 lockId = _lock(alice, token, 100e18);
        div.credit{value: 0.2 ether}(address(vault));
        uint256 a0 = alice.balance;
        uint256 id = _request(alice, lockId, 1 ether, 1.1 ether, 30 days);
        assertEq(alice.balance - a0, 0.2 ether, "claimed on request");
        div.credit{value: 0.3 ether}(address(vault)); // while waiting for a lender
        vm.prank(bob);
        loans.fund{value: 1 ether}(id);
        assertEq(alice.balance - a0, 0.2 ether + 0.3 ether + 1 ether);
        assertEq(loans.owed(id), 1.1 ether, "pre-loan dividends didn't pay the debt");
    }

    function test_defaultGivesLenderCollateralAndPaid() public {
        (uint256 lockId, uint256 id) = _funded(token2, 1 ether, 1.5 ether);
        vm.prank(alice);
        loans.repay{value: 1.2 ether}(id);

        vm.prank(bob);
        vm.expectRevert(ClankVaultLoans.NotDue.selector);
        loans.claimDefault(id);

        vm.warp(block.timestamp + 31 days);
        vm.prank(alice);
        vm.expectRevert(ClankVaultLoans.PastDeadline.selector);
        loans.repay{value: 1 ether}(id);
        vm.prank(carol);
        vm.expectRevert(ClankVaultLoans.NotLender.selector);
        loans.claimDefault(id);

        uint256 b0 = bob.balance;
        vm.prank(bob);
        loans.claimDefault(id);
        assertEq(vault.getLock(lockId).owner, bob, "lender takes the lock");
        assertEq(bob.balance - b0, 1.18 ether, "1.2 paid - 10% of 0.2 over principal");
        assertEq(treasury.balance, 0.02 ether);
        assertEq(uint8(loans.getLoan(id).status), uint8(ClankVaultLoans.Status.Defaulted));
    }

    function test_dividendsCanSettleAtDefaultTime() public {
        (uint256 lockId, uint256 id) = _funded(token, 1 ether, 1.2 ether);
        vm.warp(block.timestamp + 31 days);
        div.credit{value: 1.5 ether}(address(vault)); // enough, but nobody collected in time
        vm.prank(bob);
        loans.claimDefault(id);
        assertEq(vault.getLock(lockId).owner, alice, "settled as repaid, not defaulted");
        assertEq(uint8(loans.getLoan(id).status), uint8(ClankVaultLoans.Status.Repaid));
    }

    function test_erc20DividendsStayWithLock() public {
        (uint256 lockId, uint256 id) = _funded(token2, 1 ether, 1.1 ether);
        div2.credit(address(vault), 50e18);
        assertEq(loans.collect(id), 0, "not ETH: nothing collected");
        vm.prank(alice);
        loans.repay{value: 1.1 ether}(id);
        assertEq(vault.claimable(lockId), 50e18, "still attached to the lock");
    }

    // ------------------------------------------------------------------ terms, cap, status

    function test_capFirst90Days() public {
        uint256 lockId = _lock(alice, token2, 100e18);
        _toBox(alice, lockId);
        vm.prank(alice);
        vm.expectRevert(ClankVaultLoans.OverCap.selector);
        loans.request(address(vault), lockId, 1.01 ether, 2 ether, 30 days);

        vm.warp(loans.capEndsAt());
        vm.prank(alice);
        uint256 id = loans.request(address(vault), lockId, 5 ether, 6 ether, 30 days);
        vm.prank(bob);
        loans.fund{value: 5 ether}(id);
        assertEq(loans.owed(id), 6 ether);
    }

    function test_badTermsRevert() public {
        uint256 lockId = _lock(alice, token2, 100e18);
        _toBox(alice, lockId);
        vm.startPrank(alice);
        vm.expectRevert(ClankVaultLoans.BadTerms.selector);
        loans.request(address(vault), lockId, 1 ether, 0.9 ether, 30 days);
        vm.expectRevert(ClankVaultLoans.BadTerms.selector);
        loans.request(address(vault), lockId, 1 ether, 1 ether, 1 hours);
        vm.expectRevert(ClankVaultLoans.BadTerms.selector);
        loans.request(address(vault), lockId, 1 ether, 1 ether, 366 days);
        vm.expectRevert(ClankVaultLoans.BadTerms.selector);
        loans.request(address(vault), lockId, 0, 1 ether, 30 days);
        vm.stopPrank();
    }

    function test_fundNeedsExactPrincipal() public {
        uint256 id = _request(alice, _lock(alice, token2, 100e18), 1 ether, 1.1 ether, 30 days);
        vm.prank(bob);
        vm.expectRevert(ClankVaultLoans.WrongAmount.selector);
        loans.fund{value: 0.9 ether}(id);
    }

    function test_cancelOnlyWhileOpen() public {
        uint256 lockId = _lock(alice, token2, 100e18);
        uint256 id = _request(alice, lockId, 1 ether, 1.1 ether, 30 days);
        vm.prank(bob);
        vm.expectRevert(ClankVaultLoans.NotBorrower.selector);
        loans.cancel(id);
        vm.prank(alice);
        loans.cancel(id);
        assertEq(vault.getLock(lockId).owner, alice);
        vm.prank(bob);
        vm.expectRevert(ClankVaultLoans.WrongStatus.selector);
        loans.fund{value: 1 ether}(id);

        (, uint256 id2) = _funded(token2, 1 ether, 1.1 ether);
        vm.prank(alice);
        vm.expectRevert(ClankVaultLoans.WrongStatus.selector);
        loans.cancel(id2);
    }

    function test_liveLoansTrack() public {
        uint256 a = _request(alice, _lock(alice, token2, 1e18), 1 ether, 1.1 ether, 7 days);
        uint256 b = _request(alice, _lock(alice, token2, 1e18), 1 ether, 1.1 ether, 7 days);
        vm.prank(bob);
        loans.fund{value: 1 ether}(b);
        assertEq(loans.liveCount(), 2, "open and active both live");
        vm.prank(alice);
        loans.cancel(a);
        uint256[] memory ids = loans.liveLoans(0, 10);
        assertEq(ids.length, 1);
        assertEq(ids[0], b);
    }

    // ------------------------------------------------------------------ attacks

    function test_cannotUseSomeoneElsesBoxedLock() public {
        uint256 lockId = _lock(alice, token, 100e18);
        _toBox(alice, lockId);
        vm.prank(bob);
        vm.expectRevert(ClankVault.NotLockOwner.selector);
        loans.request(address(vault), lockId, 1 wei, 1 wei, 1 days);
        vm.prank(alice);
        loans.rescueFromBox(lockId);
        assertEq(vault.getLock(lockId).owner, alice);
    }

    function test_emptyLockRejected() public {
        vm.prank(alice);
        uint256 lockId = vault.lock(address(token), 100e18, alice, uint64(block.timestamp) + 1 days, false);
        vm.warp(block.timestamp + 2 days);
        vm.prank(alice);
        vault.release(lockId, alice);
        _toBox(alice, lockId);
        vm.prank(alice);
        vm.expectRevert(ClankVaultLoans.EmptyLock.selector);
        loans.request(address(vault), lockId, 1 ether, 1.1 ether, 30 days);
    }

    function test_gasBurningLenderCannotBlockRepay() public {
        Burner lender = new Burner();
        uint256 lockId = _lock(alice, token2, 100e18);
        uint256 id = _request(alice, lockId, 1 ether, 1.1 ether, 30 days);
        lender.fund{value: 1 ether}(loans, id);
        vm.prank(alice);
        loans.repay{value: 1.1 ether}(id); // must not revert
        assertEq(vault.getLock(lockId).owner, alice);
        assertEq(loans.credits(address(lender)), 1.09 ether);
        uint256 before = address(lender).balance;
        lender.withdrawFrom(loans);
        assertEq(address(lender).balance - before, 1.09 ether);
    }

    function test_gasBurningBorrowerCannotBlockDefault() public {
        Burner borrower = new Burner();
        vm.prank(alice);
        uint256 lockId = vault.lock(address(token), 100e18, address(borrower), uint64(block.timestamp) + 60 days, false);
        uint256 id = _request(address(borrower), lockId, 1 ether, 1.5 ether, 30 days);
        vm.prank(bob);
        loans.fund{value: 1 ether}(id);
        assertEq(loans.credits(address(borrower)), 1 ether, "principal credited, funding not blocked");
        div.credit{value: 0.3 ether}(address(vault));
        vm.warp(block.timestamp + 31 days);
        vm.prank(bob);
        loans.claimDefault(id);
        assertEq(vault.getLock(lockId).owner, bob);
    }

    function test_brokenDividendCannotBlockRepayOrDefault() public {
        (uint256 lockId, uint256 id) = _funded(token, 1 ether, 1.1 ether);
        div.credit{value: 0.4 ether}(address(vault));
        div.setFail(true);
        assertEq(loans.collect(id), 0, "failing claim is skipped");
        vm.warp(block.timestamp + 31 days);
        vm.prank(bob);
        loans.claimDefault(id); // must not revert
        assertEq(vault.getLock(lockId).owner, bob);
    }

    function test_rewardTokenThatWontTransferCannotBlockFunding() public {
        uint256 lockId = _lock(alice, token2, 100e18);
        uint256 id = _request(alice, lockId, 1 ether, 1.1 ether, 30 days);
        div2.credit(address(vault), 30e18);
        div2.reward().freeze(address(loans), true);
        vm.prank(bob);
        loans.fund{value: 1 ether}(id); // must not revert
        assertEq(loans.owed(id), 1.1 ether);
        assertEq(vault.claimable(lockId), 30e18, "claim rolled back, still on the lock");
    }

    function test_starvedGasRejected() public {
        uint256 lockId = _lock(alice, token, 100e18);
        uint256 id = _request(alice, lockId, 1 ether, 1.1 ether, 30 days);
        div.credit{value: 0.5 ether}(address(vault));
        vm.prank(bob);
        (bool ok,) = address(loans).call{value: 1 ether, gas: 300_000}(abi.encodeCall(loans.fund, (id)));
        assertFalse(ok);
        assertEq(uint8(loans.getLoan(id).status), uint8(ClankVaultLoans.Status.Open));
    }

    function test_selfCallsOnlyBySelf() public {
        uint256 lockId = _lock(alice, token, 100e18);
        vm.startPrank(bob);
        vm.expectRevert(ClankVaultLoans.NotSelf.selector);
        loans.claimAndForward(lockId, bob);
        vm.expectRevert(ClankVaultLoans.NotSelf.selector);
        loans.claimEthToSelf(lockId);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ Sablier

    function _stream(address who, MockToken t, bool cancelable, bool transferable) internal returns (uint256 sid) {
        vm.startPrank(who);
        t.approve(address(sab), type(uint256).max);
        sid = sab.create(who, IERC20(address(t)), 1000e18, cancelable, transferable);
        sab.approve(address(loans), sid);
        vm.stopPrank();
    }

    function test_sablierLoanRepaid() public {
        uint256 sid = _stream(alice, token, false, true);
        vm.prank(alice);
        uint256 id = loans.request(address(sab), sid, 0.5 ether, 0.55 ether, 7 days);
        assertEq(sab.ownerOf(sid), address(loans));
        vm.prank(bob);
        loans.fund{value: 0.5 ether}(id);
        vm.prank(alice);
        loans.repay{value: 0.55 ether}(id);
        assertEq(sab.ownerOf(sid), alice);
    }

    function test_sablierRejectsCancelableAndNonTransferable() public {
        uint256 s1 = _stream(alice, token, true, true);
        uint256 s2 = _stream(alice, token, false, false);
        vm.startPrank(alice);
        vm.expectRevert(ClankVaultLoans.StreamNotEligible.selector);
        loans.request(address(sab), s1, 1 ether, 1.1 ether, 7 days);
        vm.expectRevert(ClankVaultLoans.StreamNotEligible.selector);
        loans.request(address(sab), s2, 1 ether, 1.1 ether, 7 days);
        vm.stopPrank();
    }

    function test_sablierTokensWithdrawnDuringLoanGoToLenderOnDefault() public {
        uint256 sid = _stream(alice, token, false, true);
        vm.prank(alice);
        uint256 id = loans.request(address(sab), sid, 0.5 ether, 0.6 ether, 7 days);
        vm.prank(bob);
        loans.fund{value: 0.5 ether}(id);
        vm.prank(carol);
        sab.withdraw(sid, 300e18); // anyone can push streamed tokens to the holder
        vm.warp(block.timestamp + 8 days);
        uint256 b0 = token.balanceOf(bob);
        vm.prank(bob);
        loans.claimDefault(id);
        assertEq(sab.ownerOf(sid), bob);
        assertEq(token.balanceOf(bob) - b0, 300e18);
    }

    function test_frozenStreamTokenCannotTrapCollateral() public {
        FreezableToken ft = new FreezableToken("FRZ");
        ft.transfer(alice, 1000e18);
        vm.startPrank(alice);
        ft.approve(address(sab), type(uint256).max);
        uint256 sid = sab.create(alice, IERC20(address(ft)), 1000e18, false, true);
        sab.approve(address(loans), sid);
        uint256 id = loans.request(address(sab), sid, 0.5 ether, 0.6 ether, 7 days);
        vm.stopPrank();
        vm.prank(bob);
        loans.fund{value: 0.5 ether}(id);
        sab.withdraw(sid, 100e18);
        ft.freeze(address(loans), true);
        vm.warp(block.timestamp + 8 days);
        vm.prank(bob);
        loans.claimDefault(id);
        assertEq(sab.ownerOf(sid), bob, "NFT not trapped");
        assertEq(loans.tokenCredits(bob, address(ft)), 100e18);
        ft.freeze(address(loans), false);
        vm.prank(bob);
        loans.withdrawTokens(IERC20(address(ft)));
        assertEq(ft.balanceOf(bob), 100e18);
    }

    // ------------------------------------------------------------------ fuzz: no ETH created or lost

    function testFuzz_ethConservation(uint96 pSeed, uint96 iSeed, uint96 dSeed, uint96 paySeed) public {
        uint256 principal = bound(pSeed, 1, 1 ether);
        uint256 repayment = principal + bound(iSeed, 0, 2 ether);
        uint256 dividends = bound(dSeed, 0, 3 ether);
        (uint256 lockId, uint256 id) = _funded(token, principal, repayment);
        if (dividends > 0) div.credit{value: dividends}(address(vault));
        uint256 pay = bound(paySeed, 1, 3 ether);
        uint256 a0 = alice.balance;
        uint256 b0 = bob.balance;
        vm.prank(alice);
        loans.repay{value: pay}(id);
        if (loans.owed(id) == 0) {
            uint256 fee = ((repayment - principal) * 1_000) / 10_000;
            assertEq(bob.balance - b0, repayment - fee);
            assertEq(treasury.balance, fee);
            assertEq(alice.balance + repayment, a0 + dividends, "borrower refunded exactly the surplus");
            assertEq(vault.getLock(lockId).owner, alice);
            assertEq(address(loans).balance, 0);
        } else {
            assertEq(address(loans).balance, pay + dividends, "held toward the debt");
        }
    }
}
