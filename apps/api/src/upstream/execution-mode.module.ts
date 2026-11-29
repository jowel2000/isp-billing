import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { ExecutionModeService } from './execution-mode.service';

/** Global so every worker (API/AI/sync/cron) can enforce the mode guard. */
@Global()
@Module({
  imports: [PrismaModule],
  providers: [ExecutionModeService],
  exports: [ExecutionModeService],
})
export class ExecutionModeModule {}
