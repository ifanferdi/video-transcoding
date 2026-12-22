"use client";

import { Button } from "@/components/ui/button";
import type { Progress, ProgressStage, Video, VideoStatus } from "@/domain/video.types";
import { formatBytes, formatDate, formatDuration } from "@/lib/helper";
import { CircleAlert, Film, Play, Trash2 } from "lucide-react";

interface VideoCardProps {
  video: Video;
  progress?: Progress;
  onPlay?: (video: Video) => void;
  onDelete?: (video: Video) => void;
}

const STATUS_META: Record<VideoStatus, { label: string; percent: string }> = {
  uploading: {
    label: "Mengunggah",
    percent: "bg-status-uploading",
  },
  queued: {
    label: "Dalam antrean",
    percent: "bg-status-queued",
  },
  processing: {
    label: "Diproses",
    percent: "bg-status-processing",
  },
  finishing: {
    label: "Penyelesaian",
    percent: "bg-status-finishing",
  },
  ready: { label: "Siap diputar", percent: "bg-status-ready" },
  failed: {
    label: "Gagal",
    percent: "bg-status-failed",
  },
};

const STAGE_LABEL: Record<ProgressStage, string> = {
  processing: "Sedang diproses",
  finishing: "Menyelesaikan video",
  failed: "Proses gagal",
};

export function VideoCard({ video, progress, onPlay, onDelete }: VideoCardProps) {
  const isReady = video.status === "ready";
  const isFailed = video.status === "failed";
  const isProcessing = video.status === "processing" || video.status === "finishing";
  // Backend menolak delete selama job masih queued/processing.
  const canDelete = !isProcessing && video.status !== "queued" && Boolean(onDelete);
  const status = STATUS_META[video.status];
  const percent = Math.min(100, Math.max(0, progress?.percent ?? 0));

  const thumbnailUrl = video.playback?.thumbnailUrl;

  return (
    <article className="group overflow-hidden rounded-xl border border-border bg-surface transition-colors hover:bg-surface-hover">
      <button
        type="button"
        disabled={!isReady}
        aria-label={isReady ? `Putar ${video.title}` : video.title}
        onClick={() => isReady && onPlay?.(video)}
        className={`relative block overflow-hidden aspect-video w-full text-left ${
          isReady ? "cursor-pointer" : "cursor-default"
        }`}
      >
        <div className="absolute inset-0 flex items-center justify-center bg-surface-hover">
          <Film size={40} strokeWidth={1.5} className="text-muted/50" />
        </div>
        {thumbnailUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- signed storage URL, not optimizable
          <img
            src={thumbnailUrl}
            alt=""
            ref={(image) => {
              if (image?.complete && image.naturalWidth > 0) image.style.opacity = "1";
            }}
            onLoad={(event) => {
              event.currentTarget.style.opacity = "1";
            }}
            onError={(event) => {
              event.currentTarget.style.opacity = "0";
            }}
            style={{ opacity: 0 }}
            loading="lazy"
            width={640}
            height={360}
            className={`absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02] ${(isFailed || isProcessing) && "opacity-30"}`}
          />
        )}

        {isReady && (
          <span className="absolute right-3 top-3 rounded-md bg-black/60 px-2 py-0.5 text-xs font-semibold text-white backdrop-blur">
            {video.maxQuality}
          </span>
        )}

        {isReady && (
          <span className="absolute inset-0 flex items-center justify-center bg-black/0 transition-colors group-hover:bg-black/20 group-focus-visible:bg-black/20">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/60 text-white shadow-lg transition-colors group-hover:bg-black/75 group-focus-visible:bg-black/75">
              <Play size={24} fill="currentColor" className="ml-0.5" />
            </span>
          </span>
        )}

        {isFailed && (
          <div className="absolute inset-0 flex items-center justify-center">
            <CircleAlert size={40} className="text-status-failed" />
          </div>
        )}

        <span className="absolute bottom-2.5 right-2.5 rounded-md bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white">
          {formatDuration(video.duration)}
        </span>
      </button>

      <div className="p-3">
        <h3 className="line-clamp-2 text-sm font-medium leading-snug text-foreground">
          {video.title}
        </h3>
        {!isReady && <p className="mt-1 text-xs font-medium text-muted">{status.label}</p>}
        {isProcessing && (
          <div
            className="mt-2"
            aria-label={`${STAGE_LABEL[progress?.stage ?? "processing"]} ${Math.round(percent)}%`}
          >
            <div className="flex items-center justify-between gap-2 text-xs text-muted">
              <span>{progress ? STAGE_LABEL[progress.stage] : "Sedang diproses"}</span>
              <span>{Math.round(percent)}%</span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-hover">
              <div
                className={`h-full rounded-full ${progress ? STATUS_META[progress.stage].percent : "bg-status-processing"} transition-[width] duration-150`}
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
        )}
        <div className="mt-1.5 flex items-center justify-between gap-1 text-xs text-muted">
          <span>{formatBytes(video.fileSize)}</span>
          <span className="ml-auto">{formatDate(video.createdAt)}</span>
          {canDelete && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Hapus ${video.title}`}
              onClick={() => onDelete?.(video)}
              className="text-accent!"
            >
              <Trash2 size={14} />
            </Button>
          )}
        </div>
        {isFailed && video.error && (
          <p className="mt-1.5 line-clamp-2 text-xs text-status-failed-text">
            Detail kegagalan: {video.error}
          </p>
        )}
      </div>
    </article>
  );
}
