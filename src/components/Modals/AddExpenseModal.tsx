import React, { useState, useEffect } from 'react';
import { Group, Member, SplitType, SplitItem, Expense } from '../../types';
import { X, Check, AlertCircle, ShieldCheck, ShieldAlert, Users, PieChart, Calculator, Globe, Edit3 } from 'lucide-react';
import { CATEGORY_DETAILS } from '../../utils/formatters';
import { SUPPORTED_CURRENCIES, getCurrencyConfig, convertToINR, detectLocationCurrency } from '../../utils/currencies';

interface AddExpenseModalProps {
  isOpen: boolean;
  onClose: () => void;
  group: Group;
  currentUser: Member;
  onAddExpense: (expense: any) => void;
  editingExpense?: Expense | null;
  onUpdateExpense?: (expenseId: string, expense: any) => Promise<{ success: boolean; error?: string } | void> | void;
}

export const AddExpenseModal: React.FC<AddExpenseModalProps> = ({
  isOpen,
  onClose,
  group,
  currentUser,
  onAddExpense,
  editingExpense,
  onUpdateExpense,
}) => {
  const [title, setTitle] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const initialCurr = currentUser.preferredCurrency || detectLocationCurrency().currencyCode || 'INR';
  const [currency, setCurrency] = useState(initialCurr);
  const [customRateStr, setCustomRateStr] = useState('');
  const [showRateEdit, setShowRateEdit] = useState(false);
  const [paidById, setPaidById] = useState(currentUser.id);
  const [category, setCategory] = useState<any>('food');
  const [splitType, setSplitType] = useState<SplitType>('EQUAL');
  const [requiresApproval, setRequiresApproval] = useState(true);
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const submittingRef = React.useRef(false);

  // Participating members for Equal split
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>(
    group.members.map((m) => m.id)
  );

  // Custom values for Exact and Percentage
  const [exactAmounts, setExactAmounts] = useState<Record<string, string>>({});
  const [percentages, setPercentages] = useState<Record<string, string>>({});

  const currConfig = getCurrencyConfig(currency);
  const activeRate = currency === 'INR'
    ? 1.0
    : (parseFloat(customRateStr) > 0 ? parseFloat(customRateStr) : currConfig.defaultRateToINR);

  // Smart Category Auto-Detection based on keyword
  const handleTitleChange = (val: string) => {
    setTitle(val);
    const lower = val.toLowerCase();
    if (/pizza|burger|dinner|lunch|breakfast|chai|tea|coffee|snack|biryani|swiggy|zomato|cafe|restaurant|drinks|beer|food|maggie|paneer|sweet/i.test(lower)) {
      setCategory('food');
    } else if (/uber|ola|cab|taxi|auto|petrol|fuel|diesel|toll|train|flight|metro|bus|travel|rapido/i.test(lower)) {
      setCategory('travel');
    } else if (/movie|cinema|netflix|spotify|game|party|club|concert|fun|hotstar|prime/i.test(lower)) {
      setCategory('entertainment');
    } else if (/grocery|groceries|zepto|blinkit|instamart|vegetables|fruits|milk|ration|bread|egg/i.test(lower)) {
      setCategory('groceries');
    } else if (/amazon|flipkart|clothes|shopping|shoes|myntra|zara/i.test(lower)) {
      setCategory('shopping');
    } else if (/hotel|airbnb|room|stay|resort|hostel|rent|lodge|flat/i.test(lower)) {
      setCategory('stay');
    }
  };

  const handleQuickAdd = (addVal: number) => {
    const cur = parseFloat(amountStr) || 0;
    setAmountStr(String(Math.round((cur + addVal) * 100) / 100));
  };

  const handleSetAmount = (val: number) => {
    setAmountStr(String(val));
  };

  // Reset or initialize state when modal opens
  useEffect(() => {
    if (isOpen) {
      setIsSubmitting(false);
      setSubmitError(null);
      submittingRef.current = false;

      // Default equal percentages summing to exactly 100.0%
      const initialPcts: Record<string, string> = {};
      if (group.members.length > 0) {
        const basePct = Math.floor((1000 / group.members.length)) / 10;
        let allocatedPct = 0;
        group.members.forEach((m, idx) => {
          const isLast = idx === group.members.length - 1;
          const pct = isLast ? Math.round((100 - allocatedPct) * 10) / 10 : basePct;
          allocatedPct += pct;
          initialPcts[m.id] = pct.toFixed(1);
        });
      }

      if (editingExpense) {
        const expCurr = editingExpense.currency || 'INR';
        const displayAmt =
          expCurr !== 'INR' && editingExpense.originalAmount
            ? editingExpense.originalAmount
            : editingExpense.amount;

        setTitle(editingExpense.title);
        setAmountStr(String(displayAmt));
        setNotes(editingExpense.notes || '');
        setCategory(editingExpense.category || 'food');
        setSplitType(editingExpense.splitType || 'EQUAL');
        setRequiresApproval(Boolean(editingExpense.requiresApproval));
        setPaidById(editingExpense.paidById || currentUser.id);
        setCurrency(expCurr);
        setCustomRateStr(editingExpense.exchangeRate ? String(editingExpense.exchangeRate) : '');
        setShowRateEdit(Boolean(editingExpense.exchangeRate && expCurr !== 'INR'));

        const splitMemberIds = (editingExpense.splits || []).map((s) => s.memberId);
        setSelectedMemberIds(splitMemberIds.length > 0 ? splitMemberIds : group.members.map((m) => m.id));

        const prefillExact: Record<string, string> = {};
        const prefillPct: Record<string, string> = { ...initialPcts };
        const rate = expCurr !== 'INR' && editingExpense.exchangeRate ? editingExpense.exchangeRate : 1;

        (editingExpense.splits || []).forEach((s) => {
          const scaledAmt = expCurr !== 'INR' ? Math.round((s.amount / rate) * 100) / 100 : s.amount;
          prefillExact[s.memberId] = String(scaledAmt);
          if (s.percentage !== undefined) {
            prefillPct[s.memberId] = Number(s.percentage).toFixed(1);
          } else if (editingExpense.amount > 0) {
            prefillPct[s.memberId] = ((s.amount / editingExpense.amount) * 100).toFixed(1);
          }
        });
        setExactAmounts(prefillExact);
        setPercentages(prefillPct);
      } else {
        setTitle('');
        setAmountStr('');
        setNotes('');
        setCategory('food');
        setSplitType('EQUAL');
        setExactAmounts({});
        setRequiresApproval(true);
        setPaidById(currentUser.id);
        setSelectedMemberIds(group.members.map((m) => m.id));
        setCurrency(currentUser.preferredCurrency || detectLocationCurrency().currencyCode || 'INR');
        setCustomRateStr('');
        setShowRateEdit(false);
        setPercentages(initialPcts);
      }
    }
  }, [isOpen, group, currentUser, editingExpense]);

  if (!isOpen) return null;

  const rawEnteredAmount = Number.isFinite(parseFloat(amountStr)) ? parseFloat(amountStr) : 0;
  const convertedInrAmount = currency === 'INR'
    ? rawEnteredAmount
    : convertToINR(rawEnteredAmount, currency, activeRate);

  // Calculate splits based on selected split type (all stored in INR for unified math)
  let computedSplits: SplitItem[] = [];
  let validationError: string | null = null;

  if (!Number.isFinite(rawEnteredAmount) || !Number.isFinite(convertedInrAmount)) {
    validationError = 'Please enter a finite numeric amount';
  } else if (splitType === 'EQUAL') {
    if (selectedMemberIds.length === 0) {
      validationError = 'Select at least one member to split with';
    } else if (convertedInrAmount > 0) {
      const totalPaise = Math.round(convertedInrAmount * 100);
      const count = selectedMemberIds.length;
      const basePaise = Math.floor(totalPaise / count);
      const remainderPaise = totalPaise - basePaise * count;
      computedSplits = selectedMemberIds.map((mId, index) => ({
        memberId: mId,
        amount: (basePaise + (index === count - 1 ? remainderPaise : 0)) / 100,
      }));
    }
  } else if (splitType === 'EXACT') {
    let sumExactPaise = 0;
    let hasNegativeExact = false;
    group.members.forEach((m) => {
      const amt = parseFloat(exactAmounts[m.id] || '0') || 0;
      if (!Number.isFinite(amt) || amt < 0) hasNegativeExact = true;
      sumExactPaise += Math.round(amt * 100);
    });

    const totalEnteredPaise = Math.round(rawEnteredAmount * 100);
    const diffPaise = totalEnteredPaise - sumExactPaise;
    if (hasNegativeExact) {
      validationError = 'Split amounts cannot be negative';
    } else if (diffPaise !== 0) {
      const diff = diffPaise / 100;
      validationError = diff > 0
        ? `${currConfig.symbol}${diff.toFixed(2)} remaining to assign`
        : `Overallocated by ${currConfig.symbol}${Math.abs(diff).toFixed(2)}`;
    } else {
      let allocated = 0;
      computedSplits = group.members.map((m, index) => {
        const enteredVal = parseFloat(exactAmounts[m.id] || '0') || 0;
        const inrShare = currency === 'INR'
          ? Math.round(enteredVal * 100) / 100
          : (index === group.members.length - 1
              ? Math.round((convertedInrAmount - allocated) * 100) / 100
              : Math.round(enteredVal * activeRate * 100) / 100);
        allocated += inrShare;
        return {
          memberId: m.id,
          amount: inrShare,
        };
      });
    }
  } else if (splitType === 'PERCENTAGE') {
    let sumPct = 0;
    let hasNegativePct = false;
    group.members.forEach((m) => {
      const p = parseFloat(percentages[m.id] || '0') || 0;
      if (!Number.isFinite(p) || p < 0) hasNegativePct = true;
      sumPct += p;
    });

    const diffPct = Math.round((100 - sumPct) * 10) / 10;
    if (hasNegativePct) {
      validationError = 'Percentages cannot be negative';
    } else if (Math.abs(diffPct) > 0.05) {
      validationError = `Percentages must equal 100% (currently ${sumPct.toFixed(1)}%)`;
    } else {
      let allocated = 0;
      computedSplits = group.members.map((m, index) => {
        const p = parseFloat(percentages[m.id] || '0') || 0;
        const isLast = index === group.members.length - 1;
        const share = isLast
          ? Math.round((convertedInrAmount - allocated) * 100) / 100
          : Math.round((convertedInrAmount * (p / 100)) * 100) / 100;
        allocated += share;
        return {
          memberId: m.id,
          amount: share,
          percentage: p,
        };
      });
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || isSubmitting) return;
    setSubmitError(null);

    if (!title.trim()) {
      setSubmitError('Please enter a description for the expense');
      return;
    }
    if (convertedInrAmount <= 0) {
      setSubmitError('Please enter a valid positive amount');
      return;
    }
    if (validationError) {
      setSubmitError(validationError);
      return;
    }

    const payload = {
      groupId: group.id,
      title: title.trim(),
      amount: convertedInrAmount,
      currency: currency !== 'INR' ? currency : 'INR',
      originalAmount: currency !== 'INR' ? rawEnteredAmount : undefined,
      exchangeRate: currency !== 'INR' ? activeRate : undefined,
      paidById,
      date: editingExpense ? editingExpense.date : new Date().toISOString(),
      category,
      splitType,
      splits: computedSplits,
      requiresApproval,
      notes: notes.trim(),
    };

    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      if (editingExpense && onUpdateExpense) {
        const res = await Promise.resolve(onUpdateExpense(editingExpense.id, payload));
        if (res && res.success === false) {
          setSubmitError(res.error || 'Could not update expense');
          return;
        }
      } else {
        await Promise.resolve(onAddExpense(payload));
      }
      onClose();
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={editingExpense ? 'Edit Expense' : 'Add New Expense'}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-xs transition-all"
    >
      <div className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl max-h-[90dvh] flex flex-col overflow-hidden animate-in slide-in-from-bottom-6 duration-200">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {editingExpense ? 'Edit Expense' : 'Add New Expense'}
            </h2>
            <p className="text-xs text-slate-500 font-medium">{group.name}</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close expense modal"
            className="min-w-[48px] min-h-[48px] rounded-full bg-slate-200/60 flex items-center justify-center text-slate-500 hover:bg-slate-200 hover:text-slate-800 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Title Input */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              Expense Description
            </label>
            <input
              type="text"
              required
              placeholder="e.g. Dinner, Cab to airport, Hotel room"
              value={title}
              onChange={(e) => handleTitleChange(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold focus:outline-hidden focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 transition-all placeholder:font-normal"
            />
          </div>

          {/* Amount & Currency Selection Grid */}
          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-7">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Amount ({currConfig.symbol})
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-2.5 text-slate-600 font-bold text-base">
                  {currConfig.symbol}
                </span>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  inputMode="decimal"
                  required
                  placeholder="0.00"
                  value={amountStr}
                  onChange={(e) => setAmountStr(e.target.value)}
                  className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 text-base font-bold text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
                />
              </div>
            </div>

            <div className="col-span-5">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Currency
              </label>
              <select
                value={currency}
                onChange={(e) => {
                  setCurrency(e.target.value);
                  setCustomRateStr('');
                }}
                className="w-full px-2.5 py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500/30"
              >
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.flag} {c.code} ({c.symbol})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Multi-Currency Conversion Info Pill */}
          {currency !== 'INR' && rawEnteredAmount > 0 && (
            <div className="p-3 bg-blue-50/80 border border-blue-200 rounded-xl space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-blue-950 flex items-center gap-1.5">
                  <Globe size={14} className="text-blue-600" />
                  Trip Conversion to INR:
                </span>
                <span className="font-extrabold text-blue-700 text-sm">
                  ≈ ₹{convertedInrAmount.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-blue-800/80">
                <span>
                  Rate: 1 {currency} = ₹{activeRate} INR
                </span>
                <button
                  type="button"
                  onClick={() => setShowRateEdit(!showRateEdit)}
                  className="font-bold text-blue-600 hover:text-blue-800 flex items-center gap-0.5"
                >
                  <Edit3 size={11} /> {showRateEdit ? 'Hide' : 'Edit Rate'}
                </button>
              </div>

              {showRateEdit && (
                <div className="pt-2 border-t border-blue-200/80 flex items-center gap-2">
                  <span className="text-[11px] font-medium text-slate-600">Custom Rate (₹):</span>
                  <input
                    type="number"
                    step="0.01"
                    placeholder={String(currConfig.defaultRateToINR)}
                    value={customRateStr}
                    onChange={(e) => setCustomRateStr(e.target.value)}
                    className="w-24 px-2 py-1 text-xs font-bold rounded-lg border border-blue-300 bg-white focus:outline-hidden"
                  />
                  <button
                    type="button"
                    onClick={() => setCustomRateStr('')}
                    className="text-[10px] text-slate-600 hover:text-slate-600 underline"
                  >
                    Reset
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Paid By Selection */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              Paid By
            </label>
            <select
              value={paidById}
              onChange={(e) => setPaidById(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500/30"
            >
              {group.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.avatar} {m.name} {m.id === currentUser.id ? '(You)' : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Quick Amount Suggestion Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
            <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider shrink-0">Quick:</span>
            {(currency === 'INR' ? [100, 200, 500, 1000, 2000] : [10, 20, 50, 100, 200]).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => handleSetAmount(preset)}
                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-all active:scale-95 shrink-0"
              >
                {currConfig.symbol}{preset}
              </button>
            ))}
            {(currency === 'INR' ? [50, 100, 500] : [5, 10, 50]).map((increment) => (
              <button
                key={'inc_' + increment}
                type="button"
                onClick={() => handleQuickAdd(increment)}
                className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold transition-all active:scale-95 shrink-0"
              >
                +{increment}
              </button>
            ))}
          </div>

          {/* Category Chips */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              Category
            </label>
            <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-none">
              {Object.entries(CATEGORY_DETAILS).map(([key, cat]) => (
                <button
                  type="button"
                  key={key}
                  onClick={() => setCategory(key)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium whitespace-nowrap transition-all ${
                    category === key
                      ? 'bg-slate-900 text-white font-semibold shadow-xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  <span>{cat.icon}</span>
                  <span>{cat.label.split(' ')[0]}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Split Mode Selector Tabs */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500">
                Split Strategy
              </label>
              <span className="text-[11px] font-semibold text-emerald-600">
                {splitType === 'EQUAL' && 'Equally Divided'}
                {splitType === 'EXACT' && `Exact ${currConfig.symbol} Split`}
                {splitType === 'PERCENTAGE' && 'Percentage Share'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 rounded-xl">
              <button
                type="button"
                onClick={() => setSplitType('EQUAL')}
                className={`py-2 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all ${
                  splitType === 'EQUAL'
                    ? 'bg-white text-emerald-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Users size={14} />
                Equally
              </button>
              <button
                type="button"
                onClick={() => setSplitType('EXACT')}
                className={`py-2 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all ${
                  splitType === 'EXACT'
                    ? 'bg-white text-emerald-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Calculator size={14} />
                Exact {currConfig.symbol}
              </button>
              <button
                type="button"
                onClick={() => setSplitType('PERCENTAGE')}
                className={`py-2 text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 transition-all ${
                  splitType === 'PERCENTAGE'
                    ? 'bg-white text-emerald-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <PieChart size={14} />
                Percent %
              </button>
            </div>
          </div>

          {/* Dynamic Split Details based on Split Strategy */}
          <div className="bg-slate-50 rounded-2xl p-3.5 border border-slate-200/80 space-y-2.5">
            {splitType === 'EQUAL' && (
              <>
                <div className="flex items-center justify-between">
                  <p className="text-[11px] text-slate-500 font-medium">
                    Split with ({selectedMemberIds.length}/{group.members.length}):
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedMemberIds(group.members.map((m) => m.id))}
                      className="text-[10px] font-bold text-emerald-700 hover:underline"
                    >
                      Select All
                    </button>
                    <span className="text-slate-300">•</span>
                    <button
                      type="button"
                      onClick={() => setSelectedMemberIds([currentUser.id])}
                      className="text-[10px] font-bold text-slate-500 hover:underline"
                    >
                      Only Me
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {group.members.map((m) => {
                    const isSelected = selectedMemberIds.includes(m.id);
                    const perPersonRaw =
                      selectedMemberIds.length > 0
                        ? (rawEnteredAmount / selectedMemberIds.length).toFixed(1)
                        : '0';

                    return (
                      <button
                        type="button"
                        key={m.id}
                        onClick={() => {
                          if (isSelected) {
                            setSelectedMemberIds(selectedMemberIds.filter((id) => id !== m.id));
                          } else {
                            setSelectedMemberIds([...selectedMemberIds, m.id]);
                          }
                        }}
                        className={`p-2 rounded-xl flex items-center justify-between text-left border transition-all ${
                          isSelected
                            ? 'bg-white border-emerald-500 shadow-xs ring-1 ring-emerald-500/20'
                            : 'bg-slate-100/60 border-slate-200 text-slate-600'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 truncate">
                          <span>{m.avatar}</span>
                          <span className={`text-xs font-semibold truncate ${isSelected ? 'text-slate-800' : 'text-slate-600'}`}>
                            {m.name.split(' ')[0]}
                          </span>
                        </div>
                        {isSelected && (
                          <span className="text-[11px] font-bold text-emerald-600">
                            {currConfig.symbol}{perPersonRaw}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {splitType === 'EXACT' && (
              <div className="space-y-2">
                <div className="flex justify-between items-center text-[11px] font-medium">
                  <span className="text-slate-500">Enter exact amount per person:</span>
                  {validationError && (
                    <span className="text-rose-600 font-bold flex items-center gap-1">
                      <AlertCircle size={12} />
                      {validationError}
                    </span>
                  )}
                </div>
                {group.members.map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-3 bg-white p-2 rounded-xl border border-slate-200">
                    <div className="flex items-center gap-2">
                      <span>{m.avatar}</span>
                      <span className="text-xs font-semibold text-slate-800">{m.name}</span>
                    </div>
                    <div className="relative w-28">
                      <span className="absolute left-2.5 top-1.5 text-xs text-slate-600 font-bold">
                        {currConfig.symbol}
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="0"
                        value={exactAmounts[m.id] || ''}
                        onChange={(e) =>
                          setExactAmounts({ ...exactAmounts, [m.id]: e.target.value })
                        }
                        className="w-full pl-6 pr-2 py-1 text-right text-xs font-bold rounded-lg border border-slate-200 focus:outline-hidden focus:border-emerald-500"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {splitType === 'PERCENTAGE' && (
              <div className="space-y-2">
                <div className="flex justify-between items-center text-[11px] font-medium">
                  <span className="text-slate-500">Set percentage per member:</span>
                  {validationError && (
                    <span className="text-rose-600 font-bold flex items-center gap-1">
                      <AlertCircle size={12} />
                      {validationError}
                    </span>
                  )}
                </div>
                {group.members.map((m) => {
                  const pct = parseFloat(percentages[m.id] || '0') || 0;
                  const calculatedAmt = ((rawEnteredAmount * pct) / 100).toFixed(1);

                  return (
                    <div key={m.id} className="flex items-center justify-between gap-3 bg-white p-2 rounded-xl border border-slate-200">
                      <div className="flex items-center gap-2">
                        <span>{m.avatar}</span>
                        <span className="text-xs font-semibold text-slate-800">{m.name}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-slate-600 font-medium">
                          {currConfig.symbol}{calculatedAmt}
                        </span>
                        <div className="relative w-20">
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.1"
                            placeholder="0"
                            value={percentages[m.id] || ''}
                            onChange={(e) =>
                              setPercentages({ ...percentages, [m.id]: e.target.value })
                            }
                            className="w-full pr-5 pl-2 py-1 text-right text-xs font-bold rounded-lg border border-slate-200 focus:outline-hidden focus:border-emerald-500"
                          />
                          <span className="absolute right-2 top-1 text-xs text-slate-600 font-bold">%</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Approval System Toggle */}
          <div className="bg-amber-50/70 border border-amber-200/80 rounded-2xl p-3.5 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                {requiresApproval ? (
                  <ShieldCheck size={20} className="text-amber-600 shrink-0 mt-0.5" />
                ) : (
                  <ShieldAlert size={20} className="text-slate-600 shrink-0 mt-0.5" />
                )}
                <div>
                  <h4 className="text-xs font-bold text-amber-950">Require Member Approvals</h4>
                  <p className="text-[11px] text-amber-800/80 leading-relaxed mt-0.5">
                    When enabled, debtors get an instant approval prompt. The bill only updates final balances once accepted!
                  </p>
                </div>
              </div>
              <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-0.5">
                <input
                  type="checkbox"
                  checked={requiresApproval}
                  onChange={(e) => setRequiresApproval(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-10 h-5 bg-slate-300 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-amber-500"></div>
              </label>
            </div>
            {editingExpense && requiresApproval && (
              <p className="text-[11px] font-semibold text-amber-900 bg-amber-100/80 rounded-lg px-2.5 py-1.5">
                Editing an approval-required bill resets all member approvals to Pending.
              </p>
            )}
          </div>

          {submitError && (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700 flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0" />
              <span>{submitError}</span>
            </div>
          )}
        </form>

        {/* Modal Actions */}
        <div className="p-4 border-t border-slate-100 bg-slate-50 flex gap-3 shrink-0 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] sm:pb-4">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-3 px-4 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-100 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={isSubmitting || Boolean(validationError) || rawEnteredAmount <= 0}
            className="flex-2 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:pointer-events-none text-white text-xs font-bold shadow-md shadow-emerald-600/30 flex items-center justify-center gap-2 transition-all active:scale-[0.98]"
          >
            <Check size={16} />
            {isSubmitting
              ? 'Saving...'
              : `${editingExpense ? 'Save Changes' : 'Add Expense'} ${rawEnteredAmount > 0 ? `(${currConfig.symbol}${rawEnteredAmount.toLocaleString('en-US')}${currency !== 'INR' ? ` ≈ ₹${convertedInrAmount.toLocaleString('en-IN')}` : ''})` : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
};
