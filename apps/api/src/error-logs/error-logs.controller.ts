import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequireRoles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser } from '../auth/types/auth-user';
import { CreateErrorLogDto, ResolveErrorLogDto } from './dto/error-log.dto';
import { ErrorLogQueryDto } from './dto/error-log-query.dto';
import { ErrorLogsService } from './error-logs.service';

@Controller('error-logs')
export class ErrorLogsController {
  constructor(private readonly errors: ErrorLogsService) {}

  /** Write-only ingestion for authenticated frontend/API failures. */
  @Post()
  @UseGuards(JwtAuthGuard)
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateErrorLogDto) {
    return this.errors.createFromFrontend(user, dto);
  }

  @Get('stats')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @RequireRoles('super_admin')
  stats() {
    return this.errors.stats();
  }

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @RequireRoles('super_admin')
  list(@Query() query: ErrorLogQueryDto) {
    return this.errors.list(query);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @RequireRoles('super_admin')
  get(@Param('id') id: string) {
    return this.errors.get(id);
  }

  @Patch(':id/resolve')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @RequireRoles('super_admin')
  resolve(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ResolveErrorLogDto,
  ) {
    return this.errors.resolve(id, user, dto.resolved ?? true);
  }
}
