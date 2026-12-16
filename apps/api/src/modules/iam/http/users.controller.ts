import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import {
  assignRoleSchema, createRoleSchema, inviteUserSchema, pageQuerySchema, updateRoleSchema, userTransitionSchema,
} from '@erp/contracts';
import type { z } from 'zod';
import { CurrentActor, type Actor } from '../../../common/request-context.js';
import { Valid } from '../../../common/zod.js';
import { RolesService } from '../application/roles.service.js';
import { UsersService } from '../application/users.service.js';
import { RequirePermission } from './decorators.js';

@Controller()
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly roles: RolesService,
  ) {}

  @RequirePermission('users.read')
  @Get('users')
  list(@Query(new Valid(pageQuerySchema)) q: z.output<typeof pageQuerySchema>) {
    return this.users.list(q.limit, q.cursor);
  }

  @RequirePermission('users.manage')
  @Post('users')
  invite(@Body(new Valid(inviteUserSchema)) b: z.infer<typeof inviteUserSchema>, @CurrentActor() actor: Actor) {
    return this.users.invite(b, actor);
  }

  @RequirePermission('users.manage')
  @Post('users/:id/transitions')
  @HttpCode(200)
  transition(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(userTransitionSchema)) b: z.infer<typeof userTransitionSchema>, @CurrentActor() actor: Actor) {
    return this.users.transition(id, b.to, b.reason, actor);
  }

  @RequirePermission('roles.assign')
  @Post('users/:id/roles')
  assign(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(assignRoleSchema)) b: z.infer<typeof assignRoleSchema>, @CurrentActor() actor: Actor) {
    return this.roles.assign(id, b, actor);
  }

  @RequirePermission('roles.assign')
  @Post('user-roles/:id/approve')
  @HttpCode(200)
  approve(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.roles.approve(id, actor);
  }

  @RequirePermission('roles.assign')
  @Delete('user-roles/:id')
  @HttpCode(204)
  async revoke(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    await this.roles.revoke(id, actor);
  }

  @RequirePermission('roles.read')
  @Get('roles')
  async listRoles() {
    return { items: await this.roles.list(), nextCursor: null };
  }

  @RequirePermission('roles.read')
  @Get('permissions')
  async listPermissions() {
    return { items: await this.roles.permissions(), nextCursor: null };
  }

  @RequirePermission('roles.manage')
  @Post('roles')
  createRole(@Body(new Valid(createRoleSchema)) b: z.infer<typeof createRoleSchema>, @CurrentActor() actor: Actor) {
    return this.roles.create(b, actor);
  }

  @RequirePermission('roles.manage')
  @Put('roles/:id')
  updateRole(@Param('id', ParseUUIDPipe) id: string, @Body(new Valid(updateRoleSchema)) b: z.infer<typeof updateRoleSchema>, @CurrentActor() actor: Actor) {
    return this.roles.update(id, b, actor);
  }
}
