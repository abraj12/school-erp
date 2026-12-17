import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  createDepartmentSchema, createEmployeeSchema, subjectQuerySchema, updateDepartmentSchema, updateEmployeeSchema, updateSubjectSchema, exitEmployeeSchema, createSubjectSchema, createTeachingAssignmentSchema, endTeachingAssignmentSchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { Valid } from '../../common/zod.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { StaffService } from './staff.service.js';

type In<S extends z.ZodType> = z.output<S>;
const list = <T>(items: T[]) => ({ items, nextCursor: null });

@Controller()
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @RequirePermission('departments.read')
  @Get('departments')
  async departments() {
    return list(await this.staff.listDepartments());
  }

  @RequirePermission('departments.manage')
  @Post('departments')
  createDepartment(@Body(new Valid(createDepartmentSchema)) b: In<typeof createDepartmentSchema>, @CurrentActor() actor: Actor) {
    return this.staff.createDepartment(b, actor);
  }

  @RequirePermission('departments.manage')
  @Patch('departments/:id')
  updateDepartment(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(updateDepartmentSchema)) b: In<typeof updateDepartmentSchema>, @CurrentActor() actor: Actor) {
    return this.staff.setHead(id, b.headId, actor);
  }

  @RequirePermission('employees.manage')
  @Patch('employees/:id')
  updateEmployee(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(updateEmployeeSchema)) b: In<typeof updateEmployeeSchema>, @CurrentActor() actor: Actor) {
    return this.staff.updateEmployee(id, b, actor);
  }

  @RequirePermission('employees.read')
  @Get('employees')
  async employees() {
    return list(await this.staff.listEmployees());
  }

  @RequirePermission('employees.manage')
  @Post('employees')
  createEmployee(@Body(new Valid(createEmployeeSchema)) b: In<typeof createEmployeeSchema>, @CurrentActor() actor: Actor) {
    return this.staff.createEmployee(b, actor);
  }

  @RequirePermission('employees.manage')
  @Post('employees/:id/exit')
  @HttpCode(200)
  exit(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(exitEmployeeSchema)) b: In<typeof exitEmployeeSchema>, @CurrentActor() actor: Actor) {
    return this.staff.exitEmployee(id, b, actor);
  }

  @RequirePermission('subjects.read')
  @Get('subjects')
  async subjects(@Query(new Valid(subjectQuerySchema)) q: In<typeof subjectQuerySchema>) {
    return list(await this.staff.listSubjects(q.includeArchived));
  }

  @RequirePermission('subjects.manage')
  @Patch('subjects/:id')
  updateSubject(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(updateSubjectSchema)) b: In<typeof updateSubjectSchema>, @CurrentActor() actor: Actor) {
    return this.staff.updateSubject(id, b, actor);
  }

  @RequirePermission('subjects.manage')
  @Post('subjects')
  createSubject(@Body(new Valid(createSubjectSchema)) b: In<typeof createSubjectSchema>, @CurrentActor() actor: Actor) {
    return this.staff.createSubject(b, actor);
  }

  @RequirePermission('teaching_assignments.read')
  @Get('teaching-assignments')
  async assignments() {
    return list(await this.staff.listAssignments());
  }

  @RequirePermission('teaching_assignments.manage')
  @Post('teaching-assignments')
  assign(@Body(new Valid(createTeachingAssignmentSchema)) b: In<typeof createTeachingAssignmentSchema>, @CurrentActor() actor: Actor) {
    return this.staff.assign(b, actor);
  }

  @RequirePermission('teaching_assignments.manage')
  @Post('teaching-assignments/:id/end')
  @HttpCode(200)
  end(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(endTeachingAssignmentSchema)) b: In<typeof endTeachingAssignmentSchema>, @CurrentActor() actor: Actor) {
    return this.staff.end(id, b.validUntil, actor);
  }
}
