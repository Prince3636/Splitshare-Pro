import { describe, it, expect } from 'vitest';
import { calculateBalances } from './debtSimplifier';
import { convertToINR, formatForeignExpense, getCurrencyConfig } from './currencies';
import { formatCurrency, createUniqueId } from './formatters';
import { generateUPILink, generateAppSpecificUPILink } from './upi';
import { sanitizeCSVCell, generateGroupWhatsAppSummary } from './exportSummary';
import { Expense, Settlement, Group, Member } from '../types';

const makeExpense = (
  p: Partial<Expense> &
    Pick<Expense, 'id' | 'groupId' | 'title' | 'amount' | 'paidById' | 'category' | 'splitType' | 'splits'>
): Expense => ({
  date: '2026-12-01T12:00:00.000Z',
  status: 'CONFIRMED',
  requiresApproval: false,
  approvals: {},
  ...p,
});

const sumBalances = (netBalances: Record<string, number>): number =>
  Math.round(Object.values(netBalances).reduce((acc, v) => acc + v, 0) * 100) / 100;

describe('Phase 2 Audit: Calculation Correctness & Mathematical Invariants', () => {
  it('handles equal split of ₹100 among 3 members with remainder allocation summing to zero', () => {
    const members = ['A', 'B', 'C'];
    // Mirrors AddExpenseModal equal split logic: 33.33, 33.33, 33.34
    const expense = makeExpense({
      id: 'e1',
      groupId: 'g1',
      title: 'Odd ₹100 split',
      amount: 100,
      paidById: 'A',
      category: 'food',
      splitType: 'EQUAL',
      splits: [
        { memberId: 'A', amount: 33.33 },
        { memberId: 'B', amount: 33.33 },
        { memberId: 'C', amount: 33.34 },
      ],
    });

    const { netBalances, simplifiedDebts } = calculateBalances(members, [expense], []);
    expect(netBalances['A']).toBe(66.67);
    expect(netBalances['B']).toBe(-33.33);
    expect(netBalances['C']).toBe(-33.34);
    expect(sumBalances(netBalances)).toBe(0);

    const totalSettled = simplifiedDebts.reduce((s, d) => s + d.amount, 0);
    expect(Math.round(totalSettled * 100) / 100).toBe(66.67);
  });

  it('handles equal split of ₹10 among 7 members and preserves zero-sum', () => {
    const members = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'];
    // 10 / 7 = 1.4285 -> 1.43 * 6 = 8.58, last gets 1.42
    const splits = members.map((m, idx) => ({
      memberId: m,
      amount: idx === 6 ? 1.42 : 1.43,
    }));

    const expense = makeExpense({
      id: 'e_7way',
      groupId: 'g1',
      title: 'Tea for 7',
      amount: 10,
      paidById: 'm1',
      category: 'food',
      splitType: 'EQUAL',
      splits,
    });

    const { netBalances, simplifiedDebts } = calculateBalances(members, [expense], []);
    expect(sumBalances(netBalances)).toBe(0);
    expect(simplifiedDebts).toHaveLength(6);
  });

  it('handles classic IEEE-754 floating-point 0.1 + 0.2 = 0.30000000000000004 cleanly in netBalances', () => {
    const members = ['A', 'B'];
    const expenses: Expense[] = [
      makeExpense({
        id: 'e_f1',
        groupId: 'g1',
        title: 'Item 1',
        amount: 0.1,
        paidById: 'A',
        category: 'other',
        splitType: 'EXACT',
        splits: [{ memberId: 'B', amount: 0.1 }],
      }),
      makeExpense({
        id: 'e_f2',
        groupId: 'g1',
        title: 'Item 2',
        amount: 0.2,
        paidById: 'A',
        category: 'other',
        splitType: 'EXACT',
        splits: [{ memberId: 'B', amount: 0.2 }],
      }),
    ];

    const { netBalances, simplifiedDebts } = calculateBalances(members, expenses, []);
    expect(netBalances['A']).toBe(0.3);
    expect(netBalances['B']).toBe(-0.3);
    expect(sumBalances(netBalances)).toBe(0);
    expect(simplifiedDebts).toEqual([{ fromMemberId: 'B', toMemberId: 'A', amount: 0.3 }]);
  });

  it('[BUG-04 REPRO] float subtraction in simplifier produces leftover ₹0.01 rounding artifact (100.02 - 100.01)', () => {
    // In IEEE-754 JS float: 100.02 - 100.01 === 0.010000000000005116 > 0.01
    // Greedy loop checks `settledAmount > 0.01` and emits a spurious ₹0.01 transfer for 100.01 vs 100.02 when integers in paise would avoid drift.
    const members = ['Debtor', 'Cred1', 'Cred2'];
    const expenses: Expense[] = [
      makeExpense({
        id: 'e_fp1',
        groupId: 'g1',
        title: 'Bill 1',
        amount: 100.01,
        paidById: 'Cred1',
        category: 'other',
        splitType: 'EXACT',
        splits: [{ memberId: 'Debtor', amount: 100.01 }],
      }),
      makeExpense({
        id: 'e_fp2',
        groupId: 'g1',
        title: 'Bill 2',
        amount: 0.01,
        paidById: 'Cred2',
        category: 'other',
        splitType: 'EXACT',
        splits: [{ memberId: 'Debtor', amount: 0.01 }],
      }),
    ];

    // Cred2 has balance 0.01, which is silently dropped because `balance > 0.01` is false!
    // Meanwhile Debtor owes 100.02, pays Cred1 100.01 -> total simplified transfers = 100.01 instead of 100.02 (1 paisa vanished!)
    const { netBalances, simplifiedDebts } = calculateBalances(members, expenses, []);
    expect(sumBalances(netBalances)).toBe(0);
    const totalTransfers = Math.round(simplifiedDebts.reduce((s, d) => s + d.amount, 0) * 100) / 100;
    // Correct spec: sum of simplified transfers must cover total positive balance (100.02)
    expect(totalTransfers).toBe(100.02);
  });

  it('[BUG-04 REPRO] greedy debt simplifier fails to minimize transactions on matching pairs [-10, -20] vs [+20, +10]', () => {
    // Optimal minimum cash flow needs 2 transactions (-10 -> +10, -20 -> +20).
    // Current unsorted two-pointer greedy algorithm produces 3 transactions.
    const members = ['D1', 'D2', 'C1', 'C2'];
    const expenses: Expense[] = [
      makeExpense({
        id: 'e_opt1',
        groupId: 'g1',
        title: 'C1 paid',
        amount: 20,
        paidById: 'C1',
        category: 'other',
        splitType: 'EXACT',
        splits: [
          { memberId: 'D1', amount: 10 },
          { memberId: 'D2', amount: 10 },
        ],
      }),
      makeExpense({
        id: 'e_opt2',
        groupId: 'g1',
        title: 'C2 paid',
        amount: 10,
        paidById: 'C2',
        category: 'other',
        splitType: 'EXACT',
        splits: [{ memberId: 'D2', amount: 10 }],
      }),
    ];

    const { netBalances, simplifiedDebts } = calculateBalances(members, expenses, []);
    expect(netBalances).toEqual({ D1: -10, D2: -20, C1: 20, C2: 10 });
    expect(simplifiedDebts.length).toBe(2);
  });

  it('computes unequal (EXACT) and percentage (PERCENTAGE) splits accurately', () => {
    const members = ['Alice', 'Bob', 'Charlie'];
    const expenses: Expense[] = [
      makeExpense({
        id: 'e_exact',
        groupId: 'g1',
        title: 'Unequal Dinner',
        amount: 1000,
        paidById: 'Bob',
        category: 'food',
        splitType: 'EXACT',
        splits: [
          { memberId: 'Alice', amount: 550 },
          { memberId: 'Bob', amount: 250 },
          { memberId: 'Charlie', amount: 200 },
        ],
      }),
      makeExpense({
        id: 'e_pct',
        groupId: 'g1',
        title: 'Rent Split 50/30/20',
        amount: 2000,
        paidById: 'Alice',
        category: 'utilities',
        splitType: 'PERCENTAGE',
        splits: [
          { memberId: 'Alice', amount: 1000, percentage: 50 },
          { memberId: 'Bob', amount: 600, percentage: 30 },
          { memberId: 'Charlie', amount: 400, percentage: 20 },
        ],
      }),
    ];

    const { netBalances, simplifiedDebts } = calculateBalances(members, expenses, []);
    // Alice: -550 + 2000 - 1000 = +450
    // Bob: +1000 - 250 - 600 = +150
    // Charlie: -200 - 400 = -600
    expect(netBalances['Alice']).toBe(450);
    expect(netBalances['Bob']).toBe(150);
    expect(netBalances['Charlie']).toBe(-600);
    expect(sumBalances(netBalances)).toBe(0);
    expect(simplifiedDebts).toEqual([
      { fromMemberId: 'Charlie', toMemberId: 'Alice', amount: 450 },
      { fromMemberId: 'Charlie', toMemberId: 'Bob', amount: 150 },
    ]);
  });

  it('handles multiple sequential expenses by different payers and updates correctly after edit/delete simulation', () => {
    const members = ['A', 'B', 'C'];
    const e1 = makeExpense({
      id: 'e1',
      groupId: 'g1',
      title: 'Hotel',
      amount: 3000,
      paidById: 'A',
      category: 'stay',
      splitType: 'EQUAL',
      splits: [
        { memberId: 'A', amount: 1000 },
        { memberId: 'B', amount: 1000 },
        { memberId: 'C', amount: 1000 },
      ],
    });
    const e2 = makeExpense({
      id: 'e2',
      groupId: 'g1',
      title: 'Cab',
      amount: 900,
      paidById: 'B',
      category: 'travel',
      splitType: 'EQUAL',
      splits: [
        { memberId: 'A', amount: 300 },
        { memberId: 'B', amount: 300 },
        { memberId: 'C', amount: 300 },
      ],
    });

    const initial = calculateBalances(members, [e1, e2], []);
    expect(initial.netBalances).toEqual({ A: 1700, B: -400, C: -1300 });
    expect(sumBalances(initial.netBalances)).toBe(0);

    // Deleting e2 updates balances cleanly
    const afterDelete = calculateBalances(members, [e1], []);
    expect(afterDelete.netBalances).toEqual({ A: 2000, B: -1000, C: -1000 });
    expect(sumBalances(afterDelete.netBalances)).toBe(0);
  });

  it('handles partial settlement, full settlement, overpayment, and unconfirmed settlements', () => {
    const members = ['A', 'B'];
    const expense = makeExpense({
      id: 'e1',
      groupId: 'g1',
      title: 'Tickets',
      amount: 1000,
      paidById: 'A',
      category: 'travel',
      splitType: 'EQUAL',
      splits: [
        { memberId: 'A', amount: 500 },
        { memberId: 'B', amount: 500 },
      ],
    });

    const unconfirmedSettlement: Settlement = {
      id: 's0',
      groupId: 'g1',
      fromMemberId: 'B',
      toMemberId: 'A',
      amount: 500,
      date: '2026-12-01T12:00:00.000Z',
      confirmed: false,
    };
    const resUnconfirmed = calculateBalances(members, [expense], [unconfirmedSettlement]);
    expect(resUnconfirmed.netBalances).toEqual({ A: 500, B: -500 });

    const partialSettlement: Settlement = { ...unconfirmedSettlement, id: 's1', amount: 200, confirmed: true };
    const resPartial = calculateBalances(members, [expense], [partialSettlement]);
    expect(resPartial.netBalances).toEqual({ A: 300, B: -300 });

    // Overpayment reverses who owes whom
    const overSettlement: Settlement = { ...unconfirmedSettlement, id: 's2', amount: 700, confirmed: true };
    const resOver = calculateBalances(members, [expense], [overSettlement]);
    expect(resOver.netBalances).toEqual({ A: -200, B: 200 });
    expect(resOver.simplifiedDebts).toEqual([{ fromMemberId: 'A', toMemberId: 'B', amount: 200 }]);
  });

  it('[BUG-10 REPRO] removing a member who paid/owes breaks zero-sum invariant in calculateBalances', () => {
    // If B leaves group after a shared expense, `memberIds` no longer contains 'B'.
    // calculateBalances skips 'B', leaving A with +500 and sum(netBalances) = +500 != 0!
    const remainingMembers = ['A'];
    const expense = makeExpense({
      id: 'e1',
      groupId: 'g1',
      title: 'Lunch',
      amount: 1000,
      paidById: 'A',
      category: 'food',
      splitType: 'EQUAL',
      splits: [
        { memberId: 'A', amount: 500 },
        { memberId: 'B', amount: 500 },
      ],
    });

    const { netBalances } = calculateBalances(remainingMembers, [expense], []);
    // Zero-sum invariant check MUST hold for accounting integrity
    expect(sumBalances(netBalances)).toBe(0);
  });

  it('handles member with zero expenses, single-member group, and very large amounts', () => {
    // Member C has no expenses
    const members = ['A', 'B', 'C'];
    const e1 = makeExpense({
      id: 'e_big',
      groupId: 'g1',
      title: 'Charter Flight',
      amount: 10000000, // ₹1 Crore
      paidById: 'A',
      category: 'travel',
      splitType: 'EQUAL',
      splits: [
        { memberId: 'A', amount: 5000000 },
        { memberId: 'B', amount: 5000000 },
      ],
    });
    const res = calculateBalances(members, [e1], []);
    expect(res.netBalances['C']).toBe(0);
    expect(res.netBalances['A']).toBe(5000000);
    expect(res.netBalances['B']).toBe(-5000000);
    expect(sumBalances(res.netBalances)).toBe(0);

    // Single-member self-expense
    const single = calculateBalances(
      ['Solo'],
      [
        makeExpense({
          id: 'e_solo',
          groupId: 'g2',
          title: 'Solo Coffee',
          amount: 120,
          paidById: 'Solo',
          category: 'food',
          splitType: 'EQUAL',
          splits: [{ memberId: 'Solo', amount: 120 }],
        }),
      ],
      []
    );
    expect(single.netBalances['Solo']).toBe(0);
    expect(single.simplifiedDebts).toHaveLength(0);
  });

  it('validates multi-currency conversions, currency formatting, CSV injection protection, and UPI links', () => {
    expect(convertToINR(100, 'USD', 85.25)).toBe(8525);
    expect(convertToINR(12.345, 'EUR', 90)).toBe(1111.05);
    expect(convertToINR(500, 'INR')).toBe(500);
    expect(getCurrencyConfig('unknown').code).toBe('INR');
    expect(formatForeignExpense(8650, 'USD', 100)).toContain('$100');

    expect(formatCurrency(125000, '₹')).toBe('₹1,25,000');
    expect(formatCurrency(12.5, '₹')).toBe('₹12.50');

    // CSV formula injection mitigation
    expect(sanitizeCSVCell('=CMD|"/C calc"!A0')).toBe(`"'=CMD|""/C calc""!A0"`);
    expect(sanitizeCSVCell('+1234')).toBe(`"'+1234"`);
    expect(sanitizeCSVCell('@SUM(A1:A2)')).toBe(`"'@SUM(A1:A2)"`);

    // UPI injection sanitization + emoji payeeName encoding
    const upi = generateUPILink({
      upiId: 'user@okaxis&am=1',
      payeeName: 'Rahul 🚀',
      amount: 450.5,
      note: 'Dinner & Drinks',
    });
    expect(upi).toContain('pa=user@okaxisam1');
    expect(upi).toContain('am=450.50');
    expect(generateAppSpecificUPILink('gpay', { upiId: 'a@b', payeeName: 'A', amount: 10 })).toMatch(/^gpay:\/\/upi\/pay\?/);

    // WhatsApp group summary generation
    const m1: Member = { id: 'm1', name: 'Rahul 😎', avatar: '😎', color: '#10b981' };
    const m2: Member = { id: 'm2', name: 'Amit', avatar: '🚀', color: '#10b981' };
    const group: Group = {
      id: 'g1',
      name: 'Goa 🏖️',
      emoji: '🏖️',
      currency: '₹',
      members: [m1, m2],
      createdBy: 'm1',
      createdAt: '2026-12-01T00:00:00Z',
    };
    const summary = generateGroupWhatsAppSummary({
      group,
      expenses: [
        makeExpense({
          id: 'e1',
          groupId: 'g1',
          title: 'Dinner',
          amount: 1000,
          paidById: 'm1',
          category: 'food',
          splitType: 'EQUAL',
          splits: [
            { memberId: 'm1', amount: 500 },
            { memberId: 'm2', amount: 500 },
          ],
        }),
      ],
      simplifiedDebts: [{ fromMemberId: 'm2', toMemberId: 'm1', amount: 500 }],
      allMembers: [m1, m2],
      totalSpent: 1000,
    });
    expect(summary).toContain('Goa 🏖️');
    expect(summary).toContain('Amit* pays *Rahul*: ₹500');
  });

  it('generates collision-free UUID-backed unique IDs even under rapid consecutive calls (BUG-16)', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 200; i++) {
      ids.add(createUniqueId('e'));
    }
    expect(ids.size).toBe(200);
    const sample = Array.from(ids)[0];
    expect(sample.startsWith('e_')).toBe(true);
    expect(sample.length).toBeGreaterThan(10);
  });

  it('maintains zero-sum balance invariants after editing and deleting an expense (BUG-14)', () => {
    const members = ['A', 'B', 'C'];
    const initialExpenses: Expense[] = [
      makeExpense({
        id: 'e_edit_1',
        groupId: 'g1',
        title: 'Dinner',
        amount: 300,
        paidById: 'A',
        category: 'food',
        splitType: 'EQUAL',
        splits: [
          { memberId: 'A', amount: 100 },
          { memberId: 'B', amount: 100 },
          { memberId: 'C', amount: 100 },
        ],
      }),
      makeExpense({
        id: 'e_edit_2',
        groupId: 'g1',
        title: 'Cab',
        amount: 150,
        paidById: 'B',
        category: 'travel',
        splitType: 'EQUAL',
        splits: [
          { memberId: 'A', amount: 50 },
          { memberId: 'B', amount: 50 },
          { memberId: 'C', amount: 50 },
        ],
      }),
    ];

    // Before edit: A = +150, B = 0, C = -150
    const before = calculateBalances(members, initialExpenses, []);
    expect(sumBalances(before.netBalances)).toBe(0);
    expect(before.netBalances['A']).toBe(150);

    // Edit e_edit_1 from 300 (paid by A) -> 450 (paid by C) with exact split
    const editedExpenses: Expense[] = [
      {
        ...initialExpenses[0],
        amount: 450,
        paidById: 'C',
        splitType: 'EXACT',
        splits: [
          { memberId: 'A', amount: 150 },
          { memberId: 'B', amount: 150 },
          { memberId: 'C', amount: 150 },
        ],
      },
      initialExpenses[1],
    ];
    const afterEdit = calculateBalances(members, editedExpenses, []);
    expect(sumBalances(afterEdit.netBalances)).toBe(0);
    expect(afterEdit.netBalances['A']).toBe(-200);
    expect(afterEdit.netBalances['B']).toBe(-50);
    expect(afterEdit.netBalances['C']).toBe(250);

    // Delete e_edit_1 -> only e_edit_2 (150 paid by B) remains
    const afterDeleteExpenses = editedExpenses.filter((e) => e.id !== 'e_edit_1');
    const afterDelete = calculateBalances(members, afterDeleteExpenses, []);
    expect(sumBalances(afterDelete.netBalances)).toBe(0);
    expect(afterDelete.netBalances['A']).toBe(-50);
    expect(afterDelete.netBalances['B']).toBe(100);
    expect(afterDelete.netBalances['C']).toBe(-50);
  });

  it('preserves minus sign for negative balances and supports group currency symbols in formatCurrency', () => {
    expect(formatCurrency(-250, '₹')).toBe('-₹250');
    expect(formatCurrency(-42.5, '$')).toBe('-$42.50');
    expect(formatCurrency(-0.001, '₹')).toBe('₹0');
    expect(formatCurrency(0, '€')).toBe('€0');
    expect(formatCurrency(1200, '$')).toBe('$1,200');
  });
});
