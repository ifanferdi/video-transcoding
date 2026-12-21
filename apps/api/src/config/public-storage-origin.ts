import { isIP } from 'node:net';

export function validatePublicStorageOrigin(env: string | undefined, value: string | undefined, nodeEnv?: string): string | undefined {
  if ((env || nodeEnv)?.toLowerCase() !== 'production') return value;
  let url: URL;
  try { url = new URL(value ?? ''); } catch { throw new Error('Production requires an explicit HTTPS S3_PUBLIC_ENDPOINT.'); }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const ip = isIP(host);
  const [a, b] = host.split('.').map(Number);
  const privateV4 = ip === 4 && (a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || b === 2)) ||
    (a === 198 && b === 51 && Number(host.split('.')[2]) === 100) ||
    (a === 203 && b === 0 && Number(host.split('.')[2]) === 113) ||
    (a === 198 && (b === 18 || b === 19)));
  // Accept only global-unicast IPv6 literals; mapped, ULA and link-local are excluded.
  const privateV6 = ip === 6 && ((parseInt(host.split(':')[0] || '0', 16) & 0xe000) !== 0x2000 || host.startsWith('2001:db8:'));
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      host === 'localhost' || host.endsWith('.localhost') || privateV4 || privateV6) {
    throw new Error('Production S3_PUBLIC_ENDPOINT must be an HTTPS non-loopback origin without credentials.');
  }
  return value;
}
