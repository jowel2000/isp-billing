import { IsIn } from 'class-validator';

export class UpdateExecutionModeDto {
  @IsIn(['api', 'ai'])
  mode!: 'api' | 'ai';
}
