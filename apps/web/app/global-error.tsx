'use client';

import { useEffect } from 'react';
import { logFrontendError } from '@/lib/error-logger';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    void logFrontendError({
      title: 'Global frontend crash',
      message: error.message || 'Unknown global error',
      stack: error.stack ?? null,
      route: typeof window !== 'undefined' ? window.location.pathname : null,
      severity: 'critical',
    });
  }, [error]);

  return (
    <html lang="bn">
      <body>
        <div style={{ padding: 24, fontFamily: 'sans-serif' }}>
          <h2>Application error</h2>
          <p>{error.message}</p>
          <button type="button" onClick={reset}>Retry</button>
        </div>
      </body>
    </html>
  );
}
