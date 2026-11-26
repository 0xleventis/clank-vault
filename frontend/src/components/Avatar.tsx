import { useState } from "react";
import { safeImage } from "../lib/locks";

/** Fallback coin art: a gradient picked from the ticker, so each coin keeps the same colors. */
const GRADIENTS = [
  ["#00c2a8", "#0057ff"],
  ["#ff9a3d", "#ffd23d"],
  ["#5b8cff", "#00d1ff"],
  ["#2bff9a", "#00a3ff"],
  ["#ffcf3d", "#ff5a1f"],
  ["#3dd9ff", "#2b4bff"],
  ["#c6ff3d", "#00b37a"],
  ["#a0a0ff", "#5f3dff"],
  ["#1f6bff", "#7ad7ff"],
  ["#3dffd2", "#3d7aff"],
];

function gradient(symbol: string) {
  let h = 0;
  for (const c of symbol) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const [a, b] = GRADIENTS[h % GRADIENTS.length];
  return `linear-gradient(135deg, ${a}, ${b})`;
}

export function Avatar({ image, symbol, size = 44 }: { image?: string; symbol: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  const src = safeImage(image);
  const clean = symbol.replace(/^\$/, "");
  const style = {
    width: size,
    height: size,
    borderRadius: Math.round(size * 0.18),
    "--av-font": `${Math.round(size * 0.4)}px`,
  } as React.CSSProperties;
  if (src && !broken)
    return (
      <img
        className="avatar"
        style={style}
        src={src}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    );
  return (
    <span className="avatar" style={{ ...style, background: gradient(clean || "?") }} aria-hidden>
      {(clean[0] ?? "?").toUpperCase()}
    </span>
  );
}
