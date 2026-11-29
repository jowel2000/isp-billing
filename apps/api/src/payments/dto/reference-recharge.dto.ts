import { IsInt, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';

/**
 * Recharge a client identified by their 4-digit payment reference code.
 * Amount is in paisa (integer) to match the rest of the billing system.
 */
export class ReferenceRechargeDto {
  @IsString()
  @Length(4, 4)
  referenceCode!: string;

  @IsInt()
  @Min(1)
  @Max(10_000_000)
  amountPaisa!: number;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  trxId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}
