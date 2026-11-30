import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../auth/types/auth-user';

const SENSITIVE_KEY = /(pass(word)?|pin|token|secret|authorization|cookie|api[_-]?key)/i;

function safeJson(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value.length > 4000 ? `${value.slice(0, 4000)}…` : value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => safeJson(item, depth + 1));

  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 80)) {
    output[key] = SENSITIVE_KEY.test(key) ? '[REDACTED]' : safeJson(item, depth + 1);
  }
  return output;
}

export function sanitizePayload(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  try {
    return JSON.stringify(safeJson(value)).slice(0, 12000);
  } catch {
    return '[unserializable payload]';
  }
}

export interface ErrorLogInput {
  tenantId?: string | null;
  source: 'frontend' | 'backend' | string;
  severity?: 'info' | 'warning' | 'error' | 'critical' | string;
  errorTitle: string;
  message: string;
  stackTrace?: string | null;
  routeOrEndpoint?: string | null;
  httpMethod?: string | null;
  requestPayload?: unknown;
  userContext?: unknown;
}

@Injectable()
export class ErrorLogsService {
  private readonly logger = new Logger('ErrorLogs');
  private logging = false;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Never throws and has a hard recursion guard. If writing the log fails we
   * fall back to a single console line; the logger must never log itself.
   */
  async logServerError(input: ErrorLogInput): Promise<void> {
    if (this.logging) return;
    this.logging = true;
    try {
      await this.prisma.errorLog.create({
        data: {
          tenantId: input.tenantId ?? null,
          source: input.source,
          severity: input.severity ?? 'error',
          errorTitle: String(input.errorTitle || 'Unknown error').slice(0, 300),
          message: String(input.message || 'Unknown error').slice(0, 8000),
          stackTrace: input.stackTrace ? String(input.stackTrace).slice(0, 20000) : null,
          routeOrEndpoint: input.routeOrEndpoint
            ? String(input.routeOrEndpoint).slice(0, 500)
            : null,
          httpMethod: input.httpMethod ? String(input.httpMethod).slice(0, 20) : null,
          requestPayload: sanitizePayload(input.requestPayload),
          userContext: sanitizePayload(input.userContext),
        },
      });
    } catch (error) {
      // Last-resort diagnostics only. Never recurse into another DB write.
      this.logger.error(
        `Could not persist error log: ${(error as Error)?.message ?? 'unknown error'}`,
      );
    } finally {
      this.logging = false;
    }
  }

  async createFromFrontend(actor: AuthUser | null, input: ErrorLogInput) {
    await this.logServerError({
      ...input,
      tenantId: actor?.tenantId ?? null,
      source: 'frontend',
      userContext: {
        id: actor?.id ?? null,
        name: actor?.name ?? null,
        role: actor?.role ?? null,
        clientId: actor?.clientId ?? null,
        ...(typeof input.userContext === 'object' && input.userContext
          ? (input.userContext as Record<string, unknown>)
          : {}),
      },
    });
    return { accepted: true };
  }

  async list(query: {
    source?: string;
    severity?: string;
    resolved?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));
    const search = query.search?.trim();
    const where: any = {
      ...(query.source ? { source: query.source } : {}),
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.resolved === 'true'
        ? { isResolved: true }
        : query.resolved === 'false'
          ? { isResolved: false }
          : {}),
      ...(search
        ? {
            OR: [
              { errorTitle: { contains: search, mode: 'insensitive' } },
              { message: { contains: search, mode: 'insensitive' } },
              { routeOrEndpoint: { contains: search, mode: 'insensitive' } },
              { userContext: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.errorLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.errorLog.count({ where }),
    ]);

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async get(id: string) {
    const log = await this.prisma.errorLog.findUnique({ where: { id } });
    if (!log) throw new NotFoundException('Error log not found');
    return log;
  }

  async resolve(id: string, actor: AuthUser, resolved: boolean) {
    const log = await this.prisma.errorLog.findUnique({ where: { id } });
    if (!log) throw new NotFoundException('Error log not found');
    return this.prisma.errorLog.update({
      where: { id },
      data: {
        isResolved: resolved,
        resolvedAt: resolved ? new Date() : null,
        resolvedById: resolved ? actor.id : null,
      },
    });
  }

  async stats() {
    const [total, unresolved, frontend, backend] = await this.prisma.$transaction([
      this.prisma.errorLog.count(),
      this.prisma.errorLog.count({ where: { isResolved: false } }),
      this.prisma.errorLog.count({ where: { source: 'frontend' } }),
      this.prisma.errorLog.count({ where: { source: 'backend' } }),
    ]);
    return { total, unresolved, frontend, backend };
  }
}
