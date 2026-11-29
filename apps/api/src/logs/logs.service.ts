import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../auth/types/auth-user';
import { LogQueryDto } from './dto/log-query.dto';

@Injectable()
export class LogsService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    const timer = setInterval(() => {
      this.cleanup().catch(() => undefined);
    }, 24 * 60 * 60 * 1000);
    timer.unref?.();
    this.cleanup().catch(() => undefined);
  }

  async clientLogins(actor: AuthUser, query: LogQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const search = query.search?.trim();
    const letter = query.letter?.trim();
    const where: any = {
      tenantId: actor.tenantId,
      role: 'client',
      ...(query.clientId ? { clientId: query.clientId } : {}),
      ...this.dateWhere(query),
    };

    if (search || letter) {
      const clients = await this.matchingClients(actor.tenantId, query);
      const or: any[] = [];
      if (clients && clients.length) {
        or.push({ clientId: { in: clients.map((client) => client.id) } });
      }
      if (search) or.push({ loginId: { contains: search, mode: 'insensitive' } });
      if (letter) or.push({ loginId: { startsWith: letter, mode: 'insensitive' } });
      if (or.length) where.OR = or;
    }

    const [data, total] = await this.prisma.$transaction([
      this.prisma.userLoginLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.userLoginLog.count({ where }),
    ]);

    return {
      data: await this.attachClients(actor.tenantId, data),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async userLogins(actor: AuthUser, query: LogQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    let roleFilter: any = undefined;
    if (actor.role === 'staff') {
      roleFilter = undefined;
    } else if (actor.role === 'admin') {
      roleFilter = { in: ['staff', 'client'] };
    } else if (query.role) {
      roleFilter = query.role;
    }

    const where: any = {
      tenantId: actor.tenantId,
      ...(roleFilter ? { role: roleFilter } : {}),
      ...(actor.role === 'staff' ? { userId: actor.id } : {}),
      ...(query.userId && actor.role !== 'staff' ? { userId: query.userId } : {}),
      ...this.dateWhere(query),
    };

    const search = query.search?.trim();
    const letter = query.letter?.trim();
    if (search || letter) {
      const or: any[] = [];
      if (search) or.push({ loginId: { contains: search, mode: 'insensitive' } });
      if (letter) or.push({ loginId: { startsWith: letter, mode: 'insensitive' } });
      if (or.length) where.OR = or;
    }

    const [data, total] = await this.prisma.$transaction([
      this.prisma.userLoginLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.userLoginLog.count({ where }),
    ]);

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async audit(actor: AuthUser, query: LogQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const where: any = {
      tenantId: actor.tenantId,
      ...(query.actorId && actor.role !== 'staff' ? { actorId: query.actorId } : {}),
      ...(query.module ? { action: { contains: query.module } } : {}),
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...this.dateWhere(query),
    };

    const visibility: any[] = [];
    if (actor.role === 'staff') {
      visibility.push({ actorId: actor.id });
    } else if (actor.role === 'admin') {
      visibility.push({
        OR: [
          { actorId: null },
          { actor: { is: { role: { name: { not: 'super_admin' } } } } },
        ],
      });
    }

    const search = query.search?.trim();
    const letter = query.letter?.trim();
    if (search || letter) {
      const clients = await this.matchingClients(actor.tenantId, query);
      const or: any[] = [];
      if (search) {
        or.push({
          actor: {
            is: {
              OR: [
                { name: { contains: search, mode: 'insensitive' } },
                { loginId: { contains: search, mode: 'insensitive' } },
              ],
            },
          },
        });
      }
      if (letter) {
        or.push({
          actor: {
            is: {
              OR: [
                { name: { startsWith: letter, mode: 'insensitive' } },
                { loginId: { startsWith: letter, mode: 'insensitive' } },
              ],
            },
          },
        });
      }
      if (clients && clients.length) {
        or.push({
          AND: [
            { entityType: 'client' },
            { entityId: { in: clients.map((client) => client.id) } },
          ],
        });
      }
      if (or.length) visibility.push({ OR: or });
    }

    if (visibility.length) where.AND = visibility;

    const [data, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          actor: {
            select: {
              id: true,
              name: true,
              loginId: true,
              role: { select: { name: true } },
            },
          },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  /** Resolve client names/IDs to local client IDs for log filtering. */
  private async matchingClients(tenantId: string, query: LogQueryDto) {
    const search = query.search?.trim();
    const letter = query.letter?.trim();
    if (!search && !letter) return null;

    const or: any[] = [];
    if (search) {
      or.push(
        { name: { contains: search, mode: 'insensitive' } },
        { publicId: { contains: search, mode: 'insensitive' } },
        { paymentCode: { contains: search, mode: 'insensitive' } },
        { pppoeUsername: { contains: search, mode: 'insensitive' } },
        { mobile: { contains: search } },
      );
    }
    if (letter) {
      or.push(
        { name: { startsWith: letter, mode: 'insensitive' } },
        { publicId: { startsWith: letter, mode: 'insensitive' } },
        { paymentCode: { startsWith: letter, mode: 'insensitive' } },
        { pppoeUsername: { startsWith: letter, mode: 'insensitive' } },
      );
    }

    return this.prisma.client.findMany({
      where: { tenantId, OR: or },
      select: { id: true, name: true, publicId: true, paymentCode: true },
      take: 500,
    });
  }

  /** Add client name/ID to client-login rows for display/filter clarity. */
  private async attachClients(tenantId: string, data: any[]) {
    const clientIds = [
      ...new Set(
        data
          .map((row) => row.clientId)
          .filter((id): id is string => typeof id === 'string' && Boolean(id)),
      ),
    ];
    if (!clientIds.length) {
      return data.map((row) => ({ ...row, client: null }));
    }

    const clients = await this.prisma.client.findMany({
      where: { tenantId, id: { in: clientIds } },
      select: { id: true, name: true, publicId: true, paymentCode: true },
    });
    const map = new Map(clients.map((client) => [client.id, client]));

    return data.map((row) => ({
      ...row,
      client: row.clientId ? map.get(row.clientId) ?? null : null,
    }));
  }

  async cleanup() {
    const cutoff = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);

    await this.prisma.$transaction([
      this.prisma.userLoginLog.deleteMany({ where: { createdAt: { lt: cutoff } } }),
      this.prisma.auditLog.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    ]);
  }

  private dateWhere(query: LogQueryDto) {
    if (!query.from && !query.to) return {};
    return {
      createdAt: {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lte: new Date(query.to) } : {}),
      },
    };
  }
}
