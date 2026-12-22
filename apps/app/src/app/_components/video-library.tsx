"use client";

import { Button } from "@/components/ui/button";
import type { ListResponse, Video } from "@/domain/video.types";
import { getSessionStatus, listVideosAction, lockSession } from "@/features/videos/action";
import { getApiErrorMessage } from "@/features/videos/api";
import { useProgress } from "@/hooks/use-progress";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, LockOpen, Search, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { AboutDialog } from "./about-dialog";
import { DeleteVideoDialog } from "./delete-video-dialog";
import { UnlockDialog } from "./unlock-dialog";
import { UploadDialog } from "./upload-dialog";
import { VideoCard } from "./video-card";
import { VideoPlayerDialog } from "./video-player-dialog";

interface VideoLibraryProps {
  /** Data awal hasil fetch server; `undefined` kalau gagal (client retry sendiri). */
  initialData?: ListResponse;
  initialUnlocked: boolean;
}

/**
 * Bagian interaktif library: gate lock/unlock, dialog upload & delete, progress
 * SSE. Data awal datang dari server component supaya render pertama sudah berisi.
 */
export function VideoLibrary({ initialData, initialUnlocked }: VideoLibraryProps) {
  const queryClient = useQueryClient();
  const listQuery = useQuery({
    queryKey: ["videos"],
    queryFn: () => listVideosAction({ page: 1, limit: 20 }),
    initialData,
  });

  const [additionalVideos, setAdditionalVideos] = useState<Video[]>([]);
  const [loadedPage, setLoadedPage] = useState(1);
  const [loadingMoreVideos, setLoadingMoreVideos] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const videos = listQuery.data?.data ?? [];
  const allVideos = additionalVideos.length ? [...videos, ...additionalVideos] : videos;

  const progress = useProgress(allVideos);

  const [unlocked, setUnlocked] = useState(initialUnlocked);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [playing, setPlaying] = useState<Video | null>(null);
  const [deleting, setDeleting] = useState<Video | null>(null);
  const [pendingCleanup, setPendingCleanup] = useState<Video[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [lockError, setLockError] = useState<string | null>(null);
  const [locking, setLocking] = useState(false);

  useEffect(() => {
    if (!unlocked) return;
    let active = true;
    let requestNumber = 0;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const expire = () => {
      setUnlocked(false);
      setDeleting(null);
    };
    const refreshSession = async () => {
      const request = ++requestNumber;
      try {
        const started = performance.now();
        const status = await getSessionStatus();
        if (!active || request !== requestNumber) return;
        const remaining = status.remainingMs - (performance.now() - started);
        if (!status.unlocked || remaining <= 0) {
          expire();
          return;
        }
        clearTimeout(expiryTimer);
        expiryTimer = setTimeout(expire, Math.min(remaining, 2147483647));
      } catch {
        if (active && request === requestNumber) expire();
      }
    };
    void refreshSession();
    const interval = setInterval(refreshSession, 10000);
    const onVisible = () => { if (document.visibilityState === "visible") void refreshSession(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", refreshSession);
    return () => {
      active = false;
      clearTimeout(expiryTimer);
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", refreshSession);
    };
  }, [unlocked]);

  const normalizedSearch = search.trim().toLocaleLowerCase();
  const filteredVideos = allVideos.filter(
    (video) =>
      video.title.toLocaleLowerCase().includes(normalizedSearch) &&
      (statusFilter === "all" || video.status === statusFilter),
  );

  const refetchList = () => {
    setAdditionalVideos([]);
    setLoadedPage(1);
    setLoadMoreError(null);
    return queryClient.invalidateQueries({ queryKey: ["videos"] });
  };

  const loadMoreVideos = async () => {
    const totalPages = listQuery.data?.meta.totalPages ?? 1;
    if (loadingMoreVideos || loadedPage >= totalPages) return;

    setLoadingMoreVideos(true);
    setLoadMoreError(null);
    try {
      const nextPage = await listVideosAction({ page: loadedPage + 1, limit: 20 });
      setAdditionalVideos((current) => [...current, ...nextPage.data]);
      setLoadedPage(nextPage.meta.page);
    } catch (error) {
      setLoadMoreError(getApiErrorMessage(error));
    } finally {
      setLoadingMoreVideos(false);
    }
  };

  const lock = async () => {
    setLocking(true);
    setLockError(null);
    try {
      await lockSession();
      setUnlocked(false);
      setDeleting(null);
    } catch {
      setUnlocked(false);
      setDeleting(null);
      setLockError("Penguncian gagal dikonfirmasi. Sesi di browser mungkin masih berlaku; coba lagi setelah membuka akses.");
    } finally {
      setLocking(false);
    }
  };

  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5 sm:items-center">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground">Video Apps</h1>
        </div>
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:items-center">
          <Button
            type="button"
            variant="ghost"
            className="w-full whitespace-nowrap sm:w-auto hover:translate-y-0 hover:shadow-sm"
            onClick={() => setAboutOpen(true)}
          >
            Tentang
          </Button>
          <Button
            type="button"
            onClick={() => (unlocked ? setUploadOpen(true) : setUnlockOpen(true))}
            className="order-first col-span-2 w-full whitespace-nowrap font-semibold sm:order-none sm:w-auto hover:translate-y-0 hover:shadow-sm"
          >
            <Upload size={18} strokeWidth={2.5} />
            Unggah video
          </Button>
          {unlocked ? (
            <Button
              type="button"
              variant="outline"
              className="w-full whitespace-nowrap sm:w-auto hover:translate-y-0 hover:shadow-sm"
              onClick={lock}
              disabled={locking}
              aria-label="Kunci akses unggah dan hapus"
            >
              <Lock size={18} />
              Kunci
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              className="w-full whitespace-nowrap sm:w-auto hover:translate-y-0 hover:shadow-sm"
              onClick={() => setUnlockOpen(true)}
            >
              <LockOpen size={18} />
              Buka akses
            </Button>
          )}
        </div>
      </header>
      {lockError && <p role="alert" className="mt-3 text-sm text-status-failed-text">{lockError}</p>}
      {pendingCleanup.map((video) => (
        <div key={video.id} role="status" className="mt-3 flex items-start justify-between gap-3 rounded-lg border border-border p-3 text-sm">
          <p className="break-words">Video “{video.title}” dihapus dari koleksi. Pembersihan berkas masih dijadwalkan.</p>
          <Button type="button" variant="ghost" onClick={() => setPendingCleanup((items) => items.filter((item) => item.id !== video.id))}>
            Tutup
          </Button>
        </div>
      ))}

      <section className="mt-8" aria-labelledby="library-title">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 id="library-title" className="text-2xl font-bold tracking-tight text-foreground">
              Koleksi video
            </h2>
            <p className="mt-1 text-sm text-muted">
              Cari dan putar video yang tersimpan di koleksi.
            </p>
          </div>
          <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
            <label className="relative min-w-0 flex-1 sm:w-72">
              <Search
                size={17}
                aria-hidden="true"
                className="absolute left-3 top-1/2 -translate-y-1/2 text-muted"
              />
              <span className="sr-only">Cari video</span>
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Cari video"
                className="h-11 w-full rounded-lg border border-border bg-surface pl-9 pr-3 text-base text-foreground outline-none placeholder:text-muted focus-visible:border-accent sm:text-sm"
              />
            </label>
            <label>
              <span className="sr-only">Filter status</span>
              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
                className="h-11 w-full rounded-lg border border-border bg-surface px-3 text-base text-foreground outline-none focus-visible:border-accent sm:w-44 sm:text-sm"
              >
                <option value="all">Semua status</option>
                <option value="uploading">Mengunggah</option>
                <option value="queued">Dalam antrean</option>
                <option value="processing">Diproses</option>
                <option value="finishing">Penyelesaian</option>
                <option value="ready">Siap diputar</option>
                <option value="failed">Gagal</option>
              </select>
            </label>
          </div>
        </div>
      </section>

      {listQuery.isLoading && (
        <div className="mt-24 text-center text-sm text-muted">Memuat video…</div>
      )}
      {listQuery.isError && (
        <div className="mt-24 flex flex-col items-center gap-3 text-center">
          <p className="text-sm text-status-failed-text">Video tidak dapat dimuat.</p>
          <p className="text-xs text-muted">{getApiErrorMessage(listQuery.error)}</p>
          <Button type="button" variant="outline" onClick={() => listQuery.refetch()}>
            Coba lagi
          </Button>
        </div>
      )}

      {!listQuery.isLoading && !listQuery.isError && (
        <main className="mt-6 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {filteredVideos.map((video) => (
            <VideoCard
              key={video.id}
              video={video}
              progress={progress[video.id]}
              onPlay={setPlaying}
              onDelete={unlocked ? setDeleting : undefined}
            />
          ))}
        </main>
      )}

      {!listQuery.isLoading && !listQuery.isError && filteredVideos.length === 0 && (
        <div className="mt-16 rounded-xl border border-dashed border-border px-6 py-12 text-center">
          <p className="font-medium text-foreground">
            {allVideos.length === 0 ? "Belum ada video" : "Video tidak ditemukan"}
          </p>
          <p className="mt-1 text-sm text-muted">
            {allVideos.length === 0
              ? "Unggah video pertama untuk memulai koleksi."
              : "Coba ubah kata kunci atau filter status."}
          </p>
          {(search || statusFilter !== "all") && (
            <Button
              type="button"
              variant="ghost"
              className="mt-3"
              onClick={() => {
                setSearch("");
                setStatusFilter("all");
              }}
            >
              Hapus filter
            </Button>
          )}
        </div>
      )}

      {!listQuery.isLoading &&
        !listQuery.isError &&
        loadedPage < (listQuery.data?.meta.totalPages ?? 1) && (
          <div className="mt-6 flex flex-col items-center gap-2">
            {loadMoreError && (
              <p role="alert" className="text-sm text-status-failed-text">
                Video berikutnya tidak dapat dimuat: {loadMoreError}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={loadMoreVideos}
              disabled={loadingMoreVideos}
            >
              {loadingMoreVideos ? "Memuat video…" : "Muat video lainnya"}
            </Button>
          </div>
        )}

      {unlockOpen && (
        <UnlockDialog onClose={() => setUnlockOpen(false)} onUnlocked={() => setUnlocked(true)} />
      )}

      {uploadOpen && <UploadDialog onClose={() => setUploadOpen(false)} onUploaded={refetchList} unlocked={unlocked} onUnlocked={() => setUnlocked(true)} onSessionExpired={() => setUnlocked(false)} />}

      {unlocked && deleting && (
        <DeleteVideoDialog
          video={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={(cleanupScheduled) => {
            if (cleanupScheduled) setPendingCleanup((items) => [...items, deleting]);
            void refetchList();
          }}
        />
      )}

      {playing && <VideoPlayerDialog video={playing} onClose={() => setPlaying(null)} />}

      {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}
    </>
  );
}
