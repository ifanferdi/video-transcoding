"use client";

import { ThumbnailPicker } from "@/app/_components/thumbnail-picker";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { abortMultipartAction, completeMultipartAction, createMultipartAction, deleteVideoAction, getSessionStatus, getUploadLimitsAction, presignPartsAction, presignUploadAction, unlockSession, uploadCompleteAction } from "@/features/videos/action";
import { getApiErrorMessage, isPresignRejected, putPart, putToPresign, type MultipartUpload, type PresignInput, type UploadedPart } from "@/features/videos/api";
import type { PresignResponse } from "@/domain/video.types";
import { ACCEPTED_CONTENT_TYPES, uploadSchema } from "@/features/videos/schema";
import { formatBytes } from "@/lib/helper";
import { CloudUpload, FileVideo } from "lucide-react";
import { useRef, useState } from "react";

interface UploadDialogProps {
  onClose: () => void;
  onUploaded: () => void;
  unlocked: boolean;
  onUnlocked: () => void;
  onSessionExpired: () => void;
}

type Step = "idle" | "selected" | "uploading" | "finalizing" | "completion-failed";

export function UploadDialog({ onClose, onUploaded, unlocked, onUnlocked, onSessionExpired }: UploadDialogProps) {
  const [step, setStep] = useState<Step>("idle");
  const [file, setFile] = useState<File | null>(null);
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [thumbnailTimestamp, setThumbnailTimestamp] = useState(0);
  const [uploadedId, setUploadedId] = useState<number | null>(null);
  const [key, setKey] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [closing, setClosing] = useState(false);
  const [hasPendingUpload, setHasPendingUpload] = useState(false);
  const [multipartCompleting, setMultipartCompleting] = useState(false);
  const busy = step === "uploading" || step === "finalizing";
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const multipartRef = useRef<{ session: MultipartUpload; parts: UploadedPart[]; completing: boolean } | null>(null);
  const singleRef = useRef<PresignResponse | null>(null);
  const renewSingleRef = useRef(false);
  const closingRef = useRef(false);

  const refreshSessionAfterFailure = async () => {
    try {
      if (!(await getSessionStatus()).unlocked) onSessionExpired();
    } catch {
      onSessionExpired();
    }
  };

  const completeUpload = async (id: number) => {
    setStep("finalizing");
    setError(null);
    try {
      await uploadCompleteAction(id);
      onUploaded();
      onClose();
    } catch (err) {
      setError(getApiErrorMessage(err));
      await refreshSessionAfterFailure();
      setStep("completion-failed");
    }
  };

  const unlock = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setUnlocking(true);
    setError(null);
    try {
      if (!(await unlockSession(key)).ok) {
        setError("Kunci akses tidak sesuai. Coba lagi.");
        return;
      }
      setKey("");
      onUnlocked();
    } catch {
      setError("Akses belum dapat dibuka. Silakan coba lagi.");
    } finally {
      setUnlocking(false);
    }
  };

  const handleFile = (selected: File | null | undefined) => {
    if (!selected) return;
    const result = uploadSchema.safeParse({
      filename: selected.name,
      contentType: selected.type,
      fileSize: selected.size,
    });
    if (!result.success) {
      const issue = result.error.issues[0];
      setError(
        issue.path[0] === "fileSize"
          ? "Ukuran file tidak valid."
          : "Format tidak didukung. Gunakan MP4, WebM, QuickTime, atau Matroska.",
      );
      setStep("idle");
      setFile(null);
      setThumbnailTimestamp(0);
      return;
    }
    setError(null);
    setFile(selected);
    setThumbnailTimestamp(0);
    setStep("selected");
  };

  const closeDialog = async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    try {
      const state = multipartRef.current;
      // A lost completion response leaves the upload's state uncertain.
      if (state && !state.completing) {
        await abortMultipartAction(state.session.id, state.session.upload.uploadId);
        multipartRef.current = null;
        setHasPendingUpload(singleRef.current !== null);
        setMultipartCompleting(false);
      }
      if (singleRef.current) {
        const result = await deleteVideoAction(singleRef.current.id);
        if (!result.ok) throw new Error(result.message);
        singleRef.current = null;
        setHasPendingUpload(multipartRef.current !== null);
      }
      if (step === "completion-failed" || state?.completing) onUploaded();
      onClose();
    } catch (err) {
      setError(getApiErrorMessage(err));
      await refreshSessionAfterFailure();
    } finally {
      closingRef.current = false;
      setClosing(false);
    }
  };

  const uploadMultipart = async (file: File, input: PresignInput, signal: AbortSignal) => {
    const retrying = multipartRef.current !== null;
    const state = multipartRef.current ?? { session: await createMultipartAction(input), parts: [], completing: false };
    multipartRef.current = state;
    setHasPendingUpload(true);
    const { session, parts } = state;
    for (let index = parts.length; index < session.upload.totalParts; index++) {
      if (signal.aborted) throw new Error("Unggahan dibatalkan.");
      const partNumber = index + 1;
      let url = session.upload.presignPartUrls[index];
      if (!url || retrying) {
        const refreshed = await presignPartsAction(session.id, session.upload.uploadId, [partNumber]);
        url = refreshed.parts[0].presignUrl;
      }
      const start = index * session.upload.chunkSize;
      const etag = await putPart(url, file.slice(start, start + session.upload.chunkSize), signal);
      parts.push({ partNumber, etag });
      setPercent(Math.round((Math.min(start + session.upload.chunkSize, file.size) / file.size) * 100));
    }
    if (signal.aborted) throw new Error("Unggahan dibatalkan.");
    state.completing = true;
    setMultipartCompleting(true);
    setStep("finalizing");
    await completeMultipartAction(session.id, session.upload.uploadId, parts);
    multipartRef.current = null;
    setHasPendingUpload(singleRef.current !== null);
    setMultipartCompleting(false);
    return session.id;
  };

  const uploadSingle = async (file: File, input: PresignInput, signal: AbortSignal) => {
    if (singleRef.current && (renewSingleRef.current || Date.parse(singleRef.current.upload.expiresAt) <= Date.now())) {
      const result = await deleteVideoAction(singleRef.current.id);
      if (!result.ok) throw new Error(result.message);
      singleRef.current = null;
      setHasPendingUpload(multipartRef.current !== null);
      renewSingleRef.current = false;
    }
    const presign = singleRef.current ?? await presignUploadAction(input);
    singleRef.current = presign;
    setHasPendingUpload(true);
    if (signal.aborted) throw new Error("Unggahan dibatalkan.");
    try {
      await putToPresign(presign.upload.presignUrl, file, setPercent, signal);
    } catch (err) {
      if (isPresignRejected(err)) renewSingleRef.current = true;
      throw err;
    }
    singleRef.current = null;
    setHasPendingUpload(multipartRef.current !== null);
    return presign.id;
  };

  const startUpload = async () => {
    if (!file) return;
    const parsed = uploadSchema.safeParse({
      filename: file.name,
      contentType: file.type,
      fileSize: file.size,
      thumbnailTimestamp,
    });
    if (!parsed.success) {
      setError("Waktu thumbnail tidak valid.");
      return;
    }
    setStep("uploading");
    setError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const limits = await getUploadLimitsAction();
      if (controller.signal.aborted) throw new Error("Unggahan dibatalkan.");
      if (file.size > limits.maxSize) throw new Error(`Ukuran file melebihi batas ${formatBytes(limits.maxSize)}.`);
      const input = { filename: file.name, contentType: file.type, fileSize: file.size, thumbnailTimestamp: parsed.data.thumbnailTimestamp };
      const id = !singleRef.current && (file.size >= limits.threshold || file.size > limits.singleMaxSize || multipartRef.current)
        ? await uploadMultipart(file, input, controller.signal)
        : await uploadSingle(file, input, controller.signal);
      setPercent(100);
      setUploadedId(id);
      await completeUpload(id);
    } catch (err) {
      setError(getApiErrorMessage(err));
      await refreshSessionAfterFailure();
      setStep("selected");
    } finally {
      abortRef.current = null;
    }
  };

  return (
    <Dialog open onClose={() => void closeDialog()} title="Unggah video" className="max-w-xl" dismissible={!busy && !closing}>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        Pilih video, lalu tentukan gambar sampul sebelum mengunggah.
      </p>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED_CONTENT_TYPES.join(",")}
        aria-label="Pilih file video"
        className="hidden"
        onChange={(event) => {
          handleFile(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {step === "idle" && (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            handleFile(event.dataTransfer.files?.[0]);
          }}
          className={`mt-6 flex min-h-56 w-full cursor-pointer flex-col items-center justify-center gap-4 rounded-xl border border-dashed px-5 py-8 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${dragging ? "border-accent bg-accent/5" : "border-border bg-background hover:border-accent hover:bg-surface-hover"}`}
        >
          <span className="flex size-12 items-center justify-center rounded-xl border border-border bg-surface text-accent">
            <CloudUpload size={24} strokeWidth={1.5} aria-hidden="true" />
          </span>
          <span>
            <span className="block text-base font-semibold text-foreground">
              Tarik video ke sini
            </span>
            <span className="mt-1 block text-sm text-muted">atau klik untuk memilih file</span>
          </span>
          <span className="text-xs leading-relaxed text-muted">
            MP4, WebM, QuickTime, Matroska
          </span>
        </button>
      )}
      {step === "selected" && file && (
        <div className="mt-6">
          <div className="flex items-center gap-3 rounded-lg border border-border bg-background p-3">
            <FileVideo
              size={24}
              strokeWidth={1.5}
              className="shrink-0 text-accent"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground" title={file.name}>
                {file.name}
              </p>
              <p className="mt-0.5 text-xs text-muted">{formatBytes(file.size)}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => inputRef.current?.click()}
              disabled={hasPendingUpload}
            >
              Ganti
            </Button>
          </div>
          {hasPendingUpload ? (
            <p className="mt-4 text-sm text-muted">Waktu sampul tidak dapat diubah selama unggahan berlangsung.</p>
          ) : (
            <ThumbnailPicker
              key={`${file.name}-${file.size}-${file.lastModified}`}
              file={file}
              value={thumbnailTimestamp}
              onChange={setThumbnailTimestamp}
            />
          )}
        </div>
      )}
      {error && (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-status-failed-text/20 bg-status-failed-text/5 p-3 text-sm text-status-failed-text"
        >
          {error}
        </p>
      )}
      {step === "completion-failed" && (
        <p className="mt-4 text-sm text-muted">File sudah diunggah. Coba kembali menyiapkan pemrosesan tanpa mengunggah ulang. Jika ditutup, periksa statusnya di daftar video; pemrosesan mungkin sudah dimulai.</p>
      )}
      {step === "selected" && multipartCompleting && (
        <p className="mt-4 text-sm text-muted">Penyelesaian unggahan belum dapat dipastikan. Coba lagi, atau tutup dan periksa video di daftar; unggahan tidak akan dihapus otomatis.</p>
      )}
      {!unlocked && !busy && (
        <form onSubmit={unlock} className="mt-4 space-y-3">
          <label htmlFor="upload-unlock-key" className="block text-sm text-muted">Buka akses kembali untuk melanjutkan.</label>
          <Input id="upload-unlock-key" type="password" value={key} onChange={(event) => setKey(event.target.value)} autoComplete="off" disabled={unlocking || closing} required />
          <Button type="submit" disabled={unlocking || closing || !key.trim()}>{unlocking ? "Membuka akses…" : "Buka akses"}</Button>
        </form>
      )}
      {!busy && (
        <div className="mt-6 flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={() => void closeDialog()} disabled={closing}>
            {step === "completion-failed" || multipartCompleting ? "Tutup" : "Batal"}
          </Button>
          {step === "selected" && (
            <Button type="button" onClick={startUpload} disabled={!unlocked || closing}>
              Unggah video
            </Button>
          )}
          {step === "completion-failed" && uploadedId !== null && (
            <Button type="button" onClick={() => void completeUpload(uploadedId)} disabled={!unlocked || closing}>
              Coba siapkan pemrosesan lagi
            </Button>
          )}
        </div>
      )}
      {busy && (
        <div className="mt-6 space-y-5" aria-live="polite" aria-busy="true">
          <div className="rounded-xl border border-border bg-background p-4">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="font-medium text-foreground">
                {step === "finalizing" ? "File selesai diunggah" : "Mengunggah file…"}
              </span>
              <span className="tabular-nums text-foreground">{Math.round(percent)}%</span>
            </div>
            <div
              role="progressbar"
              aria-label="Progres unggah file"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(percent)}
              className="mt-3 h-2 overflow-hidden rounded-full bg-surface-hover"
            >
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-100 motion-reduce:transition-none"
                style={{ width: `${percent}%` }}
              />
            </div>
            <p className="mt-3 truncate text-xs text-muted">{file?.name}</p>
          </div>
          <div className="border-l-2 border-border pl-4">
            <p className="text-sm font-medium text-foreground">
              {step === "finalizing" ? "Menyiapkan pemrosesan…" : "Pemrosesan video"}
            </p>
            <p className="mt-1 text-sm leading-relaxed text-muted">
              Setelah unggahan diterima, video diproses di server. Statusnya dapat dipantau di
              daftar video.
            </p>
          </div>
          <p className="text-xs text-muted">Biarkan jendela ini terbuka hingga unggahan selesai.</p>
          {step === "uploading" && <Button type="button" variant="outline" onClick={() => abortRef.current?.abort()}>Hentikan unggahan</Button>}
        </div>
      )}
    </Dialog>
  );
}
