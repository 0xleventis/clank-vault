// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {ClankVault} from "../src/ClankVault.sol";
import {ClankLauncher} from "../src/ClankLauncher.sol";
import {
    IClankerV5Factory,
    IClankerV5FactoryPool,
    IClankerV5FeeEscrow,
    ITaxDividend,
    IPoolManager,
    PoolKey,
    SwapParams
} from "../src/IClankerV5.sol";

interface IClankerV5FactoryReads {
    function configVersion() external view returns (uint64);
    function tokenDeployer() external view returns (address);
    function launchTokenInitCodeHash(IClankerV5Factory.LaunchParams calldata) external view returns (bytes32);
}

/// Exact-input swaps on a Clanker v5 pool (ETH is currency0).
contract Swapper {
    uint160 constant MIN_LIMIT = 4295128739 + 1;
    uint160 constant MAX_LIMIT = 1461446703485210103287273052203988822378723970342 - 1;
    IPoolManager immutable pm;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    receive() external payable {}

    function buy(PoolKey memory key, address to) external payable returns (uint256) {
        return abi.decode(pm.unlock(abi.encode(key, true, msg.value, to)), (uint256));
    }

    function sell(PoolKey memory key, uint256 amount, address to) external returns (uint256) {
        IERC20(key.currency1).transferFrom(msg.sender, address(this), amount);
        return abi.decode(pm.unlock(abi.encode(key, false, amount, to)), (uint256));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm));
        (PoolKey memory key, bool isBuy, uint256 amountIn, address to) =
            abi.decode(data, (PoolKey, bool, uint256, address));
        int256 delta = pm.swap(key, SwapParams(isBuy, -int256(amountIn), isBuy ? MIN_LIMIT : MAX_LIMIT), "");
        uint256 out = _resolve(key.currency0, int128(delta >> 128), to) + _resolve(key.currency1, int128(delta), to);
        return abi.encode(out);
    }

    function _resolve(address currency, int128 d, address to) internal returns (uint256 taken) {
        if (d < 0) {
            uint256 owed = uint256(uint128(-d));
            pm.sync(currency);
            if (currency == address(0)) {
                pm.settle{value: owed}();
            } else {
                IERC20(currency).transfer(address(pm), owed);
                pm.settle();
            }
        } else if (d > 0) {
            taken = uint256(uint128(d));
            pm.take(currency, to, taken);
        }
    }
}

/// Launches through ClankLauncher on the live Clanker v5 factory (Base fork), trades on the real pool, and checks
/// that locked supply earns holder dividends that lockers claim from the vault.
/// Run with: BASE_RPC_URL=https://mainnet.base.org forge test --mc ClankVaultForkTest -vv
contract ClankVaultForkTest is Test {
    // Clanker v5, picked by chain in setUp: Base (8453) or Robinhood Chain (4663).
    address FACTORY;
    address HOOK;
    address ESCROW;

    ClankVault vault;
    ClankLauncher launcher;
    Swapper swapper;
    address treasury = makeAddr("clank-vault-fork-treasury");
    address alice = makeAddr("clank-vault-fork-alice"); // creator, locks at launch
    address bob = makeAddr("clank-vault-fork-bob"); // buyer who locks later
    address trader = makeAddr("clank-vault-fork-trader");
    address rando = makeAddr("clank-vault-fork-rando");

    function setUp() public virtual {
        // FORK_RPC_URL (any supported chain) wins over BASE_RPC_URL.
        string memory rpc = vm.envOr("FORK_RPC_URL", vm.envOr("BASE_RPC_URL", string("")));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc);
        if (block.chainid == 8453) {
            FACTORY = 0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0;
            HOOK = 0x5E320eA6278107968C119942E57d876c5F922AcC;
            ESCROW = 0x5dd237d1f716C65426CCd2FAe82B95109825FA61;
        } else if (block.chainid == 4663) {
            FACTORY = 0xcA111dcdd2cE924c3378d6514fDCbC46217bcA16;
            HOOK = 0x565189a6780D1a50FC1792F64db8e4881119AaCC;
            ESCROW = 0xFBB6e837A2eA96d6b4beb4788c2749Cf34A997e7;
        } else {
            revert("fork: unsupported chain");
        }
        address[5] memory actors = [treasury, alice, bob, trader, rando];
        for (uint256 i; i < actors.length; ++i) {
            require(actors[i].code.length == 0, "test actor has code on the fork");
            vm.deal(actors[i], 1000 ether);
        }
        // FORK_TREASURY: run the suite against the real treasury (it may be a contract or a 7702-delegated EOA).
        treasury = vm.envOr("FORK_TREASURY", treasury);
        // FORK_VAULT + FORK_LAUNCHER: test the deployed contracts instead of fresh ones.
        address dv = vm.envOr("FORK_VAULT", address(0));
        address dl = vm.envOr("FORK_LAUNCHER", address(0));
        if (dv != address(0) && dl != address(0)) {
            vault = ClankVault(payable(dv));
            launcher = ClankLauncher(payable(dl));
            treasury = launcher.integratorFeeRecipient();
        } else {
            vault = new ClankVault(IClankerV5Factory(FACTORY));
            launcher = new ClankLauncher(IClankerV5Factory(FACTORY), vault, treasury, 10_000_000);
        }
        swapper = new Swapper(IPoolManager(IClankerV5FactoryPool(FACTORY).poolManager()));
    }

    // ------------------------------------------------------------------ tests

    function test_fork_lockedSupplyEarnsAndClaims() public {
        (address token, uint256 lockId, PoolKey memory key) = _launch("CVAULTA", alice, 5_000, false, 60 days);
        ITaxDividend d = ITaxDividend(IClankerV5Factory(FACTORY).dividendOf(token));
        assertFalse(d.excludedFromDividends(address(vault)), "vault not excluded");
        console.log("reward token", d.rewardToken());
        console.log("wrapped native", d.wrappedNative());

        ClankVault.Lock memory l = vault.getLock(lockId);
        assertEq(l.owner, alice);
        // The locked half rounds down, so the creator gets the odd wei.
        assertApproxEqAbs(IERC20(token).balanceOf(alice), l.amount, 1, "50% locked, 50% to creator");
        assertEq(IERC20(token).balanceOf(address(vault)), l.amount);
        console.log("locked tokens", l.amount / 1e18);

        vm.warp(block.timestamp + 60); // past anti-snipe
        _volume(key, 5);

        uint256 c = vault.claimable(lockId);
        console.log("alice claimable after volume (wei)", c);
        assertGt(c, 0, "locked supply earns dividends");
        uint256 platformOwed = IClankerV5FeeEscrow(ESCROW).owed(treasury, address(0));
        console.log("platform fees owed to treasury (wei)", platformOwed);
        assertGt(platformOwed, 0, "treasury earns the integrator share");
        assertEq(vault.releasable(lockId), 0, "still locked");

        uint256 b0 = alice.balance;
        vm.prank(alice);
        uint256 paid = vault.claim(lockId, alice);
        assertEq(paid, c, "claim == preview");
        assertEq(alice.balance - b0, paid, "paid in ETH");
        assertEq(vault.claimable(lockId), 0);

        // not the owner
        vm.prank(rando);
        vm.expectRevert(ClankVault.NotLockOwner.selector);
        vault.claim(lockId, rando);

        // early release blocked; after the end, release works and the tokens come back
        vm.prank(alice);
        vm.expectRevert(ClankVault.NothingToRelease.selector);
        vault.release(lockId, alice);
        vm.warp(block.timestamp + 60 days);
        _volume(key, 1);
        uint256 before = IERC20(token).balanceOf(alice);
        vm.prank(alice);
        vault.release(lockId, alice);
        assertEq(IERC20(token).balanceOf(alice) - before, l.amount);
        // dividends earned before release remain claimable
        vm.prank(alice);
        assertGt(vault.claim(lockId, alice), 0, "pre-release dividends kept");
        (,,, uint256 totalShares,,,) = vault.pools(token);
        assertEq(totalShares, 0);
    }

    function test_fork_proRataAndLateLockerGetsNoBackpay() public {
        (address token, uint256 aliceLock, PoolKey memory key) = _launch("CVAULTB", alice, 10_000, false, 30 days);
        vm.warp(block.timestamp + 60);
        _volume(key, 3);
        uint256 aliceBefore = vault.claimable(aliceLock);
        assertGt(aliceBefore, 0);

        // bob buys and locks
        uint256 aliceAmount = vault.getLock(aliceLock).amount;
        vm.prank(bob);
        swapper.buy{value: 5 ether}(key, bob);
        uint256 bobAmount = IERC20(token).balanceOf(bob);
        vm.startPrank(bob);
        IERC20(token).approve(address(vault), bobAmount);
        uint256 bobLock = vault.lock(token, bobAmount, bob, uint64(block.timestamp + 365 days), false);
        vm.stopPrank();
        assertEq(vault.claimable(bobLock), 0, "no back-pay for late locker");
        assertGe(vault.claimable(aliceLock), aliceBefore, "alice keeps hers");

        uint256 a0 = vault.claimable(aliceLock);
        _volume(key, 4);
        uint256 aGain = vault.claimable(aliceLock) - a0;
        uint256 bGain = vault.claimable(bobLock);
        console.log("alice gain / bob gain", aGain, bGain);
        console.log("alice shares / bob shares", aliceAmount / 1e18, bobAmount / 1e18);
        assertGt(bGain, 0);
        // gains follow shares
        assertApproxEqRel(aGain * bobAmount, bGain * aliceAmount, 0.01e18, "pro-rata");

        // only the holder may pull its own dividends: a third party is refused (Unauthorized)
        ITaxDividend div = ITaxDividend(IClankerV5Factory(FACTORY).dividendOf(token));
        vm.prank(rando);
        vm.expectRevert();
        div.withdrawDividendsFor(address(vault), false);
        uint256 aClaim = vault.claimable(aliceLock);
        uint256 bClaim = vault.claimable(bobLock);
        assertApproxEqAbs(aClaim, aGain + a0, 2, "accrued gains intact");
        uint256 a0e = alice.balance;
        uint256 b0e = bob.balance;
        vm.prank(alice);
        vault.claim(aliceLock, alice);
        vm.prank(bob);
        vault.claim(bobLock, bob);
        assertEq(alice.balance - a0e, aClaim);
        assertEq(bob.balance - b0e, bClaim);
        console.log("vault ETH dust", address(vault).balance);
    }

    function test_fork_vestReleasesLinearly() public {
        (address token, uint256 lockId, PoolKey memory key) = _launch("CVAULTC", alice, 2_500, true, 90 days);
        ClankVault.Lock memory l = vault.getLock(lockId);
        vm.warp(block.timestamp + 45 days);
        assertApproxEqAbs(vault.releasable(lockId), l.amount / 2, 1e18, "half vested");
        vm.prank(alice);
        uint256 got = vault.release(lockId, alice);
        (,,, uint256 totalShares,,,) = vault.pools(token);
        assertEq(totalShares, l.amount - got, "released tokens stop earning");
        _volume(key, 2);
        assertGt(vault.claimable(lockId), 0, "remaining half keeps earning");
        vm.warp(block.timestamp + 45 days);
        vm.prank(alice);
        vault.release(lockId, alice);
        assertEq(vault.getLock(lockId).released, l.amount);

        vm.prank(alice);
        vm.expectRevert(ClankVault.CannotExtendVest.selector);
        vault.extend(lockId, uint64(block.timestamp + 400 days));
    }

    function test_fork_launcherRejectsBadDurations() public {
        ClankLauncher.LaunchInput memory input = _input("CVAULTD");
        uint256 fee = IClankerV5Factory(FACTORY).nativeLaunchFee();
        IClankerV5Factory.LaunchBuyParams memory buy =
            IClankerV5Factory.LaunchBuyParams(address(0), 0.1 ether, 1, abi.encode(_hops(address(1))));
        vm.startPrank(alice);
        vm.expectRevert(ClankLauncher.BadLock.selector);
        launcher.launch{value: fee + 0.1 ether}(input, buy, ClankLauncher.LockInput(5_000, false, 29 days));
        vm.expectRevert(ClankLauncher.BadLock.selector);
        launcher.launch{value: fee + 0.1 ether}(input, buy, ClankLauncher.LockInput(5_000, true, 91 days));
        vm.stopPrank();
    }

    function test_fork_launchWithoutLock() public {
        (address token, uint256 lockId,) = _launch("CVAULTE", alice, 0, false, 0);
        assertEq(lockId, type(uint256).max);
        assertGt(IERC20(token).balanceOf(alice), 0);
        assertEq(IERC20(token).balanceOf(address(vault)), 0);
    }

    // ------------------------------------------------------------------ helpers

    function _launch(string memory symbol, address creator, uint16 bps, bool vesting, uint64 duration)
        internal
        returns (address token, uint256 lockId, PoolKey memory key)
    {
        return _launchWith(symbol, creator, ClankLauncher.LockInput(bps, vesting, duration));
    }

    function _launchWith(string memory symbol, address creator, ClankLauncher.LockInput memory lockIn)
        internal
        returns (address token, uint256 lockId, PoolKey memory key)
    {
        ClankLauncher.LaunchInput memory input = _input(symbol);
        address predicted;
        (input.salt, predicted) = _mineSalt(input, creator);
        uint256 fee = IClankerV5Factory(FACTORY).nativeLaunchFee();
        uint256 g = gasleft();
        vm.prank(creator);
        (token, lockId) = launcher.launch{value: fee + 0.5 ether}(
            input,
            IClankerV5Factory.LaunchBuyParams(address(0), 0.5 ether, 1, abi.encode(_hops(predicted))),
            lockIn
        );
        console.log("launch gas", g - gasleft());
        assertEq(token, predicted);
        assertEq(address(launcher).balance, 0);
        assertEq(IERC20(token).balanceOf(address(launcher)), 0);
        IClankerV5FactoryPool f = IClankerV5FactoryPool(FACTORY);
        key = PoolKey(address(0), token, 0, f.tickSpacing(), f.hook());
    }

    function _volume(PoolKey memory key, uint256 rounds) internal {
        for (uint256 i; i < rounds; ++i) {
            vm.startPrank(trader);
            swapper.buy{value: 3 ether}(key, trader);
            uint256 bal = IERC20(key.currency1).balanceOf(trader);
            IERC20(key.currency1).approve(address(swapper), bal);
            swapper.sell(key, bal, trader);
            vm.stopPrank();
        }
    }

    function _input(string memory symbol) internal view returns (ClankLauncher.LaunchInput memory input) {
        input.tokenName = string.concat(symbol, " Token");
        input.symbol = symbol;
        input.expectedConfigVersion = IClankerV5FactoryReads(FACTORY).configVersion();
        input.deadline = uint64(block.timestamp + 1 hours);
        input.metadataKeys = new string[](0);
        input.metadataValues = new string[](0);
        input.buyTaxRate = 3_000_000;
        input.sellTaxRate = 3_000_000;
        input.holderShare = 40_000_000;
        input.minimumDividendHolding = 1_000_000e18;
    }

    struct Hop {
        uint8 swapType;
        address tokenIn;
        address tokenOut;
        address poolAddress;
        uint24 fee;
        int24 tickSpacing;
        address hooks;
        bytes hookData;
    }

    function _hops(address token) internal view returns (Hop[] memory h) {
        h = new Hop[](1);
        h[0] = Hop(2, address(0), token, address(0), 0, 200, HOOK, "");
    }

    function _mineSalt(ClankLauncher.LaunchInput memory input, address user) internal view returns (bytes32, address) {
        IClankerV5FactoryReads f = IClankerV5FactoryReads(FACTORY);
        bytes32 initCodeHash = f.launchTokenInitCodeHash(launcher.previewLaunchParams(input, user));
        address deployer = f.tokenDeployer();
        uint256 freeMem;
        assembly {
            freeMem := mload(0x40)
        }
        for (uint256 i; i < 2_000_000; ++i) {
            bytes32 creatorSalt = keccak256(abi.encode(user, bytes32(i)));
            bytes32 scoped = keccak256(abi.encode(address(launcher), creatorSalt));
            address predicted =
                address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), deployer, scoped, initCodeHash)))));
            assembly {
                mstore(0x40, freeMem)
            }
            if (uint16(uint160(predicted)) == 0xcccc) return (bytes32(i), predicted);
        }
        revert("no salt found");
    }
}
