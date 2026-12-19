"use client";

import { GithubIcon, InstagramIcon, LinkedinIcon } from "@/components/ui/brand-icons";
import { Dialog } from "@/components/ui/dialog";
import { techStack } from "@/config/about";
import { profile } from "@/config/config";
import { Globe, Mail } from "lucide-react";
import Image from "next/image";
import { useState } from "react";

interface AboutDialogProps {
  onClose: () => void;
}

/** Hanya link yang terisi yang dirender — yang kosong disembunyikan, bukan dinonaktifkan. */
const socials = [
  { key: "github", label: "GitHub", url: profile.social.github, icon: <GithubIcon size={15} /> },
  {
    key: "linkedin",
    label: "LinkedIn",
    url: profile.social.linkedin,
    icon: <LinkedinIcon size={15} />,
  },
  {
    key: "instagram",
    label: "Instagram",
    url: profile.social.instagram,
    icon: <InstagramIcon size={15} />,
  },
  { key: "website", label: "Website", url: profile.social.website, icon: <Globe size={15} /> },
].filter((social) => social.url);

const socialClass =
  "inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";

const filledGroups = techStack.filter((group) => group.items.length > 0);

export function AboutDialog({ onClose }: AboutDialogProps) {
  const [avatarFailed, setAvatarFailed] = useState(false);
  const initials = profile.fullName
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <Dialog open onClose={onClose} title="Tentang proyek" className="max-w-2xl">
      <div className="mt-5 space-y-6">
        <section className="flex items-center gap-4">
          {avatarFailed ? (
            <div className="flex size-16 shrink-0 items-center justify-center rounded-full bg-surface-hover text-lg font-semibold text-foreground">
              {initials || "?"}
            </div>
          ) : (
            <Image
              src={profile.avatarUrl}
              alt=""
              width={64}
              height={64}
              onError={() => setAvatarFailed(true)}
              className="size-16 shrink-0 rounded-full bg-surface-hover object-cover"
            />
          )}

          <div className="min-w-0">
            <h3 className="text-lg font-semibold text-foreground">{profile.fullName || "—"}</h3>
            {(profile.role || profile.location) && (
              <p className="mt-0.5 text-sm text-muted">
                {[profile.role, profile.location].filter(Boolean).join(" · ")}
              </p>
            )}
            {profile.email && (
              <a
                href={`mailto:${profile.email}`}
                className="mt-1 inline-flex min-h-11 max-w-full items-center gap-1.5 break-all text-sm text-accent underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <Mail size={14} className="shrink-0" aria-hidden="true" />
                {profile.email}
              </a>
            )}
          </div>
        </section>

        {socials.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {socials.map((social) => (
              <a
                key={social.key}
                href={social.url}
                target="_blank"
                rel="noreferrer"
                className={socialClass}
              >
                {social.icon}
                {social.label}
              </a>
            ))}
          </div>
        )}

        <section className="border-t border-border pt-5">
          <h4 className="text-sm font-semibold text-foreground">Unggah, proses, dan tonton</h4>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Video diunggah langsung ke penyimpanan melalui URL bertanda tangan, lalu diproses
            menjadi HLS dengan beberapa pilihan resolusi sesuai sumber. Saat diputar, kualitas
            menyesuaikan koneksi penonton dan juga dapat dipilih secara manual.
          </p>
        </section>

        <section className="border-t border-border pt-5">
          <h4 className="text-sm font-semibold text-foreground">Teknologi</h4>
          <div className="mt-3 space-y-4">
            {filledGroups.map((group) => (
              <div key={group.category}>
                <p className="text-sm font-medium text-foreground">{group.category}</p>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                  {group.items.map((item) => (
                    <span key={item} className="text-sm text-muted">
                      {item}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </Dialog>
  );
}
