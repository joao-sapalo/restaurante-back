import type { DomainEvent } from '../../../shared/domain-event';
import { BillRequestedEvent, TabClosedEvent, TabPaymentRegisteredEvent } from './tab.events';

export type TabStatus = 'OPEN' | 'CLOSED';
export type PaymentMethod = 'CASH' | 'MULTICAIXA_EXPRESS' | 'CARD_TPA' | 'TRANSFER';

export class TabRuleError extends Error {}

export interface NewPayment {
  method: PaymentMethod;
  amount: number;
  received?: number;
  change?: number;
  customerNif?: string;
  reference?: string;
}

/**
 * Conta de uma mesa. Regras:
 * - só aceita pagamentos enquanto está aberta;
 * - cada pagamento é > 0 e não pode passar do que falta pagar (permite dividir a conta);
 * - em numerário, o valor recebido cobre o pagamento e o troco é calculado aqui;
 * - fecha sozinha quando o total fica pago;
 * - sem consumo (mesa aberta por engano, pedidos cancelados), fecha-se sem pagamento.
 */
export class Tab {
  private events: DomainEvent[] = [];

  constructor(
    readonly id: string,
    readonly tenantId: string,
    readonly tableId: string,
    private _status: TabStatus,
    /** Total consumido (pedidos não cancelados), em unidades mínimas */
    readonly total: number,
    private _paid: number,
    private _billRequestedAt: Date | null,
  ) {}

  get status() { return this._status; }
  get paid() { return this._paid; }
  get remaining() { return this.total - this._paid; }
  get billRequestedAt() { return this._billRequestedAt; }

  requestBill(now = new Date()) {
    this.assertOpen();
    if (this.total <= 0) throw new TabRuleError('A conta está vazia.');
    this._billRequestedAt ??= now;
    this.events.push(new BillRequestedEvent(this.tenantId, this.id, this.tableId));
  }

  registerPayment(input: { method: PaymentMethod; amount: number; received?: number; customerNif?: string; reference?: string }): NewPayment {
    this.assertOpen();
    const { method, amount } = input;
    if (!Number.isInteger(amount) || amount <= 0) throw new TabRuleError('Valor de pagamento inválido.');
    if (this.total <= 0) throw new TabRuleError('A conta está vazia.');
    if (amount > this.remaining) throw new TabRuleError('O pagamento é maior do que o valor em falta.');

    let received: number | undefined;
    let change: number | undefined;
    if (method === 'CASH') {
      received = input.received ?? amount;
      if (!Number.isInteger(received) || received < amount) throw new TabRuleError('O valor recebido não cobre o pagamento.');
      change = received - amount;
    }

    this._paid += amount;
    this.events.push(new TabPaymentRegisteredEvent(this.tenantId, this.id, this.tableId));
    if (this.remaining === 0) {
      this._status = 'CLOSED';
      this.events.push(new TabClosedEvent(this.tenantId, this.id, this.tableId));
    }
    // A referência só faz sentido em pagamentos electrónicos (talão do TPA, Multicaixa Express, transferência).
    const reference = method === 'CASH' ? undefined : input.reference?.trim() || undefined;
    return { method, amount, received, change, customerNif: input.customerNif || undefined, reference };
  }

  /** Fecha uma conta sem consumo nem pagamentos, para libertar a mesa. */
  closeEmpty() {
    this.assertOpen();
    if (this.total > 0 || this._paid > 0) throw new TabRuleError('A conta tem consumo: registe o pagamento para a fechar.');
    this._status = 'CLOSED';
    this.events.push(new TabClosedEvent(this.tenantId, this.id, this.tableId));
  }

  pullEvents(): DomainEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  private assertOpen() {
    if (this._status !== 'OPEN') throw new TabRuleError('A conta já está fechada.');
  }
}
