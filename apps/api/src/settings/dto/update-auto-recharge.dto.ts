import { IsBoolean, IsInt, IsOptional, Min } from 'class-validator';

export class UpdateAutoRechargeDto {
  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  approvalThresholdPaisa?: number;

  /** Reference-matched SMS may queue the recharge automatically. */
  @IsOptional()
  @IsBoolean()
  smsAutoRechargeEnabled?: boolean;
}
