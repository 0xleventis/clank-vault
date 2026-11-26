/** Coin image upload: resize in the browser, then POST the bytes to /api/upload (Vercel Blob). */

export const ACCEPTED = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
const MAX_INPUT_BYTES = 15_000_000; // what we'll read from disk
const MAX_UPLOAD_BYTES = 1_000_000; // what the API accepts
const SIZE = 512; // longest side after resizing

/** Small GIFs are uploaded as-is (keeps animation); everything else is re-encoded to a 512 px WebP/PNG. */
async function prepare(file: File): Promise<Blob> {
  if (!(ACCEPTED as readonly string[]).includes(file.type)) throw new Error("Use a PNG, JPG, WebP or GIF image.");
  if (file.size > MAX_INPUT_BYTES) throw new Error("That file is too big (15 MB max).");
  if (file.type === "image/gif" && file.size <= MAX_UPLOAD_BYTES) return file;

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Couldn't read that image.");
  }
  const scale = Math.min(1, SIZE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Your browser can't resize images.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  const encode = (type: string, quality?: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  // Browsers without WebP encoding fall back to PNG (toBlob then returns image/png).
  for (const q of [0.9, 0.8, 0.65]) {
    const blob = await encode("image/webp", q);
    if (blob && blob.size <= MAX_UPLOAD_BYTES) return blob;
  }
  const png = await encode("image/png");
  if (png && png.size <= MAX_UPLOAD_BYTES) return png;
  throw new Error("Couldn't shrink that image under 1 MB.");
}

export async function uploadImage(file: File): Promise<string> {
  const body = await prepare(file);
  const res = await fetch("/api/upload", { method: "POST", headers: { "content-type": body.type }, body });
  let data: { url?: string; error?: string } = {};
  try {
    data = await res.json();
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok || !data.url) throw new Error(data.error ?? `Upload failed (${res.status}).`);
  if (!/^https:\/\//.test(data.url)) throw new Error("Upload returned an unexpected URL.");
  return data.url;
}
