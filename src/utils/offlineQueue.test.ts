import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  addToOfflineQueue,
  getOfflineQueue,
  removeFromOfflineQueue,
  clearOfflineQueue,
  flushOfflineQueue,
  getFailedOfflineActions,
  retryOfflineAction,
  discardFailedOfflineAction,
  clearFailedOfflineActions,
} from './offlineQueue';
import * as apiModule from './api';

// In-memory mock for localStorage in Node/Vitest environment
const store: Record<string, string> = {};
const localStorageMock = {
  getItem: (key: string) => store[key] || null,
  setItem: (key: string, value: string) => {
    store[key] = value.toString();
  },
  removeItem: (key: string) => {
    delete store[key];
  },
  clear: () => {
    for (const key in store) delete store[key];
  },
};

Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

describe('offlineQueue Unit Tests', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('correctly queues and retrieves offline actions', () => {
    expect(getOfflineQueue()).toEqual([]);

    addToOfflineQueue('ADD_EXPENSE', { title: 'Dinner', amount: 500 });
    const queue = getOfflineQueue();

    expect(queue.length).toBe(1);
    expect(queue[0].type).toBe('ADD_EXPENSE');
    expect(queue[0].payload.title).toBe('Dinner');
    expect(queue[0].payload.amount).toBe(500);
  });

  it('removes specific actions from the queue by ID', () => {
    addToOfflineQueue('ADD_EXPENSE', { title: 'Coffee', amount: 80 });
    addToOfflineQueue('RECORD_SETTLEMENT', { amount: 200 });

    let queue = getOfflineQueue();
    expect(queue.length).toBe(2);

    const firstId = queue[0].id;
    removeFromOfflineQueue(firstId);

    queue = getOfflineQueue();
    expect(queue.length).toBe(1);
    expect(queue[0].type).toBe('RECORD_SETTLEMENT');
  });

  it('clears all items in the queue', () => {
    addToOfflineQueue('ADD_EXPENSE', { title: 'Lunch', amount: 250 });
    clearOfflineQueue();
    expect(getOfflineQueue()).toEqual([]);
  });

  it('flushes pending queue items when online API succeeds', async () => {
    vi.spyOn(apiModule, 'apiAddExpense').mockResolvedValue({ success: true } as any);
    vi.spyOn(apiModule, 'apiRecordSettlement').mockResolvedValue({ success: true } as any);

    addToOfflineQueue('ADD_EXPENSE', { title: 'Cab', amount: 300 });
    addToOfflineQueue('RECORD_SETTLEMENT', { amount: 150 });

    expect(getOfflineQueue().length).toBe(2);

    const result = await flushOfflineQueue();
    expect(result.syncedCount).toBe(2);
    expect(result.remainingCount).toBe(0);
    expect(getOfflineQueue().length).toBe(0);
  });

  it('preserves items in queue if API reports offline status', async () => {
    vi.spyOn(apiModule, 'apiAddExpense').mockResolvedValue({ success: false, offline: true } as any);

    addToOfflineQueue('ADD_EXPENSE', { title: 'Metro', amount: 40 });

    const result = await flushOfflineQueue();
    expect(result.syncedCount).toBe(0);
    expect(result.remainingCount).toBe(1);
    expect(getOfflineQueue().length).toBe(1);
  });

  it('does NOT discard 400 validation failures silently; moves them to failed list with retry & discard', async () => {
    const spy = vi
      .spyOn(apiModule, 'apiAddExpense')
      .mockResolvedValue({ success: false, status: 400, error: 'Sum of splits must match total amount.' } as any);

    addToOfflineQueue('ADD_EXPENSE', { title: 'Bad Split Dinner', amount: 500 });

    const flushRes = await flushOfflineQueue();
    expect(flushRes.syncedCount).toBe(0);
    expect(flushRes.failedCount).toBe(1);
    expect(flushRes.remainingCount).toBe(0);

    const failed = getFailedOfflineActions();
    expect(failed).toHaveLength(1);
    expect(failed[0].label).toContain('Bad Split Dinner');
    expect(failed[0].error).toContain('Sum of splits');
    expect(failed[0].status).toBe(400);

    // Retrying while still failing preserves the failed item and updates status/error
    spy.mockResolvedValueOnce({ success: false, status: 400, error: 'Still invalid splits.' } as any);
    const retryFail = await retryOfflineAction(failed[0].id);
    expect(retryFail.success).toBe(false);
    expect(retryFail.error).toContain('Still invalid splits.');
    expect(getFailedOfflineActions()).toHaveLength(1);

    // Retrying when fixed removes the item from failed list
    spy.mockResolvedValueOnce({ success: true } as any);
    const retryOk = await retryOfflineAction(failed[0].id);
    expect(retryOk.success).toBe(true);
    expect(getFailedOfflineActions()).toHaveLength(0);

    // Discard removes failed item manually
    addToOfflineQueue('RECORD_SETTLEMENT', { amount: 250 });
    vi.spyOn(apiModule, 'apiRecordSettlement').mockResolvedValue({
      success: false,
      status: 403,
      error: 'You are not a member of this group.',
    } as any);
    await flushOfflineQueue();
    const failed2 = getFailedOfflineActions();
    expect(failed2).toHaveLength(1);
    discardFailedOfflineAction(failed2[0].id);
    expect(getFailedOfflineActions()).toHaveLength(0);
    clearFailedOfflineActions();
  });
});
