export type ToastVariant = 'info' | 'success' | 'error' | 'warning';

export interface ToastDetail {
  id: string;
  message: string;
  variant: ToastVariant;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  requireText?: string;
  requirePlaceholder?: string;
}

export interface ConfirmRequestDetail extends ConfirmOptions {
  id: string;
  resolve: (confirmed: boolean) => void;
}

export const TOAST_EVENT = 'splitshare:toast';
export const CONFIRM_EVENT = 'splitshare:confirm';

export function showToast(message: string, variant: ToastVariant = 'info'): void {
  if (!message) return;
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent<ToastDetail>(TOAST_EVENT, {
          detail: {
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            message,
            variant,
          },
        })
      );
    }
  } catch {
    // No-op in non-browser environments
  }
}

export function showConfirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        const handled = !window.dispatchEvent(
          new CustomEvent<ConfirmRequestDetail>(CONFIRM_EVENT, {
            detail: {
              ...options,
              id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
              resolve,
            },
            cancelable: true,
          })
        );
        if (!handled) {
          // If no host listener called preventDefault(), resolve false cleanly rather than hanging
          resolve(false);
        }
      } else {
        resolve(false);
      }
    } catch {
      resolve(false);
    }
  });
}
