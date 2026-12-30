import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { Plus, RotateCcw, AlertTriangle, SlidersHorizontal, FileText, X, Save, CheckCircle2, RefreshCw } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import BulkReviewSummary from './BulkReviewSummary';
import VoiceTransactionRow from './VoiceTransactionRow';
import {
  MAX_BULK_BATCH_SIZE,
  createManualDraft,
  getDraftWarnings,
  computeDraftsSummary,
  countBatchDefaultTargets,
  applyBatchDefaults,
  buildBulkSavePayload,
  toPaise,
  fromPaise
} from '../utils/bulkDraftValidation';
import { getTodayDateStr } from '../utils/dateUtils';

function makeIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `bulk_${crypto.randomUUID()}`;
  }
  return `bulk_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

function formatInr(val) {
  const num = Number(val) || 0;
  return `₹${num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2
  })}`;
}

export default function BulkTransactionReview({
  drafts = [],
  onDraftsChange,
  bankAccounts = [],
  transcript = '',
  detectedLanguage = 'unknown',
  diagnostics = null,
  unresolvedSegments = [],
  onResolveSegment,
  onDismissSegment,
  onConfirmAlias,
  onSaveBulk,
  onCheckSaveStatus,
  onRetryRecalculation,
  onSaveStarted,
  onSaveResolved,
  onSaveSuccess,
  onCloseDone,
  onRecordAgain,
  onClose,
  nestedDismissRef = null
}) {
  const { t } = useLanguage();

  const [filter, setFilter] = useState('ALL'); // 'ALL' | 'NEEDS_REVIEW' | 'READY'
  const [expandedId, setExpandedId] = useState(null);
  const [showTranscript, setShowTranscript] = useState(false);
  const [showBatchDefaults, setShowBatchDefaults] = useState(false);
  const [showOmittedReviewed, setShowOmittedReviewed] = useState(false);
  const [showApplyAllConfirm, setShowApplyAllConfirm] = useState(false);
  const [showRecordAgainDialog, setShowRecordAgainDialog] = useState(false);
  const [showReplaceConfirm, setShowReplaceConfirm] = useState(false);
  const [batchFeedback, setBatchFeedback] = useState('');

  // Phase 7 Save Lifecycle: 'idle' | 'confirming' | 'saving' | 'saved' | 'saved_recalc_pending' | 'validation_failed' | 'uncertain' | 'error'
  const [saveState, setSaveState] = useState('idle');
  const [saveErrorMessage, setSaveErrorMessage] = useState('');
  const [saveValidationErrors, setSaveValidationErrors] = useState([]);
  const [savedSummaryInfo, setSavedSummaryInfo] = useState(null);
  const [recalcBusy, setRecalcBusy] = useState(false);
  const saveLockRef = useRef(false);
  const frozenSubmitRef = useRef(null); // { idempotencyKey, transactions, savedDraftIds }
  const saveAbortRef = useRef(null);

  // Batch defaults form state
  const [defaultDate, setDefaultDate] = useState(getTodayDateStr());
  const [defaultType, setDefaultType] = useState('');
  const [defaultPaymentMethod, setDefaultPaymentMethod] = useState('');
  const [defaultAccountId, setDefaultAccountId] = useState('');

  const summary = useMemo(
    () => computeDraftsSummary(drafts, bankAccounts),
    [drafts, bankAccounts]
  );

  // Prepared Phase 7 payload preview (NEVER sent during Phase 6!)
  const preparedSave = useMemo(
    () => buildBulkSavePayload(drafts, bankAccounts),
    [drafts, bankAccounts]
  );

  const visibleDrafts = useMemo(() => {
    if (filter === 'ALL') return drafts;
    return drafts.filter((d) => {
      if (d.excluded) return false;
      const warnings = getDraftWarnings(d, bankAccounts);
      return filter === 'NEEDS_REVIEW' ? warnings.length > 0 : warnings.length === 0;
    });
  }, [drafts, filter, bankAccounts]);

  const hasPossibleOmitted = Boolean(
    Array.isArray(diagnostics?.potentialInconsistencies) &&
    diagnostics.potentialInconsistencies.some((i) => i.code === 'POSSIBLE_OMITTED_SEGMENT')
  );

  const exceedsBatchLimit = summary.activeCount > MAX_BULK_BATCH_SIZE || Boolean(diagnostics?.batchLimitExceeded);

  const isLockedForSave = saveState === 'saving' || saveState === 'uncertain';
  const completenessBlocked =
    (Array.isArray(unresolvedSegments) && unresolvedSegments.length > 0) ||
    (hasPossibleOmitted && !showOmittedReviewed);
  const canOpenSaveConfirm =
    Boolean(onSaveBulk) &&
    preparedSave.canSave &&
    !preparedSave.exceedsBatchLimit &&
    !completenessBlocked &&
    !isLockedForSave;

  // Deterministic integer-paise summary for the batch about to be saved
  const saveBatchTotals = useMemo(() => {
    let incomePaise = 0;
    let expensePaise = 0;
    let withdrawalPaise = 0;
    for (const tx of preparedSave.transactions) {
      const p = toPaise(tx.amount) || 0;
      if (tx.type === 'INCOME') incomePaise += p;
      else if (tx.type === 'EXPENSE') expensePaise += p;
      else if (tx.type === 'CASH_WITHDRAWAL') withdrawalPaise += p;
    }
    return {
      count: preparedSave.transactions.length,
      income: fromPaise(incomePaise),
      expense: fromPaise(expensePaise),
      withdrawal: fromPaise(withdrawalPaise),
      excludedOrRemaining: Math.max(0, drafts.length - preparedSave.transactions.length)
    };
  }, [preparedSave.transactions, drafts.length]);

  const handleSelectFirst50 = () => {
    let kept = 0;
    const next = drafts.map((d) => {
      if (!d.excluded && kept < MAX_BULK_BATCH_SIZE) {
        kept += 1;
        return d;
      }
      return { ...d, excluded: true };
    });
    onDraftsChange(next);
  };

  const finalizeCommittedSave = useCallback((result, submitted) => {
    const savedDraftIds = submitted.savedDraftIds || [];
    const remainingCount = Math.max(0, drafts.length - savedDraftIds.length);
    frozenSubmitRef.current = null;
    saveLockRef.current = false;
    setSavedSummaryInfo({
      count: result.count || savedDraftIds.length,
      recalculationStatus: result.recalculationStatus || 'COMPLETE',
      remainingCount
    });
    setSaveState(result.recalculationStatus === 'PENDING' ? 'saved_recalc_pending' : 'saved');
    setSaveErrorMessage('');
    setSaveValidationErrors([]);
    if (onSaveResolved) onSaveResolved();
    if (onSaveSuccess) {
      onSaveSuccess({
        count: result.count || savedDraftIds.length,
        recalculationStatus: result.recalculationStatus || 'COMPLETE',
        savedDraftIds,
        remainingCount
      });
    }
  }, [drafts.length, onSaveSuccess]);

  const submitBulkSave = useCallback(async (isRetrySameKey = false) => {
    if (saveLockRef.current || !onSaveBulk) return;
    saveLockRef.current = true;
    setSaveErrorMessage('');
    setSaveValidationErrors([]);

    let submitted = frozenSubmitRef.current;
    if (!isRetrySameKey || !submitted) {
      const payload = buildBulkSavePayload(drafts, bankAccounts);
      if (!payload.canSave || payload.exceedsBatchLimit) {
        saveLockRef.current = false;
        return;
      }
      submitted = {
        idempotencyKey: makeIdempotencyKey(),
        transactions: payload.transactions,
        savedDraftIds: payload.transactions.map((t) => t.clientDraftId)
      };
      frozenSubmitRef.current = submitted;
    }

    const controller = new AbortController();
    saveAbortRef.current = controller;
    setSaveState('saving');
    if (onSaveStarted) {
      const earliestDate = submitted.transactions.reduce(
        (min, tx) => (tx.date && tx.date < min ? tx.date : min),
        submitted.transactions[0]?.date || ''
      );
      onSaveStarted({
        idempotencyKey: submitted.idempotencyKey,
        count: submitted.transactions.length,
        earliestDate
      });
    }

    try {
      const result = await onSaveBulk({
        idempotencyKey: submitted.idempotencyKey,
        transactions: submitted.transactions,
        signal: controller.signal
      });
      saveAbortRef.current = null;
      finalizeCommittedSave(result, submitted);
    } catch (err) {
      saveAbortRef.current = null;
      saveLockRef.current = false;
      if (err?.uncertain || err?.code === 'UNCERTAIN_COMMIT') {
        setSaveState('uncertain');
        setSaveErrorMessage(err.message || t('saveUncertainMsg') || 'Save outcome uncertain.');
        return;
      }
      if (err?.code === 'VALIDATION_FAILED' && Array.isArray(err?.details?.errors)) {
        frozenSubmitRef.current = null;
        if (onSaveResolved) onSaveResolved();
        setSaveState('validation_failed');
        setSaveValidationErrors(err.details.errors);
        setSaveErrorMessage(err.message || t('saveValidationFailedTitle'));
        return;
      }
      frozenSubmitRef.current = null;
      if (onSaveResolved) onSaveResolved();
      setSaveState('error');
      setSaveErrorMessage(err?.message || 'Failed to save transactions.');
    }
  }, [bankAccounts, drafts, finalizeCommittedSave, onSaveBulk, onSaveResolved, onSaveStarted, t]);

  const handleCheckStatus = async () => {
    const submitted = frozenSubmitRef.current;
    if (!submitted || !onCheckSaveStatus || saveLockRef.current) return;
    saveLockRef.current = true;
    try {
      const status = await onCheckSaveStatus(submitted.idempotencyKey);
      if (status && status.committed) {
        finalizeCommittedSave(status, submitted);
      } else {
        saveLockRef.current = false;
        if (onSaveResolved) onSaveResolved();
        // Confirmed NOT committed — safe to retry with the same key or edit
        setSaveState('error');
        setSaveErrorMessage('Save was not committed on the server. You can safely retry.');
      }
    } catch (err) {
      saveLockRef.current = false;
      setSaveErrorMessage(err?.message || 'Could not reach server to verify save status.');
    }
  };

  const handleRetryRecalc = async () => {
    if (!onRetryRecalculation || recalcBusy) return;
    setRecalcBusy(true);
    try {
      const res = await onRetryRecalculation();
      if (res && res.recalculationStatus === 'COMPLETE') {
        setSavedSummaryInfo((prev) => (prev ? { ...prev, recalculationStatus: 'COMPLETE' } : prev));
        setSaveState('saved');
      }
    } catch {
      // Keep pending state visible so user can retry again
    } finally {
      setRecalcBusy(false);
    }
  };

  useEffect(() => {
    return () => {
      if (saveAbortRef.current) {
        try { saveAbortRef.current.abort(); } catch {}
      }
    };
  }, []);

  // Nested back-button priority:
  // 1) Close open nested dialog  2) Collapse expanded row / panel  3) Let parent show Discard confirm
  const handleNestedDismiss = useCallback(() => {
    if (saveState === 'confirming') {
      setSaveState('idle');
      return true;
    }
    if (showReplaceConfirm) {
      setShowReplaceConfirm(false);
      return true;
    }
    if (showRecordAgainDialog) {
      setShowRecordAgainDialog(false);
      return true;
    }
    if (showApplyAllConfirm) {
      setShowApplyAllConfirm(false);
      return true;
    }
    if (showTranscript) {
      setShowTranscript(false);
      return true;
    }
    if (showBatchDefaults) {
      setShowBatchDefaults(false);
      return true;
    }
    if (expandedId) {
      setExpandedId(null);
      return true;
    }
    return false;
  }, [saveState, showReplaceConfirm, showRecordAgainDialog, showApplyAllConfirm, showTranscript, showBatchDefaults, expandedId]);

  useEffect(() => {
    if (nestedDismissRef) {
      nestedDismissRef.current = handleNestedDismiss;
    }
    return () => {
      if (nestedDismissRef && nestedDismissRef.current === handleNestedDismiss) {
        nestedDismissRef.current = null;
      }
    };
  }, [nestedDismissRef, handleNestedDismiss]);

  const handleUpdateDraft = (id, patch) => {
    onDraftsChange(drafts.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  };

  const handleRemoveDraft = (id) => {
    onDraftsChange(drafts.filter((d) => d.id !== id));
    if (expandedId === id) setExpandedId(null);
  };

  const handleToggleExclude = (id) => {
    onDraftsChange(drafts.map((d) => (d.id === id ? { ...d, excluded: !d.excluded } : d)));
  };

  const handleAddManualRow = () => {
    const fresh = createManualDraft({ referenceDate: defaultDate || getTodayDateStr() });
    onDraftsChange([...drafts, fresh]);
    setFilter('ALL');
    setExpandedId(fresh.id);
  };

  const currentDefaults = {
    date: defaultDate || undefined,
    type: defaultType || undefined,
    paymentMethod: defaultPaymentMethod || undefined,
    accountId: defaultAccountId || undefined
  };

  const unresolvedTargetCount = useMemo(
    () => countBatchDefaultTargets(drafts, currentDefaults, false),
    [drafts, defaultDate, defaultType, defaultPaymentMethod, defaultAccountId]
  );

  const overwriteAllTargetCount = useMemo(
    () => countBatchDefaultTargets(drafts, currentDefaults, true),
    [drafts, defaultDate, defaultType, defaultPaymentMethod, defaultAccountId]
  );

  const handleApplyDefaults = (overwriteAll) => {
    const { drafts: next, modifiedCount } = applyBatchDefaults(drafts, currentDefaults, { overwriteAll });
    onDraftsChange(next);
    setShowApplyAllConfirm(false);
    setBatchFeedback(`Updated ${modifiedCount} row(s).`);
    setTimeout(() => setBatchFeedback(''), 3000);
  };

  const handleConvertUnresolved = (segment, idx) => {
    const created = createManualDraft({ sourceSegment: segment, referenceDate: getTodayDateStr() });
    onDraftsChange([...drafts, created]);
    if (onResolveSegment) onResolveSegment(idx);
    setFilter('ALL');
    setExpandedId(created.id);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', flex: 1, minHeight: 0 }}>
      {/* Scrollable Review Content */}
      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px', paddingRight: '2px' }}>
        {/* Header Metadata */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
          <div>
            <div style={{ fontSize: '15px', fontWeight: '800', color: 'var(--text-main, #0F172A)' }}>
              {t('reviewTransactionsTitle') || 'Review Transactions'}
            </div>
            <div style={{ fontSize: '12px', fontWeight: '600', color: 'var(--text-secondary, #64748B)' }}>
              {drafts.length} {t('reviewExtractedCount') || 'entries'}
              {detectedLanguage && detectedLanguage !== 'unknown' ? ` • ${detectedLanguage.toUpperCase()}` : ''}
            </div>
          </div>

          <div style={{ display: 'flex', gap: '6px' }}>
            {transcript && (
              <button
                type="button"
                onClick={() => setShowTranscript((v) => !v)}
                style={{
                  minHeight: '44px',
                  padding: '0 10px',
                  borderRadius: '8px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: showTranscript ? '#EEF2FF' : '#FFFFFF',
                  color: '#16247B',
                  fontSize: '12px',
                  fontWeight: '700',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  cursor: 'pointer'
                }}
              >
                <FileText size={14} />
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowBatchDefaults((v) => !v)}
              style={{
                minHeight: '44px',
                padding: '0 10px',
                borderRadius: '8px',
                border: '1px solid #CBD5E1',
                backgroundColor: showBatchDefaults ? '#EEF2FF' : '#FFFFFF',
                color: '#16247B',
                fontSize: '12px',
                fontWeight: '700',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                cursor: 'pointer'
              }}
            >
              <SlidersHorizontal size={14} />
              <span>{t('reviewBatchDefaults') || 'Defaults'}</span>
            </button>
          </div>
        </div>

        {/* Summary + Filter Tabs */}
        <BulkReviewSummary summary={summary} filter={filter} onFilterChange={setFilter} />

        {/* Batch Limit Notice (NO silent truncation!) */}
        {exceedsBatchLimit && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', background: '#FEF3C7', border: '1px solid #FDE68A', color: '#92400E', padding: '10px 12px', borderRadius: '8px', fontSize: '12px', fontWeight: '700' }}>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
              <span>{t('warnBatchLimit') || 'More than 50 entries extracted. All entries are kept for your review.'}</span>
            </div>
            <button
              type="button"
              disabled={isLockedForSave}
              onClick={handleSelectFirst50}
              style={{ minHeight: '40px', borderRadius: '6px', border: '1px solid #D97706', background: '#FFFFFF', color: '#92400E', fontSize: '12px', fontWeight: '800', cursor: 'pointer', alignSelf: 'flex-start', padding: '0 10px' }}
            >
              {t('saveKeepFirst50Btn') || 'Select First 50 (Keep Rest Excluded)'}
            </button>
          </div>
        )}

        {/* Phase 7 Save Status Banners */}
        {(saveState === 'saved' || saveState === 'saved_recalc_pending') && savedSummaryInfo && (
          <div
            style={{
              border: `1.5px solid ${saveState === 'saved' ? '#16A34A' : '#D97706'}`,
              backgroundColor: saveState === 'saved' ? '#F0FDF4' : '#FFFBEB',
              color: saveState === 'saved' ? '#166534' : '#92400E',
              borderRadius: '10px',
              padding: '12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '14px', fontWeight: '800' }}>
              <CheckCircle2 size={18} />
              <span>
                {saveState === 'saved'
                  ? `${savedSummaryInfo.count} ${t('saveSuccessMsg') || 'transaction(s) saved to your ledger.'}`
                  : (t('saveRecalcPendingTitle') || 'Saved — Balance Update Pending')}
              </span>
            </div>
            {saveState === 'saved_recalc_pending' && (
              <>
                <div style={{ fontSize: '12px', fontWeight: '600' }}>
                  {t('saveRecalcPendingMsg') || 'Transactions are safely saved. Tap below to finish updating daily cash totals.'}
                </div>
                <button
                  type="button"
                  disabled={recalcBusy}
                  onClick={handleRetryRecalc}
                  style={{ minHeight: '44px', borderRadius: '8px', border: 'none', background: '#D97706', color: '#FFFFFF', fontSize: '13px', fontWeight: '800', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', cursor: 'pointer' }}
                >
                  <RefreshCw size={15} />
                  {recalcBusy ? '...' : (t('saveRetryRecalcBtn') || 'Retry Balance Update')}
                </button>
              </>
            )}
            <div style={{ display: 'flex', gap: '8px' }}>
              {savedSummaryInfo.remainingCount > 0 ? (
                <button
                  type="button"
                  onClick={() => setSaveState('idle')}
                  style={{ flex: 1, minHeight: '44px', borderRadius: '8px', border: '1px solid #16A34A', background: '#FFFFFF', color: '#166534', fontSize: '13px', fontWeight: '800', cursor: 'pointer' }}
                >
                  {t('saveKeepReviewingBtn') || 'Keep Reviewing Remaining'} ({drafts.length})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => (onCloseDone ? onCloseDone() : onClose())}
                  style={{ flex: 1, minHeight: '44px', borderRadius: '8px', border: 'none', background: '#16A34A', color: '#FFFFFF', fontSize: '14px', fontWeight: '800', cursor: 'pointer' }}
                >
                  {t('saveReturnHomeBtn') || 'Done'}
                </button>
              )}
            </div>
          </div>
        )}

        {saveState === 'uncertain' && (
          <div style={{ border: '1.5px solid #D97706', backgroundColor: '#FFFBEB', color: '#92400E', borderRadius: '10px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ fontSize: '14px', fontWeight: '800' }}>{t('saveUncertainTitle') || 'Save Status Uncertain'}</div>
            <div style={{ fontSize: '12px', fontWeight: '600' }}>{saveErrorMessage || t('saveUncertainMsg')}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <button type="button" onClick={handleCheckStatus} style={{ minHeight: '44px', borderRadius: '8px', border: 'none', background: '#16247B', color: '#FFFFFF', fontSize: '12px', fontWeight: '800', cursor: 'pointer' }}>
                {t('saveCheckStatusBtn') || 'Check Save Status'}
              </button>
              <button type="button" onClick={() => submitBulkSave(true)} style={{ minHeight: '44px', borderRadius: '8px', border: '1px solid #D97706', background: '#FFFFFF', color: '#92400E', fontSize: '12px', fontWeight: '800', cursor: 'pointer' }}>
                {t('saveRetrySameKeyBtn') || 'Retry Safely'}
              </button>
            </div>
          </div>
        )}

        {(saveState === 'validation_failed' || saveState === 'error') && saveErrorMessage && (
          <div style={{ border: '1px solid #FECACA', backgroundColor: '#FEE2E2', color: '#991B1B', borderRadius: '10px', padding: '10px 12px', fontSize: '12px', fontWeight: '700', display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div>{saveErrorMessage}</div>
            {saveValidationErrors.map((e, i) => (
              <div key={i} style={{ fontWeight: '600' }}>
                Row {(e.index ?? 0) + 1} ({e.field}): {e.message}
              </div>
            ))}
          </div>
        )}

        {/* Full Transcript (collapsible) */}
        {showTranscript && transcript && (
          <div style={{ border: '1px solid #CBD5E1', borderRadius: '8px', padding: '10px 12px', backgroundColor: '#F8FAFC' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
              <span style={{ fontSize: '12px', fontWeight: '800', color: '#16247B' }}>
                {t('reviewFullTranscript') || 'Full Transcript'}
              </span>
              <button type="button" onClick={() => setShowTranscript(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#475569' }}>
                <X size={16} />
              </button>
            </div>
            <div style={{ fontSize: '13px', color: '#1E293B', lineHeight: 1.5 }}>{transcript}</div>
          </div>
        )}

        {/* Completeness / Possible Omitted Segments Banner (never silently suppressed!) */}
        {((unresolvedSegments && unresolvedSegments.length > 0) || (hasPossibleOmitted && !showOmittedReviewed)) && (
          <div style={{ border: '1px solid #F59E0B', borderRadius: '10px', padding: '10px 12px', backgroundColor: '#FFFBEB', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: '800', color: '#92400E' }}>
              <AlertTriangle size={16} />
              <span>{t('reviewUnresolvedBannerTitle') || 'Possible Missed or Unresolved Speech'}</span>
            </div>

            {hasPossibleOmitted && !showOmittedReviewed && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', color: '#78350F' }}>
                <span>{t('warnPossibleOmitted') || 'Some spoken phrases may not have been extracted. Check transcript below.'}</span>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setShowTranscript(true)}
                    style={{ minHeight: '40px', padding: '4px 10px', borderRadius: '6px', border: '1px solid #D97706', background: '#FFFFFF', color: '#92400E', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}
                  >
                    {t('reviewFullTranscript') || 'Full Transcript'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowOmittedReviewed(true)}
                    style={{ minHeight: '40px', padding: '4px 10px', borderRadius: '6px', border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#334155', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}
                  >
                    ✓ {t('reviewReviewedOk') || 'Mark Reviewed'}
                  </button>
                </div>
              </div>
            )}

            {(unresolvedSegments || []).map((seg, idx) => (
              <div key={`${idx}-${seg.slice(0, 16)}`} style={{ background: '#FFFFFF', border: '1px solid #FDE68A', borderRadius: '8px', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ fontSize: '13px', fontStyle: 'italic', color: '#1E293B' }}>"{seg}"</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                  <button
                    type="button"
                    onClick={() => handleConvertUnresolved(seg, idx)}
                    style={{ minHeight: '40px', borderRadius: '6px', border: 'none', background: '#16247B', color: '#FFFFFF', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}
                  >
                    + {t('reviewConvertToEntry') || 'Add as Entry'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDismissSegment && onDismissSegment(idx)}
                    style={{ minHeight: '40px', borderRadius: '6px', border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#475569', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}
                  >
                    {t('reviewDismissSegment') || 'Dismiss'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Batch Defaults Panel */}
        {showBatchDefaults && (
          <div style={{ border: '1px solid #CBD5E1', borderRadius: '10px', padding: '12px', backgroundColor: '#F8FAFC', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ fontSize: '13px', fontWeight: '800', color: '#0F172A' }}>
              {t('reviewBatchDefaults') || 'Batch Defaults'}
            </div>
            <div style={{ fontSize: '12px', color: '#475569' }}>
              {t('reviewBatchDefaultsNote') || 'By default, batch values only fill missing fields and never overwrite spoken values.'}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: '700', color: '#334155', marginBottom: '3px' }}>
                  {t('date') || 'Date'}
                </label>
                <input
                  type="date"
                  value={defaultDate}
                  onChange={(e) => setDefaultDate(e.target.value)}
                  style={{ width: '100%', minHeight: '44px', padding: '6px 8px', borderRadius: '6px', border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF', boxSizing: 'border-box' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: '700', color: '#334155', marginBottom: '3px' }}>
                  Type
                </label>
                <select
                  value={defaultType}
                  onChange={(e) => setDefaultType(e.target.value)}
                  style={{ width: '100%', minHeight: '44px', padding: '6px 8px', borderRadius: '6px', border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF' }}
                >
                  <option value="">-- Unchanged --</option>
                  <option value="INCOME">{t('income') || 'Income'}</option>
                  <option value="EXPENSE">{t('expense') || 'Expense'}</option>
                  <option value="CASH_WITHDRAWAL">{t('withdrawal') || 'Cash Withdrawal'}</option>
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: '700', color: '#334155', marginBottom: '3px' }}>
                  {t('paymentMethod') || 'Payment Method'}
                </label>
                <select
                  value={defaultPaymentMethod}
                  onChange={(e) => setDefaultPaymentMethod(e.target.value)}
                  style={{ width: '100%', minHeight: '44px', padding: '6px 8px', borderRadius: '6px', border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF' }}
                >
                  <option value="">-- Unchanged --</option>
                  <option value="CASH">{t('cash') || 'Cash'}</option>
                  <option value="UPI">{t('upi') || 'UPI'}</option>
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: '700', color: '#334155', marginBottom: '3px' }}>
                  {t('bankAccount') || 'Bank Account'}
                </label>
                <select
                  value={defaultAccountId}
                  onChange={(e) => setDefaultAccountId(e.target.value)}
                  style={{ width: '100%', minHeight: '44px', padding: '6px 8px', borderRadius: '6px', border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF' }}
                >
                  <option value="">-- Unchanged --</option>
                  {bankAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>{acc.name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <button
                type="button"
                disabled={unresolvedTargetCount === 0}
                onClick={() => handleApplyDefaults(false)}
                style={{
                  minHeight: '44px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: unresolvedTargetCount === 0 ? '#CBD5E1' : '#16247B',
                  color: '#FFFFFF',
                  fontSize: '12px',
                  fontWeight: '700',
                  cursor: unresolvedTargetCount === 0 ? 'not-allowed' : 'pointer'
                }}
              >
                {t('reviewApplyUnresolved') || 'Apply to Unresolved'} ({unresolvedTargetCount})
              </button>

              <button
                type="button"
                disabled={overwriteAllTargetCount === 0}
                onClick={() => setShowApplyAllConfirm(true)}
                style={{
                  minHeight: '44px',
                  borderRadius: '8px',
                  border: '1px solid #D97706',
                  backgroundColor: '#FFFFFF',
                  color: overwriteAllTargetCount === 0 ? '#94A3B8' : '#92400E',
                  fontSize: '12px',
                  fontWeight: '700',
                  cursor: overwriteAllTargetCount === 0 ? 'not-allowed' : 'pointer'
                }}
              >
                {t('reviewApplyAll') || 'Apply to All'} ({overwriteAllTargetCount})
              </button>
            </div>

            {batchFeedback && (
              <div style={{ fontSize: '12px', fontWeight: '700', color: '#166534' }}>
                ✓ {batchFeedback}
              </div>
            )}
          </div>
        )}

        {/* Compact Passbook Transaction List (Original Spoken Order Preserved) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {visibleDrafts.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '20px 12px', color: '#64748B', fontSize: '14px', fontWeight: '600', border: '1px dashed #CBD5E1', borderRadius: '10px' }}>
              {drafts.length === 0
                ? (t('bulkNoTransactionsFound') || 'No transactions were detected in this recording.')
                : (t('reviewShowEmptyFilter') || 'No transactions match this filter.')}
            </div>
          ) : (
            visibleDrafts.map((draft) => (
              <VoiceTransactionRow
                key={draft.id}
                draft={draft}
                bankAccounts={bankAccounts}
                isExpanded={expandedId === draft.id}
                onToggleExpand={() => setExpandedId((cur) => (cur === draft.id ? null : draft.id))}
                onUpdate={handleUpdateDraft}
                onRemove={handleRemoveDraft}
                onToggleExclude={handleToggleExclude}
                onConfirmAlias={onConfirmAlias}
              />
            ))
          )}
        </div>
      </div>

      {/* Sticky Footer Actions */}
      <div style={{ borderTop: '1px solid var(--border-color, #E2E8F0)', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
          <button
            type="button"
            onClick={handleAddManualRow}
            style={{
              minHeight: '44px',
              borderRadius: '8px',
              border: '1px solid #CBD5E1',
              backgroundColor: '#FFFFFF',
              color: '#0F172A',
              fontSize: '13px',
              fontWeight: '700',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              cursor: 'pointer'
            }}
          >
            <Plus size={16} />
            {t('reviewAddTransaction') || 'Add Transaction'}
          </button>

          <button
            type="button"
            onClick={() => setShowRecordAgainDialog(true)}
            style={{
              minHeight: '44px',
              borderRadius: '8px',
              border: '1px solid #CBD5E1',
              backgroundColor: '#FFFFFF',
              color: '#0F172A',
              fontSize: '13px',
              fontWeight: '700',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              cursor: 'pointer'
            }}
          >
            <RotateCcw size={15} />
            {t('bulkRecordAgain') || 'Record Again'}
          </button>
        </div>

        {/* PHASE 7: SECURE, ATOMIC, IDEMPOTENT BULK SAVE */}
        <button
          type="button"
          disabled={!canOpenSaveConfirm}
          onClick={() => setSaveState('confirming')}
          style={{
            width: '100%',
            minHeight: '48px',
            borderRadius: '10px',
            border: 'none',
            backgroundColor: canOpenSaveConfirm ? '#16247B' : '#94A3B8',
            color: '#FFFFFF',
            fontSize: '15px',
            fontWeight: '800',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            cursor: canOpenSaveConfirm ? 'pointer' : 'not-allowed'
          }}
        >
          <Save size={18} />
          <span>
            {saveState === 'saving'
              ? (t('saveSavingLabel') || 'Saving securely...')
              : `${t('reviewConfirmSaveAll') || 'Confirm & Save All'} (${preparedSave.transactions.length})`}
          </span>
        </button>

        {completenessBlocked && (
          <div style={{ fontSize: '11px', color: '#B45309', textAlign: 'center', fontWeight: '700' }}>
            {t('saveBlockedByCompleteness') || 'Please review the missed-speech warning or unresolved phrases before saving.'}
          </div>
        )}
      </div>

      {/* Final Save Confirmation Dialog (integer-paise batch summary) */}
      {saveState === 'confirming' && (
        <div
          onClick={() => setSaveState('idle')}
          style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15, 23, 42, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', zIndex: 100007 }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '360px', backgroundColor: '#FFFFFF', borderRadius: '12px', padding: '18px', border: '1px solid #E2E8F0', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h4 style={{ margin: 0, fontSize: '17px', fontWeight: '800', color: '#0F172A' }}>
              {t('saveConfirmTitle') || 'Confirm & Save Transactions?'}
            </h4>
            <div style={{ fontSize: '13px', background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div style={{ fontWeight: '800', color: '#16247B' }}>
                {t('saveConfirmBatchLabel') || 'Current batch to save'}: {saveBatchTotals.count}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: '700', color: '#15803D', fontVariantNumeric: 'tabular-nums' }}>
                <span>+ {t('reviewSummaryIncome') || 'Income'}</span>
                <span>+{formatInr(saveBatchTotals.income)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: '700', color: '#B91C1C', fontVariantNumeric: 'tabular-nums' }}>
                <span>− {t('reviewSummaryExpense') || 'Expenses'}</span>
                <span>−{formatInr(saveBatchTotals.expense)}</span>
              </div>
              {saveBatchTotals.withdrawal > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: '700', color: '#3730A3', fontVariantNumeric: 'tabular-nums' }}>
                  <span>⇄ {t('reviewSummaryWithdrawal') || 'Withdrawals'}</span>
                  <span>{formatInr(saveBatchTotals.withdrawal)}</span>
                </div>
              )}
              {saveBatchTotals.excludedOrRemaining > 0 && (
                <div style={{ fontSize: '12px', color: '#64748B', borderTop: '1px dashed #CBD5E1', paddingTop: '6px' }}>
                  {saveBatchTotals.excludedOrRemaining} {t('saveRemainingCountLabel') || 'remaining unsaved'}. {t('saveConfirmRemainingNote')}
                </div>
              )}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <button type="button" onClick={() => setSaveState('idle')} style={{ minHeight: '44px', borderRadius: '8px', border: '1px solid #CBD5E1', background: '#F1F5F9', fontWeight: '700', cursor: 'pointer' }}>
                {t('cancel') || 'Cancel'}
              </button>
              <button type="button" onClick={() => submitBulkSave(false)} style={{ minHeight: '44px', borderRadius: '8px', border: 'none', background: '#16247B', color: '#FFFFFF', fontWeight: '800', cursor: 'pointer' }}>
                {t('saveNowBtn') || 'Save Now'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Apply-All Batch Defaults Dialog */}
      {showApplyAllConfirm && (
        <div
          onClick={() => setShowApplyAllConfirm(false)}
          style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15, 23, 42, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', zIndex: 100006 }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '340px', backgroundColor: '#FFFFFF', borderRadius: '12px', padding: '18px', border: '1px solid #E2E8F0', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h4 style={{ margin: 0, fontSize: '16px', fontWeight: '800', color: '#0F172A' }}>
              {t('reviewApplyAll') || 'Apply to All Rows'} ({overwriteAllTargetCount})
            </h4>
            <p style={{ margin: 0, fontSize: '13px', color: '#475569', lineHeight: 1.45 }}>
              {t('reviewApplyAllConfirm') || 'Apply selected defaults to all active rows? This will replace existing values.'}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <button type="button" onClick={() => setShowApplyAllConfirm(false)} style={{ minHeight: '44px', borderRadius: '8px', border: '1px solid #CBD5E1', background: '#F1F5F9', fontWeight: '700', cursor: 'pointer' }}>
                {t('cancel') || 'Cancel'}
              </button>
              <button type="button" onClick={() => handleApplyDefaults(true)} style={{ minHeight: '44px', borderRadius: '8px', border: 'none', background: '#D97706', color: '#FFFFFF', fontWeight: '800', cursor: 'pointer' }}>
                {t('confirm') || 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Record Again Dialog: Append / Replace / Cancel */}
      {showRecordAgainDialog && !showReplaceConfirm && (
        <div
          onClick={() => setShowRecordAgainDialog(false)}
          style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15, 23, 42, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', zIndex: 100006 }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '340px', backgroundColor: '#FFFFFF', borderRadius: '12px', padding: '18px', border: '1px solid #E2E8F0', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <h4 style={{ margin: 0, fontSize: '16px', fontWeight: '800', color: '#0F172A' }}>
              {t('reviewRecordAgainTitle') || 'Record Again?'}
            </h4>
            <button
              type="button"
              onClick={() => {
                setShowRecordAgainDialog(false);
                if (onRecordAgain) onRecordAgain('append');
              }}
              style={{ minHeight: '48px', borderRadius: '8px', border: 'none', backgroundColor: '#16247B', color: '#FFFFFF', fontSize: '14px', fontWeight: '800', cursor: 'pointer' }}
            >
              {t('reviewAppendNew') || 'Append New Entries'}
            </button>
            <button
              type="button"
              onClick={() => setShowReplaceConfirm(true)}
              style={{ minHeight: '48px', borderRadius: '8px', border: '1.5px solid #DC2626', backgroundColor: '#FFFFFF', color: '#B91C1C', fontSize: '14px', fontWeight: '800', cursor: 'pointer' }}
            >
              {t('reviewReplaceDrafts') || 'Replace Current Drafts'}
            </button>
            <button
              type="button"
              onClick={() => setShowRecordAgainDialog(false)}
              style={{ minHeight: '44px', borderRadius: '8px', border: '1px solid #CBD5E1', backgroundColor: '#F1F5F9', color: '#334155', fontSize: '14px', fontWeight: '700', cursor: 'pointer' }}
            >
              {t('cancel') || 'Cancel'}
            </button>
          </div>
        </div>
      )}

      {/* Confirm Replace Current Drafts */}
      {showReplaceConfirm && (
        <div
          onClick={() => setShowReplaceConfirm(false)}
          style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15, 23, 42, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', zIndex: 100007 }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '340px', backgroundColor: '#FFFFFF', borderRadius: '12px', padding: '18px', border: '1px solid #E2E8F0', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h4 style={{ margin: 0, fontSize: '16px', fontWeight: '800', color: '#B91C1C' }}>
              {t('reviewReplaceDrafts') || 'Replace Current Drafts'}
            </h4>
            <p style={{ margin: 0, fontSize: '13px', color: '#475569', lineHeight: 1.45 }}>
              {t('reviewReplaceConfirm') || 'Replace all current edited drafts? This cannot be undone.'}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <button type="button" onClick={() => setShowReplaceConfirm(false)} style={{ minHeight: '44px', borderRadius: '8px', border: '1px solid #CBD5E1', background: '#F1F5F9', fontWeight: '700', cursor: 'pointer' }}>
                {t('cancel') || 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowReplaceConfirm(false);
                  setShowRecordAgainDialog(false);
                  if (onRecordAgain) onRecordAgain('replace');
                }}
                style={{ minHeight: '44px', borderRadius: '8px', border: 'none', background: '#DC2626', color: '#FFFFFF', fontWeight: '800', cursor: 'pointer' }}
              >
                {t('reviewConfirmReplace') || 'Yes, Replace'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
