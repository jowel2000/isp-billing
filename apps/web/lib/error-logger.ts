import { API_URL, getAccessToken } from './api';
import { getActiveSession } from './session-store';

const SENSITIVE = /(pass(word)?|pin|token|secret|authorization|cookie|api[_-]?key)/i;

function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.slice(0, 3000);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 40).map((item) => sanitize(item, depth + 1));
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 60)) {
    output[key] = SENSITIVE.test(key) ? '[REDACTED]' : sanitize(item, depth + 1);
  }
  return output;
}

export interface FrontendErrorInput {
  title: string;
  message: string;
  stack?: string | null;
  route?: string | null;
  method?: string | null;
  payload?: unknown;
  severity?: 'info' | 'warning' | 'error' | 'critical';
}

export async function logFrontendError(input: FrontendErrorInput): Promise<void> {
  try {
    if (typeof window === 'undefined') return;
    const route = input.route ?? window.location.pathname;
    if (route.includes('/error-logs')) return;
    const session = getActiveSession();
    const token = getAccessToken();
    const body = {
      source: 'frontend',
      severity: input.severity ?? 'error',
      errorTitle: input.title.slice(0, 300),
      message: input.message.slice(0, 8000),
      stackTrace: input.stack?.slice(0, 20000) ?? null,
      routeOrEndpoint: route.slice(0, 500),
      httpMethod: input.method ?? null,
      requestPayload: sanitize(input.payload),
      userContext: session?.user
        ? {
            id: session.user.id,
            name: session.user.name,
            role: session.user.role,
            clientId: session.user.clientId ?? null,
          }
        : null,
    };

    await fetch(`${API_URL}/error-logs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Error reporting must never break the UI.
  }
}

export function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  return String(error ?? 'Unknown error');
}
