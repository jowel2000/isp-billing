import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { RequireRoles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser } from '../auth/types/auth-user';
import { BulkRechargeService } from './bulk-recharge.service';
import { BulkRechargeDto } from './dto/bulk-recharge.dto';
import { UpstreamBalanceService } from './upstream-balance.service';
import { UpstreamService } from './upstream.service';
import { UpstreamSyncService } from './upstream-sync.service';

@Controller('upstream')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class UpstreamController {
  constructor(
    private readonly upstreamService: UpstreamService,
    private readonly syncService: UpstreamSyncService,
    private readonly balanceService: UpstreamBalanceService,
    private readonly bulkRechargeService: BulkRechargeService,
  ) {}

  @Get('status')
  @RequirePermissions('upstream.manage')
  status(@CurrentUser() user: AuthUser) {
    return this.upstreamService.status(user.tenantId);
  }

  /** Cached upstream wallet balance — Super Admin and Admin only. */
  @Get('balance')
  @UseGuards(RolesGuard)
  @RequireRoles('super_admin', 'admin')
  balance(@CurrentUser() user: AuthUser) {
    return this.balanceService.getCached(user.tenantId);
  }

  /** Manually re-read the upstream dashboard balance (no OTP login). */
  @Post('balance/refresh')
  @UseGuards(RolesGuard)
  @RequireRoles('super_admin', 'admin')
  refreshBalance(@CurrentUser() user: AuthUser) {
    return this.balanceService.refresh(user);
  }

  @Post('diagnose')
  @RequirePermissions('upstream.manage')
  diagnose(@CurrentUser() user: AuthUser) {
    return this.upstreamService.diagnose(user.tenantId);
  }

  @Post('sync')
  @RequirePermissions('upstream.manage')
  sync(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      clients?: boolean;
      packages?: boolean;
      areas?: boolean;
      loginHistory?: boolean;
    },
  ) {
    return this.syncService.sync(user.tenantId, body ?? {}, {
      trigger: 'manual',
      userId: user.id,
    });
  }

  /**
   * Refresh button endpoint — strictly Super Admin / Admin / Staff only.
   * Logs in to the upstream, scrapes and syncs the data, and returns the
   * result together with the last updated timestamp.
   */
  @Post('refresh')
  @UseGuards(RolesGuard)
  @RequireRoles('super_admin', 'admin', 'staff')
  refresh(@CurrentUser() user: AuthUser) {
    return this.syncService.sync(user.tenantId, {}, { trigger: 'manual', userId: user.id });
  }

  /**
   * Bulk recharge selected clients through the panel's own Bulk Recharge
   * endpoint with exact custom days. If unpaid, a due invoice is created.
   */
  @Post('bulk-recharge')
  @RequirePermissions('clients.recharge')
  bulkRecharge(
    @CurrentUser() user: AuthUser,
    @Body() dto: BulkRechargeDto,
  ) {
    return this.bulkRechargeService.submit(user, dto);
  }

  @Get('bulk-recharge/:jobId')
  @RequirePermissions('clients.recharge')
  bulkRechargeStatus(
    @CurrentUser() user: AuthUser,
    @Param('jobId') jobId: string,
  ) {
    return this.bulkRechargeService.getJob(user, jobId);
  }

  /** Re-queue a failed recharge job after the operator fixes the upstream issue. */
  @Post('recharge-jobs/:id/retry')
  @RequirePermissions('clients.recharge')
  retryRechargeJob(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.syncService.retryRechargeJob(user, id);
  }
}
