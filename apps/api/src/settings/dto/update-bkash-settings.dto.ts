import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';

export class UpdateBkashSettingsDto {
  @IsOptional()
  @IsUrl({ require_tld: false })
  @MaxLength(300)
  apiBaseUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  appKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  appSecret?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  username?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  password?: string;

  @IsOptional()
  @IsIn(['sandbox', 'live'])
  environment?: 'sandbox' | 'live';

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  webhookSecret?: string;

  @IsOptional()
  @IsBoolean()
  webhookEnabled?: boolean;
}
