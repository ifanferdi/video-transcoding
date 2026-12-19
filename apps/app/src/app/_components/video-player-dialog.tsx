"use client";

import { Dialog } from "@/components/ui/dialog";
import type { Video } from "@/domain/video.types";
import { formatBytes, formatDuration } from "@/lib/helper";
import { createPlayer } from "@/lib/video-player";
import { useEffect, useRef } from "react";

interface VideoPlayerDialogProps {
  video: Video;
  onClose: () => void;
}

export function VideoPlayerDialog({ video, onClose }: VideoPlayerDialogProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<ReturnType<typeof createPlayer> | null>(null);

  const masterUrl = video?.playback?.masterUrl;

  useEffect(() => {
    if (!masterUrl) return;
    const container = containerRef.current;
    if (!container) return;
    const player = createPlayer(container, masterUrl);
    playerRef.current = player;
    return () => {
      player.dispose();
      playerRef.current = null;
    };
  }, [masterUrl]);

  return (
    <Dialog open onClose={onClose} title={video.title} className="max-w-6xl [&_h2]:break-words">
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
        <span>
          {
            {
              uploading: "Sedang diunggah",
              queued: "Dalam antrean",
              processing: "Sedang diproses",
              finishing: "Menyelesaikan",
              ready: "Siap ditonton",
              failed: "Gagal diproses",
            }[video.status]
          }
        </span>
        {video.fileSize != null && <span>{formatBytes(video.fileSize)}</span>}
        {video.duration > 0 && <span>{formatDuration(video.duration)}</span>}
      </div>
      <div className="mt-4 overflow-hidden rounded-lg border border-border bg-black">
        {masterUrl ? (
          <div ref={containerRef} />
        ) : (
          <p role="status" className="px-5 py-16 text-center text-sm text-white">
            Video belum tersedia untuk diputar.
          </p>
        )}
      </div>
    </Dialog>
  );
}
