"use server";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { IS_PRODUCTION, UPLOAD_KEY_TTL, UPLOAD_SECRET } from "@/config/config";
import { ListParams, PresignInput } from "@/features/videos/api";
import * as api from "@/features/videos/api";
import { issueSession, revokeSession, sessionMatches } from "@/lib/operator-session-store";

const COOKIE_NAME = "write_session";
const MAX_KEY_LENGTH = 256;
const sessionTTL = Number.isSafeInteger(UPLOAD_KEY_TTL) && UPLOAD_KEY_TTL > 0 ? UPLOAD_KEY_TTL : 3600;
async function requireSession() {
  if (!(await isSessionUnlocked())) throw new Error("Session expired or locked. Unlock access again.");
}

/**
 * Bandingkan `key` dengan `UPLOAD_SECRET`.
 *
 * Di-hash dulu supaya kedua buffer sama panjang — `timingSafeEqual` menolak
 * panjang berbeda dan perbandingan langsung membocorkan panjang secret.
 * `UPLOAD_SECRET` belum di-set → selalu gagal (fail closed).
 */
function isValidKey(key: string): boolean {
  if (!UPLOAD_SECRET) return false;

  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(key), digest(UPLOAD_SECRET));
}

export async function unlockSession(key: unknown): Promise<{ ok: boolean }> {
  if (
    typeof key !== "string" ||
    key.length === 0 ||
    key.length > MAX_KEY_LENGTH
  ) {
    return { ok: false };
  }
  if (!isValidKey(key)) return { ok: false };

  const store = await cookies();
  const token = `${Date.now() + sessionTTL * 1000}.${randomBytes(32).toString("hex")}`;
  await issueSession(token, sessionTTL);
  store.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: IS_PRODUCTION,
    path: "/",
    maxAge: sessionTTL,
  });

  return { ok: true };
}

/** Status gate awal — cookie httpOnly tidak bisa dibaca dari browser. */
export async function isSessionUnlocked(): Promise<boolean> {
  return (await getSessionStatus()).unlocked;
}

export async function getSessionStatus(): Promise<{ unlocked: boolean; remainingMs: number }> {
  const store = await cookies();
  const token = store.get(COOKIE_NAME)?.value;
  const match = token?.match(/^(\d+)\.[a-f0-9]{64}$/);
  const expiresAt = match ? Number(match[1]) : 0;
  if (!token || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return { unlocked: false, remainingMs: 0 };
  try {
    const matches = await sessionMatches(token);
    const remainingMs = Math.max(0, expiresAt - Date.now());
    return matches && remainingMs > 0 ? { unlocked: true, remainingMs } : { unlocked: false, remainingMs: 0 };
  } catch {
    return { unlocked: false, remainingMs: 0 };
  }
}

export async function lockSession(): Promise<{ revoked: boolean }> {
  const store = await cookies();
  const token = store.get(COOKIE_NAME)?.value;
  store.delete(COOKIE_NAME);
  try {
    if (token) await revokeSession(token);
    return { revoked: true };
  } catch {
    return { revoked: false };
  }
}

export async function listVideosAction(params: ListParams) {
  try {
    return api.listVideos(params);
  } catch (err) {
    throw err;
  }
}

export async function presignUploadAction(input: PresignInput) {
  await requireSession();
  try {
    return await api.presignUpload(input);
  } catch (err) {
    throw new Error(api.getApiErrorMessage(err));
  }
}

export async function createMultipartAction(input: PresignInput) {
  await requireSession();
  try {
    return await api.createMultipart(input);
  } catch (err) {
    throw new Error(api.getApiErrorMessage(err));
  }
}

export async function presignPartsAction(id: number, uploadId: string, partNumbers: number[]) {
  await requireSession();
  try {
    return await api.presignParts(id, uploadId, partNumbers);
  } catch (err) {
    throw new Error(api.getApiErrorMessage(err));
  }
}

export async function completeMultipartAction(id: number, uploadId: string, parts: api.UploadedPart[]) {
  await requireSession();
  try {
    await api.completeMultipart(id, uploadId, parts);
  } catch (err) {
    throw new Error(api.getApiErrorMessage(err));
  }
}

export async function abortMultipartAction(id: number, uploadId: string) {
  await requireSession();
  try {
    await api.abortMultipart(id, uploadId);
  } catch (err) {
    throw new Error(api.getApiErrorMessage(err));
  }
}

export async function getUploadLimitsAction() {
  const positive = (value: string | undefined, fallback: number) => {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : fallback;
  };
  return {
    threshold: positive(process.env.UPLOAD_MULTIPART_THRESHOLD, 100 * 1024 * 1024),
    maxSize: positive(process.env.UPLOAD_MULTIPART_MAX_SIZE, 1024 * 1024 * 1024),
    singleMaxSize: positive(process.env.UPLOAD_SINGLE_MAX_SIZE, 500 * 1024 * 1024),
  };
}

export async function uploadCompleteAction(id: number) {
  await requireSession();
  try {
    return await api.uploadComplete(id);
  } catch (err) {
    throw new Error(api.getApiErrorMessage(err));
  }
}

export async function deleteVideoAction(id: number): Promise<{ ok: true; pendingCleanup: boolean } | { ok: false; message: string }> {
  await requireSession();
  try {
    const result = await api.deleteVideo(id);
    return { ok: true, pendingCleanup: result.pendingCleanup === true };
  } catch (err) {
    return { ok: false, message: api.getApiErrorMessage(err) };
  }
}
