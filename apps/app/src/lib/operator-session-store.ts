import "server-only";

// One shared operator session: issuing a new token revokes all older tokens.
const KEY = "video-transcoding:operator-session";

async function command(args: (string | number)[]): Promise<unknown> {
  const url = process.env.OPERATOR_SESSION_REDIS_REST_URL;
  const secret = process.env.OPERATOR_SESSION_REDIS_REST_TOKEN;
  if (!url || !secret) throw new Error("Operator session store is not configured.");
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && !(process.env.NODE_ENV !== "production" && parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname))) {
    throw new Error("Operator session store requires HTTPS.");
  }
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Operator session store unavailable.");
  const data = await response.json() as { result?: unknown; error?: unknown };
  if (data.error) throw new Error("Operator session store unavailable.");
  return data.result;
}

export async function issueSession(token: string, ttl: number) {
  if (await command(["SET", KEY, token, "EX", ttl]) !== "OK") throw new Error("Could not create operator session.");
}

export async function sessionMatches(token: string) {
  return await command(["GET", KEY]) === token;
}

export async function revokeSession(token: string) {
  await command(["EVAL", "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end", 1, KEY, token]);
}
