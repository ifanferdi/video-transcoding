import { isIP } from 'node:net';

export function validatePublicStorageOrigin(env: string | undefined, value: string | undefined): string | undefined {
  if (env?.toLowerCase() !== 'production') return value;
  let url: URL;
  try { url = new URL(value ?? ''); } catch { throw new Error('Production requires an explicit HTTPS S3_PUBLIC_ENDPOINT.'); }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const ip = isIP(host);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      host === 'localhost' || host.endsWith('.localhost') || (ip === 4 && (host.startsWith('127.') || host === '0.0.0.0')) ||
      (ip === 6 && (host === '::1' || host === '::' || host.startsWith('::ffff:')))) {
    throw new Error('Production S3_PUBLIC_ENDPOINT must be an HTTPS non-loopback origin without credentials.');
  }
  return value;
}
