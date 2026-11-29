import { Global, Module } from '@nestjs/common';
import { AiController } from './ai.controller';
import { AiPlanService } from './ai-plan.service';
import { LlmClient } from './llm-client';

/** Global so the upstream workers can enforce the active AI plan. */
@Global()
@Module({
  controllers: [AiController],
  providers: [LlmClient, AiPlanService],
  exports: [AiPlanService],
})
export class AiModule {}
