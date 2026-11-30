import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { AiModule } from './ai/ai.module';
import { AuthModule } from './auth/auth.module';
import { InvoicesModule } from './billing/invoices.module';
import { CatalogModule } from './catalog/catalog.module';
import { ClientsModule } from './clients/clients.module';
import { ErrorLogsModule } from './error-logs/error-logs.module';
import { HealthModule } from './health/health.module';
import { LogsModule } from './logs/logs.module';
import { PackageChangesModule } from './package-changes/package-changes.module';
import { PaymentsModule } from './payments/payments.module';
import { PrismaModule } from './prisma/prisma.module';
import { ReportsModule } from './reports/reports.module';
import { SettingsModule } from './settings/settings.module';
import { SyncModule } from './sync/sync.module';
import { TicketsModule } from './tickets/tickets.module';
import { ExecutionModeModule } from './upstream/execution-mode.module';
import { UpstreamModule } from './upstream/upstream.module';
import { UsersModule } from './users/users.module';
import { WebhooksModule } from './webhooks/webhooks.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['../../.env', '.env'],
    }),
    PrismaModule,
    ErrorLogsModule,
    ExecutionModeModule,
    AiModule,
    AuthModule,
    UsersModule,
    ClientsModule,
    CatalogModule,
    InvoicesModule,
    PaymentsModule,
    PackageChangesModule,
    ReportsModule,
    LogsModule,
    TicketsModule,
    SettingsModule,
    UpstreamModule,
    SyncModule,
    WebhooksModule,
    HealthModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
})
export class AppModule {}
