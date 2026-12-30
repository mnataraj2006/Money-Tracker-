import React from 'react';
import { useLanguage } from '../context/LanguageContext';

function formatInr(val) {
  const num = Number(val) || 0;
  return `₹${num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2
  })}`;
}

export default function BulkReviewSummary({ summary, filter, onFilterChange }) {
  const { t } = useLanguage();

  const filters = [
    { id: 'ALL', label: `${t('reviewFilterAll') || 'All'} (${summary.activeCount + summary.excludedCount})` },
    { id: 'NEEDS_REVIEW', label: `${t('reviewFilterNeedsReview') || 'Needs Review'} (${summary.needsReviewCount})` },
    { id: 'READY', label: `${t('reviewFilterReady') || 'Ready'} (${summary.readyCount})` }
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {/* Compact Passbook Totals Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: '8px',
          backgroundColor: 'var(--bg-muted, #F8FAFC)',
          border: '1px solid var(--border-color, #E2E8F0)',
          borderRadius: '10px',
          padding: '10px 12px'
        }}
      >
        <div>
          <div style={{ fontSize: '11px', fontWeight: '700', color: 'var(--text-secondary, #64748B)', textTransform: 'uppercase' }}>
            + {t('reviewSummaryIncome') || 'Income'}
          </div>
          <div style={{ fontSize: '17px', fontWeight: '800', color: '#15803D', fontVariantNumeric: 'tabular-nums' }}>
            +{formatInr(summary.totalIncome)}
          </div>
        </div>

        <div>
          <div style={{ fontSize: '11px', fontWeight: '700', color: 'var(--text-secondary, #64748B)', textTransform: 'uppercase' }}>
            − {t('reviewSummaryExpense') || 'Expenses'}
          </div>
          <div style={{ fontSize: '17px', fontWeight: '800', color: '#B91C1C', fontVariantNumeric: 'tabular-nums' }}>
            −{formatInr(summary.totalExpense)}
          </div>
        </div>

        {summary.unclassifiedAmount > 0 && (
          <div>
            <div style={{ fontSize: '11px', fontWeight: '700', color: '#92400E', textTransform: 'uppercase' }}>
              ? {t('reviewSummaryUnclassified') || 'Unclassified'}
            </div>
            <div style={{ fontSize: '15px', fontWeight: '800', color: '#92400E', fontVariantNumeric: 'tabular-nums' }}>
              {formatInr(summary.unclassifiedAmount)}
            </div>
          </div>
        )}

        {summary.cashWithdrawalTotal > 0 && (
          <div>
            <div style={{ fontSize: '11px', fontWeight: '700', color: '#3730A3', textTransform: 'uppercase' }}>
              ⇄ {t('reviewSummaryWithdrawal') || 'Withdrawals'}
            </div>
            <div style={{ fontSize: '15px', fontWeight: '800', color: '#3730A3', fontVariantNumeric: 'tabular-nums' }}>
              {formatInr(summary.cashWithdrawalTotal)}
            </div>
          </div>
        )}

        <div>
          <div style={{ fontSize: '11px', fontWeight: '700', color: 'var(--text-secondary, #64748B)', textTransform: 'uppercase' }}>
            {t('reviewSummaryUnresolved') || 'Unresolved'}
          </div>
          <div style={{ fontSize: '15px', fontWeight: '800', color: summary.needsReviewCount > 0 ? '#B45309' : '#15803D', fontVariantNumeric: 'tabular-nums' }}>
            {summary.needsReviewCount}
          </div>
        </div>

        {summary.excludedCount > 0 && (
          <div>
            <div style={{ fontSize: '11px', fontWeight: '700', color: '#64748B', textTransform: 'uppercase' }}>
              {t('reviewSummaryExcluded') || 'Excluded'}
            </div>
            <div style={{ fontSize: '15px', fontWeight: '800', color: '#64748B', fontVariantNumeric: 'tabular-nums' }}>
              {summary.excludedCount} ({formatInr(summary.excludedAmount)})
            </div>
          </div>
        )}
      </div>

      {/* Review Filters (accessible >= 44px height) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
        {filters.map((f) => {
          const active = filter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => onFilterChange(f.id)}
              style={{
                minHeight: '44px',
                padding: '6px 6px',
                borderRadius: '8px',
                border: active ? '2px solid #16247B' : '1px solid var(--border-color, #CBD5E1)',
                backgroundColor: active ? '#EEF2FF' : 'var(--bg-card, #FFFFFF)',
                color: active ? '#16247B' : 'var(--text-secondary, #475569)',
                fontSize: '12px',
                fontWeight: active ? '800' : '700',
                cursor: 'pointer',
                lineHeight: 1.2
              }}
            >
              {f.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
