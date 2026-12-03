import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import type { AuthUser } from '../auth/types/auth-user';
import { ClientBulkService } from './client-bulk.service';
import { ApplyMonthlyBillsDto } from './dto/apply-monthly-bills.dto';

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@Controller('clients/bulk')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ClientBulkController {
  constructor(private readonly bulk: ClientBulkService) {}

  /** Area-specific workbook. The default bill is file data only, not a DB write. */
  @Get('template')
  @RequirePermissions('clients.view')
  async template(
    @CurrentUser() actor: AuthUser,
    @Query('area') area: string,
    @Res() response: Response,
  ) {
    const result = await this.bulk.exportArea(actor, area);
    response.setHeader('Content-Type', XLSX_MIME);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${result.fileName}"`,
    );
    response.setHeader('Cache-Control', 'no-store');
    response.send(result.buffer);
  }

  /** Parse and validate rows, then show a summary. Never writes to the DB. */
  @Post('import/preview')
  @RequirePermissions('clients.edit')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 5 * 1024 * 1024, files: 1 },
      fileFilter: (_request, file, callback) => {
        const looksLikeXlsx = file.originalname.toLowerCase().endsWith('.xlsx');
        if (!looksLikeXlsx || ![XLSX_MIME, 'application/octet-stream'].includes(file.mimetype)) {
          callback(new BadRequestException('Only .xlsx files are supported'), false);
          return;
        }
        callback(null, true);
      },
    }),
  )
  preview(@CurrentUser() actor: AuthUser, @UploadedFile() file: Express.Multer.File) {
    return this.bulk.preview(actor, file);
  }

  /** Commit only the reviewed updates, after server-side re-validation. */
  @Post('import/apply')
  @RequirePermissions('clients.edit')
  apply(@CurrentUser() actor: AuthUser, @Body() dto: ApplyMonthlyBillsDto) {
    return this.bulk.apply(actor, dto);
  }
}
