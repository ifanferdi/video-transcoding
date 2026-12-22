import { expect, test } from 'bun:test';
import {
  MAX_MULTIPART_CHUNK_SIZE,
  MIN_MULTIPART_CHUNK_SIZE,
  parseMultipartChunkSize,
} from '../src/config/multipart-chunk-size';

test('multipart chunk size defaults and enforces S3/MinIO part bounds', () => {
  expect(parseMultipartChunkSize(undefined)).toBe(10 * 1024 * 1024);
  expect(parseMultipartChunkSize('')).toBe(10 * 1024 * 1024);
  expect(parseMultipartChunkSize('  ')).toBe(10 * 1024 * 1024);
  expect(parseMultipartChunkSize(String(MIN_MULTIPART_CHUNK_SIZE))).toBe(MIN_MULTIPART_CHUNK_SIZE);
  expect(parseMultipartChunkSize(String(MAX_MULTIPART_CHUNK_SIZE))).toBe(MAX_MULTIPART_CHUNK_SIZE);
  for (const value of [
    '1048576',
    String(MIN_MULTIPART_CHUNK_SIZE - 1),
    String(MAX_MULTIPART_CHUNK_SIZE + 1),
    '0',
    '-1',
    '5242880.5',
    'not-a-number',
  ]) {
    expect(() => parseMultipartChunkSize(value)).toThrow(/UPLOAD_MULTIPART_CHUNK_SIZE/);
  }
});
