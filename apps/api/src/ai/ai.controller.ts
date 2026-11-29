import { Body, Controller, Delete, Get, Post, Put, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequireRoles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser } from '../auth/types/auth-user';
import { AiPlanService } from './ai-plan.service';
import { SaveLlmKeyDto } from './dto/save-llm-key.dto';
import { UpdateAiPlanDto } from './dto/update-ai-plan.dto';

/** AI control center — Super Admin only (role guard, not just UI). */
@Controller('ai')
@UseGuards(JwtAuthGuard, RolesGuard)
@RequireRoles('super_admin')
export class AiController {
  constructor(private readonly aiPlan: AiPlanService) {}

  @Get('status')
  status(@CurrentUser() user: AuthUser) {
    return this.aiPlan.getStatus(user.tenantId);
  }

  @Put('plan')
  setPlan(@CurrentUser() user: AuthUser, @Body() dto: UpdateAiPlanDto) {
    return this.aiPlan.setPlan(user, dto.plan);
  }

  @Post('llm-key')
  saveKey(@CurrentUser() user: AuthUser, @Body() dto: SaveLlmKeyDto) {
    return this.aiPlan.saveKey(user, dto);
  }

  @Post('llm-key/validate')
  validate(@CurrentUser() user: AuthUser) {
    return this.aiPlan.validateKey(user.tenantId, true);
  }

  @Delete('llm-key')
  removeKey(@CurrentUser() user: AuthUser) {
    return this.aiPlan.removeKey(user);
  }
}
