import { IsBoolean, IsIn, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateErrorLogDto {
  @IsIn(['frontend', 'backend'])
  source!: 'frontend' | 'backend';

  @IsOptional()
  @IsIn(['info', 'warning', 'error', 'critical'])
  severity?: 'info' | 'warning' | 'error' | 'critical';

  @IsString()
  @MaxLength(300)
  errorTitle!: string;

  @IsString()
  @MaxLength(8000)
  message!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  stackTrace?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  routeOrEndpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  httpMethod?: string;

  @IsOptional()
  @IsObject()
  requestPayload?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  userContext?: Record<string, unknown>;
}

export class ResolveErrorLogDto {
  @IsOptional()
  @IsBoolean()
  resolved?: boolean;
}
