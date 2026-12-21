import { expect, test } from 'bun:test';
import type { Repositories } from '../src/domain/repositories/repositories.interface';
import FindAllVideo from '../src/use-cases/video/find-all-video';

test('finds and counts videos through injected repositories', async () => {
  const params: unknown[] = [];
  const repositories = {
    videoRepository: {
      findAll: async (input: unknown) => {
        params.push(input);
        return [{ id: 1, hlsKey: null, thumbnailKey: null }];
      },
      count: async (input: unknown) => {
        params.push(input);
        return 1;
      },
    },
    tools: {},
  } as unknown as Repositories;
  const result = await new FindAllVideo(repositories).execute({ page: 2, limit: 5 });
  expect(params).toEqual([
    { page: 2, limit: 5 },
    { page: 2, limit: 5 },
  ]);
  expect(result.data[0].id).toBe(1);
  expect(result.meta).toEqual({ page: 2, limit: 5, total: 1, totalPages: 1 });
});
