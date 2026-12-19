import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  academicYearTransitionSchema, cloneYearSchema, createAcademicYearSchema, createClassSchema, createSectionSchema,
  sectionQuerySchema, updateClassSchema, updateSectionSchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { Valid } from '../../common/zod.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { AcademicsService } from './academics.service.js';

type In<S extends z.ZodType> = z.output<S>;

@Controller()
export class AcademicsController {
  constructor(private readonly academics: AcademicsService) {}

  @RequirePermission('academic_years.read')
  @Get('academic-years')
  async years() {
    return { items: await this.academics.listYears(), nextCursor: null };
  }

  @RequirePermission('academic_years.manage')
  @Post('academic-years')
  createYear(@Body(new Valid(createAcademicYearSchema)) b: In<typeof createAcademicYearSchema>, @CurrentActor() actor: Actor) {
    return this.academics.createYear(b, actor);
  }

  @RequirePermission('academic_years.manage')
  @Post('academic-years/:id/transitions')
  @HttpCode(200)
  transition(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(academicYearTransitionSchema)) b: In<typeof academicYearTransitionSchema>, @CurrentActor() actor: Actor) {
    return this.academics.transitionYear(id, b.to, actor);
  }

  @RequirePermission('academic_years.manage')
  @Post('academic-years/:id/clone')
  @HttpCode(200)
  cloneYear(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(cloneYearSchema)) b: In<typeof cloneYearSchema>, @CurrentActor() actor: Actor) {
    return this.academics.cloneYear(id, b.fromYearId, actor);
  }

  @RequirePermission('academic_years.manage')
  @Get('academic-years/:id/close-checklist')
  closeChecklist(@Param('id', ParseUUIDPipe) id: string) {
    return this.academics.closeChecklist(id);
  }

  @RequirePermission('sections.read')
  @Get('classes')
  async classes() {
    return { items: await this.academics.listClasses(), nextCursor: null };
  }

  @RequirePermission('sections.manage')
  @Post('classes')
  createClass(@Body(new Valid(createClassSchema)) b: In<typeof createClassSchema>, @CurrentActor() actor: Actor) {
    return this.academics.createClass(b, actor);
  }

  @RequirePermission('sections.manage')
  @Patch('classes/:id')
  updateClass(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(updateClassSchema)) b: In<typeof updateClassSchema>, @CurrentActor() actor: Actor) {
    return this.academics.updateClass(id, b, actor);
  }

  @RequirePermission('sections.read')
  @Get('sections')
  async sections(@Query(new Valid(sectionQuerySchema)) q: In<typeof sectionQuerySchema>) {
    return { items: await this.academics.listSections(q.academicYearId), nextCursor: null };
  }

  @RequirePermission('sections.manage')
  @Post('sections')
  createSection(@Body(new Valid(createSectionSchema)) b: In<typeof createSectionSchema>, @CurrentActor() actor: Actor) {
    return this.academics.createSection(b, actor);
  }

  @RequirePermission('sections.manage')
  @Patch('sections/:id')
  updateSection(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(updateSectionSchema)) b: In<typeof updateSectionSchema>, @CurrentActor() actor: Actor) {
    return this.academics.updateSection(id, b, actor);
  }

  @RequirePermission('sections.manage')
  @Post('sections/:id/roll-numbers')
  @HttpCode(200)
  rollNumbers(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.academics.assignRollNumbers(id, actor);
  }

  @RequirePermission('sections.manage')
  @Delete('sections/:id')
  @HttpCode(204)
  async deleteSection(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    await this.academics.deleteSection(id, actor);
  }
}
