import { Injectable, Logger } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import type { DomainEvent } from '../../shared/domain-event';
import type { EventPublisher } from '../../shared/ports';

/**
 * Barramento de eventos em memória. Chega para UMA instância da API.
 * Com várias instâncias (produção), troca-se por Redis Pub/Sub sem tocar nos casos de uso:
 * só muda este adaptador.
 */
@Injectable()
export class InProcessEventBus implements EventPublisher {
  private readonly subject = new Subject<DomainEvent>();
  private readonly logger = new Logger('DomainEvent');

  async publish(events: DomainEvent[]): Promise<void> {
    for (const e of events) {
      this.logger.log(`${e.name} tenant=${e.tenantId}`);
      this.subject.next(e);
    }
  }

  stream(): Observable<DomainEvent> {
    return this.subject.asObservable();
  }
}
