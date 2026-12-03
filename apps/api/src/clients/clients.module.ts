import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { ClientAccountService } from './client-account.service';
import { ClientsController } from './clients.controller';
import { ClientsService } from './clients.service';

@Module({
  imports: [PaymentsModule],
  controllers: [ClientsController],
  providers: [ClientsService, ClientAccountService],
  exports: [ClientsService, ClientAccountService],
})
export class ClientsModule {}
