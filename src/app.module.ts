import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from './infrastructure/prisma/prisma.service';
import { InProcessEventBus } from './infrastructure/events/in-process-event-bus';
import { KitchenController } from './modules/kitchen/kitchen.controller';
import { KitchenQueries } from './modules/kitchen/kitchen.queries';
import { KitchenDeviceGuard } from './modules/kitchen/kitchen-device.guard';
import { TokenService } from './modules/identity/token.service';
import { StaffGuard } from './modules/identity/staff-auth';
import { AuthController } from './modules/identity/auth.controller';
import { PosController } from './modules/pos/pos.controller';
import { PosQueries } from './modules/pos/pos.queries';
import { PrismaTabRepository } from './modules/tabs/infrastructure/prisma-tab.repository';
import { TAB_OPENER, TAB_REPOSITORY, type TabOpener, type TabRepository } from './modules/tabs/domain/tab.repository';
import { CloseEmptyTabUseCase, OpenTabUseCase, RegisterPaymentUseCase, RequestBillUseCase } from './modules/tabs/application/tab-use-cases';
import { TenantMiddleware } from './modules/tenancy/tenant.middleware';
import { ResolveController, TenantController } from './modules/tenancy/tenant.controller';
import { TenantDirectory } from './modules/tenancy/tenant-directory';
import { PlatformGuard } from './modules/platform/platform-auth';
import { PlatformAuthController } from './modules/platform/platform-auth.controller';
import { PlatformTenantsController } from './modules/platform/platform-tenants.controller';
import { PlatformAdminController } from './modules/platform/platform-admin.controller';
import { ProvisioningService } from './modules/platform/provisioning.service';
import { ProductsController } from './modules/catalog/presentation/products.controller';
import { ProductAdmin } from './modules/catalog/infrastructure/product-admin';
import { LocalMediaStorage } from './infrastructure/storage/media-storage';
import { DashboardController } from './modules/reports/dashboard.controller';
import { DashboardQueries } from './modules/reports/dashboard.queries';
import { ReportsQueries } from './modules/reports/reports.queries';
import { OperationsController, ReportsController } from './modules/pos/operations.controller';
import { OperationsQueries } from './modules/pos/operations.queries';
import { MenuController } from './modules/catalog/presentation/menu.controller';
import { PrismaMenu } from './modules/catalog/infrastructure/prisma-menu';
import { PrismaTableReader } from './modules/tables/prisma-table.reader';
import { OrdersController } from './modules/ordering/presentation/http/orders.controller';
import { PrismaOrderRepository } from './modules/ordering/infrastructure/persistence/prisma-order.repository';
import { PlaceOrderUseCase } from './modules/ordering/application/use-cases/place-order.use-case';
import { AdvanceOrderUseCase } from './modules/ordering/application/use-cases/advance-order.use-case';
import { ORDER_REPOSITORY, OrderRepository } from './modules/ordering/domain/repositories/order.repository';
import { EVENT_PUBLISHER, EventPublisher, ID_GENERATOR, IdGenerator, MENU_READER, MenuReader, TABLE_READER, TableReader } from './shared/ports';
import { SettingsController } from './modules/settings/settings.controller';
import { ShowcaseAdminController, ShowcaseController } from './modules/showcase/showcase.controller';
import { StockController } from './modules/stock/stock.controller';
import { StockService } from './modules/stock/stock.service';
import { TablesAdminController } from './modules/tables/tables-admin.controller';
import { TableSessionController } from './modules/tables/table-session.controller';

/**
 * Composition root: o ÚNICO sítio que sabe que adaptadores concretos são usados.
 * Os casos de uso e o domínio não sabem que existe Prisma.
 */
@Module({
  controllers: [TenantController, MenuController, OrdersController, KitchenController, AuthController, PosController, OperationsController, ProductsController, DashboardController, ReportsController, TablesAdminController, SettingsController, ShowcaseAdminController, ShowcaseController, StockController, TableSessionController, ResolveController, PlatformAuthController, PlatformTenantsController, PlatformAdminController],
  providers: [
    PrismaService,
    TenantDirectory,
    PlatformGuard,
    ProvisioningService,
    PrismaMenu,
    { provide: MENU_READER, useExisting: PrismaMenu },
    { provide: TABLE_READER, useClass: PrismaTableReader },
    { provide: ORDER_REPOSITORY, useClass: PrismaOrderRepository },
    { provide: ID_GENERATOR, useValue: { next: () => randomUUID() } satisfies IdGenerator },
    InProcessEventBus,
    { provide: EVENT_PUBLISHER, useExisting: InProcessEventBus },
    KitchenQueries,
    KitchenDeviceGuard,
    TokenService,
    StaffGuard,
    PosQueries,
    ProductAdmin,
    LocalMediaStorage,
    DashboardQueries,
    ReportsQueries,
    OperationsQueries,
    PrismaTabRepository,
    StockService,
    { provide: TAB_REPOSITORY, useExisting: PrismaTabRepository },
    { provide: TAB_OPENER, useExisting: PrismaTabRepository },
    { provide: OpenTabUseCase, inject: [TAB_OPENER, EVENT_PUBLISHER], useFactory: (o: TabOpener, e: EventPublisher) => new OpenTabUseCase(o, e) },
    { provide: RequestBillUseCase, inject: [TAB_REPOSITORY, EVENT_PUBLISHER], useFactory: (r: TabRepository, e: EventPublisher) => new RequestBillUseCase(r, e) },
    { provide: CloseEmptyTabUseCase, inject: [TAB_REPOSITORY, EVENT_PUBLISHER], useFactory: (r: TabRepository, e: EventPublisher) => new CloseEmptyTabUseCase(r, e) },
    { provide: RegisterPaymentUseCase, inject: [TAB_REPOSITORY, EVENT_PUBLISHER], useFactory: (r: TabRepository, e: EventPublisher) => new RegisterPaymentUseCase(r, e) },
    {
      provide: PlaceOrderUseCase,
      inject: [ORDER_REPOSITORY, MENU_READER, TABLE_READER, TAB_OPENER, ID_GENERATOR, EVENT_PUBLISHER],
      useFactory: (o: OrderRepository, m: MenuReader, t: TableReader, tb: TabOpener, i: IdGenerator, e: EventPublisher) => new PlaceOrderUseCase(o, m, t, tb, i, e),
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
    // O portal, a resolução de endereços e o login (que descobre o restaurante pelo e-mail) não pertencem a um restaurante
    consumer
      .apply(TenantMiddleware)
      .exclude(
        { path: 'platform/(.*)', method: RequestMethod.ALL },
        { path: 'resolve', method: RequestMethod.ALL },
        { path: 'auth/login', method: RequestMethod.ALL },
        { path: 'auth/admin/(.*)', method: RequestMethod.ALL },
      )
      .forRoutes('*');
  }
}
