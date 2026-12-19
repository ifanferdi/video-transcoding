"use client";

import { ThumbnailPicker } from "@/app/_components/thumbnail-picker";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { UPLOAD_SINGLE_MAX_SIZE } from "@/config/config";
import { presignUploadAction, uploadCompleteAction } from "@/features/videos/action";
import { getApiErrorMessage, putToPresign } from "@/features/videos/api";
import { ACCEPTED_CONTENT_TYPES, uploadSchema } from "@/features/videos/schema";
import { formatBytes } from "@/lib/helper";
import { CloudUpload, FileVideo } from "lucide-react";
import { useRef, useState } from "react";

interface UploadDialogProps {
  onClose: () => void;
  onUploaded: () => void;
}

type Step = "idle" | "selected" | "uploading" | "finalizing";

export function UploadDialog({ onClose, onUploaded }: UploadDialogProps) {
  const [step, setStep] = useState<Step>("idle");
  const [file, setFile] = useState<File | null>(null);
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [thumbnailTimestamp, setThumbnailTimestamp] = useState(0);
  const busy = step === "uploading" || step === "finalizing";
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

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
          ? `Ukuran file melebihi batas ${formatBytes(UPLOAD_SINGLE_MAX_SIZE)}.`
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
    setPercent(0);
    setError(null);
    try {
      const presign = await presignUploadAction({
        filename: file.name,
        contentType: file.type,
        fileSize: file.size,
        thumbnailTimestamp: parsed.data.thumbnailTimestamp,
      });

      await putToPresign(presign.upload.presignUrl, file, (percent) => setPercent(percent));

      setPercent(100);
      setStep("finalizing");
      await uploadCompleteAction(presign.id);
      onUploaded();
      onClose();
    } catch (err) {
      setError(getApiErrorMessage(err));
      setStep("selected");
    }
  };

  return (
    <Dialog open onClose={onClose} title="Unggah video" className="max-w-xl" dismissible={!busy}>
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
            MP4, WebM, QuickTime, Matroska · Maks. {formatBytes(UPLOAD_SINGLE_MAX_SIZE)}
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
            >
              Ganti
            </Button>
          </div>
          <ThumbnailPicker
            key={`${file.name}-${file.size}-${file.lastModified}`}
            file={file}
            value={thumbnailTimestamp}
            onChange={setThumbnailTimestamp}
          />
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
      {!busy && (
        <div className="mt-6 flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={onClose}>
            Batal
          </Button>
          {step === "selected" && (
            <Button type="button" onClick={startUpload}>
              Unggah video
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
        </div>
      )}
    </Dialog>
  );
}
