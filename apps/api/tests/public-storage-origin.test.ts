import { expect, test } from 'bun:test';
import { validatePublicStorageOrigin } from '../src/config/public-storage-origin';

test('production requires an explicit public HTTPS storage origin', () => {
  for (const value of [undefined, 'http://example.com', 'https://localhost:9000', 'https://127.0.0.1', 'https://[::1]', 'https://0.0.0.0', 'https://[::ffff:7f00:1]', 'https://user:pass@example.com', 'not-a-url']) {
    expect(() => validatePublicStorageOrigin('production', value)).toThrow();
  }
  expect(validatePublicStorageOrigin('production', 'https://media.example.com')).toBe('https://media.example.com');
  expect(validatePublicStorageOrigin('development', undefined)).toBeUndefined();
  expect(validatePublicStorageOrigin('development', 'http://localhost:9000')).toBe('http://localhost:9000');
  for (const value of ['https://10.0.0.1', 'https://192.168.1.1', 'https://169.254.1.1', 'https://172.16.0.1', 'https://192.0.2.1', 'https://198.51.100.1', 'https://203.0.113.1', 'https://[fc00::1]', 'https://[fe80::1]', 'https://[2001:db8::1]']) {
    expect(() => validatePublicStorageOrigin(undefined, value, 'production')).toThrow();
  }
  expect(() => validatePublicStorageOrigin(undefined, undefined, 'production')).toThrow();
  expect(validatePublicStorageOrigin('development', 'http://localhost:9000', 'production')).toBe('http://localhost:9000');
  expect(validatePublicStorageOrigin(undefined, 'https://media.example.com', 'production')).toBe('https://media.example.com');
  expect(validatePublicStorageOrigin('production', 'https://192.2.1.1')).toBe('https://192.2.1.1');
  expect(validatePublicStorageOrigin('production', 'https://192.0.3.1')).toBe('https://192.0.3.1');
});
