import { useEffect, useState } from "react";
import { chainName } from "./chain";
import { ConnectButton } from "./components/ConnectButton";
import { Home } from "./components/Home";
import { Launch } from "./components/Launch";
import { LockTokens } from "./components/LockTokens";
import { MyVault } from "./components/MyVault";
import { How } from "./components/How";
import { Ticker } from "./components/Ticker";
import { TokenAddress } from "./components/TokenAddress";
import { VaultPage } from "./components/VaultPage";
import { StuckChecker } from "./components/StuckChecker";
import { Market } from "./components/Market";
import { SellStream } from "./components/Sell";
import { ChainSwitch } from "./components/ChainSwitch";
import { BankrLockPage, BankrPage } from "./components/Bankr";
import { BANKR_VAULT } from "./contracts";

function useHash() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => {
      setHash(window.location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash.replace(/^#\/?/, "").split("?")[0];
}

const icon = (d: React.ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);

const NAV = [
  {
    href: "#/",
    key: "",
    label: "Feed",
    icon: icon(
      <>
        <rect x="3" y="3" width="7" height="7" rx="2" />
        <rect x="14" y="3" width="7" height="7" rx="2" />
        <rect x="3" y="14" width="7" height="7" rx="2" />
        <rect x="14" y="14" width="7" height="7" rx="2" />
      </>,
    ),
  },
  { href: "#/launch", key: "launch", label: "Launch", icon: icon(<path d="M12 5v14M5 12h14" />) },
  {
    href: "#/lock",
    key: "lock",
    label: "Lock",
    icon: icon(
      <>
        <rect x="4" y="10" width="16" height="11" rx="3" />
        <path d="M8 10V7a4 4 0 0 1 8 0v3" />
      </>,
    ),
  },
  {
    href: "#/market",
    key: "market",
    label: "Market",
    icon: icon(
      <>
        <path d="M4 7h16l-1.5 11a2 2 0 0 1-2 1.7H7.5a2 2 0 0 1-2-1.7z" />
        <path d="M9 7V5a3 3 0 0 1 6 0v2" />
      </>,
    ),
  },
  ...(BANKR_VAULT ? [{ href: "#/bankr", key: "bankr", label: "Bankr", tab: false, icon: null }] : []),
  {
    href: "#/vault",
    key: "vault",
    label: "My vault",
    icon: icon(
      <>
        <path d="M3 7h18v12H3z" />
        <path d="M16 13h2M3 7l3-3h12l3 3" />
      </>,
    ),
  },
  {
    href: "#/stuck",
    key: "stuck",
    label: "Stuck ETH",
    tab: false,
    icon: null,
  },
  {
    href: "#/how",
    key: "how",
    label: "How it works",
    icon: icon(
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01" />
      </>,
    ),
  },
];

export function App() {
  const route = useHash();
  const [section, param = ""] = route.split("/");
  const current = section ?? "";

  let page: React.ReactNode;
  if (section === "launch") page = <Launch />;
  else if (section === "lock") page = <LockTokens />;
  else if (section === "vault") page = <MyVault />;
  else if (section === "how") page = <How />;
  else if (section === "v") page = <VaultPage rawId={param} />;
  else if (section === "stuck") page = <StuckChecker />;
  else if (section === "bankr") page = <BankrPage />;
  else if (section === "b") page = <BankrLockPage rawId={param} />;
  else if (section === "market") page = param === "sell" ? <SellStream /> : <Market tab={param === "loans" ? "loans" : "sale"} />;
  else page = <Home />;

  return (
    <>
      <Ticker />
      <header className="topbar">
        <div className="wrap">
          <a className="brand" href="#/">
            <img src="/favicon.svg?v=2" alt="" width={34} height={34} />
            <span className="brand-name">clank vault</span>
          </a>
          <nav className="nav-main" aria-label="Pages">
            {NAV.map((n) => (
              <a key={n.key} href={n.href} className={current === n.key ? "on" : ""} aria-current={current === n.key ? "page" : undefined}>
                {n.label}
              </a>
            ))}
          </nav>
          <div className="top-right">
            <ChainSwitch />
            <a className="btn hide-sm" href="#/launch">
              Launch a coin
            </a>
            <ConnectButton compact />
          </div>
        </div>
      </header>
      <nav className="nav-tabs" aria-label="Pages">
        {NAV.filter((n) => n.tab !== false).map((n) => (
          <a key={n.key} href={n.href} className={current === n.key ? "on" : ""} aria-current={current === n.key ? "page" : undefined}>
            {n.icon}
            {n.key === "vault" ? "Vault" : n.key === "how" ? "How" : n.label}
          </a>
        ))}
      </nav>
      <main className="wrap" key={route}>
        {page}
      </main>
      <footer className="footer">
        <div className="wrap">
          <div className="foot-big" aria-hidden>
            Lock. <span>Earn.</span> Repeat.
          </div>
          <div className="foot-row">
            <span>clank vault · {chainName} · built on Clanker v5</span>
            <TokenAddress compact />
            <span>0% vault fee</span>
          </div>
        </div>
      </footer>
    </>
  );
}
