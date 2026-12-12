import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from './infrastructure/prisma/prisma.service';
import { InProcessEventBus } from './infrastructure/events/in-process-event-bus';
import { KitchenController } from './modules/kitchen/kitchen.controller';
import { KitchenQueries } from './modules/kitchen/kitchen.queries';
import { KitchenDeviceGuard } from './modules/kitchen/kitchen-device.guard';
import { TenantMiddleware } from './modules/tenancy/tenant.middleware';
import { TenantController } from './modules/tenancy/tenant.controller';
import { MenuController } from './modules/catalog/presentation/menu.controller';
import { PrismaMenu } from './modules/catalog/infrastructure/prisma-menu';
import { PrismaTableReader } from './modules/tables/prisma-table.reader';
import { OrdersController } from './modules/ordering/presentation/http/orders.controller';
import { PrismaOrderRepository } from './modules/ordering/infrastructure/persistence/prisma-order.repository';
import { PlaceOrderUseCase } from './modules/ordering/application/use-cases/place-order.use-case';
import { AdvanceOrderUseCase } from './modules/ordering/application/use-cases/advance-order.use-case';
import { ORDER_REPOSITORY, OrderRepository } from './modules/ordering/domain/repositories/order.repository';
import { EVENT_PUBLISHER, EventPublisher, ID_GENERATOR, IdGenerator, MENU_READER, MenuReader, TABLE_READER, TableReader } from './shared/ports';

/**
 * Composition root: o ÚNICO sítio que sabe que adaptadores concretos são usados.
 * Os casos de uso e o domínio não sabem que existe Prisma.
 */
@Module({
  controllers: [TenantController, MenuController, OrdersController, KitchenController],
  providers: [
    PrismaService,
    PrismaMenu,
    { provide: MENU_READER, useExisting: PrismaMenu },
    { provide: TABLE_READER, useClass: PrismaTableReader },
    { provide: ORDER_REPOSITORY, useClass: PrismaOrderRepository },
    { provide: ID_GENERATOR, useValue: { next: () => randomUUID() } satisfies IdGenerator },
    InProcessEventBus,
    { provide: EVENT_PUBLISHER, useExisting: InProcessEventBus },
    KitchenQueries,
    KitchenDeviceGuard,
    {
      provide: PlaceOrderUseCase,
      inject: [ORDER_REPOSITORY, MENU_READER, TABLE_READER, ID_GENERATOR, EVENT_PUBLISHER],
      useFactory: (o: OrderRepository, m: MenuReader, t: TableReader, i: IdGenerator, e: EventPublisher) => new PlaceOrderUseCase(o, m, t, i, e),
    },
    {
      provide: AdvanceOrderUseCase,
      inject: [ORDER_REPOSITORY, EVENT_PUBLISHER],
      useFactory: (o: OrderRepository, e: EventPublisher) => new AdvanceOrderUseCase(o, e),
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantMiddleware).forRoutes('*');
  }
}
