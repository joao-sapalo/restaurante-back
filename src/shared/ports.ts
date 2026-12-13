import type { DomainEvent } from './domain-event';

export interface EventPublisher {
  publish(events: DomainEvent[]): Promise<void>;
}
export interface IdGenerator {
  next(): string;
}
export interface MenuReader {
  /**
   * Devolve preço, nome e visibilidade actuais dos pratos (nunca confiar no que o cliente envia).
   * showInMenu: visível no menu QR; showInPos: visível na caixa.
   */
  getDishes(tenantId: string, dishIds: string[]): Promise<MenuDish[]>;
}
export interface DishOptionGroup {
  name: string;
  required: boolean;
  /** Máximo de opções que se podem escolher neste grupo */
  max: number;
  options: Array<{ label: string; price: number }>;
}
export interface MenuDish {
  id: string; name: string; price: number; currency: string;
  available: boolean; showInMenu: boolean; showInPos: boolean;
  optionGroups: DishOptionGroup[];
}
export interface TableReader {
  /** Resolve o token do QR para a mesa do tenant. O token é aleatório (128 bits) e o gerente pode renová-lo. */
  findByToken(tenantId: string, token: string): Promise<{ id: string; label: string } | null>;
  findById(tenantId: string, id: string): Promise<{ id: string; label: string } | null>;
}
export const EVENT_PUBLISHER = Symbol('EventPublisher');
export const ID_GENERATOR = Symbol('IdGenerator');
export const MENU_READER = Symbol('MenuReader');
export const TABLE_READER = Symbol('TableReader');
