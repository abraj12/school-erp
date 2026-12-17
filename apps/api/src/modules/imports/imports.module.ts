import { Body, Controller, HttpCode, Module, Post } from '@nestjs/common';
import { staffImportSchema, studentImportSchema } from '@erp/contracts';
import type { z } from 'zod';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { Valid } from '../../common/zod.js';
import { IamModule } from '../iam/iam.module.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { ImportsService } from './imports.service.js';

type In<S extends z.ZodType> = z.output<S>;

@Controller('imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @RequirePermission('data.import')
  @Post('students')
  @HttpCode(200)
  students(@Body(new Valid(studentImportSchema)) b: In<typeof studentImportSchema>, @CurrentActor() actor: Actor) {
    return this.imports.students(b, actor);
  }

  @RequirePermission('data.import')
  @Post('staff')
  @HttpCode(200)
  staff(@Body(new Valid(staffImportSchema)) b: In<typeof staffImportSchema>, @CurrentActor() actor: Actor) {
    return this.imports.staff(b, actor);
  }
}

@Module({
  imports: [IamModule],
  controllers: [ImportsController],
  providers: [ImportsService],
})
export class ImportsModule {}
