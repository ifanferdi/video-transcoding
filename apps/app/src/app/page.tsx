import { isSessionUnlocked } from "@/features/videos/action";
import { listVideos } from "@/features/videos/api";
import { connection } from "next/server";
import { Suspense } from "react";
import { VideoLibrary } from "./_components/video-library";

export default function Home() {
  return (
    <div className="mx-auto w-full max-w-360 px-4 py-6 sm:px-8 sm:py-8 lg:px-12">
      <Suspense fallback={<LibrarySkeleton />}>
        <LibraryData />
      </Suspense>
    </div>
  );
}

/**
 * Ambil data awal di server (list + status gate) supaya HTML pertama sudah
 * berisi. Setelah itu client yang urus refetch lewat TanStack Query.
 */
async function LibraryData() {
  await connection();

  const [initialData, initialUnlocked] = await Promise.all([
    // Backend mati → biar client yang tampilkan state error + retry.
    listVideos({ page: 1, limit: 20 }).catch(() => undefined),
    isSessionUnlocked(),
  ]);

  return <VideoLibrary initialData={initialData} initialUnlocked={initialUnlocked} />;
}

function LibrarySkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Memuat video"
      className="mt-12 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
    >
      {Array.from({ length: 4 }, (_, i) => (
        <div
          key={i}
          className="aspect-4/3 animate-pulse rounded-xl border border-border bg-surface"
        />
      ))}
    </div>
  );
}
