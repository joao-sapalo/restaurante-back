import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { TableReader } from '../../shared/ports';

@Injectable()
export class PrismaTableReader implements TableReader {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  findByToken(tenantId: string, token: string) {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.diningTable.findFirst({ where: { token, active: true }, select: { id: true, label: true } }),
    );
  }

  findById(tenantId: string, id: string) {
    return this.prisma.withTenant(tenantId, (tx) => tx.diningTable.findFirst({ where: { id, active: true }, select: { id: true, label: true } }));
  }
}
