"use client";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { unlockSession } from "@/features/videos/action";
import { useRef, useState, type FormEvent } from "react";

interface UnlockDialogProps {
  onClose: () => void;
  onUnlocked: () => void;
}

export function UnlockDialog({ onClose, onUnlocked }: UnlockDialogProps) {
  const [key, setKey] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPending(true);
    setError(null);

    try {
      const { ok } = await unlockSession(key);
      if (!ok) {
        setError("Kunci akses tidak sesuai. Coba lagi.");
        return;
      }
      onUnlocked();
      onClose();
    } catch {
      setError("Akses belum dapat dibuka. Silakan coba lagi.");
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Buka akses"
      className="max-w-md"
      initialFocus={inputRef}
      dismissible={!pending}
    >
      <form onSubmit={submit} className="mt-4">
        <p className="text-sm text-muted">
          Masukkan kunci akses untuk mengunggah dan menghapus video.
        </p>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Video dapat ditonton tanpa kunci. Hubungi admin jika Anda memerlukan akses untuk mengelola
          video.
        </p>
        <label htmlFor="unlock-key" className="mt-5 block text-sm font-medium text-foreground">
          Kunci akses
        </label>
        <Input
          id="unlock-key"
          required
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "unlock-error" : undefined}
          ref={inputRef}
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          disabled={pending}
          autoComplete="off"
          className="mt-2"
        />
        {error && (
          <p id="unlock-error" role="alert" className="mt-3 text-sm text-status-failed-text">
            {error}
          </p>
        )}
        <div className="mt-6 flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            Batal
          </Button>
          <Button type="submit" disabled={pending || !key.trim()}>
            {pending ? "Membuka akses…" : "Buka akses"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
