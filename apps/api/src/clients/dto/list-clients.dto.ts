import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class ListClientsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number = 20;

  @IsOptional()
  @IsIn(['active', 'inactive', 'expired', 'free', 'archived', 'removed'])
  status?: string;

  @IsOptional()
  @IsString()
  areaId?: string;

  /** 'true' | 'false' — filter by last known upstream online state. */
  @IsOptional()
  @IsIn(['true', 'false'])
  online?: string;

  @IsOptional()
  @IsString()
  packageId?: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  search?: string;
}
