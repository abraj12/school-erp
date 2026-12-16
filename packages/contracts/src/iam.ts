import { z } from 'zod';

export const scopeSchema = z.enum(['OWN', 'LINKED', 'ASSIGNED', 'CLASS', 'DEPARTMENT', 'HOSTEL', 'TRIP', 'ALL']);

export const inviteUserSchema = z.object({
  email: z.email().max(254),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100).optional(),
});
export const userTransitionSchema = z.object({
  to: z.enum(['ACTIVE', 'DISABLED']),
  reason: z.string().trim().min(3).max(500),
});
export const assignRoleSchema = z.object({
  roleKey: z.string().min(1).max(64),
  validUntil: z.iso.date().optional(),
});
const roleBody = {
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(500),
  grants: z.array(z.object({ permission: z.string(), scope: scopeSchema })).max(500),
};
export const createRoleSchema = z.object({
  key: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/, 'Use capital letters, digits and underscores'),
  ...roleBody,
});
export const updateRoleSchema = z.object(roleBody);

export const pageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.uuid().optional(),
});
export const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().regex(/^\d+$/).optional(),
  action: z.string().max(100).optional(),
  entityType: z.string().max(100).optional(),
  entityId: z.uuid().optional(),
  actorUserId: z.uuid().optional(),
});

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
