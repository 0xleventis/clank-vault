// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract BWETH is ERC20("Wrapped Ether", "WETH") {
    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external {
        _burn(msg.sender, amount);
        payable(msg.sender).transfer(amount);
    }

    receive() external payable {
        _mint(msg.sender, msg.value);
    }
}

contract BToken is ERC20 {
    constructor(string memory s) ERC20(s, s) {
        _mint(msg.sender, 1e30);
    }
}

/// Bankr Hook distributor stand-in: legs 0 (the coin), 1 (quote), 2 (BNKR). The test credits a holder per leg;
/// claim() pays the caller. Like the real one, it needs 1,000,000 gas per payout and reverts NothingToClaim.
contract MockHolderDistributor {
    address public token;
    address public quote; // 0 = native ETH quote
    address[3] internal _assets;
    mapping(uint8 => mapping(address => uint256)) public owed;
    mapping(address => bool) public rewardExcluded;
    bool public broken;
    // past BNKR epochs
    uint256 public openEpoch;
    mapping(uint256 => address) public epochToken;
    mapping(uint256 => mapping(address => uint256)) public pastOwed;

    error NothingToClaim();
    error InsufficientGas();

    constructor(address token_, address quote_, address bnkr_) {
        token = token_;
        quote = quote_;
        _assets = [token_, quote_, bnkr_];
    }

    receive() external payable {}

    function assetOf(uint8 leg) external view returns (address) {
        return _assets[leg];
    }

    function earned(uint8 leg, address account) external view returns (uint256) {
        return owed[leg][account];
    }

    function setBroken(bool b) external {
        broken = b;
    }

    function setExcluded(address a, bool e) external {
        rewardExcluded[a] = e;
    }

    /// @dev The test sends the asset (or ETH for a native quote) here first.
    function credit(uint8 leg, address account, uint256 amount) external {
        owed[leg][account] += amount;
    }

    /// @dev Closes the BNKR epoch: what `account` was owed on leg 2 stays claimable via claimPastBnkr.
    function rotateBnkr(address next, address account) external {
        epochToken[openEpoch] = _assets[2];
        pastOwed[openEpoch][account] = owed[2][account];
        owed[2][account] = 0;
        openEpoch++;
        _assets[2] = next;
    }

    function bnkrEpoch() external view returns (uint256, address) {
        return (openEpoch, address(0));
    }

    function pastBnkr(uint256 epoch, address account) external view returns (address, uint256, uint256) {
        return (epochToken[epoch], 0, pastOwed[epoch][account]);
    }

    function claimPastBnkr(address account, uint256 epoch) external returns (uint256 amount) {
        require(msg.sender == account, "policy");
        amount = pastOwed[epoch][account];
        if (amount == 0) revert NothingToClaim();
        pastOwed[epoch][account] = 0;
        IERC20(epochToken[epoch]).transfer(account, amount);
    }

    function claim() external returns (uint256[3] memory amounts) {
        require(!broken, "broken");
        for (uint8 leg; leg < 3; ++leg) {
            uint256 a = owed[leg][msg.sender];
            if (a == 0) continue;
            if (gasleft() < 1_000_000) revert InsufficientGas();
            owed[leg][msg.sender] = 0;
            amounts[leg] = a;
            if (_assets[leg] == address(0)) {
                (bool ok,) = msg.sender.call{value: a}("");
                require(ok, "eth");
            } else {
                IERC20(_assets[leg]).transfer(msg.sender, a);
            }
        }
        if (amounts[0] | amounts[1] | amounts[2] == 0) revert NothingToClaim();
    }
}

contract MockHolderDeployer {
    mapping(address => address) public distributorOfToken;

    function set(address token, address d) external {
        distributorOfToken[token] = d;
    }
}

contract MockAirlock {
    mapping(address => address) public integratorOf;

    function set(address asset, address integrator) external {
        integratorOf[asset] = integrator;
    }

    function getAssetData(address asset)
        external
        view
        returns (
            address /* numeraire */,
            address /* timelock */,
            address /* governance */,
            address /* migrator */,
            address /* initializer */,
            address /* pool */,
            address /* migrationPool */,
            uint256 /* toSell */,
            uint256 /* supply */,
            address integrator
        )
    {
        integrator = integratorOf[asset];
    }
}

contract MockLedger {
    mapping(address => bool) public claimRestricted;

    function setClaimRestricted(bool r) external {
        claimRestricted[msg.sender] = r;
    }
}
