import { IsIn } from 'class-validator';

export class UpdateAiPlanDto {
  @IsIn(['playwright', 'llm'])
  plan!: 'playwright' | 'llm';
}
