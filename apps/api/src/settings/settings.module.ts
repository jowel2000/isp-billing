import { Module } from '@nestjs/common';
import { BkashWebhookController } from './bkash-webhook.controller';
import { BrandingController } from './branding.controller';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

@Module({
  controllers: [SettingsController, BrandingController, BkashWebhookController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
