import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class SaveLlmKeyDto {
  @IsString()
  @MinLength(8)
  @MaxLength(500)
  apiKey!: string;

  /** openai = generic OpenAI-compatible; opencode-go / opencode = OpenCode.ai. */
  @IsOptional()
  @IsIn(['openai', 'opencode-go', 'opencode'])
  provider?: 'openai' | 'opencode-go' | 'opencode';

  @IsOptional()
  @IsString()
  @MaxLength(300)
  baseUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  model?: string;

  /** Required by OpenCode Go; ignored by OpenAI-compatible providers. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  session?: string;
}
