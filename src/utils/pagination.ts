export const EXPENSES_PAGE_SIZE = 25;

export interface PaginatedResult<T> {
  items: T[];
  hasMore: boolean;
  remainingCount: number;
}

export function paginateItems<T>(allItems: T[], limit: number = EXPENSES_PAGE_SIZE): PaginatedResult<T> {
  const safeLimit = Math.max(0, limit);
  const items = allItems.slice(0, safeLimit);
  const remainingCount = Math.max(0, allItems.length - items.length);
  return {
    items,
    hasMore: remainingCount > 0,
    remainingCount,
  };
}
