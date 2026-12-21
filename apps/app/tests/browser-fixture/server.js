// Local-only, disposable fixture. Never expose this server to a network.
const port = Number(process.env.FIXTURE_PORT || 18100);
const mediaDir = process.env.FIXTURE_MEDIA_DIR;
if (!mediaDir) throw new Error("Set FIXTURE_MEDIA_DIR to the generated media directory");
const origin = `http://127.0.0.1:${port}`;
const clients = new Set();
let session = null;
let nextId = 4;
const video = (id, title, status) => ({
  id, title, status, sourceKey: `source/${id}`, hlsKey: "media/master.m3u8", thumbnailKey: "media/thumbnail.jpg",
  fileSize: 100000, thumbnailTimestamp: 0, maxQuality: "360", duration: 12, error: null,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  playback: { masterUrl: `${origin}/media/master.m3u8`, thumbnailUrl: `${origin}/media/thumbnail.jpg` },
});
const videos = new Map([[1, video(1, "Fixture ready", "ready")], [2, video(2, "Fixture job A", "processing")], [3, video(3, "Fixture job B", "processing")]]);
const multipartUploads = new Map();
const abortedUploads = new Map();
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Expose-Headers": "ETag" };
const json = (body, status = 200) => Response.json(body, { status, headers: cors });
const server = Bun.serve({ hostname: "127.0.0.1", port, async fetch(req) {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (url.pathname === "/redis" && req.method === "POST") {
    if (req.headers.get("authorization") !== "Bearer fixture-redis-token") return json({ error: "unauthorized" }, 401);
    const args = await req.json();
    if (args[0] === "SET") { session = { token: args[2], expires: Date.now() + args[4] * 1000 }; return json({ result: "OK" }); }
    if (session && session.expires <= Date.now()) session = null;
    if (args[0] === "GET") return json({ result: session?.token ?? null });
    if (args[0] === "EVAL") { const matches = session?.token === args[4]; if (matches) session = null; return json({ result: matches ? 1 : 0 }); }
    return json({ error: "unsupported command" }, 400);
  }
  if (url.pathname === "/api/v1/sse/videos/progress") {
    let controller;
    const stream = new ReadableStream({ start(c) { controller = c; clients.add(c); c.enqueue(new TextEncoder().encode(": connected\n\n")); }, cancel() { clients.delete(controller); } });
    return new Response(stream, { headers: { ...cors, "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } });
  }
  if (url.pathname === "/control" && req.method === "POST") {
    const { id, status, percent = 0, persist = false, disconnect = false } = await req.json();
    if (disconnect) { for (const c of clients) { try { c.close(); } catch {} } clients.clear(); return json({ ok: true }); }
    if (!videos.has(Number(id)) || !["processing", "finishing", "ready", "failed"].includes(status)) return json({ error: "invalid event" }, 400);
    if (persist) { const v = videos.get(Number(id)); v.status = status; v.error = status === "failed" ? "Fixture failure" : null; }
    const data = new TextEncoder().encode(`data: ${JSON.stringify({ id: Number(id), status, percent, updatedAt: new Date().toISOString() })}\n\n`);
    for (const c of clients) { try { c.enqueue(data); } catch { clients.delete(c); } }
    return json({ ok: true, clients: clients.size });
  }
  if (url.pathname.startsWith("/media/")) {
    const name = url.pathname.slice(7);
    if (!/^(master\.m3u8|stream\.m3u8|segment\d+\.ts|thumbnail\.jpg)$/.test(name)) return new Response(null, { status: 404 });
    const file = Bun.file(`${mediaDir}/${name}`);
    if (!(await file.exists())) return new Response(null, { status: 404 });
    const type = name.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : name.endsWith(".ts") ? "video/mp2t" : "image/jpeg";
    return new Response(file, { headers: { ...cors, "Content-Type": type } });
  }
  if (url.pathname === "/api/v1/videos" && req.method === "GET") return json({ data: [...videos.values()], meta: { page: 1, limit: 100, total: videos.size, totalPages: 1 } });
  if (url.pathname.startsWith("/api/v1/videos") && !["GET", "HEAD"].includes(req.method) &&
      req.headers.get("authorization") !== "Bearer fixture-operator-token")
    return json({ error: "Unauthorized" }, 401);
  if (url.pathname === "/api/v1/videos/multipart" && req.method === "POST") {
    const input = await req.json();
    const v = video(nextId++, input.filename, "uploading");
    const uploadId = `upload-${v.id}`;
    const chunkSize = 10 * 1024 * 1024;
    const totalParts = Math.ceil(input.fileSize / chunkSize);
    videos.set(v.id, v);
    multipartUploads.set(uploadId, { id: v.id, totalParts, parts: new Map(), complete: false });
    return json({ ...v, upload: {
      key: v.sourceKey, uploadId, chunkSize, totalParts, expiresIn: 3600,
      presignPartUrls: Array.from({ length: totalParts }, (_, i) => `${origin}/storage/${v.id}/parts/${i + 1}`),
    } });
  }
  const multipart = url.pathname.match(/^\/api\/v1\/videos\/(\d+)\/multipart\/(parts\/presign|complete|abort)$/);
  if (multipart && req.method === "POST") {
    const id = Number(multipart[1]);
    const body = await req.json();
    const upload = multipartUploads.get(body.uploadId);
    if (!upload || upload.id !== id) {
      if (multipart[2] === "abort" && abortedUploads.get(body.uploadId) === id)
        return json({ id, aborted: true, alreadyAborted: true });
      return json({ error: "Invalid upload session." }, 400);
    }
    if (multipart[2] === "parts/presign") {
      if (upload.complete || body.partNumbers.some((n) => !Number.isInteger(n) || n < 1 || n > upload.totalParts))
        return json({ error: "Invalid part number." }, 400);
      return json({ key: videos.get(id).sourceKey, expiresIn: 3600, parts: body.partNumbers.map((partNumber) => ({
        partNumber, presignUrl: `${origin}/storage/${id}/parts/${partNumber}`,
      })) });
    }
    if (multipart[2] === "abort") {
      if (upload.complete) return json({ error: "The upload is already complete." }, 409);
      multipartUploads.delete(body.uploadId);
      abortedUploads.set(body.uploadId, id);
      videos.delete(id);
      return json({ id, aborted: true, alreadyAborted: false });
    }
    if (body.parts.length !== upload.totalParts || new Set(body.parts.map(({ partNumber }) => partNumber)).size !== upload.totalParts ||
        body.parts.some(({ partNumber, etag }) => upload.parts.get(partNumber) !== etag))
      return json({ error: "Invalid upload parts." }, 400);
    upload.complete = true;
    return json({ video: videos.get(id) });
  }
  const part = url.pathname.match(/^\/storage\/(\d+)\/parts\/(\d+)$/);
  if (part && req.method === "PUT") {
    const id = Number(part[1]), partNumber = Number(part[2]);
    const upload = [...multipartUploads.values()].find((entry) => entry.id === id);
    if (!upload || upload.complete || partNumber < 1 || partNumber > upload.totalParts)
      return new Response(null, { status: 404, headers: cors });
    await req.arrayBuffer();
    const etag = `"fixture-${id}-${partNumber}"`;
    upload.parts.set(partNumber, etag);
    return new Response(null, { headers: { ...cors, ETag: etag } });
  }
  if (url.pathname === "/api/v1/videos/presign" && req.method === "POST") {
    const input = await req.json(); const v = video(nextId++, input.filename, "uploading"); videos.set(v.id, v);
    return json({ ...v, upload: { key: String(v.id), method: "PUT", presignUrl: `${origin}/storage/${v.id}`, expiresAt: "2099-01-01T00:00:00Z" } });
  }
  if (/^\/storage\/\d+$/.test(url.pathname) && req.method === "PUT") { await req.arrayBuffer(); return new Response(null, { headers: cors }); }
  const match = url.pathname.match(/^\/api\/v1\/videos\/(\d+)(\/complete)?$/);
  if (match) {
    const id = Number(match[1]); const v = videos.get(id); if (!v) return json({ message: "Not found" }, 404);
    if (req.method === "GET") return json(v);
    if (req.method === "DELETE") { videos.delete(id); return json({ id, message: "deleted" }); }
    if (req.method === "POST" && match[2]) { v.status = "processing"; return json(v); }
  }
  return json({ message: "Not found" }, 404);
} });
console.log(`Fixture backend listening at ${server.url.origin}`);
