import type { ListResponse, PresignResponse, QualityLabel, Video } from "@/domain/video.types";
import { apiServer } from "@/lib/api-server";
import axios from "axios";

/** Parameter request GET /api/v1/videos */
export interface ListParams {
  page?: number;
  limit?: number;
  status?: Video["status"];
}

/** Body request POST /api/v1/videos/presign */
export interface PresignInput {
  filename: string;
  contentType: string;
  fileSize: number;
  /** Detik ke- frame yang dipakai jadi thumbnail. */
  thumbnailTimestamp: number;
}

/** Response DELETE /api/v1/videos/:id */
export interface DeleteResult {
  id: number;
  message: string;
  pendingCleanup?: boolean;
}

export function getApiErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as { message?: string; error?: string } | undefined;
    const msg = data?.message || data?.error;
    if (msg) return msg;
  }
  return err instanceof Error ? err.message : "Something went wrong.";
}

export async function listVideos(params: ListParams = {}): Promise<ListResponse> {
  const { data } = await apiServer.get<ListResponse>("/api/v1/videos", {
    params,
  });

  return data;
}

export async function getVideo(id: number): Promise<Video> {
  const { data } = await apiServer.get<Video>(`/api/v1/videos/${id}`);

  return data;
}

export async function presignUpload(input: PresignInput): Promise<PresignResponse> {
  const { data } = await apiServer.post<PresignResponse>("/api/v1/videos/presign", {
    filename: input.filename,
    fileType: "video",
    contentType: input.contentType,
    fileSize: input.fileSize,
    thumbnailTimestamp: input.thumbnailTimestamp,
  });
  return data;
}

export function isPresignRejected(err: unknown): boolean {
  return axios.isAxiosError(err) && (err.response?.status === 401 || err.response?.status === 403);
}

export async function putToPresign(
  presignUrl: string,
  file: File,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  await axios.put(presignUrl, file, {
    signal,
    headers: { "Content-Type": file.type },
    onUploadProgress: (e) => {
      if (e.total && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
    },
  });
}

export interface MultipartUpload {
  id: number;
  upload: { uploadId: string; chunkSize: number; totalParts: number; presignPartUrls: string[] };
}

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

export async function createMultipart(input: PresignInput): Promise<MultipartUpload> {
  const { data } = await apiServer.post<MultipartUpload>("/api/v1/videos/multipart", {
    ...input,
    fileType: "video",
  });
  return data;
}

export async function presignParts(id: number, uploadId: string, partNumbers: number[]) {
  const { data } = await apiServer.post<{ parts: { partNumber: number; presignUrl: string }[] }>(
    `/api/v1/videos/${id}/multipart/parts/presign`,
    { uploadId, partNumbers },
  );
  return data;
}

export async function completeMultipart(id: number, uploadId: string, parts: UploadedPart[]) {
  await apiServer.post(`/api/v1/videos/${id}/multipart/complete`, { uploadId, parts });
}

export async function abortMultipart(id: number, uploadId: string) {
  await apiServer.post(`/api/v1/videos/${id}/multipart/abort`, { uploadId });
}

export async function putPart(url: string, part: Blob, signal?: AbortSignal): Promise<string> {
  const response = await axios.put(url, part, { signal });
  const etag = response.headers.etag;
  if (typeof etag !== "string" || !etag) throw new Error("Storage did not expose the ETag header.");
  return etag;
}

export async function deleteVideo(id: number): Promise<DeleteResult> {
  const { data } = await apiServer.delete<DeleteResult>(`/api/v1/videos/${id}`);
  return data;
}

export async function uploadComplete(id: number): Promise<Video> {
  const { data } = await apiServer.post<Video>(`/api/v1/videos/${id}/complete`, {});
  return data;
}

export async function getMasterMaxQuality(masterUrl: string): Promise<QualityLabel | null> {
  const res = await fetch(masterUrl);
  const text = await res.text();
  let max = 0;
  for (const match of text.matchAll(/RESOLUTION=(\d{3,4})x(\d{3,4})/g)) {
    const height = Number(match[2]);
    if (height > max) max = height;
  }
  if (max >= 1080) return "1080";
  if (max >= 720) return "720";
  if (max >= 480) return "480";
  if (max >= 360) return "360";
  if (max >= 240) return "240";
  if (max >= 144) return "144";
  return null;
}
