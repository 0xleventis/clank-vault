import { useRef, useState } from "react";
import { VAULT_TOKEN, VAULT_TOKEN_URL } from "../contracts";
import { shortAddress } from "../lib/format";

/** The $VAULT contract address with Copy and a Basescan link. `compact` shortens it (for the footer). */
export function TokenAddress({ compact }: { compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const text = useRef<HTMLElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(VAULT_TOKEN);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked: select the address so it can be copied by hand.
      const el = text.current;
      if (el) window.getSelection()?.selectAllChildren(el);
    }
  }

  if (compact)
    return (
      <span className="ca-mini">
        $VAULT{" "}
        <button type="button" onClick={copy} title={`Copy ${VAULT_TOKEN}`}>
          <code ref={text}>{copied ? "Copied" : shortAddress(VAULT_TOKEN)}</code>
        </button>
      </span>
    );

  return (
    <div className="ca">
      <span className="ca-label">$VAULT</span>
      <code className="ca-addr" ref={text} title={VAULT_TOKEN}>
        {VAULT_TOKEN}
      </code>
      <div className="ca-acts">
        <button type="button" className="btn btn-sm" onClick={copy} aria-live="polite">
          {copied ? "Copied" : "Copy"}
        </button>
        <a className="btn btn-sm" href={VAULT_TOKEN_URL} target="_blank" rel="noreferrer">
          Basescan ↗
        </a>
      </div>
    </div>
  );
}
