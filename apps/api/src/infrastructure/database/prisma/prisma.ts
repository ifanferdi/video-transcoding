import config from '@/config/config';
import { PrismaClient } from '@/infrastructure/database/prisma/generated/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool, PoolConfig } from 'pg';

const connectionUrl = new URL(config.database.url);
const connectionOptions = connectionUrl.searchParams.get('options');
connectionUrl.searchParams.set(
  'options',
  `${connectionOptions ? `${connectionOptions} ` : ''}-c timezone=UTC`,
);

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

// Prisma's PostgreSQL adapter expects UTC timestamps, including raw query results.
const poolConfig: PoolConfig = { connectionString: connectionUrl.toString(), max: 5 };
const adapter = new PrismaPg(new Pool(poolConfig));

const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    adapter,
    log: config.app.env === 'production' ? ['error'] : ['warn', 'error', 'query', 'info'],
  });

if (config.app.env !== 'production') {
  globalForPrisma.prisma = prisma;
}

export { prisma };
