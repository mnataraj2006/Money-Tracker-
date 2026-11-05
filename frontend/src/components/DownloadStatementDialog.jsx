import React, { useState } from 'react';
import { X, Download, FileText, Table, AlertTriangle, CheckCircle, Calendar, Landmark } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { useRegisterModal } from '../context/NavigationContext';
import {
  getTodayDateStr,
  getFirstDayOfMonthStr,
  prepareBankStatementData
} from '../services/bankStatementService';
import { generateBankStatementPdfDocument } from '../utils/bankStatementPdfGenerator';
import { generateBankStatementCsvString } from '../utils/bankStatementCsvGenerator';
import { saveOrShareStatementFile } from '../utils/statementFileSaver';

export default function DownloadStatementDialog({
  isOpen,
  onClose,
  account,
  onSuccessMessage
}) {
  const { t } = useLanguage();

  // Register with hardware back button manager
  useRegisterModal(isOpen, () => {
    onClose();
    return true;
  });

  // Date Range state: 'ALL' | 'THIS_MONTH' | 'CUSTOM'
  // Default: 'THIS_MONTH'
  const [rangeType, setRangeType] = useState('THIS_MONTH');

  // Custom Range dates
  const todayStr = getTodayDateStr();
  const firstOfMonthStr = getFirstDayOfMonthStr();
  const [fromDate, setFromDate] = useState(firstOfMonthStr);
  const [toDate, setToDate] = useState(todayStr);

  // Format state: 'PDF' | 'CSV'
  // Default: 'PDF'
  const [format, setFormat] = useState('PDF');

  // UI status
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  if (!isOpen || !account) return null;

  const handleDownload = async (e) => {
    e.preventDefault();
    setErrorMessage('');

    // Validation for Custom Range
    if (rangeType === 'CUSTOM') {
      if (!fromDate || !toDate) {
        setErrorMessage(t('selectDateRange') || 'Please select both From and To dates');
        return;
      }
      if (fromDate > toDate) {
        setErrorMessage(t('fromDateAfterToDate') || 'From date cannot be after To date');
        return;
      }
      if (toDate > todayStr) {
        setErrorMessage(t('futureDatesNotAllowed') || 'Future dates are not supported');
        return;
      }
    }

    try {
      setLoading(true);

      // 1. Prepare mathematically verified statement data
      const statementData = await prepareBankStatementData({
        account,
        rangeType,
        fromDate,
        toDate
      });

      // 2. Generate selected format & initiate download/share
      if (format === 'PDF') {
        const doc = await generateBankStatementPdfDocument(statementData);
        const filename = `${statementData.filenameBase}.pdf`;
        const pdfBase64 = doc.output('datauristring').split(',')[1];

        await saveOrShareStatementFile({
          filename,
          data: pdfBase64,
          mimeType: 'application/pdf',
          isBase64: true,
          title: `Cashly Bank Statement - ${account.name}`
        });
      } else {
        const csvString = generateBankStatementCsvString(statementData);
        const filename = `${statementData.filenameBase}.csv`;

        await saveOrShareStatementFile({
          filename,
          data: csvString,
          mimeType: 'text/csv;charset=utf-8;',
          isBase64: false,
          title: `Cashly Bank Statement - ${account.name}`
        });
      }

      // 3. Notify success and close dialog
      if (onSuccessMessage) {
        onSuccessMessage(t('statementDownloadedSuccess') || 'Bank statement generated successfully!');
      }
      onClose();
    } catch (err) {
      console.error('Statement download error:', err);
      setErrorMessage(err.message || 'Failed to generate statement. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="sheet-backdrop"
      onClick={() => {
        if (!loading) onClose();
      }}
      style={{ zIndex: 100000 }}
    >
      <div
        className="sheet-container"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: '440px', maxHeight: '90vh', overflowY: 'auto' }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '16px',
            paddingBottom: '10px',
            borderBottom: '1px solid #E2E8F0'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div
              style={{
                width: '32px',
                height: '32px',
                borderRadius: '8px',
                background: '#EEF2FF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#4338CA'
              }}
            >
              <FileText size={18} />
            </div>
            <h3 style={{ fontSize: '17px', fontWeight: '800', color: '#1E293B', margin: 0 }}>
              {t('downloadBankStatement') || 'Download Bank Statement'}
            </h3>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            aria-label="Close dialog"
            style={{
              background: '#F1F5F9',
              border: 'none',
              borderRadius: '50%',
              width: '34px',
              height: '34px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: loading ? 'not-allowed' : 'pointer',
              color: '#64748B'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Error Notification */}
        {errorMessage && (
          <div
            style={{
              background: '#FEE2E2',
              color: '#DC2626',
              padding: '10px 14px',
              borderRadius: '10px',
              marginBottom: '14px',
              fontSize: '13px',
              fontWeight: '600',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}
          >
            <AlertTriangle size={16} style={{ flexShrink: 0 }} />
            <span>{errorMessage}</span>
          </div>
        )}

        <form onSubmit={handleDownload} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* 1. Account Name Context Box (Read-Only) */}
          <div>
            <label
              style={{
                fontSize: '12px',
                fontWeight: '700',
                color: '#64748B',
                textTransform: 'uppercase',
                letterSpacing: '0.5px',
                display: 'block',
                marginBottom: '6px'
              }}
            >
              {t('bankAccount') || 'Bank Account'}
            </label>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '12px 14px',
                background: '#F8FAFC',
                border: '1.5px solid #E2E8F0',
                borderRadius: '10px',
                color: '#1E293B'
              }}
            >
              <Landmark size={18} color="#16247B" />
              <span style={{ fontSize: '15px', fontWeight: '800' }}>{account.name}</span>
            </div>
          </div>

          {/* 2. Date Range Section */}
          <div>
            <label
              style={{
                fontSize: '12px',
                fontWeight: '700',
                color: '#64748B',
                textTransform: 'uppercase',
                letterSpacing: '0.5px',
                display: 'block',
                marginBottom: '8px'
              }}
            >
              {t('statementDateRange') || 'Date Range'}
            </label>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {/* Option A: All Transactions */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: `1.5px solid ${rangeType === 'ALL' ? '#16247B' : '#E2E8F0'}`,
                  background: rangeType === 'ALL' ? '#F0F4FF' : '#FFFFFF',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
              >
                <input
                  type="radio"
                  name="rangeType"
                  value="ALL"
                  checked={rangeType === 'ALL'}
                  onChange={() => setRangeType('ALL')}
                  style={{ accentColor: '#16247B', width: '16px', height: '16px' }}
                />
                <span style={{ fontSize: '14px', fontWeight: rangeType === 'ALL' ? '700' : '600', color: '#1E293B' }}>
                  {t('allTransactions') || 'All Transactions'}
                </span>
              </label>

              {/* Option B: This Month (Default) */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: `1.5px solid ${rangeType === 'THIS_MONTH' ? '#16247B' : '#E2E8F0'}`,
                  background: rangeType === 'THIS_MONTH' ? '#F0F4FF' : '#FFFFFF',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
              >
                <input
                  type="radio"
                  name="rangeType"
                  value="THIS_MONTH"
                  checked={rangeType === 'THIS_MONTH'}
                  onChange={() => setRangeType('THIS_MONTH')}
                  style={{ accentColor: '#16247B', width: '16px', height: '16px' }}
                />
                <span style={{ fontSize: '14px', fontWeight: rangeType === 'THIS_MONTH' ? '700' : '600', color: '#1E293B' }}>
                  {t('thisMonth') || 'This Month'}
                </span>
              </label>

              {/* Option C: Custom Range */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: `1.5px solid ${rangeType === 'CUSTOM' ? '#16247B' : '#E2E8F0'}`,
                  background: rangeType === 'CUSTOM' ? '#F0F4FF' : '#FFFFFF',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
              >
                <input
                  type="radio"
                  name="rangeType"
                  value="CUSTOM"
                  checked={rangeType === 'CUSTOM'}
                  onChange={() => setRangeType('CUSTOM')}
                  style={{ accentColor: '#16247B', width: '16px', height: '16px' }}
                />
                <span style={{ fontSize: '14px', fontWeight: rangeType === 'CUSTOM' ? '700' : '600', color: '#1E293B' }}>
                  {t('customRange') || 'Custom Range'}
                </span>
              </label>
            </div>
          </div>

          {/* Custom Date Pickers (Visible ONLY when Custom Range is selected) */}
          {rangeType === 'CUSTOM' && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '10px',
                padding: '12px',
                background: '#F8FAFC',
                borderRadius: '10px',
                border: '1px solid #E2E8F0'
              }}
            >
              <div>
                <label style={{ fontSize: '12px', fontWeight: '700', color: '#1E293B', display: 'block', marginBottom: '4px' }}>
                  {t('fromDate') || 'From Date'}
                </label>
                <input
                  type="date"
                  value={fromDate}
                  max={todayStr}
                  onChange={(e) => setFromDate(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    fontSize: '13px',
                    borderRadius: '8px',
                    border: '1.5px solid #CBD5E1',
                    background: '#FFFFFF',
                    color: '#0F172A',
                    outline: 'none'
                  }}
                  required={rangeType === 'CUSTOM'}
                />
              </div>

              <div>
                <label style={{ fontSize: '12px', fontWeight: '700', color: '#1E293B', display: 'block', marginBottom: '4px' }}>
                  {t('toDate') || 'To Date'}
                </label>
                <input
                  type="date"
                  value={toDate}
                  max={todayStr}
                  onChange={(e) => setToDate(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    fontSize: '13px',
                    borderRadius: '8px',
                    border: '1.5px solid #CBD5E1',
                    background: '#FFFFFF',
                    color: '#0F172A',
                    outline: 'none'
                  }}
                  required={rangeType === 'CUSTOM'}
                />
              </div>
            </div>
          )}

          {/* 3. Export Format Selection */}
          <div>
            <label
              style={{
                fontSize: '12px',
                fontWeight: '700',
                color: '#64748B',
                textTransform: 'uppercase',
                letterSpacing: '0.5px',
                display: 'block',
                marginBottom: '8px'
              }}
            >
              {t('format') || 'Format'}
            </label>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              {/* PDF Option */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: `1.5px solid ${format === 'PDF' ? '#16247B' : '#E2E8F0'}`,
                  background: format === 'PDF' ? '#F0F4FF' : '#FFFFFF',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
              >
                <input
                  type="radio"
                  name="format"
                  value="PDF"
                  checked={format === 'PDF'}
                  onChange={() => setFormat('PDF')}
                  style={{ accentColor: '#16247B', width: '16px', height: '16px' }}
                />
                <FileText size={16} color={format === 'PDF' ? '#16247B' : '#64748B'} />
                <span style={{ fontSize: '13.5px', fontWeight: format === 'PDF' ? '700' : '600', color: '#1E293B' }}>
                  {t('formatPdf') || 'PDF'}
                </span>
              </label>

              {/* Excel / CSV Option */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: `1.5px solid ${format === 'CSV' ? '#16247B' : '#E2E8F0'}`,
                  background: format === 'CSV' ? '#F0F4FF' : '#FFFFFF',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
              >
                <input
                  type="radio"
                  name="format"
                  value="CSV"
                  checked={format === 'CSV'}
                  onChange={() => setFormat('CSV')}
                  style={{ accentColor: '#16247B', width: '16px', height: '16px' }}
                />
                <Table size={16} color={format === 'CSV' ? '#16247B' : '#64748B'} />
                <span style={{ fontSize: '13.5px', fontWeight: format === 'CSV' ? '700' : '600', color: '#1E293B' }}>
                  {t('formatCsv') || 'Excel / CSV'}
                </span>
              </label>
            </div>
          </div>

          {/* Action Buttons */}
          <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              style={{
                flex: 1,
                padding: '12px',
                background: '#F1F5F9',
                color: '#334155',
                border: 'none',
                borderRadius: '10px',
                fontSize: '14px',
                fontWeight: '700',
                cursor: loading ? 'not-allowed' : 'pointer'
              }}
            >
              {t('cancel') || 'Cancel'}
            </button>

            <button
              type="submit"
              disabled={loading}
              className="btn-primary-navy"
              style={{
                flex: 1.3,
                padding: '12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                fontSize: '14px',
                fontWeight: '700',
                cursor: loading ? 'not-allowed' : 'pointer',
                opacity: loading ? 0.75 : 1
              }}
            >
              <Download size={16} />
              <span>{loading ? (t('generatingStatement') || 'Generating...') : (t('download') || 'Download')}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
