import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { UpstreamModule } from '../upstream/upstream.module';
import { ClientAccountService } from './client-account.service';
import { ClientBulkController } from './client-bulk.controller';
import { ClientBulkService } from './client-bulk.service';
import { ClientsController } from './clients.controller';
import { ClientsService } from './clients.service';

@Module({
  imports: [PaymentsModule, UpstreamModule],
  controllers: [ClientsController, ClientBulkController],
  providers: [ClientsService, ClientAccountService, ClientBulkService],
  exports: [ClientsService, ClientAccountService],
})
export class ClientsModule {}
