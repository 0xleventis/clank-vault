import { useState } from "react";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import { appChain } from "../chain";
import { shortAddress } from "../lib/format";

export function ConnectButton({ compact }: { compact?: boolean }) {
  const { address, isConnected } = useAccount();
  const { connectors, connect, isPending, error } = useConnect();
  const { disconnect } = useDisconnect();
  const [open, setOpen] = useState(false);

  if (isConnected && address) {
    if (!compact) return null;
    return (
      <div className="account">
        <a className="account-name mono" href="#/vault" title={address}>
          {shortAddress(address)}
        </a>
        <button className="btn btn-ghost btn-sm" onClick={() => disconnect()}>
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className="connect">
      <button className={`btn btn-primary${compact ? " btn-sm" : ""}`} onClick={() => setOpen((o) => !o)} disabled={isPending}>
        {isPending ? "Connecting…" : "Connect wallet"}
      </button>
      {open && (
        <div className="connect-menu" role="menu">
          {connectors.map((c) => (
            <button
              key={c.uid}
              className="connect-option"
              onClick={() => {
                connect({ connector: c, chainId: appChain.id });
                setOpen(false);
              }}
            >
              {c.name === "Injected" ? "Browser wallet" : c.name}
            </button>
          ))}
          {error && <p className="error small">{error.message.split("\n")[0]}</p>}
        </div>
      )}
    </div>
  );
}
