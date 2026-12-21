"use client";

import type { ListResponse, Progress, ProgressEvent, VideoStatus } from "@/domain/video.types";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

type Tracked = { id: number; status: VideoStatus };
type OrderedEvent = ProgressEvent & { dispatchId: number; revision: number; sequence: number };
type EventWatermark = { ordered?: OrderedEvent; latest: ProgressEvent };

const ACTIVE_STATUSES: VideoStatus[] = ["queued", "processing", "finishing"];

export function useProgress(videos: Tracked[]) {
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<Record<number, Progress>>({});
  const latestEvents = useRef<Record<number, EventWatermark>>({});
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
      const previous = latestEvents.current[payload.id];
      const hasOrder = payload.dispatchId !== undefined && payload.revision !== undefined && payload.sequence !== undefined;
      if (previous) {
        if (!hasOrder || previous.latest !== previous.ordered) {
          if (new Date(payload.updatedAt).getTime() < new Date(previous.latest.updatedAt).getTime()) return;
        }
        if (hasOrder && previous.ordered) {
          const order = payload.dispatchId! - previous.ordered.dispatchId ||
            payload.revision! - previous.ordered.revision ||
            (payload.attempt ?? 0) - (previous.ordered.attempt ?? 0) ||
            payload.sequence! - previous.ordered.sequence;
          if (order <= 0) return;
        }
      }
      const stage = payload.status;
      const persisted = queryClient.getQueryData<ListResponse>(["videos"])?.data.find((video) => video.id === payload.id);
      if (persisted && ["ready", "failed"].includes(persisted.status) && ACTIVE_STATUSES.includes(stage)) {
        refresh();
        return;
      }

      if (hasOrder) {
        latestEvents.current[payload.id] = { ordered: payload as OrderedEvent, latest: payload };
      } else {
        latestEvents.current[payload.id] = { ordered: previous?.ordered, latest: payload };
      }

      if (stage === "ready") {
        setProgress((prev) => { const next = { ...prev }; delete next[payload.id]; return next; });
        refresh();
        return;
      }


      setProgress((prev) => ({
        ...prev,
        [payload.id]: {
          stage,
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
                video.id === payload.id && video.status !== "ready"
                  ? { ...video, status: "finishing" }
                  : video,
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
