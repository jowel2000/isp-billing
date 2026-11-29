'use client';

import { useEffect, useState } from 'react';
import {
  endImpersonation,
  getImpersonation,
  type ImpersonationState,
} from '@/lib/impersonation';
import { Icon } from './icon';

/**
 * Visible everywhere while an admin is inside another account. The original
 * admin tokens are kept in sessionStorage, so switching back never needs a
 * password re-entry.
 */
export function ImpersonationBanner() {
  const [state, setState] = useState<ImpersonationState | null>(null);

  useEffect(() => {
    setState(getImpersonation());
  }, []);

  if (!state) return null;

  return (
    <div className="impersonation-banner" role="status">
      <span className="impersonation-icon">
        <Icon name="shield" size={16} />
      </span>
      <span className="impersonation-text">
        আপনি <strong>{state.targetName}</strong> হিসেবে লগইন আছেন (
        {state.targetRole.replace('_', ' ')}) · আসল অ্যাকাউন্ট:{' '}
        <strong>{state.actorName}</strong>
      </span>
      <button
        className="demo-btn sm"
        type="button"
        onClick={() => endImpersonation()}
      >
        <Icon name="logout" size={13} />
        Back to {state.actorName}
      </button>
    </div>
  );
}
