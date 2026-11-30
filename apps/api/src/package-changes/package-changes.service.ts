import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../auth/types/auth-user';
import { UpstreamSyncService } from '../upstream/upstream-sync.service';

const ACTIVE_STATUSES = ['pending', 'received', 'working'];

@Injectable()
export class PackageChangesService implements OnModuleInit {
  private readonly logger = new Logger('PackageChanges');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly upstream: UpstreamSyncService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      void this.verifyAllTenants();
    }, 2 * 60 * 1000);
    this.timer.unref?.();
  }

  private isAdmin(actor: AuthUser) {
    return actor.role === 'super_admin' || actor.role === 'admin';
  }

  private isClient(actor: AuthUser) {
    return actor.role === 'client';
  }

  private canRequest(actor: AuthUser) {
    return (
      this.isAdmin(actor) ||
      actor.role === 'staff' ||
      (this.isClient(actor) &&
        Boolean(actor.clientId) &&
        actor.permissions.includes('package_change.request'))
    );
  }

  async context(actor: AuthUser, requestedClientId?: string) {
    if (!this.canRequest(actor)) {
      throw new ForbiddenException('Package change request permission is not enabled');
    }

    const clientId = this.isClient(actor) ? actor.clientId : requestedClientId;
    if (!clientId) throw new BadRequestException('clientId is required');

    const client = await this.prisma.client.findFirst({
      where: { id: clientId, tenantId: actor.tenantId, status: { not: 'removed' } },
      include: {
        area: true,
        subscriptions: {
          where: { status: 'active' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { package: true },
        },
      },
    });
    if (!client) throw new NotFoundException('Client not found');

    const [packages, rulesSetting, pending, session] = await Promise.all([
      this.prisma.package.findMany({
        where: { tenantId: actor.tenantId, status: 'active' },
        orderBy: { name: 'asc' },
      }),
      this.prisma.setting.findUnique({
        where: {
          tenantId_key: { tenantId: actor.tenantId, key: 'package_change_rules' },
        },
      }),
      this.prisma.packageChangeRequest.findFirst({
        where: {
          tenantId: actor.tenantId,
          clientId: client.id,
          status: { in: ACTIVE_STATUSES },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.upstreamSession.findFirst({
        where: { tenantId: actor.tenantId, status: 'active' },
        orderBy: { createdAt: 'desc' },
        select: { expiresAt: true, lastVerifiedAt: true, createdAt: true },
      }),
    ]);

    const localPackage = client.subscriptions[0]?.package ?? null;
    const upstreamSnapshot = await this.upstream
      .getUpstreamClientPackage(actor.tenantId, client.id)
      .catch(() => null);

    return {
      client: {
        id: client.id,
        name: client.name,
        publicId: client.publicId,
        clientId: client.paymentCode ?? client.publicId,
        mobile: client.mobile,
        pppoeUsername: client.pppoeUsername,
        upstreamUuid: client.upstreamUuid,
      },
      currentPackage: {
        localPackageId: localPackage?.id ?? null,
        name: upstreamSnapshot?.packageName ?? localPackage?.name ?? null,
        upstreamId: upstreamSnapshot?.upstreamPackageId ?? localPackage?.upstreamId ?? null,
        source: upstreamSnapshot ? 'upstream_live' : 'local_sync',
        fetchedAt: upstreamSnapshot?.capturedAt ?? null,
      },
      availablePackages: packages.map((pkg) => ({
        localPackageId: pkg.id,
        upstreamId: pkg.upstreamId,
        name: pkg.name,
        speedMbps: pkg.speedMbps,
        pricePaisa: Number(pkg.localPrice),
      })),
      rules: rulesSetting?.value
        ? { source: 'configured', text: rulesSetting.value, restrictions: [] }
        : {
            source: 'unavailable',
            text: 'Upstream package-change rules are not available yet.',
            restrictions: [],
          },
      session: session
        ? {
            status:
              session.expiresAt && session.expiresAt.getTime() <= Date.now()
                ? 'expired'
                : 'active',
            expiresAt: session.expiresAt,
          }
        : { status: 'missing', expiresAt: null },
      pendingRequest: pending,
    };
  }

  async create(
    actor: AuthUser,
    input: { clientId?: string; targetPackageId: string; note?: string },
  ) {
    if (!this.canRequest(actor)) {
      throw new ForbiddenException('Package change request permission is not enabled');
    }
    const clientId = this.isClient(actor) ? actor.clientId : input.clientId;
    if (!clientId) throw new BadRequestException('clientId is required');
    if (!input.targetPackageId) throw new BadRequestException('targetPackageId is required');

    const client = await this.prisma.client.findFirst({
      where: { id: clientId, tenantId: actor.tenantId, status: { not: 'removed' } },
      include: {
        subscriptions: {
          where: { status: 'active' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { package: true },
        },
      },
    });
    if (!client) throw new NotFoundException('Client not found');

    const target = await this.prisma.package.findFirst({
      where: { id: input.targetPackageId, tenantId: actor.tenantId, status: 'active' },
    });
    if (!target) throw new NotFoundException('Target package not found');

    const existing = await this.prisma.packageChangeRequest.findFirst({
      where: {
        tenantId: actor.tenantId,
        clientId: client.id,
        status: { in: ACTIVE_STATUSES },
      },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('An active package change request already exists for this client');
    }

    const current = client.subscriptions[0]?.package;
    const upstreamSnapshot = await this.upstream
      .getUpstreamClientPackage(actor.tenantId, client.id)
      .catch(() => null);

    const request = await this.prisma.$transaction(async (tx) => {
      const created = await tx.packageChangeRequest.create({
        data: {
          tenantId: actor.tenantId,
          clientId: client.id,
          currentPackageName: upstreamSnapshot?.packageName ?? current?.name ?? null,
          currentUpstreamId: upstreamSnapshot?.upstreamPackageId ?? current?.upstreamId ?? null,
          currentPackageSnapshot: upstreamSnapshot
            ? JSON.stringify(upstreamSnapshot)
            : null,
          targetPackageId: target.id,
          targetPackageName: target.name,
          targetUpstreamId: target.upstreamId,
          rulesSnapshot: input.note?.trim() ? JSON.stringify({ note: input.note.trim() }) : null,
          requestedById: actor.id,
          status: 'pending',
        },
      });
      await tx.packageChangeEvent.create({
        data: {
          tenantId: actor.tenantId,
          requestId: created.id,
          clientId: client.id,
          eventType: 'requested',
          fromPackageName: created.currentPackageName,
          toPackageName: created.targetPackageName,
          actorId: actor.id,
          actorRole: actor.role,
          source: this.isClient(actor) ? 'client' : actor.role === 'staff' ? 'staff' : 'admin',
          metadata: input.note ? JSON.stringify({ note: input.note.trim() }) : null,
        },
      });
      return created;
    });

    return this.get(actor, request.id);
  }

  async list(
    actor: AuthUser,
    query: { status?: string; clientId?: string; page?: number; limit?: number },
  ) {
    if (!this.isAdmin(actor) && !this.canRequest(actor)) {
      throw new ForbiddenException('Package change access is not enabled');
    }
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));
    const where: any = {
      tenantId: actor.tenantId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.clientId ? { clientId: query.clientId } : {}),
    };
    if (this.isClient(actor)) {
      where.clientId = actor.clientId ?? '__none__';
    } else if (actor.role === 'staff') {
      where.requestedById = actor.id;
    }

    const [data, total] = await this.prisma.$transaction([
      this.prisma.packageChangeRequest.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          client: { select: { id: true, name: true, publicId: true, paymentCode: true } },
          requestedBy: { select: { id: true, name: true, role: { select: { name: true } } } },
          approvedBy: { select: { id: true, name: true } },
        },
      }),
      this.prisma.packageChangeRequest.count({ where }),
    ]);

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async get(actor: AuthUser, id: string) {
    const request = await this.prisma.packageChangeRequest.findFirst({
      where: { id, tenantId: actor.tenantId },
      include: {
        client: { select: { id: true, name: true, publicId: true, paymentCode: true } },
        requestedBy: { select: { id: true, name: true, role: { select: { name: true } } } },
        approvedBy: { select: { id: true, name: true } },
        events: { orderBy: { createdAt: 'desc' }, take: 100 },
      },
    });
    if (!request) throw new NotFoundException('Package change request not found');
    if (
      !this.isAdmin(actor) &&
      !(this.isClient(actor) && request.clientId === actor.clientId) &&
      !(actor.role === 'staff' && request.requestedById === actor.id)
    ) {
      throw new ForbiddenException('You do not have access to this package change request');
    }
    return request;
  }

  async approve(actor: AuthUser, id: string) {
    if (!this.isAdmin(actor) || !actor.permissions.includes('package_change.approve')) {
      throw new ForbiddenException('Package change approval permission is not enabled');
    }
    const request = await this.prisma.packageChangeRequest.findFirst({
      where: { id, tenantId: actor.tenantId },
    });
    if (!request) throw new NotFoundException('Package change request not found');
    if (request.status !== 'pending') {
      throw new BadRequestException(`Only pending requests can be approved (current: ${request.status})`);
    }
    if (request.requestedById === actor.id) {
      throw new ForbiddenException('The requester cannot approve their own package change request');
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.packageChangeRequest.update({
        where: { id },
        data: {
          status: 'received',
          approvedById: actor.id,
          approvedAt: new Date(),
          lastError: null,
        },
      });
      await tx.packageChangeEvent.create({
        data: {
          tenantId: actor.tenantId,
          requestId: id,
          clientId: request.clientId,
          eventType: 'approved',
          fromPackageName: request.currentPackageName,
          toPackageName: request.targetPackageName,
          actorId: actor.id,
          actorRole: actor.role,
          source: 'admin',
        },
      });
      return updated;
    });
  }

  async reject(actor: AuthUser, id: string) {
    if (!this.isAdmin(actor) || !actor.permissions.includes('package_change.approve')) {
      throw new ForbiddenException('Package change approval permission is not enabled');
    }
    const request = await this.prisma.packageChangeRequest.findFirst({
      where: { id, tenantId: actor.tenantId },
    });
    if (!request) throw new NotFoundException('Package change request not found');
    if (!['pending', 'received', 'working'].includes(request.status)) {
      throw new BadRequestException('This request can no longer be rejected');
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.packageChangeRequest.update({
        where: { id },
        data: { status: 'rejected', approvedById: actor.id },
      });
      await tx.packageChangeEvent.create({
        data: {
          tenantId: actor.tenantId,
          requestId: id,
          clientId: request.clientId,
          eventType: 'rejected',
          fromPackageName: request.currentPackageName,
          toPackageName: request.targetPackageName,
          actorId: actor.id,
          actorRole: actor.role,
          source: 'admin',
        },
      });
      return updated;
    });
  }

  async cancel(actor: AuthUser, id: string) {
    const request = await this.prisma.packageChangeRequest.findFirst({
      where: { id, tenantId: actor.tenantId },
    });
    if (!request) throw new NotFoundException('Package change request not found');
    if (request.requestedById !== actor.id && !this.isAdmin(actor)) {
      throw new ForbiddenException('You can only cancel your own request');
    }
    if (!['pending', 'received'].includes(request.status)) {
      throw new BadRequestException('This request can no longer be cancelled');
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.packageChangeRequest.update({
        where: { id },
        data: { status: 'cancelled' },
      });
      await tx.packageChangeEvent.create({
        data: {
          tenantId: actor.tenantId,
          requestId: id,
          clientId: request.clientId,
          eventType: 'cancelled',
          fromPackageName: request.currentPackageName,
          toPackageName: request.targetPackageName,
          actorId: actor.id,
          actorRole: actor.role,
          source: this.isClient(actor) ? 'client' : actor.role === 'staff' ? 'staff' : 'admin',
        },
      });
      return updated;
    });
  }

  async history(actor: AuthUser, clientId: string) {
    if (
      !this.isAdmin(actor) &&
      !(this.isClient(actor) && actor.clientId === clientId) &&
      actor.role !== 'staff'
    ) {
      throw new ForbiddenException('You do not have access to this client history');
    }
    return this.prisma.packageChangeEvent.findMany({
      where: { tenantId: actor.tenantId, clientId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  /** Verifies manually changed upstream packages and completes approved requests. */
  async verifyAllTenants() {
    if (this.running) return;
    this.running = true;
    try {
      const tenants = await this.prisma.tenant.findMany({
        where: { status: 'active' },
        select: { id: true },
      });
      for (const tenant of tenants) {
        const requests = await this.prisma.packageChangeRequest.findMany({
          where: { tenantId: tenant.id, status: { in: ['received', 'working'] } },
          orderBy: { approvedAt: 'asc' },
          take: 50,
        });
        for (const request of requests) {
          const snapshot = await this.upstream
            .getUpstreamClientPackage(tenant.id, request.clientId)
            .catch(() => null);
          if (!snapshot?.packageName) continue;

          const targetMatch =
            (request.targetUpstreamId &&
              snapshot.upstreamPackageId === request.targetUpstreamId) ||
            snapshot.packageName.trim().toLowerCase() ===
              request.targetPackageName.trim().toLowerCase();
          if (!targetMatch) {
            if (request.status === 'received') {
              await this.prisma.$transaction([
                this.prisma.packageChangeRequest.update({
                  where: { id: request.id },
                  data: { status: 'working' },
                }),
                this.prisma.packageChangeEvent.create({
                  data: {
                    tenantId: tenant.id,
                    requestId: request.id,
                    clientId: request.clientId,
                    eventType: 'verification_started',
                    fromPackageName: request.currentPackageName,
                    toPackageName: request.targetPackageName,
                    source: 'upstream_sync',
                  },
                }),
              ]);
            }
            continue;
          }

          const target = await this.prisma.package.findFirst({
            where: { id: request.targetPackageId, tenantId: tenant.id },
          });
          if (!target) {
            await this.prisma.packageChangeRequest.update({
              where: { id: request.id },
              data: { status: 'needs_review', lastError: 'Local target package is missing' },
            });
            continue;
          }

          await this.prisma.$transaction(async (tx) => {
            const activeSub = await tx.subscription.findFirst({
              where: { clientId: request.clientId, status: 'active' },
              orderBy: { createdAt: 'desc' },
            });
            if (activeSub) {
              await tx.subscription.update({
                where: { id: activeSub.id },
                data: { packageId: target.id, upstreamSyncedAt: new Date() },
              });
            } else {
              await tx.subscription.create({
                data: {
                  clientId: request.clientId,
                  packageId: target.id,
                  startAt: new Date(),
                  status: 'active',
                  upstreamSyncedAt: new Date(),
                },
              });
            }
            await tx.packageChangeRequest.update({
              where: { id: request.id },
              data: {
                status: 'completed',
                currentPackageName: snapshot.packageName,
                verifiedAt: new Date(),
                completedAt: new Date(),
                lastError: null,
                upstreamSnapshot: JSON.stringify(snapshot),
              },
            });
            await tx.packageChangeEvent.create({
              data: {
                tenantId: tenant.id,
                requestId: request.id,
                clientId: request.clientId,
                eventType: 'completed',
                fromPackageName: request.currentPackageName,
                toPackageName: request.targetPackageName,
                source: 'upstream_sync',
                metadata: JSON.stringify(snapshot),
              },
            });
          });
        }
      }
    } catch (error) {
      this.logger.warn(`Package change verification failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
