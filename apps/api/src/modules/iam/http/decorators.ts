import { SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '../domain/permissions.js';

type Scope = 'ALL' | 'ASSIGNED';

export const ROUTE_ACCESS = 'erp:route-access';

export type RouteAccess =
  | { kind: 'public' }
  | { kind: 'authenticated'; allowBeforeMfaSetup: boolean }
  | { kind: 'permission'; key: PermissionKey; scopes: readonly Scope[] };

const mark = (v: RouteAccess) => SetMetadata(ROUTE_ACCESS, v);

/** Reachable without a session. */
export const Public = () => mark({ kind: 'public' });
/** Any signed-in user, acting on their own account. */
export const Authenticated = (o: { allowBeforeMfaSetup?: boolean } = {}) =>
  mark({ kind: 'authenticated', allowBeforeMfaSetup: o.allowBeforeMfaSetup ?? false });
/**
 * Requires the permission school-wide unless other scopes are listed. A handler that lists a narrower
 * scope takes on the duty of restricting what it returns or changes to that scope.
 */
export const RequirePermission = (key: PermissionKey, o: { scopes: readonly Scope[] } = { scopes: ['ALL'] }) =>
  mark({ kind: 'permission', key, scopes: o.scopes });
