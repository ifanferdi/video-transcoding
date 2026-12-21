export interface TechStackGroup {
  category: string;
  items: string[];
}

/** Kelompok teknologi yang dipakai project ini. Tampil di dialog About. */
export const techStack: TechStackGroup[] = [
  {
    category: "Frontend",
    items: [
      "Next.js 16",
      "React 19",
      "TypeScript",
      "Tailwind v4",
      "TanStack Query",
      "Server-Sent Events",
    ],
  },
  { category: "Media", items: ["VideoJS", "HLS", "FFmpeg", "S3 Presigned URL"] },
  {
    category: "Backend",
    items: ["Bun", "Express 4", "Prisma 7", "PostgreSQL", "BullMQ", "Redis", "Redis Pub/Sub"],
  },
];
