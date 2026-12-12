import { SetMetadata } from '@nestjs/common';

export const ANY_PERMISSIONS_KEY = 'any_required_permissions';

/** Requires at least one of the listed permissions. */
export const RequireAnyPermissions = (...permissions: string[]) =>
  SetMetadata(ANY_PERMISSIONS_KEY, permissions);
