import { Module } from '@nestjs/common';
import { UpstreamModule } from '../upstream/upstream.module';
import { PackageChangesController } from './package-changes.controller';
import { PackageChangesService } from './package-changes.service';

@Module({
  imports: [UpstreamModule],
  controllers: [PackageChangesController],
  providers: [PackageChangesService],
  exports: [PackageChangesService],
})
export class PackageChangesModule {}
