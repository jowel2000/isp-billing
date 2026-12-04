import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { AuthUser } from '../auth/types/auth-user';
import { InvoicesService } from '../billing/invoices.service';
import { PrismaService } from '../prisma/prisma.service';
import { UpstreamSyncService } from './upstream-sync.service';
import { BulkRechargeDto } from './dto/bulk-recharge.dto';

interface BulkClient {
  id: string;
  name: string;
  publicId: string;
  paymentCode: string | null;
  pppoeUsername: string | null;
  upstreamUuid: string | null;
  billingProfile: { monthlyAmountOverride: bigint | null } | null;
  subscriptions: Array<{
    packageId: string;
    package: {
      id: string;
      name: string;
      localPrice: bigint;
      upstreamPrice: bigint;
    } | null;
  }>;
}

export interface BulkRechargeCreated {
  clientId: string;
  clientName: string;
  invoiceId: string;
  invoiceNumber: string;
  jobId: string;
  amountPaisa: number;
}

export interface BulkRechargeError {
  clientId: string;
  clientName: string;
  message: string;
}

@Injectable()
export class BulkRechargeService {
  private readonly logger = new Logger(BulkRechargeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: UpstreamSyncService,
    private readonly invoices: InvoicesService,
  ) {}

  async submit(actor: AuthUser, dto: BulkRechargeDto) {
    const uniqueIds = [...new Set(dto.clientIds)];
    const existing = await this.prisma.rechargeJob.findMany({
      where: {
        tenantId: actor.tenantId,
        idempotencyKey: {
          in: uniqueIds.map((id) => this.idempotencyKey(dto.requestId, id)),
        },
      },
      select: { clientId: true },
    });
    if (existing.length) {
      throw new ConflictException(
        'This bulk recharge request was already submitted. Refresh and try again.',
      );
    }

    const clients = (await this.prisma.client.findMany({
      where: {
        tenantId: actor.tenantId,
        id: { in: uniqueIds },
        status: { not: 'removed' },
      },
      include: {
        area: { select: { id: true, name: true, upstreamId: true } },
        billingProfile: true,
        subscriptions: {
          where: { status: 'active' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { package: true },
        },
      },
    })) as unknown as BulkClient[];

    if (!clients.length) {
      throw new BadRequestException('No matching clients found');
    }
    if (clients.length !== uniqueIds.length) {
      throw new BadRequestException(
        `${uniqueIds.length - clients.length} selected client(s) are no longer available`,
      );
    }

    const missingUuid = clients.filter((client) => !client.upstreamUuid);
    if (missingUuid.length) {
      throw new BadRequestException(
        `Upstream UUID missing for ${missingUuid
          .map((client) => client.publicId)
          .join(', ')}. Run an upstream sync first.`,
      );
    }

    const uniqueUuids = new Set(clients.map((client) => client.upstreamUuid));
    if (uniqueUuids.size !== clients.length) {
      throw new BadRequestException(
        'একই Upstream UUID একাধিক client-এ আছে। আগে upstream sync ঠিক করুন।',
      );
    }

    const missingBilling = clients.filter(
      (client) => this.monthlyBill(client) <= 0,
    );
    if (missingBilling.length) {
      throw new BadRequestException(
        `Monthly bill set নেই: ${missingBilling
          .map((client) => `${client.name} (${client.paymentCode ?? client.publicId})`)
          .join(', ')}. Bulk recharge-এর আগে monthly bill সেট করুন।`,
      );
    }

    const items = clients.map((client) => ({
      uuid: client.upstreamUuid as string,
      days: dto.days,
    }));

    const panelResult = await this.sync.bulkRecharge(actor.tenantId, items);

    const created: BulkRechargeCreated[] = [];
    const errors: BulkRechargeError[] = [];
    let dueAddedPaisa = 0;

    for (const client of clients) {
      const amountPaisa = this.amountFor(client, dto.days);
      const packageInfo = client.subscriptions[0]?.package ?? null;
      const upstreamCostPaisa = packageInfo
        ? Math.ceil((Number(packageInfo.upstreamPrice) / 30) * dto.days)
        : 0;

      try {
        const invoice = await this.invoices.create(actor, {
          clientId: client.id,
          items: [
            {
              description: `Bulk recharge — ${dto.days} day${
                dto.days === 1 ? '' : 's'
              }`,
              quantity: 1,
              unitPricePaisa: amountPaisa,
            },
          ],
          notes: `Bulk recharge · ${dto.days} day(s) · ${panelResult.message}`.slice(
            0,
            500,
          ),
        });

        const job = await this.prisma.rechargeJob.create({
          data: {
            tenantId: actor.tenantId,
            clientId: client.id,
            invoiceId: invoice.id,
            packageId: packageInfo?.id,
            amount: BigInt(amountPaisa),
            durationDays: dto.days,
            upstreamCostPaisa: BigInt(upstreamCostPaisa),
            status: 'completed',
            attempts: 1,
            upstreamRef: panelResult.message.slice(0, 500),
            idempotencyKey: this.idempotencyKey(dto.requestId, client.id),
          },
        });

        dueAddedPaisa += Number(invoice.dueAmount);
        created.push({
          clientId: client.id,
          clientName: client.name,
          invoiceId: invoice.id,
          invoiceNumber: invoice.number,
          jobId: job.id,
          amountPaisa,
        });
      } catch (error) {
        const message = (error as Error).message;
        this.logger.error(
          `Bulk recharge due record failed for client ${client.id}: ${message}`,
        );
        await this.prisma.reconciliationIssue
          .create({
            data: {
              tenantId: actor.tenantId,
              type: 'bulk_recharge_due_missing',
              refType: 'client',
              refId: client.id,
              status: 'open',
              details: JSON.stringify({
                requestId: dto.requestId,
                days: dto.days,
                amountPaisa,
                panelMessage: panelResult.message,
                error: message,
              }),
            },
          })
          .catch(() => undefined);
        errors.push({
          clientId: client.id,
          clientName: client.name,
          message,
        });
      }
    }

    await this.prisma.auditLog
      .create({
        data: {
          tenantId: actor.tenantId,
          actorId: actor.id,
          action: 'clients.bulk_recharge',
          entityType: 'bulk_recharge',
          entityId: dto.requestId,
          after: JSON.stringify({
            days: dto.days,
            status: dto.status ?? 'all',
            areaIds: dto.areaIds ?? [],
            requested: clients.length,
            created: created.length,
            errors: errors.length,
            dueAddedPaisa,
            panelMessage: panelResult.message,
          }),
        },
      })
      .catch(() => undefined);

    return {
      success: true,
      message: panelResult.message,
      total: clients.length,
      dueAddedPaisa,
      created,
      errors,
    };
  }

  private idempotencyKey(requestId: string, clientId: string) {
    return `bulk:${requestId}:${clientId}`;
  }

  private monthlyBill(client: BulkClient) {
    return Number(
      client.billingProfile?.monthlyAmountOverride ??
        client.subscriptions[0]?.package?.localPrice ??
        0,
    );
  }

  private amountFor(client: BulkClient, days: number) {
    const monthly = this.monthlyBill(client);
    if (monthly <= 0) return 0;
    return Math.ceil(monthly / 30) * days;
  }
}
