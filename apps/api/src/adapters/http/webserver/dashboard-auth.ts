import { timingSafeEqual } from 'node:crypto';
import { RequestHandler } from 'express';

function matches(actual: string, expected: string): boolean {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

// Separate credentials let browsers authenticate without exposing OPERATOR_TOKEN.
// Basic authentication requires TLS or a trusted internal TLS-terminating proxy.
export const dashboardAuth: RequestHandler = (req, res, next) => {
  const username = process.env.DASHBOARD_USER;
  const password = process.env.DASHBOARD_PASSWORD;
  const header = req.get('authorization') || '';
  let providedUser = '';
  let providedPassword = '';
  if (header.startsWith('Basic ')) {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    if (separator >= 0) {
      providedUser = decoded.slice(0, separator);
      providedPassword = decoded.slice(separator + 1);
    }
  }
  if (!username || !password || !matches(providedUser, username) || !matches(providedPassword, password)) {
    res.set('WWW-Authenticate', 'Basic realm="Queue dashboard", charset="UTF-8"');
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    res.set('Allow', 'GET, HEAD, OPTIONS');
    res.sendStatus(405);
    return;
  }
  next();
};
