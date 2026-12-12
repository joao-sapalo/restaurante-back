import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

export type Tx = Prisma.TransactionClient;

/**
 * A API liga-se como 'mesaviva_app' (sem BYPASSRLS).
 * Cada operação de negócio corre numa transacção com app.tenant_id definido,
 * por isso o Postgres só devolve linhas desse tenant, mesmo que uma query se esqueça do filtro.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    super({ datasourceUrl: process.env.APP_DATABASE_URL });
  }

  withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.$transaction(async (tx) => {
      // is_local = true: o valor vale só para esta transacção (seguro com pool de ligações)
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx);
    });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
