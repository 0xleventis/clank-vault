import { useState } from "react";
import type { Hex, TransactionReceipt } from "viem";
import { useAccount, usePublicClient, useSwitchChain } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { appChain, txUrl } from "../chain";
import { errorText } from "./format";
import { ConnectButton } from "../components/ConnectButton";

type TxState =
  | { status: "idle" }
  | { status: "signing" }
  | { status: "pending"; hash: Hex }
  | { status: "done"; hash: Hex }
  | { status: "error"; error: string };

/** Sends a transaction, waits for it, then refreshes every on-chain read on the page. */
export function useTx() {
  const client = usePublicClient({ chainId: appChain.id });
  const queryClient = useQueryClient();
  const [state, setState] = useState<TxState>({ status: "idle" });

  /** Resolves true once the transaction succeeded on-chain, false if it was cancelled or failed. */
  async function run(send: () => Promise<Hex>, onDone?: (hash: Hex, receipt: TransactionReceipt) => void): Promise<boolean> {
    setState({ status: "signing" });
    try {
      const hash = await send();
      setState({ status: "pending", hash });
      const receipt = await client!.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The transaction failed on-chain.");
      setState({ status: "done", hash });
      await queryClient.invalidateQueries();
      onDone?.(hash, receipt);
      return true;
    } catch (e) {
      setState({ status: "error", error: errorText(e) });
      return false;
    }
  }

  const busy = state.status === "signing" || state.status === "pending";
  return {
    state,
    run,
    busy,
    reset: () => setState({ status: "idle" }),
    /** Shows an error from a step before the transaction (e.g. a failed simulation). */
    fail: (e: unknown) => setState({ status: "error", error: errorText(e) }),
  };
}

export function TxStatus({ state }: { state: ReturnType<typeof useTx>["state"] }) {
  if (state.status === "signing") return <p className="note">Confirm in your wallet…</p>;
  if (state.status === "pending")
    return (
      <p className="note">
        Waiting for Base…{" "}
        <a href={txUrl(state.hash)} target="_blank" rel="noreferrer">
          view tx
        </a>
      </p>
    );
  if (state.status === "error") return <p className="error">{state.error}</p>;
  if (state.status === "done")
    return (
      <p className="success">
        Done.{" "}
        <a href={txUrl(state.hash)} target="_blank" rel="noreferrer">
          view tx
        </a>
      </p>
    );
  return null;
}

/** Renders `children` (the action button) only once a wallet is connected on the right chain. */
export function WalletGate({ children }: { children: React.ReactNode }) {
  const { isConnected, chainId } = useAccount();
  const { switchChain, isPending } = useSwitchChain();
  if (!isConnected) return <ConnectButton />;
  if (chainId !== appChain.id)
    return (
      <button className="btn btn-warn" disabled={isPending} onClick={() => switchChain({ chainId: appChain.id })}>
        {isPending ? "Switching…" : `Switch to ${appChain.name}`}
      </button>
    );
  return <>{children}</>;
}
