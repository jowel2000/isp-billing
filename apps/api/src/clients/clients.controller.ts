import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { RequireRoles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser } from '../auth/types/auth-user';
import { ClientsService } from './clients.service';
import {
  RequestClientDeletionDto,
  ReviewClientDeletionDto,
} from './dto/client-deletion.dto';
import { CreateClientDto } from './dto/create-client.dto';
import { ListClientsDto } from './dto/list-clients.dto';
import { ResetClientPasswordDto } from './dto/reset-client-password.dto';
import { RevealSensitiveDto } from './dto/reveal.dto';
import { UpdateClientDto } from './dto/update-client.dto';

@Controller('clients')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) {}

  @Get()
  @RequirePermissions('clients.view')
  list(@CurrentUser() user: AuthUser, @Query() query: ListClientsDto) {
    return this.clientsService.list(user, query);
  }

  @Post()
  @RequirePermissions('clients.create')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateClientDto) {
    return this.clientsService.create(user, dto);
  }

  /** Accurate tab counts for the current area (expired includes date-expired). */
  @Get('stats')
  @RequirePermissions('clients.view')
  stats(
    @CurrentUser() user: AuthUser,
    @Query('areaId') areaId?: string,
  ) {
    return this.clientsService.stats(user, areaId);
  }

  @Get('deletion-requests')
  @RequirePermissions('clients.delete')
  listDeletionRequests(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
  ) {
    return this.clientsService.listDeletionRequests(user, status);
  }

  @Post('deletion-requests/:requestId/approve')
  @RequirePermissions('clients.delete')
  approveDeletion(
    @CurrentUser() user: AuthUser,
    @Param('requestId') requestId: string,
    @Body() dto: ReviewClientDeletionDto,
  ) {
    return this.clientsService.approveDeletion(user, requestId, dto.note);
  }

  @Post('deletion-requests/:requestId/reject')
  @RequirePermissions('clients.delete')
  rejectDeletion(
    @CurrentUser() user: AuthUser,
    @Param('requestId') requestId: string,
    @Body() dto: ReviewClientDeletionDto,
  ) {
    return this.clientsService.rejectDeletion(user, requestId, dto.note);
  }

  @Post(':id/provision-upstream')
  @UseGuards(RolesGuard)
  @RequireRoles('super_admin', 'admin')
  @RequirePermissions('clients.edit')
  provisionUpstream(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.clientsService.provisionUpstream(user, id);
  }

  @Post(':id/deletion-request')
  @RequirePermissions('clients.request_delete')
  requestDeletion(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: RequestClientDeletionDto,
  ) {
    return this.clientsService.requestDeletion(user, id, dto.reason);
  }

  @Get(':id/recharge-history')
  @RequirePermissions('clients.view')
  rechargeHistory(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.clientsService.rechargeHistory(user, id);
  }

  @Post(':id/reset-password')
  @RequirePermissions('clients.edit')
  resetPassword(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ResetClientPasswordDto,
  ) {
    return this.clientsService.resetPassword(user, id, dto.password);
  }

  @Get(':id')
  @RequirePermissions('clients.view')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.clientsService.get(user, id);
  }

  @Patch(':id')
  @RequirePermissions('clients.edit')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateClientDto,
  ) {
    return this.clientsService.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('clients.delete')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.clientsService.remove(user, id);
  }

  @Post(':id/reveal')
  @RequirePermissions('clients.view')
  reveal(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: RevealSensitiveDto,
  ) {
    return this.clientsService.reveal(user, id, dto.field);
  }

  @Get(':id/login-history')
  @RequirePermissions('clients.view')
  loginHistory(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.clientsService.loginHistory(user, id);
  }
}
