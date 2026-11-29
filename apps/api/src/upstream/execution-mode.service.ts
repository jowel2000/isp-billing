import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../auth/types/auth-user';

export type ExecutionMode = 'api' | 'ai';

const SETTING_KEY = 'upstream_execution_mode';

/**
 * Single source of truth for the API vs AI execution mode.
 *
 * Safety rules:
 *  - The value lives in the database, never only in UI state.
 *  - Every worker must call `assertMode()` immediately before acting.
 *  - Switching modes is audited.
 */
@Injectable()
export class ExecutionModeService {
  private readonly logger = new Logger('ExecutionMode');

  constructor(private readonly prisma: PrismaService) {}

  async getMode(tenantId: string): Promise<ExecutionMode> {
    const row = await this.prisma.setting.findUnique({
      where: { tenantId_key: { tenantId, key: SETTING_KEY } },
    });
    return row?.value === 'ai' ? 'ai' : 'api';
  }

  async setMode(actor: AuthUser, mode: ExecutionMode) {
    const normalized: ExecutionMode = mode === 'ai' ? 'ai' : 'api';

    const previous = await this.getMode(actor.tenantId);
    await this.prisma.setting.upsert({
      where: { tenantId_key: { tenantId: actor.tenantId, key: SETTING_KEY } },
      update: { value: normalized },
      create: { tenantId: actor.tenantId, key: SETTING_KEY, value: normalized },
    });

    await this.prisma.auditLog
      .create({
        data: {
          tenantId: actor.tenantId,
          actorId: actor.id,
          action: 'settings.execution_mode.update',
          entityType: 'settings',
          entityId: SETTING_KEY,
          before: JSON.stringify({ mode: previous }),
          after: JSON.stringify({ mode: normalized }),
        },
      })
      .catch(() => undefined);

    this.logger.log(`Execution mode switched ${previous} -> ${normalized} by ${actor.name} (${actor.id})`);
    return { mode: normalized, previous };
  }

  /** Throws unless the current mode equals `expected`. Call right before acting. */
  async assertMode(tenantId: string, expected: ExecutionMode): Promise<ExecutionMode> {
    const mode = await this.getMode(tenantId);
    if (mode !== expected) {
      throw new ConflictException(
        `Execution mode is "${mode}" — the ${expected} worker is disabled`,
      );
    }
    return mode;
  }
}
