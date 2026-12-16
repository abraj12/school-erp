import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import {
  createHolidaySchema, createTermSchema, holidayQuerySchema, sessionConfigSchema, workingDaysQuerySchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { Valid } from '../../common/zod.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { CalendarService } from './calendar.service.js';

type In<S extends z.ZodType> = z.output<S>;

@Controller()
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @RequirePermission('academic_years.read')
  @Get('academic-years/:id/session-config')
  config(@Param('id', ParseUUIDPipe) id: string) {
    return this.calendar.sessionConfig(id);
  }

  @RequirePermission('session_config.manage')
  @Put('academic-years/:id/session-config')
  saveConfig(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(sessionConfigSchema)) b: In<typeof sessionConfigSchema>, @CurrentActor() actor: Actor) {
    return this.calendar.saveSessionConfig(id, b, actor);
  }

  @RequirePermission('academic_years.read')
  @Get('academic-years/:id/terms')
  async terms(@Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.calendar.terms(id), nextCursor: null };
  }

  @RequirePermission('session_config.manage')
  @Post('academic-years/:id/terms')
  createTerm(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(createTermSchema)) b: In<typeof createTermSchema>, @CurrentActor() actor: Actor) {
    return this.calendar.createTerm(id, b, actor);
  }

  @RequirePermission('session_config.manage')
  @Delete('terms/:id')
  @HttpCode(204)
  async deleteTerm(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    await this.calendar.deleteTerm(id, actor);
  }

  @RequirePermission('academic_years.read')
  @Get('holidays')
  async holidays(@Query(new Valid(holidayQuerySchema)) q: In<typeof holidayQuerySchema>) {
    return { items: await this.calendar.holidays(q.academicYearId), nextCursor: null };
  }

  @RequirePermission('holidays.manage')
  @Post('holidays')
  declare(@Body(new Valid(createHolidaySchema)) b: In<typeof createHolidaySchema>, @CurrentActor() actor: Actor) {
    return this.calendar.declare(b, actor);
  }

  @RequirePermission('holidays.manage')
  @Delete('holidays/:id')
  @HttpCode(204)
  async cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    await this.calendar.cancel(id, actor);
  }

  @RequirePermission('academic_years.read')
  @Get('working-days')
  workingDays(@Query(new Valid(workingDaysQuerySchema)) q: In<typeof workingDaysQuerySchema>) {
    return this.calendar.workingDays(q);
  }
}
