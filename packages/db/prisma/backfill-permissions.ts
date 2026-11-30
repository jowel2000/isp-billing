import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const NEW_PERMISSIONS = [
  { key: 'tickets.client_create', description: 'Allow a client to create support tickets' },
  { key: 'package_change.request', description: 'Request a client package change' },
  { key: 'package_change.approve', description: 'Approve or reject package change requests' },
];

const ROLE_ADDITIONS: Record<string, string[]> = {
  super_admin: NEW_PERMISSIONS.map((permission) => permission.key),
  admin: ['package_change.request', 'package_change.approve'],
  staff: ['package_change.request'],
  client: ['package_change.request'],
};

async function main() {
  for (const permission of NEW_PERMISSIONS) {
    await prisma.permission.upsert({
      where: { key: permission.key },
      update: { description: permission.description },
      create: permission,
    });
  }

  const tenants = await prisma.tenant.findMany({ select: { id: true } });
  for (const tenant of tenants) {
    for (const [roleName, keys] of Object.entries(ROLE_ADDITIONS)) {
      const role = await prisma.role.findUnique({
        where: { tenantId_name: { tenantId: tenant.id, name: roleName } },
      });
      if (!role) continue;
      for (const permissionKey of keys) {
        await prisma.rolePermission.upsert({
          where: {
            roleId_permissionKey: { roleId: role.id, permissionKey },
          },
          update: {},
          create: { roleId: role.id, permissionKey },
        });
      }
    }
  }

  console.log('Permission backfill complete (no existing role permissions removed).');
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
