import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Info,
  XCircle,
  X,
} from 'lucide-react';
import {
  TOAST_EVENT,
  CONFIRM_EVENT,
  ToastDetail,
  ConfirmRequestDetail,
} from '../../utils/feedback';

export const FeedbackHost: React.FC = () => {
  const [toasts, setToasts] = useState<ToastDetail[]>([]);
  const [activeConfirm, setActiveConfirm] = useState<ConfirmRequestDetail | null>(null);
  const [confirmInput, setConfirmInput] = useState('');

  useEffect(() => {
    const handleToast = (e: Event) => {
      const detail = (e as CustomEvent<ToastDetail>).detail;
      if (!detail) return;
      setToasts((prev) => [...prev.slice(-2), detail]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== detail.id));
      }, 4500);
    };

    const handleConfirm = (e: Event) => {
      e.preventDefault();
      const detail = (e as CustomEvent<ConfirmRequestDetail>).detail;
      if (!detail) return;
      setConfirmInput('');
      setActiveConfirm(detail);
    };

    window.addEventListener(TOAST_EVENT, handleToast);
    window.addEventListener(CONFIRM_EVENT, handleConfirm);
    return () => {
      window.removeEventListener(TOAST_EVENT, handleToast);
      window.removeEventListener(CONFIRM_EVENT, handleConfirm);
    };
  }, []);

  const closeConfirm = (result: boolean) => {
    if (activeConfirm) {
      activeConfirm.resolve(result);
    }
    setActiveConfirm(null);
    setConfirmInput('');
  };

  const canSubmitConfirm =
    !activeConfirm?.requireText ||
    confirmInput.trim() === activeConfirm.requireText;

  return (
    <>
      {/* Non-blocking Floating Toast Stack */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed top-[calc(3.75rem+env(safe-area-inset-top,0px))] left-0 right-0 z-[60] px-4 pointer-events-none space-y-2"
        >
          {toasts.map((toast) => {
            const palette =
              toast.variant === 'error'
                ? 'bg-rose-950 border-rose-700 text-white'
                : toast.variant === 'success'
                ? 'bg-emerald-950 border-emerald-700 text-white'
                : toast.variant === 'warning'
                ? 'bg-amber-950 border-amber-700 text-white'
                : 'bg-slate-900 border-slate-700 text-white';

            const Icon =
              toast.variant === 'error'
                ? XCircle
                : toast.variant === 'success'
                ? CheckCircle2
                : toast.variant === 'warning'
                ? AlertTriangle
                : Info;

            const iconColor =
              toast.variant === 'error'
                ? 'text-rose-400'
                : toast.variant === 'success'
                ? 'text-emerald-400'
                : toast.variant === 'warning'
                ? 'text-amber-400'
                : 'text-blue-400';

            return (
              <div
                key={toast.id}
                role="status"
                className={`max-w-md mx-auto pointer-events-auto rounded-2xl px-3.5 py-2.5 shadow-xl border flex items-center justify-between gap-3 animate-in slide-in-from-top-4 duration-200 ${palette}`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Icon size={16} className={`shrink-0 ${iconColor}`} />
                  <p className="text-xs font-semibold leading-snug">{toast.message}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
                  aria-label="Dismiss notification"
                  className="min-w-[44px] min-h-[44px] -mr-2 rounded-xl flex items-center justify-center text-slate-300 hover:text-white transition-colors shrink-0"
                >
                  <X size={15} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* In-App Accessible Confirm Dialog */}
      {activeConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={activeConfirm.title}
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-xs"
          onClick={() => closeConfirm(false)}
        >
          <div
            className="w-full max-w-sm bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-5 space-y-4 animate-in slide-in-from-bottom-6 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <AlertTriangle
                  size={20}
                  className={activeConfirm.danger ? 'text-rose-600' : 'text-amber-600'}
                />
                <h3 className="text-base font-bold text-slate-900">{activeConfirm.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => closeConfirm(false)}
                aria-label="Close confirmation dialog"
                className="min-w-[44px] min-h-[44px] rounded-full bg-slate-100 flex items-center justify-center text-slate-600 hover:bg-slate-200 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
              {activeConfirm.message}
            </p>

            {activeConfirm.requireText && (
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                  Type <span className="text-rose-700">{activeConfirm.requireText}</span> to confirm:
                </label>
                <input
                  type="text"
                  autoFocus
                  value={confirmInput}
                  onChange={(e) => setConfirmInput(e.target.value)}
                  placeholder={activeConfirm.requirePlaceholder || activeConfirm.requireText}
                  className="w-full px-3 py-2.5 text-xs font-bold rounded-xl border border-slate-300 focus:outline-hidden focus:border-rose-500"
                />
              </div>
            )}

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => closeConfirm(false)}
                className="flex-1 min-h-[44px] py-2.5 px-3 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                {activeConfirm.cancelLabel || 'Cancel'}
              </button>
              <button
                type="button"
                disabled={!canSubmitConfirm}
                onClick={() => closeConfirm(true)}
                className={`flex-1 min-h-[44px] py-2.5 px-3 rounded-xl text-white text-xs font-bold shadow-xs transition-all disabled:opacity-50 disabled:pointer-events-none ${
                  activeConfirm.danger
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {activeConfirm.confirmLabel || 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
