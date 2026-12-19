import { describe, expect, test } from 'bun:test';
import { BasePagination } from '../src/validations/base-validation';
const schema = BasePagination({ id: 'id' });
describe('pagination input', () => {
  test('accepts positive page and unlimited results', () => {
    expect(schema.parse({ page: '2', limit: '-1' })).toMatchObject({ page: 2, limit: -1 });
  });
  test.each(['-1', '0', '1.5', '', 'abc'])('rejects page %s', (page) => {
    expect(schema.safeParse({ page }).success).toBe(false);
  });
});
