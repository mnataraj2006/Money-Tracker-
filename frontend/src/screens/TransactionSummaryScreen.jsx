import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  ArrowLeft,
  FileText,
  Calculator,
  Search,
  Calendar,
  AlertCircle,
  Star,
  CheckCircle,
  Briefcase,
  CreditCard,
  ChevronDown,
  ChevronRight
} from 'lucide-react';
import { transactionsAPI } from '../services/api';
import { useLanguage } from '../context/LanguageContext';
import { useDataCache } from '../context/DataContext';
import PageContainer from '../components/PageContainer';
import {
  normalizeToIsoDate,
  isTransactionInDateRange,
  formatDailyDateDisplay,
  formatDateRangeDisplay,
  getTodayDateStr,
  getYesterdayDateStr
} from '../utils/dateUtils';
import { generateTransactionSummaryPdfDocument } from '../utils/transactionSummaryPdfGenerator';
import { saveOrShareStatementFile } from '../utils/statementFileSaver';

export default function TransactionSummaryScreen({ onBack, onNavigate, user }) {
  const { t, language } = useLanguage();
  const { cache, updateCache } = useDataCache();

  // Restore preserved state if available from data cache
  const cachedSummary = cache.transactionSummary || {};

  const [summaryName, setSummaryName] = useState(cachedSummary.name || '');
  const [summaryFrom, setSummaryFrom] = useState(cachedSummary.from || '');
  const [summaryTo, setSummaryTo] = useState(cachedSummary.to || '');
  const [summaryMatchingTxs, setSummaryMatchingTxs] = useState(cachedSummary.matchingTxs || null);
  const [summaryMeta, setSummaryMeta] = useState(cachedSummary.meta || null);
  const [summaryError, setSummaryError] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(false);

  // Type filter: ALL | INCOME | EXPENSE
  const [typeFilter, setTypeFilter] = useState(cachedSummary.typeFilter || 'ALL');

  // Autocomplete dropdown state
  const [showDropdown, setShowDropdown] = useState(false);
  const dropdownRef = useRef(null);

  // PDF Generation State
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [pdfToast, setPdfToast] = useState(null);
  const toastTimeoutRef = useRef(null);

  // Dismiss autocomplete dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    };
  }, []);

  // Collect unique existing transaction names for autocomplete
  const uniqueTransactionNames = useMemo(() => {
    const pool = [
      ...(cache.transactions || []),
      ...(cache.dashboard?.recentTransactions || []),
      ...(summaryMatchingTxs || [])
    ];
    const seen = new Set();
    const list = [];
    for (const tx of pool) {
      if (tx.type === 'CASH_WITHDRAWAL') continue;
      const rawName = (tx.transactionName || tx.name || '').trim();
      if (!rawName || rawName.toLowerCase() === 'unnamed transaction' || rawName === '—') continue;
      const lower = rawName.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        list.push(rawName);
      }
    }
    return list.sort((a, b) => a.localeCompare(b));
  }, [cache.transactions, cache.dashboard?.recentTransactions, summaryMatchingTxs]);

  // Autocomplete suggestions based on user input
  const filteredSuggestions = useMemo(() => {
    const q = summaryName.trim().toLowerCase();
    if (!q) return [];
    return uniqueTransactionNames
      .filter((n) => n.toLowerCase().includes(q))
      .slice(0, 5);
  }, [summaryName, uniqueTransactionNames]);

  const handleSelectSuggestion = (name) => {
    setSummaryName(name);
    setShowDropdown(false);
    setSummaryError(null);
  };

  // Calculate Total Handler
  const handleCalculateSummary = async () => {
    const trimmedName = summaryName.trim();
    if (!trimmedName) {
      setSummaryError(t('selectTransactionName'));
      setSummaryMatchingTxs(null);
      return;
    }

    if (!summaryFrom || !summaryTo) {
      setSummaryError(t('selectDateRange'));
      setSummaryMatchingTxs(null);
      return;
    }

    const normFrom = normalizeToIsoDate(summaryFrom);
    const normTo = normalizeToIsoDate(summaryTo);

    if (!normFrom || !normTo) {
      setSummaryError(t('selectDateRange'));
      setSummaryMatchingTxs(null);
      return;
    }

    if (normTo < normFrom) {
      setSummaryError(t('toDateMustBeAfterFromDate'));
      setSummaryMatchingTxs(null);
      return;
    }

    setSummaryError(null);
    setSummaryLoading(true);

    try {
      let rangeTxs = [];
      try {
        const res = await transactionsAPI.getAll({ from: normFrom, to: normTo, limit: 1000 });
        rangeTxs = res.transactions || [];
      } catch (apiErr) {
        console.warn('API error fetching range transactions, falling back to local cache:', apiErr);
        const allLocal = [
          ...(cache.transactions || []),
          ...(cache.dashboard?.recentTransactions || [])
        ];
        const seenIds = new Set();
        rangeTxs = allLocal.filter((tx) => {
          if (!tx || !tx.id || seenIds.has(tx.id)) return false;
          seenIds.add(tx.id);
          return isTransactionInDateRange(tx, normFrom, normTo);
        });
      }

      const targetLower = trimmedName.toLowerCase();
      const matched = rangeTxs.filter((tx) => {
        if (!tx) return false;
        if (tx.type === 'CASH_WITHDRAWAL') return false;
        const txName = (tx.transactionName || tx.name || '').trim().toLowerCase();
        if (txName !== targetLower) return false;
        return isTransactionInDateRange(tx, normFrom, normTo);
      });

      const newMeta = {
        name: trimmedName,
        from: normFrom,
        to: normTo
      };

      setSummaryMatchingTxs(matched);
      setSummaryMeta(newMeta);

      // Preserve in data cache
      updateCache('transactionSummary', {
        name: trimmedName,
        from: normFrom,
        to: normTo,
        matchingTxs: matched,
        meta: newMeta,
        typeFilter
      });
    } catch (err) {
      console.error('Failed to calculate summary:', err);
      setSummaryError('Failed to calculate summary. Please try again.');
    } finally {
      setSummaryLoading(false);
    }
  };

  const formatCurrency = (val) => `₹${(Math.abs(val) || 0).toLocaleString('en-IN')}`;

  // Derive summary statistics based on active typeFilter
  const summaryDisplayData = useMemo(() => {
    if (!summaryMatchingTxs || !summaryMeta) return null;

    let relevantTxs = [];
    if (typeFilter === 'INCOME') {
      relevantTxs = summaryMatchingTxs.filter((t) => t.type === 'INCOME');
    } else if (typeFilter === 'EXPENSE') {
      relevantTxs = summaryMatchingTxs.filter((t) => t.type === 'EXPENSE');
    } else {
      relevantTxs = summaryMatchingTxs.filter((t) => t.type === 'INCOME' || t.type === 'EXPENSE');
    }

    const count = relevantTxs.length;
    if (count === 0) {
      return { count: 0, meta: summaryMeta, dateBreakdown: [], daysCount: 0, transactions: [], totalIncome: 0, totalExpense: 0, net: 0 };
    }

    // Precise summation using integer cents
    const totalIncomeCents = relevantTxs
      .filter((t) => t.type === 'INCOME')
      .reduce((sum, t) => sum + Math.round((Number(t.amount) || 0) * 100), 0);
    const totalExpenseCents = relevantTxs
      .filter((t) => t.type === 'EXPENSE')
      .reduce((sum, t) => sum + Math.round((Number(t.amount) || 0) * 100), 0);

    const totalIncome = totalIncomeCents / 100;
    const totalExpense = totalExpenseCents / 100;
    const net = (totalIncomeCents - totalExpenseCents) / 100;

    // Group matching transactions by calendar date
    const dateMap = {};
    relevantTxs.forEach((tx) => {
      const d = normalizeToIsoDate(tx.date) || tx.date || '';
      if (!d) return;
      if (!dateMap[d]) {
        dateMap[d] = {
          date: d,
          transactions: [],
          incomeCents: 0,
          expenseCents: 0
        };
      }
      dateMap[d].transactions.push(tx);
      const amtCents = Math.round((Number(tx.amount) || 0) * 100);
      if (tx.type === 'INCOME') {
        dateMap[d].incomeCents += amtCents;
      } else if (tx.type === 'EXPENSE') {
        dateMap[d].expenseCents += amtCents;
      }
    });

    const sortedDates = Object.keys(dateMap).sort((a, b) => a.localeCompare(b));
    const dateBreakdown = sortedDates.map((d) => {
      const item = dateMap[d];
      return {
        date: d,
        transactions: item.transactions,
        count: item.transactions.length,
        incomeTotal: item.incomeCents / 100,
        expenseTotal: item.expenseCents / 100,
        netTotal: (item.incomeCents - item.expenseCents) / 100
      };
    });

    // Chronologically sorted matching transactions
    const sortedTransactions = [...relevantTxs].sort((a, b) => {
      const dateA = normalizeToIsoDate(a.date) || a.date || '';
      const dateB = normalizeToIsoDate(b.date) || b.date || '';
      const dateCmp = dateA.localeCompare(dateB);
      if (dateCmp !== 0) return dateCmp;
      return (a.createdAt || '').localeCompare(b.createdAt || '');
    });

    return {
      count,
      totalIncome,
      totalExpense,
      net,
      meta: summaryMeta,
      dateBreakdown,
      daysCount: dateBreakdown.length,
      transactions: sortedTransactions
    };
  }, [summaryMatchingTxs, summaryMeta, typeFilter]);

  // Show Toast
  const showToast = (message, isError = false) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setPdfToast({ message, isError });
    toastTimeoutRef.current = setTimeout(() => {
      setPdfToast(null);
    }, 3500);
  };

  // Generate PDF Handler
  const handleGeneratePdf = async () => {
    if (isGeneratingPdf) return;

    if (!summaryDisplayData || summaryDisplayData.count === 0) {
      showToast(t('noTransactionsToExport') || 'No matching transactions to export.', true);
      return;
    }

    try {
      setIsGeneratingPdf(true);

      const { doc, filename } = await generateTransactionSummaryPdfDocument({
        summaryData: summaryDisplayData,
        summaryMeta,
        user,
        language
      });

      const pdfBase64 = doc.output('datauristring').split(',')[1];

      await saveOrShareStatementFile({
        filename,
        data: pdfBase64,
        mimeType: 'application/pdf',
        isBase64: true,
        title: `Cashly Transaction Summary - ${summaryMeta?.name || 'Report'}`
      });

      showToast(t('pdfGeneratedSuccess') || 'Transaction summary PDF generated successfully!');
    } catch (err) {
      console.error('Failed to generate summary PDF:', err);
      showToast(t('pdfExportFailed') || 'Failed to generate PDF. Please try again.', true);
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  return (
    <PageContainer>
      {/* Toast Feedback */}
      {pdfToast && (
        <div
          style={{
            position: 'fixed',
            top: '20px',
            left: '50%',
            transform: 'translateX(-50%)',
            backgroundColor: pdfToast.isError ? '#DC2626' : '#15803D',
            color: '#FFFFFF',
            padding: '10px 16px',
            borderRadius: '10px',
            fontSize: '13px',
            fontWeight: '700',
            zIndex: 100000,
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.25)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            maxWidth: '90%',
            textAlign: 'center'
          }}
        >
          {pdfToast.isError ? <AlertCircle size={16} /> : <CheckCircle size={16} />}
          <span>{pdfToast.message}</span>
        </div>
      )}

      {/* 1. Header Bar: Back Button, Title, and Generate PDF Action */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '16px',
          gap: '10px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <button
            type="button"
            onClick={onBack}
            aria-label="Go Back"
            style={{
              background: '#F1F5F9',
              border: 'none',
              borderRadius: '50%',
              width: '38px',
              height: '38px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              color: '#334155',
              flexShrink: 0,
              boxShadow: 'var(--shadow-sm)'
            }}
          >
            <ArrowLeft size={19} />
          </button>
          <div style={{ minWidth: 0 }}>
            <h1
              style={{
                fontSize: '18px',
                fontWeight: '800',
                color: 'var(--text-main)',
                margin: 0,
                lineHeight: '1.25',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap'
              }}
            >
              {t('transactionSummary')}
            </h1>
            <div style={{ fontSize: '11px', color: 'var(--text-secondary)', fontWeight: '600' }}>
              Cashly
            </div>
          </div>
        </div>

        {/* Generate PDF Button */}
        <button
          type="button"
          onClick={handleGeneratePdf}
          disabled={isGeneratingPdf || !summaryDisplayData || summaryDisplayData.count === 0}
          style={{
            height: '38px',
            padding: '0 14px',
            backgroundColor: isGeneratingPdf || !summaryDisplayData || summaryDisplayData.count === 0
              ? '#CBD5E1'
              : 'var(--navy-primary)',
            color: '#FFFFFF',
            border: 'none',
            borderRadius: '10px',
            fontSize: '12.5px',
            fontWeight: '700',
            cursor: isGeneratingPdf || !summaryDisplayData || summaryDisplayData.count === 0
              ? 'not-allowed'
              : 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            flexShrink: 0,
            boxShadow: 'var(--shadow-sm)',
            transition: 'background-color 0.15s ease'
          }}
        >
          <FileText size={16} />
          <span>{isGeneratingPdf ? t('generatingPdf') : t('generatePdf')}</span>
        </button>
      </div>

      {/* 2. Filter Form Card */}
      <div
        style={{
          backgroundColor: 'var(--bg-card)',
          borderRadius: '14px',
          border: '1px solid var(--border-color)',
          padding: '14px',
          boxShadow: 'var(--shadow-sm)',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          marginBottom: '16px'
        }}
      >
        {/* Transaction Name Input with Autocomplete */}
        <div ref={dropdownRef} style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <label style={{ fontSize: '12px', fontWeight: '700', color: 'var(--text-secondary)' }}>
            {t('transactionName')}
          </label>
          <div className="input-field-wrapper" style={{ margin: 0 }}>
            <Search className="input-icon-prefix" size={16} />
            <input
              type="text"
              className="input-control has-prefix"
              style={{ height: '40px', fontSize: '13px' }}
              placeholder={t('searchTransactionName')}
              value={summaryName}
              onChange={(e) => {
                setSummaryName(e.target.value);
                setShowDropdown(true);
                setSummaryError(null);
              }}
              onFocus={() => {
                if (summaryName.trim().length >= 1) setShowDropdown(true);
              }}
              autoComplete="off"
            />
          </div>

          {/* Autocomplete Dropdown */}
          {showDropdown && filteredSuggestions.length > 0 && (
            <div
              style={{
                position: 'absolute',
                top: 'calc(100% + 2px)',
                left: 0,
                right: 0,
                background: '#FFFFFF',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                boxShadow: '0 8px 20px rgba(0, 0, 0, 0.12)',
                zIndex: 1000,
                overflow: 'hidden'
              }}
            >
              {filteredSuggestions.map((item, idx) => (
                <div
                  key={item}
                  onClick={() => handleSelectSuggestion(item)}
                  style={{
                    padding: '10px 14px',
                    fontSize: '13px',
                    fontWeight: '600',
                    color: 'var(--text-main)',
                    cursor: 'pointer',
                    borderBottom: idx < filteredSuggestions.length - 1 ? '1px solid var(--border-color)' : 'none',
                    backgroundColor: '#FFFFFF',
                    transition: 'background-color 0.1s ease'
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = '#F8FAFC'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = '#FFFFFF'; }}
                >
                  {item}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Date Range Inputs (From and To side by side) */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <label style={{ fontSize: '12px', fontWeight: '700', color: 'var(--text-secondary)' }}>
              {t('from')}
            </label>
            <input
              type="date"
              className="input-control"
              style={{ height: '40px', fontSize: '13px', padding: '0 10px' }}
              value={normalizeToIsoDate(summaryFrom) || summaryFrom}
              onChange={(e) => {
                setSummaryFrom(e.target.value);
                setSummaryError(null);
              }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <label style={{ fontSize: '12px', fontWeight: '700', color: 'var(--text-secondary)' }}>
              {t('to')}
            </label>
            <input
              type="date"
              className="input-control"
              style={{ height: '40px', fontSize: '13px', padding: '0 10px' }}
              value={normalizeToIsoDate(summaryTo) || summaryTo}
              onChange={(e) => {
                setSummaryTo(e.target.value);
                setSummaryError(null);
              }}
            />
          </div>
        </div>

        {/* Calculate Total Button */}
        <button
          type="button"
          onClick={handleCalculateSummary}
          disabled={summaryLoading}
          style={{
            height: '42px',
            backgroundColor: 'var(--navy-primary)',
            color: '#FFFFFF',
            border: 'none',
            borderRadius: '10px',
            fontSize: '14px',
            fontWeight: '700',
            cursor: summaryLoading ? 'wait' : 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            boxShadow: 'var(--shadow-sm)',
            transition: 'background-color 0.15s ease',
            opacity: summaryLoading ? 0.7 : 1
          }}
        >
          <Calculator size={17} />
          <span>{summaryLoading ? '...' : t('calculateTotal')}</span>
        </button>

        {/* Validation / Error Feedback */}
        {summaryError && (
          <div
            style={{
              padding: '9px 12px',
              backgroundColor: '#FEF2F2',
              border: '1px solid #FECACA',
              borderRadius: '8px',
              color: 'var(--red-expense)',
              fontSize: '12px',
              fontWeight: '600',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <AlertCircle size={15} style={{ flexShrink: 0 }} />
            <span>{summaryError}</span>
          </div>
        )}
      </div>

      {/* 3. Results Section */}
      {summaryDisplayData && (
        summaryDisplayData.count === 0 ? (
          <div
            style={{
              padding: '24px 16px',
              backgroundColor: 'var(--bg-card)',
              border: '1px solid var(--border-color)',
              borderRadius: '14px',
              textAlign: 'center',
              color: 'var(--text-secondary)',
              fontSize: '13px',
              fontWeight: '600'
            }}
          >
            {t('noMatchingTransactionsDateRange')}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {/* Summary Overview Card */}
            <div
              style={{
                padding: '16px',
                backgroundColor: 'var(--bg-card)',
                borderRadius: '14px',
                border: '1px solid var(--border-color)',
                boxShadow: 'var(--shadow-sm)',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px'
              }}
            >
              {/* Header: Name and Count */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
                <span
                  style={{
                    fontSize: '16px',
                    fontWeight: '800',
                    color: 'var(--text-main)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap'
                  }}
                >
                  {summaryDisplayData.meta.name}
                </span>
                <span style={{ fontSize: '13px', fontWeight: '700', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                  {summaryDisplayData.count} {summaryDisplayData.count === 1 ? t('transactionCountSingle') : t('transactionsCount')}
                </span>
              </div>

              {/* Date Range Subtitle */}
              <div style={{ fontSize: '12px', fontWeight: '600', color: 'var(--text-muted)' }}>
                {formatDateRangeDisplay(summaryDisplayData.meta.from, summaryDisplayData.meta.to, language)}
              </div>

              {/* Type Filter Segmented Control */}
              <div
                style={{
                  display: 'flex',
                  backgroundColor: '#F1F5F9',
                  borderRadius: '10px',
                  padding: '3px',
                  gap: '4px'
                }}
              >
                <button
                  type="button"
                  onClick={() => setTypeFilter('ALL')}
                  style={{
                    flex: 1,
                    padding: '6px 0',
                    border: 'none',
                    borderRadius: '8px',
                    fontSize: '11.5px',
                    fontWeight: '700',
                    cursor: 'pointer',
                    backgroundColor: typeFilter === 'ALL' ? '#FFFFFF' : 'transparent',
                    color: typeFilter === 'ALL' ? 'var(--navy-primary)' : 'var(--text-secondary)',
                    boxShadow: typeFilter === 'ALL' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                    transition: 'all 0.15s ease'
                  }}
                >
                  {t('allMatchingTransactions') || 'All'}
                </button>
                <button
                  type="button"
                  onClick={() => setTypeFilter('INCOME')}
                  style={{
                    flex: 1,
                    padding: '6px 0',
                    border: 'none',
                    borderRadius: '8px',
                    fontSize: '11.5px',
                    fontWeight: '700',
                    cursor: 'pointer',
                    backgroundColor: typeFilter === 'INCOME' ? '#FFFFFF' : 'transparent',
                    color: typeFilter === 'INCOME' ? 'var(--green-income)' : 'var(--text-secondary)',
                    boxShadow: typeFilter === 'INCOME' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                    transition: 'all 0.15s ease'
                  }}
                >
                  {t('income')}
                </button>
                <button
                  type="button"
                  onClick={() => setTypeFilter('EXPENSE')}
                  style={{
                    flex: 1,
                    padding: '6px 0',
                    border: 'none',
                    borderRadius: '8px',
                    fontSize: '11.5px',
                    fontWeight: '700',
                    cursor: 'pointer',
                    backgroundColor: typeFilter === 'EXPENSE' ? '#FFFFFF' : 'transparent',
                    color: typeFilter === 'EXPENSE' ? 'var(--red-expense)' : 'var(--text-secondary)',
                    boxShadow: typeFilter === 'EXPENSE' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                    transition: 'all 0.15s ease'
                  }}
                >
                  {t('expense')}
                </button>
              </div>

              {/* Amount Breakdown based on typeFilter */}
              {typeFilter === 'INCOME' && (
                <div style={{ marginTop: '2px', paddingTop: '8px', borderTop: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                  <span style={{ fontSize: '11px', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    {t('totalIncome')}
                  </span>
                  <span style={{ fontSize: '24px', fontWeight: '800', color: 'var(--green-income)', letterSpacing: '-0.3px' }}>
                    {formatCurrency(summaryDisplayData.totalIncome)}
                  </span>
                </div>
              )}

              {typeFilter === 'EXPENSE' && (
                <div style={{ marginTop: '2px', paddingTop: '8px', borderTop: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                  <span style={{ fontSize: '11px', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    {t('totalExpense')}
                  </span>
                  <span style={{ fontSize: '24px', fontWeight: '800', color: 'var(--red-expense)', letterSpacing: '-0.3px' }}>
                    {formatCurrency(summaryDisplayData.totalExpense)}
                  </span>
                </div>
              )}

              {typeFilter === 'ALL' && (
                <div
                  style={{
                    marginTop: '2px',
                    paddingTop: '8px',
                    borderTop: '1px solid var(--border-color)',
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr 1fr',
                    gap: '8px'
                  }}
                >
                  <div>
                    <div style={{ fontSize: '10px', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
                      {t('income')}
                    </div>
                    <div style={{ fontSize: '15px', fontWeight: '800', color: 'var(--green-income)' }}>
                      {formatCurrency(summaryDisplayData.totalIncome)}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '10px', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
                      {t('expense')}
                    </div>
                    <div style={{ fontSize: '15px', fontWeight: '800', color: 'var(--red-expense)' }}>
                      {formatCurrency(summaryDisplayData.totalExpense)}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '10px', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
                      {t('net')}
                    </div>
                    <div
                      style={{
                        fontSize: '15px',
                        fontWeight: '800',
                        color: summaryDisplayData.net >= 0 ? 'var(--navy-primary)' : 'var(--red-expense)'
                      }}
                    >
                      {summaryDisplayData.net >= 0 ? '+' : ''}{formatCurrency(summaryDisplayData.net)}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Section Title & Days Count */}
            <div
              style={{
                fontSize: '12px',
                fontWeight: '800',
                color: 'var(--text-secondary)',
                textTransform: 'uppercase',
                letterSpacing: '0.6px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '2px 4px 0 4px'
              }}
            >
              <span>{t('dateWiseBreakdown')}</span>
              <span style={{ fontSize: '11px', fontWeight: '700', color: 'var(--text-muted)' }}>
                {summaryDisplayData.daysCount} {summaryDisplayData.daysCount === 1 ? t('transactionDaySingle') : t('transactionDays')}
              </span>
            </div>

            {/* Scrollable list of individual transaction cards */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingBottom: '24px' }}>
              {summaryDisplayData.transactions.map((tx, txIdx) => {
                const isInc = tx.type === 'INCOME';
                return (
                  <div
                    key={tx.id || `${tx.date}-${txIdx}`}
                    onClick={() => {
                      if (tx.id && onNavigate) {
                        onNavigate('transaction-details', { txId: tx.id });
                      }
                    }}
                    style={{
                      backgroundColor: 'var(--bg-card)',
                      borderRadius: '12px',
                      border: '1px solid var(--border-color)',
                      padding: '12px 14px',
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: '12px',
                      boxShadow: 'var(--shadow-sm)',
                      cursor: 'pointer',
                      transition: 'background-color 0.15s ease'
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = '#F8FAFC'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'var(--bg-card)'; }}
                  >
                    {/* Left: Name, Date & Payment Method, Description */}
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span
                          style={{
                            fontSize: '14px',
                            fontWeight: '700',
                            color: 'var(--text-main)',
                            wordBreak: 'break-word',
                            overflowWrap: 'break-word',
                            lineHeight: '1.3'
                          }}
                        >
                          {tx.transactionName || tx.name || summaryMeta.name}
                        </span>
                        {Boolean(typeof tx.description === 'string' && tx.description.trim()) && (
                          <Star
                            size={12}
                            fill="#EAB308"
                            color="#EAB308"
                            style={{ flexShrink: 0 }}
                            aria-label="Has description"
                          />
                        )}
                      </div>

                      <div
                        style={{
                          fontSize: '11.5px',
                          fontWeight: '600',
                          color: 'var(--text-secondary)',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          flexWrap: 'wrap',
                          lineHeight: '1.3'
                        }}
                      >
                        <span>{formatDailyDateDisplay(tx.date, language)}</span>
                        {(tx.paymentMethod || tx.bankName) && (
                          <>
                            <span style={{ color: 'var(--border-color)' }}>•</span>
                            <span>{tx.paymentMethod === 'UPI' ? '📱 UPI' : (tx.paymentMethod === 'CASH' ? '💵 Cash' : (tx.paymentMethod || 'Cash'))}</span>
                          </>
                        )}
                      </div>

                      {Boolean(typeof tx.description === 'string' && tx.description.trim()) && (
                        <div
                          style={{
                            fontSize: '11px',
                            color: 'var(--text-secondary)',
                            wordBreak: 'break-word',
                            overflowWrap: 'break-word',
                            lineHeight: '1.35',
                            marginTop: '2px'
                          }}
                        >
                          {tx.description.trim()}
                        </div>
                      )}
                    </div>

                    {/* Right: Amount */}
                    <div
                      style={{
                        textAlign: 'right',
                        flexShrink: 0,
                        fontSize: '15px',
                        fontWeight: '800',
                        color: isInc ? 'var(--green-income)' : 'var(--red-expense)',
                        whiteSpace: 'nowrap',
                        lineHeight: '1.3',
                        paddingLeft: '4px'
                      }}
                    >
                      {isInc ? '+' : '-'}{formatCurrency(tx.amount)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )
      )}
    </PageContainer>
  );
}
