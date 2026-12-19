"use client";

import type { ListResponse, Progress, ProgressEvent, VideoStatus } from "@/domain/video.types";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

type Tracked = { id: number; status: VideoStatus };

const ACTIVE_STATUSES: VideoStatus[] = ["queued", "processing", "finishing"];

export function useProgress(videos: Tracked[]) {
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<Record<number, Progress>>({});
  const hasActiveJob = videos.some((video) => ACTIVE_STATUSES.includes(video.status));

  useEffect(() => {
    if (!hasActiveJob) return;

    const source = new EventSource("/api/videos/progress");
    const refresh = () => { void queryClient.invalidateQueries({ queryKey: ["videos"] }); };
    source.onopen = refresh;
    // A final event can be missed, or finishing may precede persistence of ready.
    const timer = setInterval(refresh, 5000);
    source.onmessage = (event) => {
      let payload: ProgressEvent;
      try {
        payload = JSON.parse(event.data) as ProgressEvent;
      } catch {
        return; // event rusak — lanjut ke event berikutnya
      }
      if ((payload.status as string) === "ready") {
        setProgress((prev) => { const next = { ...prev }; delete next[payload.id]; return next; });
        refresh();
        return;
      }
      if (payload.isThumbnailReady) queryClient.invalidateQueries({ queryKey: ["videos"] });

      setProgress((prev) => ({
        ...prev,
        [payload.id]: {
          stage: payload.status,
          percent: Math.min(payload.percent, 100),
        },
      }));

      // Job berhenti di sini: refresh list supaya status di card ikut berubah.
      if (payload.status === "failed") {
        queryClient.invalidateQueries({ queryKey: ["videos"] });
        return;
      }

      if (payload.status === "finishing") {
        // Badge card ikut "Finishing" tanpa menunggu refetch list.
        queryClient.setQueryData<ListResponse>(
          ["videos"],
          (prev) =>
            prev && {
              ...prev,
              data: prev.data.map((video) =>
                video.id === payload.id ? { ...video, status: "finishing" } : video,
              ),
            },
        );
        if (payload.percent >= 100) {
          refresh();
        }
      }
    };

    return () => { clearInterval(timer); source.close(); };
  }, [hasActiveJob, queryClient]);

  return progress;
}
