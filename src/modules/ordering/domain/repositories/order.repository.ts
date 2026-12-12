import { Order } from '../entities/order.entity';

/** Port: o domínio define o contrato; a infra-estrutura implementa-o. */
export interface OrderRepository {
  save(order: Order): Promise<void>;
  findById(tenantId: string, id: string): Promise<Order | null>;
}

export const ORDER_REPOSITORY = Symbol('OrderRepository');
