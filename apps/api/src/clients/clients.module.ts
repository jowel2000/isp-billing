import { Module } from '@nestjs/common';
import { ClientAccountService } from './client-account.service';
import { ClientsController } from './clients.controller';
import { ClientsService } from './clients.service';

@Module({
  controllers: [ClientsController],
  providers: [ClientsService, ClientAccountService],
  exports: [ClientsService, ClientAccountService],
})
export class ClientsModule {}
