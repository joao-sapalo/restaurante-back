import type { NewPayment, Tab } from './tab.entity';

export interface TabRepository {
  findById(tenantId: string, tabId: string): Promise<Tab | null>;
  /** Grava o pagamento e o novo estado da conta numa só transacção. */
  savePayment(tab: Tab, payment: NewPayment, staffId: string | null): Promise<{ paymentId: string }>;
  saveBillRequest(tab: Tab): Promise<void>;
  /** Fecha a conta só se continuar sem pedidos activos nem pagamentos (verificado dentro da transacção). */
  closeEmpty(tab: Tab): Promise<void>;
}

/** Usado pelo módulo de pedidos: devolve a conta aberta da mesa, abrindo uma se não houver. */
export interface TabOpener {
  ensureOpenTab(tenantId: string, tableId: string, opts?: { people?: number; openedById?: string }): Promise<{ tabId: string; created: boolean }>;
}

export const TAB_REPOSITORY = Symbol('TabRepository');
export const TAB_OPENER = Symbol('TabOpener');
