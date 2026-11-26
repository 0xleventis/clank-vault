import { put } from "@vercel/blob";

/**
 * POST /api/upload: stores a coin image in the project's public Vercel Blob store and returns its URL.
 * The body is the raw image bytes; Content-Type must be png, jpeg, webp or gif. The browser resizes images
 * before upload, so 1 MB is plenty.
 */

const MAX_BYTES = 1_000_000;
const TYPES: Record<string, { ext: string; magic: (b: Uint8Array) => boolean }> = {
  "image/png": { ext: "png", magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  "image/jpeg": { ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/gif": { ext: "gif", magic: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 },
  "image/webp": {
    ext: "webp",
    magic: (b) =>
      b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
  },
};

// Best-effort rate limit per warm instance: 20 uploads per IP per hour.
const WINDOW_MS = 60 * 60 * 1000;
const LIMIT = 20;
const hits = new Map<string, number[]>();

function limited(ip: string) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > LIMIT;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

export async function POST(request: Request) {
  // Only our own pages may upload (stops other sites using this as free hosting from their visitors' browsers).
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host || new URL(origin).host !== host) return json(403, { error: "Uploads only from this site." });

  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (limited(ip)) return json(429, { error: "Too many uploads. Try again later." });

  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const spec = TYPES[type];
  if (!spec) return json(415, { error: "Use a PNG, JPG, WebP or GIF image." });

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES) return json(413, { error: "Image is too large (1 MB max)." });

  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0) return json(400, { error: "Empty upload." });
  if (bytes.length > MAX_BYTES) return json(413, { error: "Image is too large (1 MB max)." });
  if (!spec.magic(bytes)) return json(415, { error: "That file isn't a valid image." });

  try {
    const blob = await put(`coins/${crypto.randomUUID()}.${spec.ext}`, Buffer.from(bytes), {
      access: "public",
      contentType: type,
      addRandomSuffix: false,
      cacheControlMaxAge: 31_536_000,
    });
    return json(200, { url: blob.url });
  } catch {
    return json(502, { error: "Upload failed. Try again." });
  }
}

export function GET() {
  return json(405, { error: "POST an image." });
}
