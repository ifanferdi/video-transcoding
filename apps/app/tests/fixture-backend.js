/** In-memory backend, bound to an ephemeral loopback port for each test run. */
export function startFixtureBackend() {
  const videos = new Map();
  const requests = [];
  let nextId = 1;
  let session = null;
  const redisRequests = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      requests.push({ method: req.method, path: url.pathname, headers: req.headers });
      if (url.pathname === "/redis" && req.method === "POST") {
        const args = await req.json();
        redisRequests.push({ args, authorization: req.headers.get("authorization") });
        if (req.headers.get("authorization") !== "Bearer fixture-redis-token")
          return new Response(null, { status: 401 });
        if (args[0] === "SET") {
          session = args[2];
          return Response.json({ result: "OK" });
        }
        if (args[0] === "GET") return Response.json({ result: session });
        if (args[0] === "EVAL") {
          const matches = session === args[4];
          if (matches) session = null;
          return Response.json({ result: matches ? 1 : 0 });
        }
        return Response.json({ error: "unknown command" });
      }
      if (url.pathname === "/api/v1/videos" && req.method === "GET")
        return Response.json({
          data: [...videos.values()],
          meta: { page: 1, limit: 20, total: videos.size, totalPages: 1 },
        });
      if (url.pathname.startsWith("/api/v1/videos") && req.method !== "GET" &&
          req.headers.get("authorization") !== "Bearer fixture-operator-token")
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      if (url.pathname === "/api/v1/videos/multipart" && req.method === "POST") {
        const input = await req.json();
        const id = nextId++;
        const video = { id, title: input.filename, status: "uploading" };
        videos.set(id, video);
        return Response.json({ ...video, upload: {
          uploadId: `upload-${id}`, chunkSize: 2, totalParts: 2,
          presignPartUrls: [`${url.origin}/storage/${id}/1`, `${url.origin}/storage/${id}/2`],
        } });
      }
      const multipart = url.pathname.match(/^\/api\/v1\/videos\/(\d+)\/multipart\/(parts\/presign|complete|abort)$/);
      if (multipart && req.method === "POST") {
        const id = Number(multipart[1]);
        const body = await req.json();
        if (multipart[2] === "parts/presign")
          return Response.json({ parts: body.partNumbers.map((partNumber) => ({
            partNumber, presignUrl: `${url.origin}/storage/${id}/${partNumber}`,
          })) });
        if (multipart[2] === "abort") videos.delete(id);
        return Response.json({ ok: true });
      }
      if (/^\/storage\/\d+\/\d+$/.test(url.pathname) && req.method === "PUT") {
        await req.arrayBuffer();
        return new Response(null, { headers: { ETag: '"part-etag"' } });
      }
      if (url.pathname === "/api/v1/videos/presign" && req.method === "POST") {
        const input = await req.json();
        const id = nextId++;
        const video = { id, title: input.filename, status: "uploading" };
        videos.set(id, video);
        return Response.json({
          ...video,
          upload: {
            key: String(id),
            method: "PUT",
            presignUrl: `${url.origin}/storage/${id}`,
            expiresAt: "2099-01-01",
          },
        });
      }
      const storage = url.pathname.match(/^\/storage\/(\d+)$/);
      if (storage && req.method === "PUT") {
        await req.arrayBuffer();
        return new Response(null, { status: 200 });
      }
      const match = url.pathname.match(/^\/api\/v1\/videos\/(\d+)(\/complete)?$/);
      if (match) {
        const id = Number(match[1]);
        if (!videos.has(id)) return new Response(null, { status: 404 });
        if (req.method === "POST" && match[2]) {
          const video = { ...videos.get(id), status: "queued" };
          videos.set(id, video);
          return Response.json(video);
        }
        if (req.method === "DELETE" && !match[2]) {
          if (videos.get(id).status === "processing")
            return Response.json({ error: "Video is processing." }, { status: 409 });
          videos.delete(id);
          return Response.json({ id, message: "deleted" });
        }
      }
      return new Response(null, { status: 404 });
    },
  });
  return { server, videos, requests, redisRequests };
}
