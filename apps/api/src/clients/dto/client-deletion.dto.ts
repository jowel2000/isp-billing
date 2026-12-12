import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RequestClientDeletionDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class ReviewClientDeletionDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}
