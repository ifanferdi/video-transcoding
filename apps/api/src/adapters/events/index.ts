import { UseCases } from '@/domain/use-cases/use-case.interface';

export default class QueueWorker {
  constructor(protected readonly useCases: UseCases) {}

  transcode(data: Parameters<UseCases['transcodeUseCase']['transcodeJobListener']['execute']>[0]) {
    return this.useCases.transcodeUseCase.transcodeJobListener.execute(data);
  }

  deleteVideo(data: Parameters<UseCases['deleteUseCase']['deleteVideoJobListener']['execute']>[0]) {
    return this.useCases.deleteUseCase.deleteVideoJobListener.execute(data);
  }
}
