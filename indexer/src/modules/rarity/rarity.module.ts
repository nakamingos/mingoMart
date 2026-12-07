import { Module } from '@nestjs/common';

import { AppConfigModule } from '@/config/config.module';
import { StorageModule } from '@/modules/storage/storage.module';

import { RarityService } from './rarity.service';

@Module({
  imports: [
    AppConfigModule,
    StorageModule,
  ],
  providers: [
    RarityService,
  ],
  exports: [
    RarityService,
  ],
})
export class RarityModule {}
