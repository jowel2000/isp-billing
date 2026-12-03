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
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import type { AuthUser } from '../auth/types/auth-user';
import {
  CreatePaymentDto,
  ListPaymentsDto,
  MatchPaymentDto,
  RejectPaymentDto,
} from './dto/payment.dto';
import { PaymentsService } from './payments.service';
import { ReferenceRechargeDto } from './dto/reference-recharge.dto';

@Controller('payments')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get()
  @RequirePermissions('payments.view')
  list(@CurrentUser() user: AuthUser, @Query() query: ListPaymentsDto) {
    return this.paymentsService.list(user, query);
  }

  @Post()
  @RequirePermissions('payments.collect')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePaymentDto) {
    return this.paymentsService.create(user, dto);
  }

  /**
   * Reference-based recharge: 4-digit code → client → days → queued job.
   * The active API/AI worker later performs the actual upstream recharge.
   */
  @Post('reference-recharge')
  @RequirePermissions('payments.collect')
  referenceRecharge(
    @CurrentUser() user: AuthUser,
    @Body() dto: ReferenceRechargeDto,
  ) {
    return this.paymentsService.referenceRecharge(user, dto);
  }

  @Get('unmatched')
  @RequirePermissions('payments.reconcile')
  unmatched(
    @CurrentUser() user: AuthUser,
    @Query() query: { page?: string; limit?: string },
  ) {
    return this.paymentsService.unmatched(user, {
      page: query.page ? Number(query.page) : undefined,
      limit: query.limit ? Number(query.limit) : undefined,
    });
  }

  /**
   * Re-check verified payments / pending jobs after a monthly bill is set.
   * Called by the Recharge History Refresh button and after client edits.
   */
  @Post('resume-pending-recharges')
  @RequirePermissions('clients.recharge')
  resumePendingRecharges(
    @CurrentUser() user: AuthUser,
    @Body() body: { clientId?: string },
  ) {
    return this.paymentsService.resumePendingRecharges(user, body?.clientId);
  }

  @Post(':id/verify')
  @RequirePermissions('payments.verify')
  verify(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    // An admin/operator clicking Verify is explicit intent: queue the
    // recharge instead of parking it in needs_manual (which had no UI path).
    return this.paymentsService.verify(user, id, { forceQueue: true });
  }

  @Post(':id/reject')
  @RequirePermissions('payments.reject')
  reject(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: RejectPaymentDto,
  ) {
    return this.paymentsService.reject(user, id, dto.reason);
  }

  @Post(':id/match')
  @RequirePermissions('payments.reconcile')
  match(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: MatchPaymentDto,
  ) {
    return this.paymentsService.match(user, id, dto);
  }

  @Post(':id/refund')
  @RequirePermissions('payments.refund')
  refund(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.paymentsService.refund(user, id);
  }
}
