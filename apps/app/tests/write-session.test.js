import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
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
process.env.OPERATOR_SESSION_REDIS_REST_URL = `${fixture.server.url.origin}/redis`;
process.env.OPERATOR_SESSION_REDIS_REST_TOKEN = "fixture-redis-token";
mock.module("server-only", () => ({}));
const actions = await import("@/features/videos/action");
const api = await import("@/features/videos/api");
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
    expect(
      fixture.redisRequests.some(
        (r) => r.args[0] === "SET" && r.args[3] === "EX" && r.args[4] === 60,
      ),
    ).toBe(true);
    expect(
      fixture.redisRequests.every((r) => r.authorization === "Bearer fixture-redis-token"),
    ).toBe(true);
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
  test("a new session revokes the previous token and stale logout does not revoke the new one", async () => {
    await actions.unlockSession("fixture-key");
    const oldToken = jar.get("write_session");
    await actions.unlockSession("fixture-key");
    const newToken = jar.get("write_session");
    jar.set("write_session", oldToken);
    await expect(actions.presignUploadAction(input)).rejects.toThrow();
    await actions.lockSession();
    jar.set("write_session", newToken);
    expect(await actions.isSessionUnlocked()).toBe(true);
    expect(fixture.redisRequests.some((r) => r.args[0] === "EVAL")).toBe(true);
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
