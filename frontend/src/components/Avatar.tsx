import { useState } from "react";
import { safeImage } from "../lib/locks";

export function Avatar({ image, symbol, size = 44 }: { image?: string; symbol: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  const src = safeImage(image);
  const style = { width: size, height: size };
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
    <span className="avatar" style={style}>
      {(symbol.replace(/^\$/, "")[0] ?? "?").toUpperCase()}
    </span>
  );
}
