import { parseAbi } from "viem";

/** The Clanker v5 factory reads used to prepare a launch. */
export const clankerFactoryAbi = parseAbi([
  "function configVersion() view returns (uint64)",
  "function nativeLaunchFee() view returns (uint256)",
  "function launchCreationEnabled() view returns (bool)",
  "function tokenDeployer() view returns (address)",
  "function dividendOf(address token) view returns (address)",
  "function taxPolicy() view returns ((uint32 minimumBuyTaxRate, uint32 maximumBuyTaxRate, uint32 minimumSellTaxRate, uint32 maximumSellTaxRate) taxFeeBounds, (uint32 protocolTaxShare, uint32 minimumProtocolFeeRate, uint32 maximumProtocolFeeRate, address protocolFeeRecipient) protocolFeeConfiguration, (uint32 startTotalFeeRate, uint32 windowSeconds) antiSnipeConfiguration, uint256 minimumDividendHoldingRequirement)",
  "struct FeeSlot { address recipient; address admin; uint16 relativeWeightBps; bool isCreator; }",
  "struct TaxConfiguration { uint32 buyTaxRate; uint32 sellTaxRate; uint32 creatorAllocationShare; uint32 burnAllocationShare; uint32 dividendAllocationShare; uint32 integratorAllocationShare; uint256 minimumDividendHolding; }",
  "struct LaunchParams { address creator; FeeSlot[] feeSlots; string tokenName; string tokenSymbol; string tokenContractURI; bytes32 creatorSalt; address quoteToken; uint64 expectedConfigVersion; uint64 deadline; bool metadataEditable; string[] metadataKeys; string[] metadataValues; TaxConfiguration taxConfiguration; address creatorFeeRecipient; address integratorFeeRecipient; bool antiSnipeEnabled; }",
  "function launchTokenInitCodeHash(LaunchParams launchParams) view returns (bytes32)",
]);

/** A Clanker v5 launch token (ERC-20 + metadata). */
export const tokenAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function extraMetadata(string key) view returns (string)",
]);

export const dividendAbi = parseAbi([
  "function minimumDividendHolding() view returns (uint256)",
  "function rewardToken() view returns (address)",
  "function excludedFromDividends(address holder) view returns (bool)",
  "function withdrawableDividendOf(address holder) view returns (uint256)",
  "function withdrawnDividends(address holder) view returns (uint256)",
  "function accumulativeDividendOf(address holder) view returns (uint256)",
  "function receiverOf(address holder) view returns (address)",
]);
