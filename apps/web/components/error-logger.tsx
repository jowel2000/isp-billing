'use client';

import { useEffect } from 'react';
import { logFrontendError } from '@/lib/error-logger';

export function ErrorLogger() {
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      void logFrontendError({
        title: event.message || 'Window error',
        message: event.message || 'Unknown window error',
        stack: event.error?.stack ?? null,
        route: window.location.pathname,
        severity: 'error',
      });
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      void logFrontendError({
        title: 'Unhandled promise rejection',
        message: reason instanceof Error ? reason.message : String(reason),
        stack: reason instanceof Error ? reason.stack : null,
        route: window.location.pathname,
        severity: 'error',
      });
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);

  return null;
}
