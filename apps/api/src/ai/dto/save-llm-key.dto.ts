import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class SaveLlmKeyDto {
  @IsString()
  @MinLength(8)
  @MaxLength(500)
  apiKey!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  baseUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  model?: string;
}
