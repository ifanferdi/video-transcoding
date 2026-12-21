import { RedisClient } from 'bun';

export default class RedisRepository {
  constructor(protected redisClient: RedisClient) {}

  async get<T = string>(key: string): Promise<T | null> {
    const value = await this.redisClient.get(key);
    if (value === null) return null;

    try {
      return JSON.parse(value) as T;
    } catch {
      return value as unknown as T;
    }
  }

  async set(key: string, value: any, expiredTime?: number) {
    const payload = typeof value === 'string' ? value : JSON.stringify(value);

    if (expiredTime) return await this.redisClient.set(key, payload, 'EX', expiredTime);

    return await this.redisClient.set(key, payload);
  }

  async delete(key: string) {
    return await this.redisClient.del(key);
  }

  async publish(channel: string, payload: string) {
    await this.redisClient.publish(channel, payload);
  }

  async hset(key: string, field: string, value: unknown, expiredTime?: number) {
    await this.redisClient.hset(
      key,
      field,
      typeof value === 'string' ? value : JSON.stringify(value),
    );
    if (expiredTime) await this.redisClient.expire(key, expiredTime);
  }

  async publishProgressFenced(key: string, channel: string, videoId: number, dispatchId: number, revision: number, attempt: number, sequence: number, message: string, ttl: number) {
    const script = `
      local old = redis.call('HGET', KEYS[2], ARGV[1])
      local generation = tonumber(ARGV[2]); local revision = tonumber(ARGV[3]); local attempt = tonumber(ARGV[4]); local seq = tonumber(ARGV[5])
      if old then
        local d, r, a, s = string.match(old, '^(%d+):(%d+):(%d+):(%d+)$')
        if not d then d, r, s = string.match(old, '^(%d+):(%d+):(%d+)$'); a = 0 end
        d=tonumber(d); r=tonumber(r); a=tonumber(a); s=tonumber(s)
        if d > generation or (d == generation and (r > revision or (r == revision and (a > attempt or (a == attempt and s > seq))))) then return 0 end
        if d == generation and r == revision and a == attempt and s == seq and redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 then return 0 end
      end
      redis.call('HSET', KEYS[2], ARGV[1], ARGV[2] .. ':' .. ARGV[3] .. ':' .. ARGV[4] .. ':' .. ARGV[5])
      redis.call('HSET', KEYS[1], ARGV[1], ARGV[6])
      redis.call('EXPIRE', KEYS[1], ARGV[7]); redis.call('EXPIRE', KEYS[2], ARGV[7])
      redis.call('PUBLISH', ARGV[8], ARGV[6]); return 1`;
    return this.redisClient.send('EVAL', [script, '2', key, `${key}:sequence`, String(videoId), String(dispatchId), String(revision), String(attempt), String(sequence), message, String(ttl), channel]);
  }

  async hdel(key: string, field: string) {
    return this.redisClient.hdel(key, field);
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return this.redisClient.hgetall(key);
  }
}
