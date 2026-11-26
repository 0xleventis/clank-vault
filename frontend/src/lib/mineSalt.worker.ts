/// <reference lib="webworker" />
import { mine, type MineRequest, type MineResult } from "./mine";

export type MineMessage = { type: "progress"; tries: number } | ({ type: "found" } & MineResult);

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (e: MessageEvent<MineRequest>) => {
  const result = mine(e.data, (tries) => ctx.postMessage({ type: "progress", tries } satisfies MineMessage));
  ctx.postMessage({ type: "found", ...result } satisfies MineMessage);
};
