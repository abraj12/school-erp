import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { uploadIntentSchema, type UploadIntentInput } from '@erp/contracts';
import { Auth, CurrentActor, Req, type Actor, type AppRequest, type AuthContext } from '../../../common/request-context.js';
import { Valid } from '../../../common/zod.js';
import { Authenticated, RequirePermission } from '../../iam/http/decorators.js';
import { FilesService } from '../application/files.service.js';

@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @RequirePermission('files.upload')
  @Post('upload-intents')
  intent(@Body(new Valid(uploadIntentSchema)) b: UploadIntentInput, @CurrentActor() actor: Actor) {
    return this.files.createIntent(b, actor);
  }

  @RequirePermission('files.upload')
  @Post(':id/complete')
  @HttpCode(202)
  async complete(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext) {
    await this.files.complete(id, auth);
    return { status: 'ACCEPTED' };
  }

  // Who may read a given file is decided per file, by its owner record.
  @Authenticated()
  @Get(':id/download-url')
  download(@Param('id', ParseUUIDPipe) id: string, @Auth() auth: AuthContext, @Req() req: AppRequest) {
    return this.files.downloadUrl(id, auth, req.ip ?? '0.0.0.0');
  }
}
