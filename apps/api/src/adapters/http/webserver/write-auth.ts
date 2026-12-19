import { timingSafeEqual } from 'node:crypto';
import { RequestHandler } from 'express';

// This credential is for a trusted server-side client, never browser code.
export const writeAuth: RequestHandler = (req, res, next) => {
  const expected = process.env.OPERATOR_TOKEN;
  const header = req.get('authorization');
  const supplied = header?.startsWith('Bearer ') ? header.slice(7) : '';
  const a = Buffer.from(expected || '');
  const b = Buffer.from(supplied);
  if (!expected || !supplied || a.length !== b.length || !timingSafeEqual(a, b)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
};
