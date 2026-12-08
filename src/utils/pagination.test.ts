import { describe, it, expect } from 'vitest';
import { paginateItems, EXPENSES_PAGE_SIZE } from './pagination';

describe('Expense List Pagination', () => {
  it('slices to 25 items by default and reports accurate remaining count', () => {
    const items = Array.from({ length: 62 }, (_, i) => ({ id: `e_${i}` }));

    const page1 = paginateItems(items, EXPENSES_PAGE_SIZE);
    expect(EXPENSES_PAGE_SIZE).toBe(25);
    expect(page1.items).toHaveLength(25);
    expect(page1.hasMore).toBe(true);
    expect(page1.remainingCount).toBe(37);

    const page2 = paginateItems(items, EXPENSES_PAGE_SIZE * 2);
    expect(page2.items).toHaveLength(50);
    expect(page2.hasMore).toBe(true);
    expect(page2.remainingCount).toBe(12);

    const page3 = paginateItems(items, EXPENSES_PAGE_SIZE * 3);
    expect(page3.items).toHaveLength(62);
    expect(page3.hasMore).toBe(false);
    expect(page3.remainingCount).toBe(0);
  });
});
