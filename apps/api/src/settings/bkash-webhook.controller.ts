import {
  Body,
  Controller,
  Headers,
  Param,
  Post,
} from '@nestjs/common';
import { SettingsService } from './settings.service';

/**
 * Public bKash webhook endpoint. The tenant ID is part of the URL and the
 * shared secret is verified against the encrypted bKash credentials.
 */
@Controller('webhooks/bkash')
export class BkashWebhookController {
  constructor(private readonly settingsService: SettingsService) {}

  @Post(':tenantId')
  handle(
    @Param('tenantId') tenantId: string,
    @Headers('x-bkash-webhook-secret') secret: string | undefined,
    @Headers('x-webhook-secret') legacySecret: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: Record<string, unknown>,
  ) {
    const bearer = authorization?.replace(/^Bearer\s+/i, '');
    return this.settingsService.handleBkashWebhook(
      tenantId,
      secret || legacySecret || bearer || null,
      body,
    );
  }
}
