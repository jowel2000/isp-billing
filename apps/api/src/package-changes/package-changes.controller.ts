import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthUser } from '../auth/types/auth-user';
import {
  CreatePackageChangeDto,
  PackageChangeQueryDto,
} from './dto/package-change.dto';
import { PackageChangesService } from './package-changes.service';

@Controller('package-changes')
@UseGuards(JwtAuthGuard)
export class PackageChangesController {
  constructor(private readonly changes: PackageChangesService) {}

  @Get('context')
  context(@CurrentUser() user: AuthUser, @Query('clientId') clientId?: string) {
    return this.changes.context(user, clientId);
  }

  @Get('history/:clientId')
  history(@CurrentUser() user: AuthUser, @Param('clientId') clientId: string) {
    return this.changes.history(user, clientId);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePackageChangeDto) {
    return this.changes.create(user, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: PackageChangeQueryDto) {
    return this.changes.list(user, query);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.changes.get(user, id);
  }

  @Post(':id/approve')
  approve(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.changes.approve(user, id);
  }

  @Post(':id/reject')
  reject(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.changes.reject(user, id);
  }

  @Post(':id/cancel')
  cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.changes.cancel(user, id);
  }
}
