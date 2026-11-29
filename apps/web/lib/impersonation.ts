'use client';

import { getAccessToken, getRefreshToken, storeTokens } from './api';
import type { ImpersonationResult } from './live-api';

const KEY = 'isp_impersonation';

export interface ImpersonationState {
  accessToken: string;
  refreshToken: string | null;
  actorName: string;
  actorRole: string;
  targetName: string;
  targetRole: string;
  returnTo: string;
}

/**
 * Swaps the current admin tokens for a short-lived impersonation token while
 * keeping the original tokens in sessionStorage for the "Back to Admin" action.
 */
export function beginImpersonation(result: ImpersonationResult) {
  const accessToken = getAccessToken();
  if (!accessToken) {
    throw new Error('No active admin session');
  }

  const state: ImpersonationState = {
    accessToken,
    refreshToken: getRefreshToken(),
    actorName: result.impersonatedBy.name,
    actorRole: result.impersonatedBy.role,
    targetName: result.user.name,
    targetRole: result.user.role,
    returnTo: `${window.location.pathname}${window.location.search}`,
  };

  localStorage.setItem(KEY, JSON.stringify(state));
  storeTokens(result.accessToken, result.refreshToken);
  window.location.href = result.user.role === 'client' ? '/portal' : '/dashboard';
}

export function getImpersonation(): ImpersonationState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ImpersonationState;
    if (!parsed?.accessToken || !parsed?.targetName) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function endImpersonation() {
  const state = getImpersonation();
  if (!state) return;
  storeTokens(state.accessToken, state.refreshToken ?? '');
  localStorage.removeItem(KEY);
  window.location.href = state.returnTo || '/dashboard';
}

export function clearImpersonation() {
  if (typeof window !== 'undefined') {
    localStorage.removeItem(KEY);
  }
}
