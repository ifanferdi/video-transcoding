import VideoController from '@/adapters/http/controller/video-controller';
import express from 'express';
import { writeAuth } from '@/adapters/http/webserver/write-auth';

export default function VideoRoutes(controller: VideoController) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    return writeAuth(req, res, next);
  });

  // upload — single & multipart
  router.post('/presign', controller.presignUpload);
  router.post('/multipart', controller.createMultipart);
  router.post('/:id/multipart/parts/presign', controller.presignParts);
  router.post('/:id/multipart/complete', controller.completeMultipart);
  router.post('/:id/multipart/abort', controller.abortMultipart);

  // transcoding trigger
  router.post('/:id/complete', controller.completeUpload);

  // tracking & query
  router.get('/', controller.findAll);
  router.get('/:id', controller.findOne);

  // delete
  router.delete('/:id', controller.deleteVideo);

  return router;
}
