import BullMqRepository from '@/repositories/bullmq/bullmq-repository';
import VideoRepository from '@/repositories/database/video-repository';
import S3StorageRepository from '@/repositories/filesystem/s3-storage-repository';
import { prisma } from '@/infrastructure/database/prisma/prisma';
import { deleteVideoObjects } from '@/use-cases/delete/delete-video-job-listener';
import { requireQuiescence } from './legacy-quiesce';

// Explicit offline maintenance only: the operator must stop all producers and
// workers and prevent restart until this command exits.
async function main() {
const id = Number(process.argv[2]);
const acknowledged = process.argv[3] === '--all-producers-and-workers-stopped';
if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Usage: bun src/maintenance/delete-legacy.ts <video-id> --all-producers-and-workers-stopped');
const bull = new BullMqRepository();
try {
  const queue = bull.getQueue('transcode.jobs');
  const deleteQueue = bull.getQueue('delete.jobs');
  await requireQuiescence(queue, acknowledged);
  await requireQuiescence(deleteQueue, acknowledged);
  const repo = new VideoRepository();
  const deleted = await repo.destroyAfterCleanup(id, async video => {
    await requireQuiescence(queue, acknowledged);
    await requireQuiescence(deleteQueue, acknowledged);
    if (video.status !== 'failed' || await repo.findTranscodeDispatch(id)) throw new Error('Only failed legacy videos without a dispatch are eligible.');
    await deleteVideoObjects(new S3StorageRepository(), { id, sourceKey: video.sourceKey });
  });
  if (!deleted) throw new Error('Video not found.');
  console.log(`Deleted legacy video ${id}.`);
} finally {
  await bull.close();
  await prisma.$disconnect();
}

}
void main().catch(error => { console.error(error); process.exitCode = 1; });
