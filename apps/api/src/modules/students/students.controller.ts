import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  allocateSchema, createStudentSchema, linkGuardianSchema, sectionChangeSchema, statusChangeSchema,
  studentQuerySchema, updateGuardianSchema, updateStudentSchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { Valid } from '../../common/zod.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { StudentsService } from './students.service.js';

type In<S extends z.ZodType> = z.output<S>;

@Controller()
export class StudentsController {
  constructor(private readonly students: StudentsService) {}

  // Search text can be a guardian's phone number, so the screens send it in a body, where access logs do not see it.
  @RequirePermission('students.read')
  @Post('students/search')
  @HttpCode(200)
  search(@Body(new Valid(studentQuerySchema)) q: In<typeof studentQuerySchema>, @Auth() ctx: AuthContext) {
    return this.students.list(q, ctx.permissions);
  }

  @RequirePermission('students.read')
  @Get('students')
  list(@Query(new Valid(studentQuerySchema)) q: In<typeof studentQuerySchema>, @Auth() ctx: AuthContext) {
    return this.students.list(q, ctx.permissions);
  }

  @RequirePermission('students.create')
  @Post('students')
  create(@Body(new Valid(createStudentSchema)) b: In<typeof createStudentSchema>, @CurrentActor() actor: Actor) {
    return this.students.create(b, actor);
  }

  // Declared before students/:id, which would otherwise take "export.csv" for an id.
  @RequirePermission('students.read')
  @Get('students/export.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="students.csv"')
  @Header('Cache-Control', 'private, no-store')
  exportCsv(@CurrentActor() actor: Actor) {
    return this.students.exportCsv(actor);
  }

  @RequirePermission('students.read')
  @Get('students/:id')
  get(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.students.get(id, ctx.permissions);
  }

  @RequirePermission('students.update')
  @Patch('students/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(updateStudentSchema)) b: In<typeof updateStudentSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.students.update(id, b, ctx.permissions, actor);
  }

  @RequirePermission('enrollments.create')
  @Post('sections/allocations')
  @HttpCode(200)
  allocate(@Body(new Valid(allocateSchema)) b: In<typeof allocateSchema>, @CurrentActor() actor: Actor) {
    return this.students.allocate(b, actor);
  }

  @RequirePermission('enrollments.section_change')
  @Post('students/:id/section-change')
  @HttpCode(200)
  changeSection(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(sectionChangeSchema)) b: In<typeof sectionChangeSchema>, @CurrentActor() actor: Actor) {
    return this.students.changeSection(id, b, actor);
  }

  @RequirePermission('students.status.change')
  @Post('students/:id/status-changes')
  @HttpCode(200)
  changeStatus(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(statusChangeSchema)) b: In<typeof statusChangeSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.students.changeStatus(id, b, ctx.permissions, actor);
  }

  @RequirePermission('guardians.manage')
  @Post('students/:id/guardians')
  link(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(linkGuardianSchema)) b: In<typeof linkGuardianSchema>, @CurrentActor() actor: Actor) {
    return this.students.linkGuardian(id, b, actor);
  }

  @RequirePermission('guardians.manage')
  @Patch('students/:id/guardians/:guardianId')
  updateGuardian(@Param('id', ParseUUIDPipe) id: string, @Param('guardianId', ParseUUIDPipe) guardianId: string, @Body(new Valid(updateGuardianSchema)) b: In<typeof updateGuardianSchema>, @CurrentActor() actor: Actor) {
    return this.students.updateGuardian(id, guardianId, b, actor);
  }

  @RequirePermission('guardians.manage')
  @Delete('students/:id/guardians/:guardianId')
  @HttpCode(204)
  async unlink(@Param('id', ParseUUIDPipe) id: string, @Param('guardianId', ParseUUIDPipe) guardianId: string, @CurrentActor() actor: Actor) {
    await this.students.unlinkGuardian(id, guardianId, actor);
  }
}
