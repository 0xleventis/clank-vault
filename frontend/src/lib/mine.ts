// Mines a launch salt so the Clanker v5 token address ends in `cccc` (the factory rejects anything else).
//
// For a candidate `salt`, ClankLauncher sends Clanker:
//   creatorSalt = keccak256(abi.encode(creator, salt))           // ClankLauncher.scopedCreatorSalt
//   scoped      = keccak256(abi.encode(launcher, creatorSalt))  // Clanker scopes the salt to its caller
//   token       = CREATE2(tokenDeployer, scoped, initCodeHash)
// ~65k tries on average. Pure function so it runs in a Web Worker and in Node tests alike.
import { bytesToHex, hexToBytes, keccak256, type Hex } from "viem";

export type MineRequest = { creator: Hex; launcher: Hex; tokenDeployer: Hex; initCodeHash: Hex };
export type MineResult = { salt: Hex; token: Hex; tries: number };

export function mine(req: MineRequest, onProgress?: (tries: number) => void, maxTries = 5_000_000): MineResult {
  // abi.encode(address creator, bytes32 salt): 64 bytes, salt in the last word.
  const a = new Uint8Array(64);
  a.set(hexToBytes(req.creator), 12);
  // abi.encode(address launcher, bytes32 creatorSalt): 64 bytes.
  const b = new Uint8Array(64);
  b.set(hexToBytes(req.launcher), 12);
  // 0xff ++ deployer ++ scoped ++ initCodeHash: 85 bytes.
  const c = new Uint8Array(85);
  c[0] = 0xff;
  c.set(hexToBytes(req.tokenDeployer), 1);
  c.set(hexToBytes(req.initCodeHash), 53);

  // Random 24-byte prefix + 8-byte counter: unpredictable, never repeats within a run.
  const salt = a.subarray(32, 64);
  crypto.getRandomValues(salt.subarray(0, 24));

  for (let i = 0; i < maxTries; i++) {
    let n = i;
    for (let k = 31; k >= 24; k--) {
      salt[k] = n & 0xff;
      n = Math.floor(n / 256);
    }
    b.set(keccak256(a, "bytes"), 32);
    c.set(keccak256(b, "bytes"), 21);
    const h = keccak256(c, "bytes");
    if (h[30] === 0xcc && h[31] === 0xcc) {
      return { salt: bytesToHex(salt), token: bytesToHex(h.subarray(12)), tries: i + 1 };
    }
    if (onProgress && (i & 0x7ff) === 0) onProgress(i);
  }
  throw new Error("No salt found");
}
