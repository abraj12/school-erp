import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import {
  applicationFileSchema, assignEnquirySchema, publicApplicationSchema, recordAssessmentSchema, trackApplicationSchema,
  applicationQuerySchema, applicationTransitionSchema, convertEnquirySchema, createApplicationSchema, createAssessmentSchema,
  createCycleSchema, createDocumentTypeSchema, createEnquirySchema, createFollowupSchema, enquiryQuerySchema,
  enquiryTransitionSchema, publicEnquirySchema, registerApplicationSchema, seatsSchema, verifyDocumentSchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { Auth, CurrentActor, Req, type Actor, type AppRequest, type AuthContext } from '../../common/request-context.js';
import { Valid } from '../../common/zod.js';
import { Public, RequirePermission } from '../iam/http/decorators.js';
import { RateLimiter } from '../iam/infra/rate-limiter.js';
import { ApplicationsService } from './applications.service.js';
import { EnquiriesService } from './enquiries.service.js';

type In<S extends z.ZodType> = z.output<S>;

@Controller()
export class AdmissionsController {
  constructor(
    private readonly enquiries: EnquiriesService,
    private readonly applications: ApplicationsService,
    private readonly limiter: RateLimiter,
  ) {}

  @Public()
  @Get('public/enquiry-options')
  options() {
    return this.enquiries.options();
  }

  @Public()
  @Post('public/enquiries')
  @HttpCode(202)
  async publicEnquiry(@Body(new Valid(publicEnquirySchema)) b: In<typeof publicEnquirySchema>, @Req() req: AppRequest, @CurrentActor() actor: Actor) {
    await this.limiter.hit(`public-enquiry:${req.ip}`, 10, 60);
    const { company, ...fields } = b;
    // Same answer for a bot, a duplicate and a new enquiry, so the response teaches nothing.
    if (!company) await this.enquiries.capture({ ...fields, source: 'WEBSITE' }, actor);
    return { received: true };
  }

  @Public()
  @Get('public/admission-options')
  admissionOptions() {
    return this.applications.publicOptions();
  }

  @Public()
  @Post('public/applications')
  async publicApplication(@Body(new Valid(publicApplicationSchema)) b: In<typeof publicApplicationSchema>, @Req() req: AppRequest, @CurrentActor() actor: Actor) {
    await this.limiter.hit(`public-application:${req.ip}`, 5, 3600);
    return this.applications.applyOnline(b, actor);
  }

  // The token travels in the body, so it stays out of access logs.
  @Public()
  @Post('public/applications/track')
  @HttpCode(200)
  async trackApplication(@Body(new Valid(trackApplicationSchema)) b: In<typeof trackApplicationSchema>, @Req() req: AppRequest) {
    await this.limiter.hit(`application-track:${req.ip}`, 60, 3600);
    return this.applications.track(b.token);
  }

  @RequirePermission('enquiries.manage')
  @Get('enquiry-officers')
  async officers() {
    return { items: await this.enquiries.officers(), nextCursor: null };
  }

  @RequirePermission('enquiries.manage')
  @Patch('enquiries/:id')
  assignEnquiry(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(assignEnquirySchema)) b: In<typeof assignEnquirySchema>, @CurrentActor() actor: Actor) {
    return this.enquiries.assign(id, b.assignedTo, actor);
  }

  @RequirePermission('enquiries.manage')
  @Post('enquiries/:id/followups/:followupId/done')
  @HttpCode(200)
  followupDone(@Param('id', ParseUUIDPipe) id: string, @Param('followupId', ParseUUIDPipe) followupId: string, @CurrentActor() actor: Actor) {
    return this.enquiries.completeFollowup(id, followupId, actor);
  }

  @RequirePermission('applications.read')
  @Get('admission-cycles/:id/funnel')
  funnel(@Param('id', ParseUUIDPipe) id: string) {
    return this.applications.funnel(id);
  }

  @RequirePermission('applications.read')
  @Get('applications/:id/offer-letter.pdf')
  offerLetter(@Param('id', ParseUUIDPipe) id: string) {
    return this.applications.offerLetter(id);
  }

  @RequirePermission('applications.manage')
  @Patch('applications/:id/assessments/:assessmentId')
  recordAssessment(@Param('id', ParseUUIDPipe) id: string, @Param('assessmentId', ParseUUIDPipe) assessmentId: string, @Body(new Valid(recordAssessmentSchema)) b: In<typeof recordAssessmentSchema>, @CurrentActor() actor: Actor) {
    return this.applications.recordAssessment(id, assessmentId, b, actor);
  }

  @RequirePermission('applications.manage')
  @Post('applications/:id/documents/:typeId/file')
  attachDocument(@Param('id', ParseUUIDPipe) id: string, @Param('typeId', ParseUUIDPipe) typeId: string, @Body(new Valid(applicationFileSchema)) b: In<typeof applicationFileSchema>, @CurrentActor() actor: Actor) {
    return this.applications.attachDocument(id, typeId, b.fileId, actor);
  }

  @RequirePermission('enquiries.read')
  @Get('enquiries')
  listEnquiries(@Query(new Valid(enquiryQuerySchema)) q: In<typeof enquiryQuerySchema>) {
    return this.enquiries.list(q);
  }

  @RequirePermission('enquiries.create')
  @Post('enquiries')
  createEnquiry(@Body(new Valid(createEnquirySchema)) b: In<typeof createEnquirySchema>, @CurrentActor() actor: Actor) {
    return this.enquiries.capture(b, actor);
  }

  @RequirePermission('enquiries.read')
  @Get('enquiries/:id')
  getEnquiry(@Param('id', ParseUUIDPipe) id: string) {
    return this.enquiries.get(id);
  }

  @RequirePermission('enquiries.manage')
  @Post('enquiries/:id/transitions')
  @HttpCode(200)
  moveEnquiry(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(enquiryTransitionSchema)) b: In<typeof enquiryTransitionSchema>, @CurrentActor() actor: Actor) {
    return this.enquiries.transition(id, b, actor);
  }

  @RequirePermission('enquiries.manage')
  @Post('enquiries/:id/followups')
  followup(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(createFollowupSchema)) b: In<typeof createFollowupSchema>, @CurrentActor() actor: Actor) {
    return this.enquiries.addFollowup(id, b, actor);
  }

  @RequirePermission('applications.manage')
  @Post('enquiries/:id/convert')
  convert(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(convertEnquirySchema)) b: In<typeof convertEnquirySchema>, @CurrentActor() actor: Actor) {
    return this.applications.convertEnquiry(id, b.admissionCycleId, actor);
  }

  @RequirePermission('applications.read')
  @Get('admission-cycles')
  async cycles() {
    return { items: await this.applications.cycles(), nextCursor: null };
  }

  @RequirePermission('admission_cycles.manage')
  @Post('admission-cycles')
  createCycle(@Body(new Valid(createCycleSchema)) b: In<typeof createCycleSchema>, @CurrentActor() actor: Actor) {
    return this.applications.createCycle(b, actor);
  }

  @RequirePermission('admission_cycles.manage')
  @Put('admission-cycles/:id/seats')
  seats(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(seatsSchema)) b: In<typeof seatsSchema>, @CurrentActor() actor: Actor) {
    return this.applications.setSeats(id, b, actor);
  }

  @RequirePermission('applications.read')
  @Get('document-types')
  async documentTypes() {
    return { items: await this.applications.documentTypes(), nextCursor: null };
  }

  @RequirePermission('admission_cycles.manage')
  @Post('document-types')
  createDocumentType(@Body(new Valid(createDocumentTypeSchema)) b: In<typeof createDocumentTypeSchema>, @CurrentActor() actor: Actor) {
    return this.applications.createDocumentType(b, actor);
  }

  @RequirePermission('applications.read')
  @Get('applications')
  list(@Query(new Valid(applicationQuerySchema)) q: In<typeof applicationQuerySchema>) {
    return this.applications.list(q);
  }

  @RequirePermission('applications.manage')
  @Post('applications')
  create(@Body(new Valid(createApplicationSchema)) b: In<typeof createApplicationSchema>, @CurrentActor() actor: Actor) {
    return this.applications.create(b, actor);
  }

  @RequirePermission('applications.read')
  @Get('applications/:id')
  get(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    return this.applications.get(id, ctx);
  }

  /** The service checks whether this particular move needs applications.manage or applications.approve. */
  @RequirePermission('applications.read')
  @Post('applications/:id/transitions')
  @HttpCode(200)
  move(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(applicationTransitionSchema)) b: In<typeof applicationTransitionSchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.applications.transition(id, b, ctx, actor);
  }

  @RequirePermission('applications.manage')
  @Post('applications/:id/assessments')
  assessment(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(createAssessmentSchema)) b: In<typeof createAssessmentSchema>, @CurrentActor() actor: Actor) {
    return this.applications.addAssessment(id, b, actor);
  }

  @RequirePermission('applications.manage')
  @Put('applications/:id/documents/:typeId')
  document(@Param('id', ParseUUIDPipe) id: string, @Param('typeId', ParseUUIDPipe) typeId: string, @Body(new Valid(verifyDocumentSchema)) b: In<typeof verifyDocumentSchema>, @CurrentActor() actor: Actor) {
    return this.applications.verifyDocument(id, typeId, b.verification, actor);
  }

  @RequirePermission('applications.register')
  @Post('applications/:id/register')
  register(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(registerApplicationSchema)) b: In<typeof registerApplicationSchema>, @CurrentActor() actor: Actor) {
    return this.applications.register(id, b, actor);
  }
}
