/** Valor monetário em unidades mínimas (ex.: cêntimos) para evitar erros de vírgula flutuante. */
export class Money {
  private constructor(
    readonly amount: number,
    readonly currency: string,
  ) {}

  static of(amount: number, currency: string): Money {
    if (!Number.isInteger(amount) || amount < 0) {
      throw new Error('Money: o valor tem de ser um inteiro >= 0 (unidades mínimas).');
    }
    return new Money(amount, currency);
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.amount + other.amount, this.currency);
  }

  multiply(factor: number): Money {
    return Money.of(this.amount * factor, this.currency);
  }

  private assertSameCurrency(other: Money): void {
    if (other.currency !== this.currency) throw new Error('Money: moedas diferentes.');
  }
}
