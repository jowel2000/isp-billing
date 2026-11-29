'use client';

import type { ImpersonationResult } from './live-api';
import {
  getActiveSession,
  getActiveImpersonation,
  getImpersonationForSlot,
  listSessions,
  removeImpersonationForSlot,
  setActiveSession,
  setImpersonation,
  storeSession,
  type ImpersonationEntry,
  type ImpersonationState,
} from './session-store';

export type { ImpersonationState };

/**
 * Login-as creates a separate session slot and opens it in a new tab. The
 * current tab's session is untouched, so Super Admin can stay signed in while
 * Admin/Staff/Client sessions run side by side.
 */
export function beginImpersonation(result: ImpersonationResult) {
  const previous = getActiveSession();
  if (!previous) {
    throw new Error('No active admin session');
  }

  const target = storeSession({
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
    user: result.user,
    setActive: false,
  });

  const entry: ImpersonationEntry = {
    previousSlotId: previous.id,
    actorName: result.impersonatedBy.name,
    actorRole: result.impersonatedBy.role,
    targetName: result.user.name,
    targetRole: result.user.role,
    returnTo: `${window.location.pathname}${window.location.search}`,
  };
  setImpersonation(target.id, entry);

  const path = result.user.role === 'client' ? '/portal' : '/dashboard';
  const url = `${path}?session=${encodeURIComponent(target.id)}`;
  const opened = window.open(url, '_blank');
  if (opened) {
    opened.opener = null;
    return;
  }

  // Popup blocked: switch this tab to the new slot instead.
  setActiveSession(target.id);
  window.location.href = url;
}

export function getImpersonation(): ImpersonationState | null {
  return getActiveImpersonation();
}

/** Back to the admin slot that initiated this Login-as session. */
export function endImpersonation() {
  const state = getImpersonation();
  if (!state) return;

  removeImpersonationForSlot(state.targetSlotId);
  const previous = listSessions().find(
    (slot) => slot.id === state.previousSlotId,
  );

  if (previous && setActiveSession(previous.id)) {
    window.location.href =
      previous.user.role === 'client'
        ? '/portal'
        : state.returnTo || '/dashboard';
    return;
  }

  window.location.href = '/login';
}

/** Remove the impersonation banner entry for the active slot (logout). */
export function clearImpersonation() {
  const active = getActiveSession();
  if (!active) return;
  if (getImpersonationForSlot(active.id)) {
    removeImpersonationForSlot(active.id);
  }
}
