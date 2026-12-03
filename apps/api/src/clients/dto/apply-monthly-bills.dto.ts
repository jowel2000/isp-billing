import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class ApplyMonthlyBillUpdateDto {
  @IsString()
  @MaxLength(64)
  clientId!: string;

  /** Stored as integer paisa; 650 Taka is 65000. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000_000)
  monthlyAmountPaisa!: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5001)
  row?: number;
}

export class ApplyMonthlyBillsDto {
  @ValidateNested({ each: true })
  @Type(() => ApplyMonthlyBillUpdateDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  updates!: ApplyMonthlyBillUpdateDto[];
}
