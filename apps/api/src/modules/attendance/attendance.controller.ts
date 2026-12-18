import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import {
  attendanceHistoryQuerySchema, attendanceSectionsQuerySchema, correctRecordSchema, createLeaveRequestSchema,
  leaveDecisionSchema, lowAttendanceQuerySchema, monthlyQuerySchema, openRegisterSchema, saveRecordsSchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../common/request-context.js';
import { Valid } from '../../common/zod.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { AttendanceService } from './attendance.service.js';

type In<S extends z.ZodType> = z.output<S>;
// The service restricts ASSIGNED callers to sections they currently teach.
const scopes = ['ALL', 'ASSIGNED'] as const;

@Controller()
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @RequirePermission('attendance.read', { scopes })
  @Get('attendance/sections')
  async sections(@Query(new Valid(attendanceSectionsQuerySchema)) q: In<typeof attendanceSectionsQuerySchema>, @Auth() ctx: AuthContext) {
    return { items: await this.attendance.sections(q.date, ctx), nextCursor: null };
  }

  @RequirePermission('attendance.mark', { scopes })
  @Post('attendance/registers')
  @HttpCode(200)
  open(@Body(new Valid(openRegisterSchema)) b: In<typeof openRegisterSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.attendance.open(b.sectionId, b.date, ctx, actor);
  }

  @RequirePermission('attendance.read', { scopes })
  @Get('attendance/registers/:id')
  get(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.attendance.get(id, ctx);
  }

  @RequirePermission('attendance.mark', { scopes })
  @Put('attendance/registers/:id/records')
  save(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(saveRecordsSchema)) b: In<typeof saveRecordsSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.attendance.save(id, b, ctx, actor);
  }

  @RequirePermission('attendance.mark', { scopes })
  @Post('attendance/registers/:id/submit')
  @HttpCode(200)
  submit(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.attendance.submit(id, ctx, actor);
  }

  @RequirePermission('attendance.read')
  @Get('attendance/board')
  async board(@Query(new Valid(attendanceSectionsQuerySchema)) q: In<typeof attendanceSectionsQuerySchema>) {
    return { items: await this.attendance.board(q.date), nextCursor: null };
  }

  @RequirePermission('attendance.read', { scopes })
  @Get('students/:id/attendance')
  history(@Param('id', ParseUUIDPipe) id: string, @Query(new Valid(attendanceHistoryQuerySchema)) q: In<typeof attendanceHistoryQuerySchema>, @Auth() ctx: AuthContext) {
    return this.attendance.history(id, q.academicYearId, ctx);
  }

  @RequirePermission('student_leave.read', { scopes })
  @Get('students/:id/leave-requests')
  async leaveRequests(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return { items: await this.attendance.leaveRequests(id, ctx), nextCursor: null };
  }

  @RequirePermission('student_leave.manage', { scopes })
  @Post('students/:id/leave-requests')
  requestLeave(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(createLeaveRequestSchema)) b: In<typeof createLeaveRequestSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.attendance.requestLeave(id, b, ctx, actor);
  }

  @RequirePermission('student_leave.manage', { scopes })
  @Post('leave-requests/:id/decision')
  @HttpCode(200)
  decideLeave(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(leaveDecisionSchema)) b: In<typeof leaveDecisionSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.attendance.decideLeave(id, b.decision, ctx, actor);
  }

  /** Derived entirely from the caller's own teaching assignments, so it needs no permission key. */
  @Authenticated()
  @Get('me/teaching/today')
  teachingToday(@Auth() ctx: AuthContext) {
    return this.attendance.teachingToday(ctx.personId);
  }

  @RequirePermission('attendance.read', { scopes })
  @Get('attendance/monthly')
  monthly(@Query(new Valid(monthlyQuerySchema)) q: In<typeof monthlyQuerySchema>, @Auth() ctx: AuthContext) {
    return this.attendance.monthly(q.sectionId, q.month, ctx);
  }

  @RequirePermission('attendance.read')
  @Get('attendance/low')
  async low(@Query(new Valid(lowAttendanceQuerySchema)) q: In<typeof lowAttendanceQuerySchema>) {
    return { items: await this.attendance.low(q.academicYearId, q.below, q.sectionId), nextCursor: null };
  }

  @RequirePermission('attendance.correct')
  @Post('attendance/records/:id/corrections')
  @HttpCode(200)
  correct(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(correctRecordSchema)) b: In<typeof correctRecordSchema>, @CurrentActor() actor: Actor) {
    return this.attendance.correct(id, b, actor);
  }
}
