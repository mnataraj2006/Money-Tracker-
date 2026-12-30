import React, { useState } from 'react';
import { ChevronDown, ChevronUp, AlertTriangle, Check, Trash2, EyeOff, Eye } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import TransactionNameAutocomplete from './TransactionNameAutocomplete';
import VoiceNameConfirmation from './VoiceNameConfirmation';
import {
  DEFAULT_CATEGORIES,
  WARNING_CODE_TO_TRANSLATION_KEY,
  getDraftWarnings,
  toPaise
} from '../utils/bulkDraftValidation';

function formatRowAmount(draft) {
  const p = toPaise(draft.amount);
  if (p === null || p <= 0) return null;
  const num = p / 100;
  return `₹${num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2
  })}`;
}

function getTypeSymbolAndLabel(type, t) {
  if (type === 'INCOME') return { symbol: '+', label: t('income') || 'Income', color: '#15803D', bg: '#DCFCE7' };
  if (type === 'EXPENSE') return { symbol: '−', label: t('expense') || 'Expense', color: '#B91C1C', bg: '#FEE2E2' };
  if (type === 'CASH_WITHDRAWAL') return { symbol: '⇄', label: t('withdrawal') || 'Withdrawal', color: '#3730A3', bg: '#EEF2FF' };
  return { symbol: '?', label: t('reviewTypeUnset') || 'Type ?', color: '#92400E', bg: '#FEF3C7' };
}

function getMatchChip(draft, t) {
  if (draft.type === 'CASH_WITHDRAWAL') return null;
  if ((draft.matchStatus === 'EXACT' || draft.matchStatus === 'CONFIRMED_ALIAS') && draft.nameConfirmed) {
    return {
      text: draft.matchStatus === 'CONFIRMED_ALIAS' ? (t('reviewMatchAlias') || 'Alias') : (t('reviewMatchExact') || 'Existing'),
      bg: '#DCFCE7',
      fg: '#166534'
    };
  }
  if (draft.nameConfirmed && draft.aliasSavedFor) {
    return { text: t('reviewMatchAlias') || 'Alias', bg: '#DCFCE7', fg: '#166534' };
  }
  if (draft.nameConfirmed && draft.matchStatus === 'NEW_NAME') {
    return { text: t('reviewMatchNew') || 'New Name', bg: '#F1F5F9', fg: '#334155' };
  }
  if (draft.matchStatus === 'AMBIGUOUS') {
    return { text: t('reviewMatchAmbiguous') || 'Ambiguous', bg: '#FEF3C7', fg: '#92400E' };
  }
  if (draft.matchStatus === 'SUGGESTED') {
    return { text: t('reviewMatchSuggested') || 'Confirm Name', bg: '#FEF3C7', fg: '#92400E' };
  }
  return { text: t('reviewMatchNew') || 'New Name', bg: '#FEF3C7', fg: '#92400E' };
}

export default function VoiceTransactionRow({
  draft,
  bankAccounts = [],
  isExpanded,
  onToggleExpand,
  onUpdate,
  onRemove,
  onToggleExclude,
  onConfirmAlias,
  categories = DEFAULT_CATEGORIES
}) {
  const { t } = useLanguage();
  const [showSource, setShowSource] = useState(false);

  const warnings = getDraftWarnings(draft, bankAccounts);
  const typeMeta = getTypeSymbolAndLabel(draft.type, t);
  const matchChip = getMatchChip(draft, t);
  const amountStr = formatRowAmount(draft);
  const hasWarnings = !draft.excluded && warnings.length > 0;

  const translateWarning = (code) => {
    const key = WARNING_CODE_TO_TRANSLATION_KEY[code];
    return (key && t(key)) || code;
  };

  const categoryOptionsId = `cashly-cat-${draft.id}`;

  return (
    <div
      style={{
        border: hasWarnings
          ? '1.5px solid #F59E0B'
          : draft.excluded
            ? '1px dashed #CBD5E1'
            : '1px solid var(--border-color, #CBD5E1)',
        borderRadius: '10px',
        backgroundColor: draft.excluded ? '#F8FAFC' : 'var(--bg-card, #FFFFFF)',
        opacity: draft.excluded ? 0.68 : 1,
        overflow: 'visible'
      }}
    >
      {/* Compact Passbook Collapsed Row (>= 52px touch target) */}
      <button
        type="button"
        onClick={onToggleExpand}
        aria-expanded={isExpanded}
        style={{
          width: '100%',
          minHeight: '56px',
          padding: '10px 12px',
          background: 'transparent',
          border: 'none',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          textAlign: 'left',
          cursor: 'pointer',
          color: 'var(--text-main, #0F172A)'
        }}
      >
        {/* Left: Directional Symbol + Name + Status Chips */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1, minWidth: 0 }}>
          <div
            aria-label={typeMeta.label}
            style={{
              width: '32px',
              height: '32px',
              borderRadius: '6px',
              backgroundColor: typeMeta.bg,
              color: typeMeta.color,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '18px',
              fontWeight: '900',
              flexShrink: 0
            }}
          >
            {typeMeta.symbol}
          </div>

          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontSize: '15px',
                fontWeight: '700',
                color: draft.name ? 'var(--text-main, #0F172A)' : '#B45309',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                textDecoration: draft.excluded ? 'line-through' : 'none'
              }}
            >
              {draft.type === 'CASH_WITHDRAWAL' ? 'Cash Withdrawal' : (draft.name || draft.rawName || '—')}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '5px', marginTop: '3px', fontSize: '11px' }}>
              <span style={{ fontWeight: '700', color: typeMeta.color }}>
                {typeMeta.symbol} {typeMeta.label}
              </span>

              {matchChip && !draft.excluded && (
                <span style={{ background: matchChip.bg, color: matchChip.fg, padding: '1px 6px', borderRadius: '4px', fontWeight: '700' }}>
                  {matchChip.text}
                </span>
              )}

              {draft.excluded && (
                <span style={{ background: '#E2E8F0', color: '#475569', padding: '1px 6px', borderRadius: '4px', fontWeight: '700' }}>
                  {t('reviewExcludedLabel') || 'Excluded'}
                </span>
              )}

              {hasWarnings && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', color: '#B45309', fontWeight: '800' }}>
                  <AlertTriangle size={12} /> {warnings.length}
                </span>
              )}

              {!hasWarnings && !draft.excluded && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', color: '#15803D', fontWeight: '700' }}>
                  <Check size={12} />
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right: Amount + Edit/Chevron */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <div
            style={{
              fontSize: '16px',
              fontWeight: '800',
              fontVariantNumeric: 'tabular-nums',
              color: amountStr ? typeMeta.color : '#B45309',
              textAlign: 'right'
            }}
          >
            {amountStr ? `${typeMeta.symbol === '+' ? '+' : typeMeta.symbol === '−' ? '−' : ''}${amountStr}` : (t('reviewAmountUnset') || 'Amount ?')}
          </div>

          <span style={{ display: 'inline-flex', alignItems: 'center', fontSize: '12px', fontWeight: '700', color: '#16247B' }}>
            {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
          </span>
        </div>
      </button>

      {/* Expanded Editor */}
      {isExpanded && (
        <div
          style={{
            borderTop: '1px solid var(--border-color, #E2E8F0)',
            padding: '12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px'
          }}
        >
          {/* Active Warnings (never cleared just by toggling row!) */}
          {hasWarnings && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', background: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: '8px', padding: '8px 10px' }}>
              {warnings.map((code) => (
                <div key={code} style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', fontSize: '12px', fontWeight: '700', color: '#92400E' }}>
                  <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
                  <span>{translateWarning(code)}</span>
                </div>
              ))}
              {draft.transcriptAmount !== null && draft.transcriptAmount !== undefined && (
                <div style={{ fontSize: '12px', color: '#78350F', marginTop: '2px' }}>
                  Transcript: ₹{draft.transcriptAmount}
                </div>
              )}
              {draft.calculatedAmount !== null && draft.calculatedAmount !== undefined && (
                <div style={{ fontSize: '12px', color: '#78350F', marginTop: '2px' }}>
                  Calculated: ₹{draft.calculatedAmount} {draft.calculation?.expression ? `(${draft.calculation.expression})` : ''}
                </div>
              )}
            </div>
          )}

          {/* Type Switcher */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px' }}>
            {[
              { id: 'INCOME', label: `+ ${t('income') || 'Income'}`, activeBg: '#16A34A' },
              { id: 'EXPENSE', label: `− ${t('expense') || 'Expense'}`, activeBg: '#DC2626' },
              { id: 'CASH_WITHDRAWAL', label: `⇄ ${t('withdrawal') || 'Withdraw'}`, activeBg: '#3730A3' }
            ].map((opt) => {
              const active = draft.type === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    onUpdate(draft.id, {
                      type: opt.id,
                      typeConfirmed: true,
                      explicitlyEdited: { ...(draft.explicitlyEdited || {}), type: true },
                      ...(opt.id === 'CASH_WITHDRAWAL' ? { name: 'Cash Withdrawal', nameConfirmed: true, paymentMethod: null } : {})
                    })
                  }
                  style={{
                    minHeight: '44px',
                    padding: '6px 4px',
                    borderRadius: '8px',
                    border: active ? 'none' : '1px solid #CBD5E1',
                    backgroundColor: active ? opt.activeBg : '#FFFFFF',
                    color: active ? '#FFFFFF' : '#334155',
                    fontSize: '12px',
                    fontWeight: '800',
                    cursor: 'pointer'
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Personalized Name Confirmation */}
          <VoiceNameConfirmation
            draft={draft}
            onSelectCanonical={(canonicalName) =>
              onUpdate(draft.id, {
                name: canonicalName,
                nameConfirmed: true,
                aliasSavedFor: canonicalName,
                staleAliasAcknowledged: true,
                ...(draft.matchStatus === 'SUGGESTED' || draft.matchStatus === 'AMBIGUOUS'
                  ? { matchStatus: 'EXACT' }
                  : {})
              })
            }
            onConfirmNewName={() =>
              onUpdate(draft.id, {
                name: draft.name || draft.rawName || '',
                nameConfirmed: true,
                staleAliasAcknowledged: true
              })
            }
            onConfirmAlias={onConfirmAlias}
            onAcknowledgeStale={() => onUpdate(draft.id, { staleAliasAcknowledged: true })}
          />

          {/* Transaction Name (reuses existing TransactionNameAutocomplete without modifying it) */}
          {draft.type !== 'CASH_WITHDRAWAL' && (
            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: '800', color: 'var(--text-main, #1E293B)', marginBottom: '4px' }}>
                {t('transactionName') || 'Transaction Name'} *
              </label>
              <TransactionNameAutocomplete
                value={draft.name}
                onChange={(val) =>
                  onUpdate(draft.id, {
                    name: val,
                    nameConfirmed: Boolean(val && val.trim())
                  })
                }
                placeholder={t('enterTransactionName') || 'Enter transaction name'}
                inputStyle={{
                  minHeight: '46px',
                  padding: '10px 12px',
                  fontSize: '15px',
                  fontWeight: '600',
                  borderRadius: '8px',
                  border: !draft.name?.trim() ? '1.5px solid #D97706' : '1.5px solid #CBD5E1',
                  backgroundColor: '#FFFFFF'
                }}
              />
            </div>
          )}

          {/* Amount + Explicit Confirm button when mismatch flagged */}
          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: '800', color: 'var(--text-main, #1E293B)', marginBottom: '4px' }}>
              {t('amount') || 'Amount'} (₹) *
            </label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                value={draft.amount}
                onChange={(e) =>
                  onUpdate(draft.id, {
                    amount: e.target.value,
                    amountConfirmed: true,
                    correctionConfirmed: true
                  })
                }
                placeholder="0.00"
                style={{
                  flex: 1,
                  minHeight: '46px',
                  padding: '10px 12px',
                  fontSize: '17px',
                  fontWeight: '800',
                  fontVariantNumeric: 'tabular-nums',
                  borderRadius: '8px',
                  border: warnings.some((w) => ['MISSING_OR_AMBIGUOUS_AMOUNT', 'INVALID_AMOUNT', 'AMOUNT_MISMATCH', 'ARITHMETIC_MISMATCH'].includes(w))
                    ? '1.5px solid #D97706'
                    : '1.5px solid #CBD5E1',
                  color: typeMeta.color,
                  backgroundColor: '#FFFFFF'
                }}
              />
              {(warnings.includes('AMOUNT_MISMATCH') || warnings.includes('ARITHMETIC_MISMATCH') || warnings.includes('AMBIGUOUS_CORRECTION')) && (
                <button
                  type="button"
                  onClick={() => onUpdate(draft.id, { amountConfirmed: true, correctionConfirmed: true })}
                  style={{
                    minHeight: '46px',
                    padding: '0 12px',
                    borderRadius: '8px',
                    border: 'none',
                    backgroundColor: '#16247B',
                    color: '#FFFFFF',
                    fontSize: '12px',
                    fontWeight: '700',
                    cursor: 'pointer'
                  }}
                >
                  {t('reviewConfirmAmountBtn') || 'Confirm Amount'}
                </button>
              )}
            </div>
          </div>

          {/* Payment Method & Bank Account */}
          {draft.type !== 'CASH_WITHDRAWAL' && (
            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: '800', color: 'var(--text-main, #1E293B)', marginBottom: '4px' }}>
                {t('paymentMethod') || 'Payment Method'} *
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() =>
                    onUpdate(draft.id, {
                      paymentMethod: 'CASH',
                      accountId: 'CASH',
                      explicitlyEdited: { ...(draft.explicitlyEdited || {}), paymentMethod: true }
                    })
                  }
                  style={{
                    minHeight: '44px',
                    borderRadius: '8px',
                    border: `1.5px solid ${draft.paymentMethod === 'CASH' ? '#16A34A' : '#CBD5E1'}`,
                    backgroundColor: draft.paymentMethod === 'CASH' ? '#DCFCE7' : '#FFFFFF',
                    color: draft.paymentMethod === 'CASH' ? '#166534' : '#475569',
                    fontSize: '14px',
                    fontWeight: '800',
                    cursor: 'pointer'
                  }}
                >
                  {t('cash') || 'Cash'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdate(draft.id, {
                      paymentMethod: 'UPI',
                      accountId: draft.accountId === 'CASH' ? '' : draft.accountId,
                      explicitlyEdited: { ...(draft.explicitlyEdited || {}), paymentMethod: true }
                    })
                  }
                  style={{
                    minHeight: '44px',
                    borderRadius: '8px',
                    border: `1.5px solid ${draft.paymentMethod === 'UPI' ? '#3730A3' : '#CBD5E1'}`,
                    backgroundColor: draft.paymentMethod === 'UPI' ? '#EEF2FF' : '#FFFFFF',
                    color: draft.paymentMethod === 'UPI' ? '#3730A3' : '#475569',
                    fontSize: '14px',
                    fontWeight: '800',
                    cursor: 'pointer'
                  }}
                >
                  {t('upi') || 'UPI'}
                </button>
              </div>
            </div>
          )}

          {(draft.paymentMethod === 'UPI' || draft.type === 'CASH_WITHDRAWAL') && (
            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: '800', color: 'var(--text-main, #1E293B)', marginBottom: '4px' }}>
                {t('bankAccount') || 'Bank Account'} *
              </label>
              <select
                value={draft.accountId && draft.accountId !== 'CASH' ? draft.accountId : ''}
                onChange={(e) =>
                  onUpdate(draft.id, {
                    accountId: e.target.value,
                    explicitlyEdited: { ...(draft.explicitlyEdited || {}), accountId: true }
                  })
                }
                style={{
                  width: '100%',
                  minHeight: '46px',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: !draft.accountId || draft.accountId === 'CASH' ? '1.5px solid #D97706' : '1.5px solid #CBD5E1',
                  fontSize: '14px',
                  fontWeight: '600',
                  backgroundColor: '#FFFFFF',
                  color: '#0F172A'
                }}
              >
                <option value="">-- {t('reviewBankSelectRequired') || 'Select bank account'} --</option>
                {bankAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Category + Date */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: '800', color: 'var(--text-main, #1E293B)', marginBottom: '4px' }}>
                {t('category') || 'Category'}
              </label>
              <input
                type="text"
                list={categoryOptionsId}
                value={draft.category}
                onChange={(e) => onUpdate(draft.id, { category: e.target.value })}
                placeholder={t('reviewCategoryPlaceholder') || 'Category (optional)'}
                style={{
                  width: '100%',
                  minHeight: '44px',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  border: '1.5px solid #CBD5E1',
                  fontSize: '14px',
                  backgroundColor: '#FFFFFF',
                  boxSizing: 'border-box'
                }}
              />
              <datalist id={categoryOptionsId}>
                {categories.map((cat) => (
                  <option key={cat} value={cat} />
                ))}
              </datalist>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: '800', color: 'var(--text-main, #1E293B)', marginBottom: '4px' }}>
                {t('date') || 'Date'} *
              </label>
              <input
                type="date"
                value={draft.date}
                onChange={(e) =>
                  onUpdate(draft.id, {
                    date: e.target.value,
                    dateSource: 'MANUAL',
                    explicitlyEdited: { ...(draft.explicitlyEdited || {}), date: true }
                  })
                }
                style={{
                  width: '100%',
                  minHeight: '44px',
                  padding: '8px 10px',
                  borderRadius: '8px',
                  border: !draft.date ? '1.5px solid #D97706' : '1.5px solid #CBD5E1',
                  fontSize: '14px',
                  backgroundColor: '#FFFFFF',
                  boxSizing: 'border-box'
                }}
              />
            </div>
          </div>

          {/* Description */}
          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: '800', color: 'var(--text-main, #1E293B)', marginBottom: '4px' }}>
              {t('descriptionOptional') || 'Description (Optional)'}
            </label>
            <input
              type="text"
              value={draft.description}
              onChange={(e) => onUpdate(draft.id, { description: e.target.value })}
              placeholder={t('enterDescription') || 'Enter description'}
              style={{
                width: '100%',
                minHeight: '44px',
                padding: '8px 12px',
                borderRadius: '8px',
                border: '1.5px solid #CBD5E1',
                fontSize: '14px',
                backgroundColor: '#FFFFFF',
                boxSizing: 'border-box'
              }}
            />
          </div>

          {/* Collapsible "What you said" */}
          {draft.sourceSegment && (
            <div style={{ border: '1px solid #E2E8F0', borderRadius: '8px', padding: '8px 10px', backgroundColor: '#F8FAFC' }}>
              <button
                type="button"
                onClick={() => setShowSource((prev) => !prev)}
                style={{ background: 'none', border: 'none', padding: 0, color: '#16247B', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}
              >
                {showSource ? '▾' : '▸'} {t('reviewWhatYouSaid') || 'What you said'}
              </button>
              {showSource && (
                <div style={{ marginTop: '6px', fontSize: '13px', color: '#1E293B', fontStyle: 'italic' }}>
                  "{draft.sourceSegment}"
                </div>
              )}
            </div>
          )}

          {/* Row Actions: Exclude / Remove / Done */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px', paddingTop: '4px' }}>
            <button
              type="button"
              onClick={() => onToggleExclude(draft.id)}
              style={{
                minHeight: '44px',
                borderRadius: '8px',
                border: '1px solid #CBD5E1',
                backgroundColor: '#FFFFFF',
                color: '#334155',
                fontSize: '12px',
                fontWeight: '700',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '4px',
                cursor: 'pointer'
              }}
            >
              {draft.excluded ? <Eye size={14} /> : <EyeOff size={14} />}
              {draft.excluded ? (t('reviewInclude') || 'Include') : (t('reviewExclude') || 'Exclude')}
            </button>

            <button
              type="button"
              onClick={() => onRemove(draft.id)}
              style={{
                minHeight: '44px',
                borderRadius: '8px',
                border: '1px solid #FECACA',
                backgroundColor: '#FEF2F2',
                color: '#B91C1C',
                fontSize: '12px',
                fontWeight: '700',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '4px',
                cursor: 'pointer'
              }}
            >
              <Trash2 size={14} />
              {t('reviewDeleteRow') || 'Remove'}
            </button>

            <button
              type="button"
              onClick={onToggleExpand}
              style={{
                minHeight: '44px',
                borderRadius: '8px',
                border: 'none',
                backgroundColor: '#16247B',
                color: '#FFFFFF',
                fontSize: '13px',
                fontWeight: '700',
                cursor: 'pointer'
              }}
            >
              {t('reviewDone') || 'Done'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
