import { useEffect, useState } from "react";
import { appChain } from "./chain";
import { ConnectButton } from "./components/ConnectButton";
import { Home } from "./components/Home";
import { Launch } from "./components/Launch";
import { LockTokens } from "./components/LockTokens";
import { MyVault } from "./components/MyVault";
import { How } from "./components/How";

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

const NAV = [
  { href: "#/", key: "", label: "Overview" },
  { href: "#/launch", key: "launch", label: "Launch" },
  { href: "#/lock", key: "lock", label: "Lock" },
  { href: "#/vault", key: "vault", label: "My vault" },
  { href: "#/how", key: "how", label: "How it works" },
];

export function App() {
  const route = useHash();
  const [section] = route.split("/");

  let page: React.ReactNode;
  if (section === "launch") page = <Launch />;
  else if (section === "lock") page = <LockTokens />;
  else if (section === "vault") page = <MyVault />;
  else if (section === "how") page = <How />;
  else page = <Home />;

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#/">
          <img className="brand-mark" src="/favicon.svg" alt="" width={30} height={30} />
          Clank Vault
        </a>
        <nav>
          {NAV.map((n) => (
            <a key={n.key} href={n.href} className={(section ?? "") === n.key ? "on" : ""}>
              {n.label}
            </a>
          ))}
        </nav>
        <ConnectButton compact />
      </header>
      <main key={section}>{page}</main>
      <footer className="footer">
        <span>Clank Vault · {appChain.name}</span>
        <span>Tokens launch on Clanker v5 · No admin keys · 0% vault fee</span>
      </footer>
    </>
  );
}
