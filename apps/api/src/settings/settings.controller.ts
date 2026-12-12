import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { RequireAnyPermissions } from '../auth/decorators/any-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { RequireRoles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser } from '../auth/types/auth-user';
import { ExecutionModeService } from '../upstream/execution-mode.service';
import { UpdateAutoRechargeDto } from './dto/update-auto-recharge.dto';
import { UpdateBkashSettingsDto } from './dto/update-bkash-settings.dto';
import { UpdateExecutionModeDto } from './dto/update-execution-mode.dto';
import { UpdatePaymentDto } from './dto/update-payment.dto';
import { UpdateSmsDto } from './dto/update-sms.dto';
import { UpdateTaxDto } from './dto/update-tax.dto';
import { SettingsService } from './settings.service';

@Controller('settings')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class SettingsController {
  constructor(
    private readonly settingsService: SettingsService,
    private readonly executionMode: ExecutionModeService,
  ) {}

  /** API vs AI execution mode — Super Admin only. */
  @Get('execution-mode')
  @UseGuards(RolesGuard)
  @RequireRoles('super_admin')
  async getExecutionMode(@CurrentUser() user: AuthUser) {
    return { mode: await this.executionMode.getMode(user.tenantId) };
  }

  @Put('execution-mode')
  @UseGuards(RolesGuard)
  @RequireRoles('super_admin')
  setExecutionMode(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateExecutionModeDto,
  ) {
    return this.executionMode.setMode(user, dto.mode);
  }

  @Get('tax')
  @RequirePermissions('settings.tax')
  getTax(@CurrentUser() user: AuthUser) {
    return this.settingsService.getTax(user.tenantId);
  }

  @Put('tax')
  @RequirePermissions('settings.tax')
  updateTax(@CurrentUser() user: AuthUser, @Body() dto: UpdateTaxDto) {
    return this.settingsService.updateTax(user, dto);
  }

  @Get('payment')
  @RequireAnyPermissions('settings.payment', 'mobile_banking.access')
  getPayment(@CurrentUser() user: AuthUser) {
    return this.settingsService.getPayment(user.tenantId);
  }

  @Put('payment')
  @RequireAnyPermissions('settings.payment', 'mobile_banking.access')
  updatePayment(@CurrentUser() user: AuthUser, @Body() dto: UpdatePaymentDto) {
    return this.settingsService.updatePayment(user, dto);
  }

  @Get('bkash')
  @RequireAnyPermissions('settings.payment', 'mobile_banking.access')
  getBkash(@CurrentUser() user: AuthUser) {
    return this.settingsService.getBkash(user.tenantId);
  }

  @Put('bkash')
  @RequireAnyPermissions('settings.payment', 'mobile_banking.access')
  updateBkash(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateBkashSettingsDto,
  ) {
    return this.settingsService.updateBkash(user, dto);
  }

  @Get('sms')
  @RequirePermissions('settings.sms')
  getSms(@CurrentUser() user: AuthUser) {
    return this.settingsService.getSms(user.tenantId);
  }

  @Put('sms')
  @RequirePermissions('settings.sms')
  updateSms(@CurrentUser() user: AuthUser, @Body() dto: UpdateSmsDto) {
    return this.settingsService.updateSms(user, dto);
  }

  @Get('auto-recharge')
  @RequirePermissions('auto_recharge.toggle')
  getAutoRecharge(@CurrentUser() user: AuthUser) {
    return this.settingsService.getAutoRecharge(user.tenantId);
  }

  @Put('auto-recharge')
  @RequirePermissions('auto_recharge.toggle')
  updateAutoRecharge(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateAutoRechargeDto,
  ) {
    return this.settingsService.updateAutoRecharge(user, dto);
  }
}
