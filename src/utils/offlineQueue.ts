/**
 * SplitShare Enterprise Offline Synchronization Engine
 * Queues mutations executed during low signal or offline states,
 * and seamlessly syncs them to MongoDB once connection recovers.
 */

import {
  apiAddExpense,
  apiRecordSettlement,
  apiAddKittyContribution,
  apiAddKittyExpense,
  apiCreateGroup,
} from './api';
import { createUniqueId } from './formatters';

export interface QueuedAction {
  id: string;
  type: 'ADD_EXPENSE' | 'RECORD_SETTLEMENT' | 'ADD_KITTY_CONTRIBUTION' | 'ADD_KITTY_EXPENSE' | 'CREATE_GROUP';
  payload: any;
  timestamp: number;
}

export interface FailedOfflineAction extends QueuedAction {
  label: string;
  error: string;
  status?: number;
  failedAt: number;
}

const QUEUE_STORAGE_KEY = 'splitshare_offline_sync_queue_v1';
const FAILED_QUEUE_STORAGE_KEY = 'splitshare_offline_failed_queue_v1';

export function describeOfflineAction(action: Pick<QueuedAction, 'type' | 'payload'>): string {
  const p = action.payload || {};
  switch (action.type) {
    case 'ADD_EXPENSE':
      return `Expense "${p.title || 'Untitled'}" (₹${p.amount ?? 0})`;
    case 'RECORD_SETTLEMENT':
      return `Settlement (₹${p.amount ?? 0})`;
    case 'ADD_KITTY_CONTRIBUTION':
      return `Kitty contribution (₹${p.amount ?? 0})`;
    case 'ADD_KITTY_EXPENSE':
      return `Kitty expense "${p.title || 'Untitled'}" (₹${p.amount ?? 0})`;
    case 'CREATE_GROUP':
      return `Group "${p.name || 'Untitled'}"`;
    default:
      return 'Offline action';
  }
}

function emitQueueEvent(name: string, detail?: any) {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(name, { detail }));
    }
  } catch {}
}

export function getOfflineQueue(): QueuedAction[] {
  try {
    const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function getFailedOfflineActions(): FailedOfflineAction[] {
  try {
    const raw = localStorage.getItem(FAILED_QUEUE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveFailedOfflineActions(items: FailedOfflineAction[]): void {
  try {
    if (items.length === 0) {
      localStorage.removeItem(FAILED_QUEUE_STORAGE_KEY);
    } else {
      localStorage.setItem(FAILED_QUEUE_STORAGE_KEY, JSON.stringify(items));
    }
  } catch {}
  emitQueueEvent('splitshare:offline-failed-updated', { failed: items });
}

export function addToOfflineQueue(type: QueuedAction['type'], payload: any): void {
  try {
    const queue = getOfflineQueue();
    queue.push({
      id: createUniqueId('queue'),
      type,
      payload,
      timestamp: Date.now(),
    });
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(queue));
  } catch (e) {
    console.warn('Could not persist offline queued action:', e);
  }
}

export function clearOfflineQueue(): void {
  try {
    localStorage.removeItem(QUEUE_STORAGE_KEY);
  } catch {}
}

export function removeFromOfflineQueue(actionId: string): void {
  try {
    const queue = getOfflineQueue().filter((item) => item.id !== actionId);
    if (queue.length === 0) {
      localStorage.removeItem(QUEUE_STORAGE_KEY);
    } else {
      localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(queue));
    }
  } catch {}
}

export function discardFailedOfflineAction(actionId: string): FailedOfflineAction[] {
  const remaining = getFailedOfflineActions().filter((item) => item.id !== actionId);
  saveFailedOfflineActions(remaining);
  return remaining;
}

export function clearFailedOfflineActions(): void {
  saveFailedOfflineActions([]);
}

async function executeQueuedAction(action: QueuedAction): Promise<any> {
  switch (action.type) {
    case 'ADD_EXPENSE':
      return apiAddExpense(action.payload);
    case 'RECORD_SETTLEMENT':
      return apiRecordSettlement(action.payload);
    case 'ADD_KITTY_CONTRIBUTION':
      return apiAddKittyContribution(action.payload);
    case 'ADD_KITTY_EXPENSE':
      return apiAddKittyExpense(action.payload);
    case 'CREATE_GROUP':
      return apiCreateGroup(action.payload);
    default:
      return { success: false, status: 400, error: 'Unsupported queued action type.' };
  }
}

function moveActionToFailedQueue(action: QueuedAction, error: string, status?: number): void {
  removeFromOfflineQueue(action.id);
  const currentFailed = getFailedOfflineActions().filter((item) => item.id !== action.id);
  currentFailed.push({
    ...action,
    label: describeOfflineAction(action),
    error,
    status,
    failedAt: Date.now(),
  });
  saveFailedOfflineActions(currentFailed);
}

/**
 * Retries a previously failed offline action. Removes it if it succeeds,
 * or updates its error details if it fails again.
 */
export async function retryOfflineAction(
  actionId: string
): Promise<{ success: boolean; error?: string; offline?: boolean }> {
  const failed = getFailedOfflineActions();
  const target = failed.find((item) => item.id === actionId);
  if (!target) {
    return { success: false, error: 'Queued action no longer exists.' };
  }

  try {
    const res = await executeQueuedAction(target);
    if (res?.success) {
      discardFailedOfflineAction(actionId);
      emitQueueEvent('splitshare:offline-synced', { count: 1 });
      return { success: true };
    }

    const errMsg = res?.offline
      ? 'Still offline — check your connection and try again.'
      : res?.error || 'Request failed. Please check the details or discard.';

    const updated = failed.map((item) =>
      item.id === actionId
        ? { ...item, error: errMsg, status: res?.status, failedAt: Date.now() }
        : item
    );
    saveFailedOfflineActions(updated);
    return { success: false, error: errMsg, offline: Boolean(res?.offline) };
  } catch (e: any) {
    const errMsg = e?.message || 'Network error while retrying action.';
    const updated = failed.map((item) =>
      item.id === actionId ? { ...item, error: errMsg, failedAt: Date.now() } : item
    );
    saveFailedOfflineActions(updated);
    return { success: false, error: errMsg, offline: true };
  }
}

/**
 * Flushes all pending offline actions sequentially.
 * Network/offline errors preserve pending order; API rejections move to the failed list
 * so the user can see what failed and retry or discard (never discarded silently).
 */
export async function flushOfflineQueue(): Promise<{
  syncedCount: number;
  failedCount: number;
  remainingCount: number;
  failedActions: FailedOfflineAction[];
}> {
  const queue = getOfflineQueue();
  if (queue.length === 0) {
    return {
      syncedCount: 0,
      failedCount: 0,
      remainingCount: 0,
      failedActions: getFailedOfflineActions(),
    };
  }

  let syncedCount = 0;
  let failedCount = 0;

  for (const action of queue) {
    try {
      const res = await executeQueuedAction(action);

      if (res?.success) {
        removeFromOfflineQueue(action.id);
        syncedCount++;
      } else if (res?.offline || res?.status === 502 || res?.status === 503 || res?.status === 504) {
        // Still offline or temporary gateway outage — keep in pending queue
        break;
      } else {
        // Rejected by server (e.g. 400 validation, 403 permission, etc.): preserve for user review
        moveActionToFailedQueue(
          action,
          res?.error || 'Rejected by server during sync.',
          res?.status
        );
        failedCount++;
      }
    } catch {
      // Network interrupted during flush — preserve pending queue
      break;
    }
  }

  const failedActions = getFailedOfflineActions();

  if (syncedCount > 0) {
    emitQueueEvent('splitshare:offline-synced', { count: syncedCount });
  }
  if (failedCount > 0) {
    emitQueueEvent('splitshare:offline-failed', { failed: failedActions });
  }

  return {
    syncedCount,
    failedCount,
    remainingCount: getOfflineQueue().length,
    failedActions,
  };
}

