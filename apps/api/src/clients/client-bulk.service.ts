import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { ApplyMonthlyBillsDto } from './dto/apply-monthly-bills.dto';
import {
  buildMonthlyBillWorkbook,
  MONTHLY_BILL_DEFAULTS,
  MonthlyBillArea,
  parseMonthlyBillWorkbook,
} from './client-bulk-xlsx';

const CLIENT_SELECT = {
  id: true,
  name: true,
  publicId: true,
  paymentCode: true,
  pppoeUsername: true,
  area: { select: { name: true } },
  billingProfile: { select: { monthlyAmountOverride: true } },
  subscriptions: {
    where: { status: 'active' },
    take: 1,
    select: { package: { select: { localPrice: true } } },
  },
} as const;

type MatchedClient = {
  id: string;
  name: string;
  publicId: string;
  paymentCode: string | null;
  pppoeUsername: string | null;
  area: { name: string } | null;
  billingProfile: { monthlyAmountOverride: bigint | null } | null;
  subscriptions: Array<{ package: { localPrice: bigint } | null }>;
};

export interface BillImportRow {
  row: number;
  username: string;
  referenceId: string;
  mobileNumber: string;
  address: string;
  currentMonthlyBillTaka: number | null;
  newMonthlyBillTaka: number;
  clientId: string | null;
  clientName: string | null;
  area: string | null;
  changed: boolean;
  errors: string[];
}

@Injectable()
export class ClientBulkService {
  constructor(private readonly prisma: PrismaService) {}

  /** Export only: the default bill lives in the workbook, never in the DB. */
  async exportArea(actor: AuthUser, areaName?: string) {
    const key = String(areaName ?? '').trim().toUpperCase() as MonthlyBillArea;
    if (!(key in MONTHLY_BILL_DEFAULTS)) {
      throw new BadRequestException(
        `Unsupported area. Use one of: ${Object.keys(MONTHLY_BILL_DEFAULTS).join(', ')}`,
      );
    }

    const area = await this.prisma.area.findFirst({
      where: {
        tenantId: actor.tenantId,
        name: { equals: key, mode: 'insensitive' },
      },
      select: { id: true },
    });
    if (!area) throw new NotFoundException(`Area ${key} was not found`);

    const clients = await this.prisma.client.findMany({
      where: { tenantId: actor.tenantId, areaId: area.id, status: { notIn: ['removed', 'archived'] } },
      orderBy: { name: 'asc' },
      select: {
        publicId: true,
        paymentCode: true,
        mobile: true,
        address: true,
        pppoeUsername: true,
      },
    });

    const defaultBill = MONTHLY_BILL_DEFAULTS[key];
    const buffer = await buildMonthlyBillWorkbook(
      key,
      clients.map((client) => ({
        username: client.pppoeUsername ?? '',
        referenceId: client.paymentCode ?? client.publicId,
        mobileNumber: client.mobile ?? '',
        address: client.address ?? '',
        monthlyBillTaka: defaultBill,
      })),
    );

    return {
      area: key,
      clientCount: clients.length,
      defaultMonthlyBillTaka: defaultBill,
      fileName: `monthly-bills-${key.toLowerCase()}.xlsx`,
      buffer,
    };
  }

  /** Preview an uploaded workbook; no database writes happen here. */
  async preview(actor: AuthUser, file?: Express.Multer.File) {
    if (!file?.buffer) throw new BadRequestException('Excel file is required');

    const parsed = await parseMonthlyBillWorkbook(file.buffer);
    const references = unique(
      parsed.validRows.map((row) => row.referenceId).filter(Boolean),
    );
    const usernames = unique(parsed.validRows.map((row) => row.username).filter(Boolean));

    const clients: MatchedClient[] = await this.prisma.client.findMany({
      where: {
        tenantId: actor.tenantId,
        status: { notIn: ['removed', 'archived'] },
        OR: [
          { paymentCode: { in: references } },
          { publicId: { in: references } },
          { pppoeUsername: { in: usernames } },
        ],
      },
      select: CLIENT_SELECT,
    });

    const byReference = new Map<string, MatchedClient[]>();
    const byUsername = new Map<string, MatchedClient[]>();
    for (const client of clients) {
      if (client.paymentCode) push(byReference, client.paymentCode, client);
      push(byReference, client.publicId, client);
      if (client.pppoeUsername) push(byUsername, client.pppoeUsername, client);
    }

    const rows: BillImportRow[] = parsed.rows.map((parsedRow) => {
      const base: BillImportRow = {
        row: parsedRow.row,
        username: parsedRow.username,
        referenceId: parsedRow.referenceId,
        mobileNumber: parsedRow.mobileNumber,
        address: parsedRow.address,
        currentMonthlyBillTaka: null,
        newMonthlyBillTaka: parsedRow.monthlyBillTaka,
        clientId: null,
        clientName: null,
        area: null,
        changed: false,
        errors: [...parsedRow.errors],
      };
      if (base.errors.length > 0) return base;

      let matches = parsedRow.referenceId ? byReference.get(parsedRow.referenceId) ?? [] : [];
      if (matches.length === 0 && parsedRow.username) {
        matches = byUsername.get(parsedRow.username) ?? [];
      }

      if (matches.length === 0) {
        base.errors.push(
          `No client matches Reference ID ${parsedRow.referenceId || '—'}${
            parsedRow.username ? ` or Username ${parsedRow.username}` : ''
          }`,
        );
        return base;
      }
      if (matches.length > 1) {
        base.errors.push('Multiple clients match this row; use a unique Reference ID');
        return base;
      }

      const client = matches[0];
      const currentPaisa = Number(
        client.billingProfile?.monthlyAmountOverride ??
          client.subscriptions[0]?.package?.localPrice ??
          0,
      );

      return {
        ...base,
        currentMonthlyBillTaka: currentPaisa / 100,
        clientId: client.id,
        clientName: client.name,
        area: client.area?.name ?? null,
        changed: currentPaisa !== parsedRow.monthlyAmountPaisa,
      };
    });

    const ready = rows.filter((row) => row.errors.length === 0 && row.changed);
    return {
      fileName: file.originalname,
      sheetName: parsed.sheetName,
      totalRows: rows.length,
      validRows: rows.filter((row) => row.errors.length === 0).length,
      errorRows: rows.filter((row) => row.errors.length > 0).length,
      changedRows: ready.length,
      unchangedRows: rows.filter((row) => row.errors.length === 0 && !row.changed).length,
      rows,
      updates: ready.map((row) => ({
        row: row.row,
        clientId: row.clientId!,
        monthlyAmountPaisa: Math.round(row.newMonthlyBillTaka * 100),
      })),
    };
  }

  /** Apply only the reviewed updates, re-checking tenant ownership. */
  async apply(actor: AuthUser, dto: ApplyMonthlyBillsDto) {
    const updates = dto.updates;
    const ids = unique(updates.map((update) => update.clientId));
    const owned = await this.prisma.client.findMany({
      where: {
        id: { in: ids },
        tenantId: actor.tenantId,
        status: { notIn: ['removed', 'archived'] },
      },
      select: { id: true },
    });
    const ownedIds = new Set(owned.map((client) => client.id));
    const rejected = updates.find((update) => !ownedIds.has(update.clientId));
    if (rejected) {
      throw new BadRequestException(
        `Client on row ${rejected.row ?? '?'} is not available for this tenant`,
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      for (const update of updates) {
        const amount = BigInt(update.monthlyAmountPaisa);
        await tx.clientBillingProfile.upsert({
          where: { clientId: update.clientId },
          create: { clientId: update.clientId, monthlyAmountOverride: amount },
          update: { monthlyAmountOverride: amount },
        });
      }

      await tx.auditLog.create({
        data: {
          tenantId: actor.tenantId,
          actorId: actor.id,
          action: 'client.bulk_monthly_bill',
          entityType: 'client',
          after: JSON.stringify({
            count: updates.length,
            totalPaisa: updates.reduce((sum, item) => sum + item.monthlyAmountPaisa, 0),
          }),
        },
      });
      return updates.length;
    });

    return { updated };
  }
}

function push<T>(map: Map<string, T[]>, key: string, value: T) {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}
