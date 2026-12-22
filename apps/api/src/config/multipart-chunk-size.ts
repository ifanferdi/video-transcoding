export const MIN_MULTIPART_CHUNK_SIZE = 5 * 1024 * 1024; // S3/MinIO minimum for non-final parts
export const MAX_MULTIPART_CHUNK_SIZE = 5 * 1024 * 1024 * 1024; // S3 maximum part size
const DEFAULT_MULTIPART_CHUNK_SIZE = 10 * 1024 * 1024;

export function parseMultipartChunkSize(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return DEFAULT_MULTIPART_CHUNK_SIZE;
  const size = Number(value);
  if (
    !Number.isSafeInteger(size) ||
    size < MIN_MULTIPART_CHUNK_SIZE ||
    size > MAX_MULTIPART_CHUNK_SIZE
  ) {
    throw new Error(
      `UPLOAD_MULTIPART_CHUNK_SIZE must be an integer between ${MIN_MULTIPART_CHUNK_SIZE} (5 MiB) and ${MAX_MULTIPART_CHUNK_SIZE} (5 GiB) bytes.`,
    );
  }
  return size;
}
