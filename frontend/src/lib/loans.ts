import { useMemo } from "react";
import type { Address } from "viem";
import { useReadContracts } from "wagmi";
import { loansAbi } from "../abis";
import { VAULT_SETS } from "../contracts";
import { appChain } from "../chain";
import { usePositions, type Position } from "./market";

/** Every deployed loans contract (Clank Vault's, then Bankr Vault's). */
const LOANS_ALL: Address[] = VAULT_SETS.flatMap((s) => (s.loans ? [s.loans] : []));

/** Matches ClankVaultLoans.Status. */
export const LOAN_STATUS = { None: 0, Open: 1, Active: 2, Repaid: 3, Defaulted: 4, Cancelled: 5 } as const;

export type LoanView = {
  id: bigint;
  /** The loans contract this loan lives on. */
  loans: Address;
  borrower: Address;
  lender: Address;
  principal: bigint;
  repayment: bigint;
  duration: number; // seconds
  createdAt: number;
  deadline: number;
  status: number;
  paid: bigint;
  owed: bigint;
  position?: Position;
};

type RawLoan = {
  borrower: Address;
  collection: Address;
  assetId: bigint;
  principal: bigint;
  repayment: bigint;
  duration: bigint;
  createdAt: bigint;
  deadline: bigint;
  status: number;
  lender: Address;
  paid: bigint;
  baseWithdrawn: bigint;
};

/** Every open (requested) and active (funded) loan, with its collateral resolved; refreshed every 20 s. */
export function useLiveLoans() {
  const { data: idLists, isLoading: idsLoading } = useReadContracts({
    allowFailure: true,
    contracts: LOANS_ALL.map(
      (c) => ({ address: c, abi: loansAbi, functionName: "liveLoans", args: [0n, 300n], chainId: appChain.id }) as const,
    ),
    query: { enabled: LOANS_ALL.length > 0, refetchInterval: 20_000 },
  });
  const list = useMemo(
    () =>
      LOANS_ALL.flatMap((loans, i) => ((idLists?.[i]?.result as readonly bigint[] | undefined) ?? []).map((id) => ({ loans, id }))),
    [idLists],
  );
  const { data: rawData, isLoading } = useReadContracts({
    allowFailure: false,
    contracts: list.map(
      (r) => ({ address: r.loans, abi: loansAbi, functionName: "getLoan", args: [r.id], chainId: appChain.id }) as const,
    ),
    query: { enabled: list.length > 0, refetchInterval: 20_000 },
  });
  const raw = rawData as RawLoan[] | undefined;
  const positions = usePositions(raw);

  const loans = useMemo<LoanView[]>(
    () =>
      (raw ?? []).map((r, i) => {
        const status = Number(r.status);
        return {
          id: list[i].id,
          loans: list[i].loans,
          borrower: r.borrower,
          lender: r.lender,
          principal: r.principal,
          repayment: r.repayment,
          duration: Number(r.duration),
          createdAt: Number(r.createdAt),
          deadline: Number(r.deadline),
          status,
          paid: r.paid,
          owed: status === LOAN_STATUS.Active && r.repayment > r.paid ? r.repayment - r.paid : 0n,
          position: positions[i],
        };
      }),
    [raw, list, positions],
  );
  return { loans, isLoading: LOANS_ALL.length > 0 && (idsLoading || (isLoading && list.length > 0)) };
}

/** Interest as a percent of principal, and annualised (simple). */
export function loanRates(principal: bigint, repayment: bigint, durationSec: number) {
  if (principal === 0n) return { pct: 0, apr: 0 };
  const pct = Number(((repayment - principal) * 1_000_000n) / principal) / 10_000;
  const apr = durationSec > 0 ? (pct * 365 * 86_400) / durationSec : 0;
  return { pct, apr };
}

/** Lender's take on a fully repaid loan: repayment minus 10% of the interest. */
export const lenderGets = (principal: bigint, repayment: bigint) => repayment - ((repayment - principal) * 1_000n) / 10_000n;

export const days = (sec: number) => Math.round(sec / 86_400);
