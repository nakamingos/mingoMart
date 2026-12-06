import { Module } from '@nestjs/common';

import { AppConfigModule } from '@/config/config.module';
import { StorageModule } from '@/modules/storage/storage.module';
import { EvmModule } from '@/modules/evm/evm.module';

import { ExternalVenuesService } from './external-venues.service';
import { OpenSeaListingsService } from './opensea-listings.service';

@Module({
  imports: [
    AppConfigModule,
    StorageModule,
    EvmModule,
  ],
  providers: [
    ExternalVenuesService,
    OpenSeaListingsService,
  ],
  exports: [
    ExternalVenuesService,
  ],
})
export class ExternalVenuesModule {}
