import React, { useState, useEffect, useRef } from 'react';
import { ArrowLeft, Save, Mic, X, AlertTriangle } from 'lucide-react';
import { transactionsAPI, bankAccountsAPI } from '../services/api';
import { useDataCache } from '../context/DataContext';
import { useLanguage } from '../context/LanguageContext';
import { useTransactionFormClose } from '../utils/useTransactionFormClose';
import VoiceEntryModal from '../components/VoiceEntryModal';
import TransactionNameAutocomplete from '../components/TransactionNameAutocomplete';
import CalculatorAmountInput from '../components/CalculatorAmountInput';

const normalizePaymentMethod = (pm) => {
  if (!pm) return 'CASH';
  const upper = String(pm).toUpperCase();
  if (upper === 'UPI' || upper === 'BANK') return 'UPI';
  return 'CASH';
};

export default function AddExpenseScreen({ onBack, onSuccess, initialDate, editTx }) {
  const { clearCache } = useDataCache();
  const { t } = useLanguage();

  const defaultDate = editTx
    ? (editTx.date ? editTx.date.split('T')[0] : '')
    : (initialDate || new Date().toISOString().split('T')[0]);

  const [amount, setAmount] = useState(editTx ? editTx.amount : '');
  const [name, setName] = useState(editTx ? (editTx.transactionName || editTx.name || '') : '');
  const [paymentMethod, setPaymentMethod] = useState(editTx ? normalizePaymentMethod(editTx.paymentMethod) : 'CASH');
  const [accountId, setAccountId] = useState(editTx?.accountId && editTx.accountId !== 'CASH' ? editTx.accountId : '');
  const [bankAccounts, setBankAccounts] = useState([]);
  const [date, setDate] = useState(defaultDate);
  const [note, setNote] = useState(editTx ? (editTx.description === 'string' ? '' : (editTx.description || '')) : '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState(false);
  const [isCalculatorOpen, setIsCalculatorOpen] = useState(false);

  // Unsaved changes tracking
  const initialValuesRef = useRef({
    name: editTx ? (editTx.transactionName || editTx.name || '').trim() : '',
    amount: editTx ? String(editTx.amount || '').trim() : '',
    note: editTx ? (editTx.description === 'string' ? '' : (editTx.description || '')).trim() : '',
    paymentMethod: editTx ? normalizePaymentMethod(editTx.paymentMethod) : 'CASH',
    accountId: editTx?.accountId && editTx.accountId !== 'CASH' ? editTx.accountId : '',
    date: defaultDate
  });

  // Quick add bank modal
  const [showAddBankModal, setShowAddBankModal] = useState(false);
  const [quickBankName, setQuickBankName] = useState('');
  const [quickOpeningBalance, setQuickOpeningBalance] = useState('');
  const [quickBankLoading, setQuickBankLoading] = useState(false);
  const [quickBankError, setQuickBankError] = useState('');

  // Keep state synchronized if editTx prop changes
  useEffect(() => {
    if (editTx) {
      const pm = normalizePaymentMethod(editTx.paymentMethod);
      const initialName = editTx.transactionName || editTx.name || '';
      const initialAmt = editTx.amount ? String(editTx.amount) : '';
      const rawDesc = editTx.description || editTx.note || '';
      const initialDesc = rawDesc === 'string' ? '' : rawDesc;
      const initialDateVal = editTx.date ? editTx.date.split('T')[0] : (initialDate || new Date().toISOString().split('T')[0]);
      const initialAcc = editTx.accountId && editTx.accountId !== 'CASH' ? editTx.accountId : '';

      setName(initialName);
      setAmount(initialAmt);
      setPaymentMethod(pm);
      setNote(initialDesc);
      setDate(initialDateVal);
      setAccountId(initialAcc);

      initialValuesRef.current = {
        name: initialName.trim(),
        amount: initialAmt.trim(),
        note: initialDesc.trim(),
        paymentMethod: pm,
        accountId: initialAcc,
        date: initialDateVal
      };
    }
  }, [editTx, initialDate]);

  useEffect(() => {
    loadBankAccounts();
  }, []);

  const loadBankAccounts = async () => {
    try {
      const res = await bankAccountsAPI.getAll();
      const accounts = res.bankAccounts || [];
      setBankAccounts(accounts);

      if (editTx?.accountId && accounts.some(a => a.id === editTx.accountId)) {
        setAccountId(editTx.accountId);
      } else if (editTx?.paymentMethod === 'UPI' && accounts.length > 0 && !accountId) {
        setAccountId(accounts[0].id);
      }
    } catch (err) {
      console.error('Failed to load bank accounts:', err);
    }
  };

  const isFormDirty = () => {
    const init = initialValuesRef.current;
    if (!init) return false;
    return (
      name.trim() !== init.name ||
      String(amount).trim() !== init.amount ||
      note.trim() !== init.note ||
      paymentMethod !== init.paymentMethod ||
      accountId !== init.accountId ||
      date !== init.date
    );
  };

  const resetFormState = () => {
    const freshDate = initialDate || new Date().toISOString().split('T')[0];
    setAmount('');
    setName('');
    setPaymentMethod('CASH');
    setAccountId('');
    setDate(freshDate);
    setNote('');
    setError('');
    setShowAddBankModal(false);
    setIsVoiceModalOpen(false);
    setIsCalculatorOpen(false);
  };

  const {
    showConfirmDiscard,
    requestCloseTransactionForm,
    confirmDiscardTransactionForm,
    cancelDiscardTransactionForm,
  } = useTransactionFormClose({
    isDirty: isFormDirty,
    onResetForm: resetFormState,
    onCloseScreen: onBack,
    subModals: [
      { isOpen: isCalculatorOpen, close: () => setIsCalculatorOpen(false) },
      { isOpen: showAddBankModal, close: () => setShowAddBankModal(false) },
      { isOpen: isVoiceModalOpen, close: () => setIsVoiceModalOpen(false) },
    ],
  });

  const handleQuickAddBank = async (e) => {
    e.preventDefault();
    setQuickBankError('');
    const clean = quickBankName.trim();
    if (!clean) {
      setQuickBankError('Bank name is required');
      return;
    }
    const numOpening = parseFloat(quickOpeningBalance || '0');
    if (isNaN(numOpening)) {
      setQuickBankError('Opening balance must be a number');
      return;
    }

    try {
      setQuickBankLoading(true);
      const res = await bankAccountsAPI.create({
        name: clean,
        openingBalance: numOpening
      });
      const created = res.bankAccount;
      if (created) {
        setBankAccounts(prev => [...prev, created]);
        setAccountId(created.id);
      }
      setQuickBankName('');
      setQuickOpeningBalance('');
      setShowAddBankModal(false);
    } catch (err) {
      setQuickBankError(err.message || 'Failed to create bank account');
    } finally {
      setQuickBankLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    setError('');

    const numAmount = parseFloat(amount);
    if (!amount || isNaN(numAmount) || numAmount <= 0) {
      setError(t('validAmountError') || 'Please enter a valid amount greater than 0');
      return;
    }

    if (!name.trim()) {
      setError(t('enterTransactionName') || 'Please enter a transaction name');
      return;
    }

    let finalAccountId = accountId;
    if (paymentMethod === 'UPI') {
      if (!finalAccountId || finalAccountId === 'CASH') {
        if (bankAccounts.length > 0) {
          finalAccountId = bankAccounts[0].id;
          setAccountId(finalAccountId);
        } else {
          setError(t('selectBankAccountError') || 'Please select a Bank Account for UPI transaction');
          return;
        }
      }
    } else {
      finalAccountId = 'CASH';
    }

    setLoading(true);
    try {
      const payload = {
        type: 'EXPENSE',
        amount: numAmount,
        transactionName: name.trim(),
        name: name.trim(),
        category: editTx?.category || 'General',
        paymentMethod,
        accountId: finalAccountId,
        description: note,
        date
      };

      if (editTx && editTx.id) {
        await transactionsAPI.update(editTx.id, payload);
      } else {
        await transactionsAPI.create(payload);
      }
      clearCache();
      onSuccess();
    } catch (err) {
      setError(err.message || 'Failed to save expense transaction');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        width: '100%',
        backgroundColor: 'var(--bg-app)',
        position: 'relative'
      }}
    >
      {/* 1. Shared Header */}
      <div className="app-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div className="app-header-icon" onClick={requestCloseTransactionForm} style={{ cursor: 'pointer' }}>
            <ArrowLeft size={20} />
          </div>
          <span className="app-title-text">{t('expense')}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            onClick={() => setIsVoiceModalOpen(true)}
            style={{
              padding: '6px 14px',
              borderRadius: '20px',
              backgroundColor: '#021A1A',
              color: '#FFFFFF',
              border: 'none',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '13px',
              fontWeight: '600',
              cursor: 'pointer'
            }}
          >
            <Mic size={14} />
            <span>Voice</span>
          </button>
        </div>
      </div>

      {/* 2. Scrollable Form Content */}
      <div
        className="main-content-scroll"
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '16px var(--page-padding-x) 40px var(--page-padding-x)',
          WebkitOverflowScrolling: 'touch'
        }}
      >
        {error && <div className="error-banner">{error}</div>}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {/* 1. Transaction Name */}
          <div className="form-group">
            <label className="form-label">{t('transactionName')}</label>
            <TransactionNameAutocomplete
              value={name}
              onChange={setName}
              type="EXPENSE"
              placeholder={t('transactionNamePlaceholder') || 'e.g. Vegetables, Petrol, Groceries'}
              required
            />
          </div>

          {/* 2. Amount */}
          <div className="form-group">
            <label className="form-label">{t('amount')} (₹)</label>
            <CalculatorAmountInput
              value={amount}
              onChange={setAmount}
              isOpen={isCalculatorOpen}
              onOpen={() => setIsCalculatorOpen(true)}
              onClose={() => setIsCalculatorOpen(false)}
              accentColor="#DC2626"
              placeholder="0"
            />
          </div>

          {/* 3. Description (Optional) */}
          <div className="form-group">
            <label className="form-label">{t('descriptionOptional')}</label>
            <input
              type="text"
              className="form-input"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('descriptionOptional')}
            />
          </div>

          {/* 4. Payment Method */}
          <div className="form-group">
            <label className="form-label">{t('paymentMethod')}</label>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '10px'
              }}
            >
              <button
                type="button"
                onClick={() => setPaymentMethod('CASH')}
                style={{
                  minHeight: '48px',
                  padding: '10px 12px',
                  borderRadius: '12px',
                  border: `2px solid ${paymentMethod === 'CASH' ? '#16A34A' : '#CBD5E1'}`,
                  background: paymentMethod === 'CASH' ? '#DCFCE7' : '#FFFFFF',
                  color: paymentMethod === 'CASH' ? '#15803D' : '#64748B',
                  fontWeight: paymentMethod === 'CASH' ? '800' : '600',
                  fontSize: '13px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  cursor: 'pointer',
                  boxShadow: paymentMethod === 'CASH' ? '0 2px 8px rgba(22, 163, 74, 0.2)' : 'none',
                  transition: 'all 0.15s ease'
                }}
              >
                <span>💵</span>
                <span>{t('cash')} ({t('cashAtHome') || 'Cash at Home'})</span>
              </button>

              <button
                type="button"
                onClick={() => setPaymentMethod('UPI')}
                style={{
                  minHeight: '48px',
                  padding: '10px 12px',
                  borderRadius: '12px',
                  border: `2px solid ${paymentMethod === 'UPI' ? '#4338CA' : '#CBD5E1'}`,
                  background: paymentMethod === 'UPI' ? '#EEF2FF' : '#FFFFFF',
                  color: paymentMethod === 'UPI' ? '#4338CA' : '#64748B',
                  fontWeight: paymentMethod === 'UPI' ? '800' : '600',
                  fontSize: '13px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  cursor: 'pointer',
                  boxShadow: paymentMethod === 'UPI' ? '0 2px 8px rgba(67, 56, 202, 0.2)' : 'none',
                  transition: 'all 0.15s ease'
                }}
              >
                <span>📱</span>
                <span>{t('upi') || 'UPI'}</span>
              </button>
            </div>

            {/* Bank Account Selector when UPI is chosen */}
            {paymentMethod === 'UPI' && (
              <div style={{ marginTop: '10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <label style={{ fontSize: '12px', fontWeight: '700', color: '#334155' }}>
                    {t('selectBankAccount')} *
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowAddBankModal(true)}
                    style={{ background: 'none', border: 'none', color: '#16247B', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}
                  >
                    + {t('addBankAccount')}
                  </button>
                </div>
                <select
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  className="form-input"
                  style={{
                    width: '100%',
                    height: '48px',
                    borderRadius: '10px',
                    border: '1.5px solid #CBD5E1',
                    background: '#FFFFFF',
                    fontSize: '14px',
                    fontWeight: '600',
                    color: accountId ? '#1E293B' : '#64748B',
                    padding: '0 14px',
                    outline: 'none'
                  }}
                  required
                >
                  <option value="">-- {t('selectBankAccount')} --</option>
                  {bankAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* 5. Date */}
          <div className="form-group" style={{ marginBottom: '10px' }}>
            <label className="form-label">{t('date')}</label>
            <input
              type="date"
              className="form-input"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              required
            />
          </div>

          {/* 6. Save Button */}
          <button
            type="submit"
            className="btn"
            disabled={loading}
            style={{
              width: '100%',
              height: '52px',
              backgroundColor: '#DC2626',
              color: '#FFFFFF',
              borderRadius: '12px',
              fontSize: '15px',
              fontWeight: '700',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              border: 'none',
              boxShadow: '0 4px 14px rgba(220, 38, 38, 0.3)',
              cursor: loading ? 'not-allowed' : 'pointer',
              opacity: loading ? 0.75 : 1,
              marginTop: '8px'
            }}
          >
            <Save size={18} />
            <span>{loading ? (t('saving') || 'Saving...') : (editTx ? t('saveChanges') : t('saveExpense'))}</span>
          </button>
        </form>
      </div>

      <VoiceEntryModal
        isOpen={isVoiceModalOpen}
        onClose={() => setIsVoiceModalOpen(false)}
        initialType="EXPENSE"
        onSuccess={() => {
          clearCache();
          onSuccess();
        }}
      />

      {/* Quick Add Bank Account Dialog */}
      {showAddBankModal && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100002,
            padding: '20px'
          }}
          onClick={() => setShowAddBankModal(false)}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '20px',
              padding: '24px 20px',
              maxWidth: '400px',
              width: '90%',
              boxShadow: '0 20px 40px rgba(0, 0, 0, 0.25)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px', borderBottom: '1px solid #E2E8F0', paddingBottom: '10px' }}>
              <div style={{ fontSize: '17px', fontWeight: '800', color: '#1E293B' }}>
                {t('addBankAccount')}
              </div>
              <button
                type="button"
                onClick={() => setShowAddBankModal(false)}
                style={{ background: '#F1F5F9', border: 'none', borderRadius: '50%', width: '32px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>

            {quickBankError && (
              <div className="error-banner" style={{ marginBottom: '12px' }}>
                {quickBankError}
              </div>
            )}

            <form onSubmit={handleQuickAddBank} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div className="form-group">
                <label className="form-label">{t('bankName') || 'Bank Name'}</label>
                <input
                  type="text"
                  className="form-input"
                  value={quickBankName}
                  onChange={(e) => setQuickBankName(e.target.value)}
                  placeholder="e.g. HDFC Bank, SBI"
                  required
                />
              </div>

              <div className="form-group">
                <label className="form-label">{t('openingBalance') || 'Opening Balance'} (₹)</label>
                <input
                  type="number"
                  className="form-input"
                  value={quickOpeningBalance}
                  onChange={(e) => setQuickOpeningBalance(e.target.value)}
                  placeholder="0.00"
                  step="any"
                />
              </div>

              <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                <button
                  type="button"
                  onClick={() => setShowAddBankModal(false)}
                  style={{
                    flex: 1,
                    padding: '12px',
                    borderRadius: '12px',
                    backgroundColor: '#F1F5F9',
                    border: 'none',
                    fontWeight: '700',
                    color: '#64748B',
                    cursor: 'pointer'
                  }}
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={quickBankLoading}
                  style={{
                    flex: 1.3,
                    padding: '12px',
                    borderRadius: '12px',
                    backgroundColor: '#DC2626',
                    border: 'none',
                    fontWeight: '700',
                    color: '#FFFFFF',
                    cursor: quickBankLoading ? 'not-allowed' : 'pointer'
                  }}
                >
                  {quickBankLoading ? '...' : (t('save') || 'Save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Discard Confirmation Dialog */}
      {showConfirmDiscard && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100003,
            padding: '20px'
          }}
          onClick={cancelDiscardTransactionForm}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '20px',
              padding: '24px 20px',
              maxWidth: '380px',
              width: '90%',
              textAlign: 'center',
              boxShadow: '0 20px 40px rgba(0, 0, 0, 0.25)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <AlertTriangle size={42} color="#DC2626" style={{ margin: '0 auto 12px' }} />
            <div style={{ fontSize: '18px', fontWeight: '800', color: '#1E293B', marginBottom: '8px' }}>
              {t('discardTransaction')}
            </div>
            <div style={{ fontSize: '14px', color: '#64748B', marginBottom: '20px', lineHeight: '1.4' }}>
              {t('unsavedChangesMessage')}
            </div>
            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                type="button"
                onClick={cancelDiscardTransactionForm}
                style={{
                  flex: 1,
                  padding: '12px',
                  background: '#F1F5F9',
                  color: '#334155',
                  border: 'none',
                  borderRadius: '12px',
                  fontSize: '14px',
                  fontWeight: '700',
                  cursor: 'pointer'
                }}
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                onClick={confirmDiscardTransactionForm}
                style={{
                  flex: 1,
                  padding: '12px',
                  background: '#DC2626',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '12px',
                  fontSize: '14px',
                  fontWeight: '700',
                  cursor: 'pointer',
                  boxShadow: '0 2px 8px rgba(220, 38, 38, 0.25)'
                }}
              >
                {t('discard')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
