import { Injectable } from '@nestjs/common';

export interface SimpleTransaction {
  quantity: number;
  price: number;
  fee: number;
  side: 'buy' | 'sell' | 'deposit' | 'withdraw';
  date?: string;
  /** Orders trades on the same date. Missing = not saved yet, so it goes last. */
  createdAt?: Date | string;
}

export interface PositionSummary {
  quantity: number;
  avgCost: number;
  totalCost: number;
  realizedPnl: number;
  direction: 'long' | 'short';
}

/** The first trade that closes more than is held at that point in history. */
export interface Oversell {
  date?: string;
  held: number;
}

/** Shapes a stored transaction row for the position math. */
export function toSimpleTransaction(t: {
  quantity: number;
  price: number;
  fee: number;
  side: SimpleTransaction['side'];
  date: string;
  createdAt: Date;
}): SimpleTransaction {
  return {
    quantity: Number(t.quantity),
    price: Number(t.price),
    fee: Number(t.fee),
    side: t.side,
    date: t.date,
    createdAt: t.createdAt,
  };
}

const createdTime = (t: SimpleTransaction): number =>
  t.createdAt ? new Date(t.createdAt).getTime() : Infinity;

/** Oldest first: by date, then by creation time. */
function historyOrder(a: SimpleTransaction, b: SimpleTransaction): number {
  if (a.date && b.date && a.date !== b.date) {
    return a.date.localeCompare(b.date);
  }
  const ta = createdTime(a);
  const tb = createdTime(b);
  return ta === tb ? 0 : ta < tb ? -1 : 1;
}

@Injectable()
export class PositionService {
  calculate(
    transactions: SimpleTransaction[],
    direction: 'long' | 'short' = 'long',
  ): PositionSummary {
    return this.replay(transactions, direction).summary;
  }

  /**
   * The first trade (sell for long, buy-to-cover for short) that closes more
   * than is held on its date, or null when the history never goes below zero.
   */
  findOversell(
    transactions: SimpleTransaction[],
    direction: 'long' | 'short' = 'long',
  ): Oversell | null {
    return this.replay(transactions, direction).oversell;
  }

  private replay(
    transactions: SimpleTransaction[],
    direction: 'long' | 'short',
  ): { summary: PositionSummary; oversell: Oversell | null } {
    const sorted = [...transactions].sort(historyOrder);

    let quantity = 0;
    let totalCost = 0;
    let realizedPnl = 0;
    let oversell: Oversell | null = null;

    for (const tx of sorted) {
      const q = Number(tx.quantity);
      const p = Number(tx.price);
      const f = Number(tx.fee || 0);
      const opens =
        direction === 'short'
          ? tx.side === 'sell'
          : tx.side === 'buy' || tx.side === 'deposit';
      const closes =
        direction === 'short'
          ? tx.side === 'buy'
          : tx.side === 'sell' || tx.side === 'withdraw';

      if (opens) {
        totalCost += q * p + f;
        quantity += q;
      } else if (closes) {
        if (!oversell && q > quantity + 1e-9) {
          oversell = { date: tx.date, held: quantity };
        }
        const avgCost = quantity > 0 ? totalCost / quantity : 0;
        // Long profits when selling above cost; short profits when covering below it.
        realizedPnl +=
          direction === 'short' ? q * (avgCost - p) - f : q * (p - avgCost) - f;
        totalCost -= avgCost * q;
        quantity -= q;

        // Prevent floating point errors from leaving small quantities
        if (quantity < 1e-9) {
          quantity = 0;
          totalCost = 0;
        }
      }
    }

    const avgCost = quantity > 0 ? totalCost / quantity : 0;

    return {
      summary: { quantity, avgCost, totalCost, realizedPnl, direction },
      oversell,
    };
  }
}
