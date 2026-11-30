'use client';

import { useEffect } from 'react';
import { logFrontendError } from '@/lib/error-logger';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    void logFrontendError({
      title: 'Application route error',
      message: error.message || 'Unknown route error',
      stack: error.stack ?? null,
      route: typeof window !== 'undefined' ? window.location.pathname : null,
      severity: 'critical',
    });
  }, [error]);

  return (
    <div className="demo-card" style={{ margin: 20 }}>
      <h2>কিছু একটা সমস্যা হয়েছে</h2>
      <p className="demo-cell-sub">{error.message}</p>
      <button className="demo-btn primary" type="button" onClick={reset}>
        আবার চেষ্টা করুন
      </button>
    </div>
  );
}
