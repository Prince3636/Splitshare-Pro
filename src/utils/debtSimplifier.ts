import { Expense, Settlement, SimplifiedDebt } from '../types';

const toPaise = (amount: number): number => {
  const num = Number(amount);
  return Number.isFinite(num) ? Math.round(num * 100) : 0;
};

const fromPaise = (paise: number): number => paise / 100;

/**
 * Calculates net balances for all members in exact integer paise (eliminating IEEE-754 float drift)
 * and simplifies debts into minimal transfers.
 */
export function calculateBalances(
  memberIds: string[],
  expenses: Expense[],
  settlements: Settlement[]
): {
  netBalances: Record<string, number>;
  simplifiedDebts: SimplifiedDebt[];
} {
  const netPaise: Record<string, number> = {};
  memberIds.forEach((id) => {
    netPaise[id] = 0;
  });

  // Process confirmed expenses only
  // (Expenses pending approval or disputed do not yet alter final balances!)
  expenses
    .filter((e) => e.status === 'CONFIRMED')
    .forEach((expense) => {
      const payerId = expense.paidById;
      if (payerId) {
        netPaise[payerId] = (netPaise[payerId] ?? 0) + toPaise(expense.amount);
      }

      // Subtract share from each split participant
      (expense.splits || []).forEach((split) => {
        if (split.memberId) {
          netPaise[split.memberId] = (netPaise[split.memberId] ?? 0) - toPaise(split.amount);
        }
      });
    });

  // Process confirmed settlements (fromMemberId paid toMemberId directly)
  settlements
    .filter((s) => s.confirmed)
    .forEach((settlement) => {
      if (settlement.fromMemberId) {
        netPaise[settlement.fromMemberId] =
          (netPaise[settlement.fromMemberId] ?? 0) + toPaise(settlement.amount);
      }
      if (settlement.toMemberId) {
        netPaise[settlement.toMemberId] =
          (netPaise[settlement.toMemberId] ?? 0) - toPaise(settlement.amount);
      }
    });

  const netBalances: Record<string, number> = {};
  Object.entries(netPaise).forEach(([id, paise]) => {
    // Normalize -0 to 0
    netBalances[id] = paise === 0 ? 0 : fromPaise(paise);
  });

  // Separate into debtors (negative balance) and creditors (positive balance) in integer paise
  const debtors: { id: string; paise: number }[] = [];
  const creditors: { id: string; paise: number }[] = [];

  Object.entries(netPaise).forEach(([id, paise]) => {
    if (paise < 0) {
      debtors.push({ id, paise: -paise });
    } else if (paise > 0) {
      creditors.push({ id, paise });
    }
  });

  debtors.sort((a, b) => b.paise - a.paise);
  creditors.sort((a, b) => b.paise - a.paise);

  const simplifiedDebts: SimplifiedDebt[] = [];

  // Pass 1: Match exact equal-amount debtor/creditor pairs (eliminates 2 nodes in 1 transaction)
  for (const debtor of debtors) {
    if (debtor.paise === 0) continue;
    const exactCreditor = creditors.find((c) => c.paise === debtor.paise);
    if (exactCreditor) {
      simplifiedDebts.push({
        fromMemberId: debtor.id,
        toMemberId: exactCreditor.id,
        amount: fromPaise(debtor.paise),
      });
      debtor.paise = 0;
      exactCreditor.paise = 0;
    }
  }

  // Pass 2: Greedy Minimum Cash Flow picking the largest remaining debtor & largest remaining creditor
  while (true) {
    let maxDebtorIdx = -1;
    let maxCreditorIdx = -1;

    for (let i = 0; i < debtors.length; i++) {
      if (debtors[i].paise > 0 && (maxDebtorIdx === -1 || debtors[i].paise > debtors[maxDebtorIdx].paise)) {
        maxDebtorIdx = i;
      }
    }
    for (let j = 0; j < creditors.length; j++) {
      if (creditors[j].paise > 0 && (maxCreditorIdx === -1 || creditors[j].paise > creditors[maxCreditorIdx].paise)) {
        maxCreditorIdx = j;
      }
    }

    if (maxDebtorIdx === -1 || maxCreditorIdx === -1) break;

    const debtor = debtors[maxDebtorIdx];
    const creditor = creditors[maxCreditorIdx];
    const settledPaise = Math.min(debtor.paise, creditor.paise);

    if (settledPaise > 0) {
      simplifiedDebts.push({
        fromMemberId: debtor.id,
        toMemberId: creditor.id,
        amount: fromPaise(settledPaise),
      });
    }

    debtor.paise -= settledPaise;
    creditor.paise -= settledPaise;
  }

  return { netBalances, simplifiedDebts };
}
