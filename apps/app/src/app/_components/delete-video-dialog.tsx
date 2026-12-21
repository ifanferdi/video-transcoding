"use client";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { Video } from "@/domain/video.types";
import { getApiErrorMessage } from "@/features/videos/api";
import { deleteVideoAction } from "@/features/videos/action";
import { useState } from "react";

interface DeleteVideoDialogProps {
  video: Video;
  onClose: () => void;
  onDeleted: (pendingCleanup: boolean) => void;
}

export function DeleteVideoDialog({ video, onClose, onDeleted }: DeleteVideoDialogProps) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setDeleting(true);
    setError(null);
    try {
      const result = await deleteVideoAction(video.id);
      if (!result.ok) {
        setError(result.message);
        setDeleting(false);
        return;
      }
      onDeleted(result.pendingCleanup);
      onClose();
    } catch (err) {
      setError(getApiErrorMessage(err));
      setDeleting(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Hapus video?"
      className="max-w-md"
      dismissible={!deleting}
    >
      <div className="mt-4 rounded-lg border border-border bg-background p-4">
        <p className="break-words text-sm font-medium text-foreground">{video.title}</p>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Video ini dan semua hasil pemrosesannya akan dihapus permanen. Tindakan ini tidak dapat
          dibatalkan.
        </p>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-status-failed-text">
          {error}
        </p>
      )}
      <div className="mt-6 flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onClose} disabled={deleting}>
          Batal
        </Button>
        <Button
          type="button"
          onClick={confirm}
          disabled={deleting}
          className="bg-status-failed-text text-white hover:bg-status-failed-text/90"
        >
          {deleting ? "Menghapus…" : "Hapus video"}
        </Button>
      </div>
    </Dialog>
  );
}
