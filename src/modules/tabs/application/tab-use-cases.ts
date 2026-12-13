import type { EventPublisher } from '../../../shared/ports';
import { TabRuleError, type PaymentMethod } from '../domain/tab.entity';
import type { TabOpener, TabRepository } from '../domain/tab.repository';
import { TabOpenedEvent } from '../domain/tab.events';

export class TabNotFoundError extends Error {}
export { TabRuleError };

export class OpenTabUseCase {
  constructor(private readonly opener: TabOpener, private readonly events: EventPublisher) {}

  async execute(input: { tenantId: string; tableId: string; people: number; staffId: string }) {
    if (!Number.isInteger(input.people) || input.people < 1 || input.people > 50) throw new TabRuleError('Número de pessoas inválido.');
    const r = await this.opener.ensureOpenTab(input.tenantId, input.tableId, { people: input.people, openedById: input.staffId });
    if (!r.created) throw new TabRuleError('A mesa já está aberta.');
    await this.events.publish([new TabOpenedEvent(input.tenantId, r.tabId, input.tableId)]);
    return { tabId: r.tabId };
  }
}

export class RequestBillUseCase {
  constructor(private readonly tabs: TabRepository, private readonly events: EventPublisher) {}

  async execute(input: { tenantId: string; tabId: string }) {
    const tab = await this.tabs.findById(input.tenantId, input.tabId);
    if (!tab) throw new TabNotFoundError('Conta não encontrada.');
    tab.requestBill();
    await this.tabs.saveBillRequest(tab);
    await this.events.publish(tab.pullEvents());
    return { tabId: tab.id, billRequestedAt: tab.billRequestedAt };
  }
}

/** Liberta uma mesa aberta sem consumo (por engano, ou com todos os pedidos cancelados). */
export class CloseEmptyTabUseCase {
  constructor(private readonly tabs: TabRepository, private readonly events: EventPublisher) {}

  async execute(input: { tenantId: string; tabId: string }) {
    const tab = await this.tabs.findById(input.tenantId, input.tabId);
    if (!tab) throw new TabNotFoundError('Conta não encontrada.');
    tab.closeEmpty();
    await this.tabs.closeEmpty(tab);
    await this.events.publish(tab.pullEvents());
    return { tabId: tab.id, closed: true };
  }
}

export class RegisterPaymentUseCase {
  constructor(private readonly tabs: TabRepository, private readonly events: EventPublisher) {}

  async execute(input: { tenantId: string; tabId: string; staffId: string | null; method: PaymentMethod; amount: number; received?: number; customerNif?: string; reference?: string }) {
    const tab = await this.tabs.findById(input.tenantId, input.tabId);
    if (!tab) throw new TabNotFoundError('Conta não encontrada.');
    const payment = tab.registerPayment(input);
    const { paymentId } = await this.tabs.savePayment(tab, payment, input.staffId);
    await this.events.publish(tab.pullEvents());
    return { paymentId, change: payment.change ?? 0, remaining: tab.remaining, closed: tab.status === 'CLOSED' };
  }
}
