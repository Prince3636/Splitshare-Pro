import React, { useState } from 'react';
import { Group } from '../../types';
import { X, AlertTriangle, Trash2, ArrowRight, ShieldAlert } from 'lucide-react';

interface DeleteGroupModalProps {
  isOpen: boolean;
  onClose: () => void;
  group: Group;
  onConfirmDelete: (groupId: string) => void;
}

export const DeleteGroupModal: React.FC<DeleteGroupModalProps> = ({
  isOpen,
  onClose,
  group,
  onConfirmDelete,
}) => {
  const [step, setStep] = useState<1 | 2>(1);
  const [confirmName, setConfirmName] = useState('');

  if (!isOpen) return null;

  const handleClose = () => {
    setStep(1);
    setConfirmName('');
    onClose();
  };

  const isMatch = confirmName.trim().toLowerCase() === group.name.trim().toLowerCase();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Delete Group"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs transition-all"
    >
      <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl p-5 max-h-[85dvh] flex flex-col overflow-y-auto animate-in zoom-in-95 duration-200">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2 text-rose-600">
            <AlertTriangle size={20} />
            <h3 className="text-base font-bold text-slate-900">
              {step === 1 ? 'Delete Group?' : 'Final Check'}
            </h3>
          </div>
          <button
            onClick={handleClose}
            aria-label="Close delete group dialog"
            className="min-w-[48px] min-h-[48px] rounded-full bg-slate-100 flex items-center justify-center text-slate-500 hover:bg-slate-200 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {step === 1 ? (
          <div className="py-4 space-y-4">
            <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 text-rose-900 space-y-1.5">
              <div className="flex items-center gap-2 font-bold text-sm">
                <ShieldAlert size={18} className="text-rose-600 shrink-0" />
                Delete "{group.name}"?
              </div>
              <p className="text-xs text-rose-800/90 leading-relaxed">
                This removes all bills and balances for all {group.members.length} members.
              </p>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={handleClose}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                Keep Group
              </button>
              <button
                type="button"
                onClick={() => setStep(2)}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs flex items-center justify-center gap-1.5 transition-all"
              >
                Next
                <ArrowRight size={14} />
              </button>
            </div>
          </div>
        ) : (
          <div className="py-4 space-y-4 animate-in fade-in">
            <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3.5 text-xs text-amber-950">
              <p className="font-bold">Confirm Delete</p>
              <p className="mt-1">
                Type <strong className="font-extrabold text-slate-900">"{group.name}"</strong> below:
              </p>
            </div>

            <div>
              <input
                type="text"
                autoFocus
                placeholder={`Type "${group.name}"`}
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
                className="w-full px-3 py-2.5 text-xs font-semibold rounded-xl border border-slate-300 focus:outline-hidden focus:border-rose-500 focus:ring-1 focus:ring-rose-500"
              />
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                Back
              </button>
              <button
                type="button"
                disabled={!isMatch}
                onClick={() => {
                  onConfirmDelete(group.id);
                  handleClose();
                }}
                className="flex-2 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-40 disabled:pointer-events-none text-white text-xs font-bold shadow-xs flex items-center justify-center gap-1.5 transition-all active:scale-95"
              >
                <Trash2 size={14} />
                Permanently Delete Group
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
