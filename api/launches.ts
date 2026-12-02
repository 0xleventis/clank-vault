import { list, put } from "@vercel/blob";

/**
 * GET /api/launches: every coin launched through ClankLauncher, newest first.
 *
 * The launcher keeps no list on-chain, so this scans its `Launched` events. Progress and results are saved in the
 * project's Blob store, so each run only scans blocks it hasn't seen. Responses are cached at Vercel's edge for a
 * minute, so the scan runs about once a minute no matter how many people open the page.
 *
 * Set BASE_RPC_URL (e.g. an Alchemy or QuickNode Base URL) for fast, reliable scans; public RPCs are the fallback.
 */

const LAUNCHER = "0x89655050236898cfce71bd208e502fe1312404d8";
/** keccak256("Launched(address,address,uint256,uint256,uint256)") */
const TOPIC = "0xd113672859919fb75607f9e7df716114585bc03e2c4cb89ca2b2a7e8220c90bc";
/** Block of the launcher's deployment transaction (broadcast/Deploy.s.sol/8453/run-latest.json). */
const DEPLOY_BLOCK = 0x3b9d0cf;
const NO_LOCK = (1n << 256n) - 1n;
const STATE_PATH = "feed/launches.json";
const PUBLIC_RPCS = ["https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://base.drpc.org"];
/** Stop scanning after this long so the function always answers; the next run carries on. */
const BUDGET_MS = 20_000;
const BLOCK_SECONDS = 2;

export type Launch = {
  token: string;
  creator: string;
  bought: string;
  locked: string;
  /** null when the launch had no lock. */
  lockId: string | null;
  block: number;
  tx: string;
  /** Unix seconds, estimated from the block number (Base makes a block every 2 seconds). */
  time: number;
};
type State = { nextBlock: number; launches: Launch[]; /** ms; when a scan last ran */ updatedAt?: number };

/**
 * Scan at most this often, however the endpoint is called. The edge cache is keyed by the full URL, so a script
 * adding random query strings would otherwise run a scan (RPC calls + a Blob write) on every request.
 */
const MIN_SCAN_INTERVAL_MS = 30_000;
/** Last response from this warm instance, served without touching Blob or RPCs while it's fresh. */
let memo: { at: number; body: string } | undefined;

type Log = { topics: string[]; data: string; blockNumber: string; transactionHash: string; logIndex: string };

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  const body = (await res.json()) as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message ?? "error"}`);
  return body.result as T;
}

const word = (data: string, i: number) => BigInt("0x" + data.slice(2 + i * 64, 2 + (i + 1) * 64));
const addr = (topic: string) => "0x" + topic.slice(26).toLowerCase();

function decode(l: Log, latest: number, now: number): Launch {
  const lockId = word(l.data, 2);
  const block = Number(l.blockNumber);
  return {
    token: addr(l.topics[1]),
    creator: addr(l.topics[2]),
    bought: word(l.data, 0).toString(),
    locked: word(l.data, 1).toString(),
    lockId: lockId === NO_LOCK ? null : lockId.toString(),
    block,
    tx: l.transactionHash,
    time: Math.round(now - (latest - block) * BLOCK_SECONDS),
  };
}

async function loadState(): Promise<State> {
  try {
    const { blobs } = await list({ prefix: STATE_PATH, limit: 1 });
    const blob = blobs.find((b) => b.pathname === STATE_PATH);
    if (!blob) return { nextBlock: DEPLOY_BLOCK, launches: [] };
    const res = await fetch(`${blob.url}?v=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`state: HTTP ${res.status}`);
    return (await res.json()) as State;
  } catch {
    return { nextBlock: DEPLOY_BLOCK, launches: [] };
  }
}

async function saveState(state: State) {
  await put(STATE_PATH, JSON.stringify(state), {
    access: "public",
    contentType: "application/json",
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 60,
  });
}

/** Scans from state.nextBlock towards the chain head, shrinking the range when an RPC refuses it. */
async function scan(state: State, started: number) {
  const rpcs = [process.env.BASE_RPC_URL, ...PUBLIC_RPCS].filter((u): u is string => !!u);
  let rpcIndex = 0;
  let span = process.env.BASE_RPC_URL ? 100_000 : 10_000;
  let failures = 0;
  const url = () => rpcs[rpcIndex % rpcs.length];

  const latest = Number(await rpc<string>(url(), "eth_blockNumber", []));
  const now = Date.now() / 1000;
  const seen = new Set(state.launches.map((l) => `${l.tx}:${l.token}`));
  let from = state.nextBlock;

  while (from <= latest && Date.now() - started < BUDGET_MS) {
    const to = Math.min(from + span - 1, latest);
    try {
      const logs = await rpc<Log[]>(url(), "eth_getLogs", [
        { address: LAUNCHER, topics: [TOPIC], fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16) },
      ]);
      for (const l of logs) {
        const launch = decode(l, latest, now);
        const key = `${launch.tx}:${launch.token}`;
        if (!seen.has(key)) {
          seen.add(key);
          state.launches.push(launch);
        }
      }
      from = to + 1;
      failures = 0;
    } catch {
      failures++;
      if (span > 2_000) span = Math.floor(span / 2);
      else rpcIndex++;
      if (failures > 8) break;
    }
  }
  state.nextBlock = from;
  state.launches.sort((a, b) => b.block - a.block);
  return { latest, done: from > latest };
}

const respond = (body: string) =>
  new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/json",
      // Cached at the edge for a minute; MIN_SCAN_INTERVAL_MS bounds the work even when the cache is bypassed.
      "cache-control": "public, max-age=0, s-maxage=60, stale-while-revalidate=300",
    },
  });

export async function GET() {
  const started = Date.now();
  if (memo && started - memo.at < MIN_SCAN_INTERVAL_MS) return respond(memo.body);

  const state = await loadState();
  const fresh = state.updatedAt !== undefined && started - state.updatedAt < MIN_SCAN_INTERVAL_MS;
  const before = state.nextBlock;
  let progress: { latest: number; done: boolean } | undefined;
  let error: string | undefined;
  if (!fresh) {
    try {
      progress = await scan(state, started);
    } catch (e) {
      error = e instanceof Error ? e.message : "scan failed";
    }
    if (state.nextBlock !== before) {
      state.updatedAt = Date.now();
      try {
        await saveState(state);
      } catch {
        // Not fatal: the next run rescans from the last saved point.
      }
    }
  }
  const body = JSON.stringify({
    launches: state.launches,
    scannedTo: state.nextBlock - 1,
    complete: fresh ? true : (progress?.done ?? false),
    ...(error && state.launches.length === 0 ? { error } : {}),
  });
  memo = { at: Date.now(), body };
  return respond(body);
}
