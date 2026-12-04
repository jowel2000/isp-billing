import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
} from 'class-validator';

export const BULK_RECHARGE_DAYS = [1, 3, 7, 10] as const;

export class BulkRechargeDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  clientIds!: string[];

  @IsInt()
  @IsIn(BULK_RECHARGE_DAYS as unknown as number[])
  days!: number;

  @IsString()
  requestId!: string;

  @IsOptional()
  @IsIn(['active', 'expired', 'inactive', 'all'])
  status?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  areaIds?: string[];
}
