// Regenerates src/abis.ts from the Foundry build output. Run `forge build` in the repo root first.
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..", "..");
const abi = (name) => JSON.parse(fs.readFileSync(path.join(root, "out", `${name}.sol`, `${name}.json`), "utf8")).abi;
const out =
  "// AUTO-GENERATED from forge build output (out/). Do not edit by hand.\n// Regenerate: npm run abis (from frontend/)\n\n" +
  `export const vaultAbi = ${JSON.stringify(abi("ClankVault"))} as const;\n\n` +
  `export const launcherAbi = ${JSON.stringify(abi("ClankLauncher"))} as const;\n\n` +
  `export const marketAbi = ${JSON.stringify(abi("ClankVaultMarket"))} as const;\n\n` +
  `export const loansAbi = ${JSON.stringify(abi("ClankVaultLoans"))} as const;\n\n` +
  `export const bankrVaultAbi = ${JSON.stringify(abi("BankrVault"))} as const;\n`;
fs.writeFileSync(path.join(__dirname, "..", "src", "abis.ts"), out);
console.log("wrote src/abis.ts");
