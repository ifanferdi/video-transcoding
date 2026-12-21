import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { Agent } from "node:https";
import { createHmac } from "node:crypto";
import { startFixtureBackend } from "./fixture-backend";

const fixture = startFixtureBackend();
const jar = new Map();
mock.module("next/headers", () => ({
  cookies: async () => ({
    get: (name) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name, value) => jar.set(name, value),
    delete: (name) => jar.delete(name),
  }),
}));
mock.module("@/config/config", () => ({
  API_URL: fixture.server.url.origin,
  UPLOAD_SECRET: "fixture-key",
  UPLOAD_KEY_TTL: 60,
  IS_PRODUCTION: false,
}));
process.env.OPERATOR_TOKEN = "fixture-operator-token";
mock.module("server-only", () => ({}));
const actions = await import("@/features/videos/action");
const api = await import("@/features/videos/api");
const { apiServer } = await import("@/lib/api-server");
const input = {
  filename: "sample.mp4",
  contentType: "video/mp4",
  fileSize: 4,
  thumbnailTimestamp: 0,
};

beforeEach(() => {
  jar.clear();
  fixture.videos.clear();
  fixture.requests.length = 0;
  fixture.redisRequests.length = 0;
});
afterAll(() => fixture.server.stop(true));

describe("write sessions against isolated backend", () => {
  test("wrong key and forged cookie cannot start any write", async () => {
    expect(await actions.unlockSession("wrong")).toEqual({ ok: false });
    jar.set("write_session", "forged");
    await expect(actions.presignUploadAction(input)).rejects.toThrow();
    await expect(actions.uploadCompleteAction(1)).rejects.toThrow();
    await expect(actions.deleteVideoAction(1)).rejects.toThrow();
    expect(fixture.requests.filter((r) => r.path !== "/redis")).toHaveLength(0);
  });
  test("valid session uploads, completes, lists anonymously, and deletes", async () => {
    expect(await actions.unlockSession("fixture-key")).toEqual({ ok: true });
    const video = await actions.presignUploadAction(input);
    await api.putToPresign(
      video.upload.presignUrl,
      new File(["data"], "sample.mp4", { type: "video/mp4" }),
    );
    await actions.uploadCompleteAction(video.id);
    expect((await actions.listVideosAction({})).data[0].status).toBe("queued");
    await actions.deleteVideoAction(video.id);
    expect(fixture.videos.size).toBe(0);
    const put = fixture.requests.find((r) => r.path.startsWith("/storage/"));
    expect(put.headers.has("authorization")).toBe(false);
    expect(put.headers.has("cookie")).toBe(false);
    expect(fixture.requests.filter((r) => r.path.startsWith("/api/") && r.method !== "GET")
      .every((r) => r.headers.get("authorization") === "Bearer fixture-operator-token")).toBe(true);
    expect(fixture.redisRequests).toHaveLength(0);
  });
  test("write requests fail closed without an operator token and preserve conflict errors", async () => {
    await actions.unlockSession("fixture-key");
    delete process.env.OPERATOR_TOKEN;
    try {
      await expect(actions.presignUploadAction(input)).rejects.toThrow("OPERATOR_TOKEN");
    } finally {
      process.env.OPERATOR_TOKEN = "fixture-operator-token";
    }
    const video = await actions.presignUploadAction(input);
    fixture.videos.set(video.id, { ...video, status: "processing" });
    expect(await actions.deleteVideoAction(video.id)).toEqual({ ok: false, message: "Video is processing." });
  });
  test("production rejects HTTP write URLs without sending a request, but permits public GETs", async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await expect(apiServer.post("/api/v1/videos/presign", input)).rejects.toThrow("HTTPS");
      await expect(apiServer.post(`${fixture.server.url.origin}/api/v1/videos/presign`, input, {
        baseURL: "https://localhost",
      })).rejects.toThrow("HTTPS");
      expect(fixture.requests).toHaveLength(0);
      await apiServer.get("/api/v1/videos");
      expect(fixture.requests).toHaveLength(1);
      expect(fixture.requests[0].headers.has("authorization")).toBe(false);
      await api.putToPresign(`${fixture.server.url.origin}/storage/1`, new File(["data"], "sample.mp4"));
      expect(fixture.requests[1].method).toBe("PUT");
      expect(fixture.requests[1].headers.has("authorization")).toBe(false);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
  test("production sends HTTPS writes but never follows redirects", async () => {
    const key = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgNV0MDunNRdbceIBt
JboFCXwrgeF0mdDLbOjNp19GWNGhRANCAAQNKCZ6ENt0igzEoFACVsNYXoFTHNAQ
YkWTDWz9DOqtfyinoncTYbaN5rfVxv+3UfZp3uU0i6WFJz/b12vvbblb
-----END PRIVATE KEY-----`;
    const cert = `-----BEGIN CERTIFICATE-----
MIIBeTCCAR6gAwIBAgIUYoUAwq9mkV9PdqwQWQOM7IRV17wwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIyMTA2MTgyNloXDTM2MTIxODA2
MTgyNlowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0CAQYIKoZIzj0D
AQcDQgAEDSgmehDbdIoMxKBQAlbDWF6BUxzQEGJFkw1s/QzqrX8op6J3E2G2jea3
1cb/t1H2ad7lNIulhSc/29dr7225W6NOMEwwHQYDVR0OBBYEFJkeQT66A4+EPJGJ
ZToDcInV0krmMA8GA1UdEwEB/wQFMAMBAf8wGgYDVR0RBBMwEYIJbG9jYWxob3N0
hwR/AAABMAoGCCqGSM49BAMCA0kAMEYCIQDYvzz0Xdzo4RtLG+WtQLm7PZ1oOZm4
H7VWlXdfcyEEEQIhALdgFog9eOhUbzuvuqBDCziqb20/gjEfyd+HgtqK577T
-----END CERTIFICATE-----`;
    const received = [];
    const secure = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      tls: { key, cert },
      fetch(req) {
        received.push({ path: new URL(req.url).pathname, authorization: req.headers.get("authorization") });
        if (new URL(req.url).pathname === "/redirect") {
          return new Response(null, { status: 307, headers: { location: `${fixture.server.url.origin}/api/v1/videos/presign` } });
        }
        return Response.json({ ok: true });
      },
    });
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const config = { baseURL: secure.url.origin, httpsAgent: new Agent({ rejectUnauthorized: false }) };
      expect((await apiServer.post("/write", {}, config)).data).toEqual({ ok: true });
      await expect(apiServer.post("/redirect", {}, config)).rejects.toMatchObject({ response: { status: 307 } });
      expect(received).toEqual([
        { path: "/write", authorization: "Bearer fixture-operator-token" },
        { path: "/redirect", authorization: "Bearer fixture-operator-token" },
      ]);
      expect(fixture.requests).toHaveLength(0);
    } finally {
      process.env.NODE_ENV = previous;
      secure.stop(true);
    }
  });
  test("only storage authorization failures require a new single-part presign", () => {
    expect(api.isPresignRejected({ isAxiosError: true, response: { status: 403 } })).toBe(true);
    expect(api.isPresignRejected({ isAxiosError: true, response: { status: 401 } })).toBe(true);
    expect(api.isPresignRejected({ isAxiosError: true, response: { status: 500 } })).toBe(false);
    expect(api.isPresignRejected(new Error("network error"))).toBe(false);
  });
  test("multipart presigns, uploads parts, completes, and can abort", async () => {
    await actions.unlockSession("fixture-key");
    const video = await actions.createMultipartAction(input);
    const first = await api.putPart(video.upload.presignPartUrls[0], new Blob(["da"]));
    const refreshed = await actions.presignPartsAction(video.id, video.upload.uploadId, [2]);
    const second = await api.putPart(refreshed.parts[0].presignUrl, new Blob(["ta"]));
    await actions.completeMultipartAction(video.id, video.upload.uploadId, [
      { partNumber: 1, etag: first }, { partNumber: 2, etag: second },
    ]);
    await actions.uploadCompleteAction(video.id);
    const abandoned = await actions.createMultipartAction(input);
    await actions.abortMultipartAction(abandoned.id, abandoned.upload.uploadId);
    expect(fixture.videos.has(abandoned.id)).toBe(false);
    expect(fixture.requests.filter((r) => r.path.startsWith("/storage/"))
      .every((r) => !r.headers.has("authorization"))).toBe(true);
  });
  test("tampered session is rejected and lock clears the current browser cookie", async () => {
    await actions.unlockSession("fixture-key");
    const token = jar.get("write_session");
    jar.set("write_session", token.replace(/^v1\.(\d)/, (_, digit) => `v1.${digit === "1" ? "2" : "1"}`));
    await expect(actions.presignUploadAction(input)).rejects.toThrow();
    const payload = token.slice(0, token.lastIndexOf("."));
    jar.set("write_session", `${payload}.${"0".repeat(64)}`);
    await expect(actions.presignUploadAction(input)).rejects.toThrow();
    const otherSignature = createHmac("sha256", "different-secret").update(`operator-session:${payload}`).digest("hex");
    jar.set("write_session", `${payload}.${otherSignature}`);
    await expect(actions.presignUploadAction(input)).rejects.toThrow();
    jar.set("write_session", token);
    expect(await actions.isSessionUnlocked()).toBe(true);
    await actions.lockSession();
    expect(await actions.isSessionUnlocked()).toBe(false);
    jar.set("write_session", token);
    expect(await actions.isSessionUnlocked()).toBe(true);
    expect(fixture.redisRequests).toHaveLength(0);
  });
  test("locked and expired sessions cannot write", async () => {
    await actions.unlockSession("fixture-key");
    await actions.lockSession();
    await expect(actions.deleteVideoAction(1)).rejects.toThrow();
    await actions.unlockSession("fixture-key");
    const now = Date.now;
    Date.now = () => now() + 61000;
    try {
      await expect(actions.presignUploadAction(input)).rejects.toThrow();
      await expect(actions.uploadCompleteAction(1)).rejects.toThrow();
      await expect(actions.deleteVideoAction(1)).rejects.toThrow();
      expect(fixture.requests.filter((r) => r.path !== "/redis")).toHaveLength(0);
    } finally {
      Date.now = now;
    }
  });
});
