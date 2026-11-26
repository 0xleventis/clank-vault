import { useRef, useState } from "react";
import { ACCEPTED, uploadImage } from "../lib/upload";
import { safeImage } from "../lib/locks";

/** Drag-and-drop / click-to-upload coin image, with "paste a link" as a fallback. Calls onChange with the URL. */
export function ImagePicker({ value, onChange }: { value: string; onChange: (url: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const [linkMode, setLinkMode] = useState(false);
  const preview = safeImage(value);

  async function handle(file: File | undefined) {
    if (!file) return;
    setError("");
    setBusy(true);
    try {
      onChange(await uploadImage(file));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="field">
      <div className="ftop">
        <span>Image</span>
        <button type="button" className="linkish" onClick={() => setLinkMode((m) => !m)}>
          {linkMode ? "Upload a file instead" : "Paste a link instead"}
        </button>
      </div>

      {linkMode ? (
        <input className="input" value={value} onChange={(e) => onChange(e.target.value)} placeholder="https://… or ipfs://…" />
      ) : (
        <div
          className={`drop${drag ? " drag" : ""}${preview ? " has" : ""}`}
          role="button"
          tabIndex={0}
          aria-busy={busy}
          onClick={() => !busy && input.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !busy) {
              e.preventDefault();
              input.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            if (!busy) handle(e.dataTransfer.files[0]);
          }}
        >
          {preview ? <img src={preview} alt="" referrerPolicy="no-referrer" /> : <span className="drop-icon" aria-hidden>↑</span>}
          <div className="drop-text">
            <b>{busy ? "Uploading…" : preview ? "Replace image" : "Upload an image"}</b>
            <span>{busy ? "Resizing and storing it" : "Drop a file or click. PNG, JPG, WebP or GIF."}</span>
          </div>
          {preview && !busy && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={(e) => {
                e.stopPropagation();
                onChange("");
              }}
            >
              Remove
            </button>
          )}
          <input
            ref={input}
            type="file"
            accept={ACCEPTED.join(",")}
            hidden
            onChange={(e) => handle(e.target.files?.[0])}
          />
        </div>
      )}
      {error && <span className="err-text">{error}</span>}
    </div>
  );
}
