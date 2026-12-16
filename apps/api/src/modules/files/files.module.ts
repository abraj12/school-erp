import { Module } from '@nestjs/common';
import type { Config } from '../../common/config.js';
import { CONFIG } from '../../common/tokens.js';
import { FilesService } from './application/files.service.js';
import { FilesController } from './http/files.controller.js';
import { ClamAvScanner, SCANNER, UnconfiguredScanner } from './infra/scanner.js';

@Module({
  controllers: [FilesController],
  providers: [
    FilesService,
    {
      provide: SCANNER,
      inject: [CONFIG],
      useFactory: (c: Config) => (c.CLAMAV_HOST ? new ClamAvScanner(c.CLAMAV_HOST, c.CLAMAV_PORT) : new UnconfiguredScanner()),
    },
  ],
  exports: [FilesService],
})
export class FilesModule {}
