/** Contrato mínimo de um evento de domínio. Todos levam o tenant para poderem ser encaminhados. */
export interface DomainEvent {
  readonly name: string;
  readonly tenantId: string;
  readonly occurredAt: Date;
}
