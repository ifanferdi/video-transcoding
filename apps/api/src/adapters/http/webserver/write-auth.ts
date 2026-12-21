import { timingSafeEqual } from 'node:crypto';
import { RequestHandler } from 'express';

// This credential is for a trusted server-side client, never browser code.
export const writeAuth: RequestHandler = (req, res, next) => {
  const expected = process.env.OPERATOR_TOKEN;
  const header = req.get('authorization');
  const supplied = header?.startsWith('Bearer ') ? header.slice(7) : '';
  const b = Buffer.from(supplied);
  const candidates = [expected, process.env.OPERATOR_TOKEN_PREVIOUS].filter((token): token is string => Boolean(token));
  const authorized = Boolean(expected && supplied) && candidates.some((token) => {
    const a = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  });
  if (!authorized) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
};
