import { CHAINS, MULTICHAIN, chainKey, switchAppChain, type ChainKey } from "../chain";

/** Base / Robinhood Chain picker. Switching reloads the page onto the other chain. */
export function ChainSwitch() {
  if (!MULTICHAIN || !chainKey) return null;
  return (
    <label className="chain-switch" title="Which chain to use">
      <span className="sr-only">Chain</span>
      <span className={`chain-dot ${chainKey}`} aria-hidden />
      <select value={chainKey} onChange={(e) => switchAppChain(e.target.value as ChainKey)}>
        {CHAINS.map((c) => (
          <option key={c.key} value={c.key}>
            {c.short}
          </option>
        ))}
      </select>
    </label>
  );
}
