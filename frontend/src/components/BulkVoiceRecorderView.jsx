import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Mic, Pause, Play, Square, X, RotateCcw, Upload, AlertCircle } from 'lucide-react';
import {
  audioRecorderService,
  MAX_RECORDING_BYTES,
  formatDurationTimer
} from '../services/audioRecorderService';
import { voiceAPI, bankAccountsAPI, transactionsAPI } from '../services/api';
import { getTodayDateStr } from '../utils/dateUtils';
import { useLanguage } from '../context/LanguageContext';
import { useDataCache } from '../context/DataContext';
import BulkTransactionReview from './BulkTransactionReview';
import { createDraftFromExtracted } from '../utils/bulkDraftValidation';

function formatBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${Math.round(num / 1024)} KB`;
  return `${(num / (1024 * 1024)).toFixed(1)} MB`;
}

function getInitialBulkLang() {
  try {
    const saved = localStorage.getItem('cashly_voice_lang');
    if (saved === 'ta-IN' || saved === 'en-IN' || saved === 'auto') return saved;
  } catch {
    // Ignore storage access errors
  }
  return 'auto';
}

// Phase 8 minimal app-termination recovery metadata (NO audio, NO transcript, NO financial drafts!)
function getPendingSaveKey(uid) {
  return uid ? `cashly_pending_bulk_save_${uid}` : null;
}

function readPendingSaveMeta(uid) {
  const key = getPendingSaveKey(uid);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.userId !== uid || typeof parsed.idempotencyKey !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writePendingSaveMeta(uid, meta) {
  const key = getPendingSaveKey(uid);
  if (!key || !meta?.idempotencyKey) return;
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        userId: uid,
        idempotencyKey: meta.idempotencyKey,
        count: Number(meta.count) || 0,
        earliestDate: String(meta.earliestDate || ''),
        createdAt: new Date().toISOString()
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

function clearPendingSaveMeta(uid) {
  const key = getPendingSaveKey(uid);
  if (!key) return;
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage access errors
  }
}

export default function BulkVoiceRecorderView({
  isOpen,
  onClose,
  onSuccess = null,
  userId = null,
  initialDate = null,
  dismissHandlerRef = null
}) {
  const { t } = useLanguage();
  const { clearCache } = useDataCache();

  // 'ready' | 'recording' | 'paused' | 'stopping' | 'processing' | 'error' | 'review'
  const [step, setStep] = useState('ready');
  const [voiceLang, setVoiceLang] = useState(getInitialBulkLang);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [recordedBytes, setRecordedBytes] = useState(0);
  const [statusNotice, setStatusNotice] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [canRetryUpload, setCanRetryUpload] = useState(false);

  // Editable Phase 6 drafts (in-memory only — NEVER stored in localStorage or saved in Phase 6!)
  const [drafts, setDrafts] = useState([]);
  const [bankAccounts, setBankAccounts] = useState([]);
  const [transcript, setTranscript] = useState('');
  const [detectedLanguage, setDetectedLanguage] = useState('unknown');
  const [diagnostics, setDiagnostics] = useState(null);
  const [unresolvedSegments, setUnresolvedSegments] = useState([]);
  const [recordMode, setRecordMode] = useState('replace'); // 'replace' | 'append'
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [recoveryNotice, setRecoveryNotice] = useState(null); // { status: 'committed'|'not_found'|'error', count, idempotencyKey }

  // Refs for race/stale-callback safety, nested Back handling, and cleanup
  const sessionGenRef = useRef(0);
  const abortControllerRef = useRef(null);
  const retainedRecordingRef = useRef(null);
  const busyRef = useRef(false);
  const stepRef = useRef(step);
  stepRef.current = step;
  const ownerUserIdRef = useRef(userId);
  const ownerTokenRef = useRef(null);
  const showDiscardRef = useRef(showDiscardConfirm);
  showDiscardRef.current = showDiscardConfirm;
  const nestedReviewDismissRef = useRef(null);
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;

  const abortPendingRequest = useCallback(() => {
    if (abortControllerRef.current) {
      try {
        abortControllerRef.current.abort();
      } catch {
        // Ignore abort errors
      }
      abortControllerRef.current = null;
    }
  }, []);

  const clearAllSessionData = useCallback(() => {
    sessionGenRef.current += 1;
    busyRef.current = false;
    abortPendingRequest();
    audioRecorderService.cancel();
    retainedRecordingRef.current = null;
    setStep('ready');
    setElapsedSeconds(0);
    setRecordedBytes(0);
    setStatusNotice('');
    setErrorMessage('');
    setCanRetryUpload(false);
    setDrafts([]);
    setTranscript('');
    setDetectedLanguage('unknown');
    setDiagnostics(null);
    setUnresolvedSegments([]);
    setRecordMode('replace');
    setShowDiscardConfirm(false);
  }, [abortPendingRequest]);

  // Reset & load user-scoped bank accounts whenever modal opens/closes
  useEffect(() => {
    if (isOpen) {
      ownerUserIdRef.current = userId;
      try {
        ownerTokenRef.current = localStorage.getItem('money_tracker_token');
      } catch {
        ownerTokenRef.current = null;
      }
      clearAllSessionData();
      // Check for any interrupted bulk save from prior app termination / refresh (user-scoped only!)
      const pendingMeta = readPendingSaveMeta(userId);
      if (pendingMeta) {
        transactionsAPI
          .getBulkStatus(pendingMeta.idempotencyKey)
          .then((status) => {
            if (ownerUserIdRef.current !== userId) return;
            if (status && status.committed) {
              clearPendingSaveMeta(userId);
              clearCache();
              if (onSuccess) onSuccess();
              setRecoveryNotice({ status: 'committed', count: status.count || pendingMeta.count || 0 });
            } else {
              clearPendingSaveMeta(userId);
              setRecoveryNotice({ status: 'not_found', count: pendingMeta.count || 0 });
            }
          })
          .catch(() => {
            if (ownerUserIdRef.current !== userId) return;
            setRecoveryNotice({
              status: 'error',
              count: pendingMeta.count || 0,
              idempotencyKey: pendingMeta.idempotencyKey
            });
          });
      } else {
        setRecoveryNotice(null);
      }
      bankAccountsAPI
        .getAll()
        .then((res) => {
          if (ownerUserIdRef.current === userId) {
            setBankAccounts(res.bankAccounts || []);
          }
        })
        .catch(() => {
          // Graceful fallback: user can retry later
        });
    } else {
      clearAllSessionData();
    }

    return () => {
      clearAllSessionData();
    };
  }, [isOpen, clearAllSessionData]);

  // Detect account switch or logout while modal is open
  useEffect(() => {
    if (!isOpen) return;
    if (ownerUserIdRef.current && userId !== ownerUserIdRef.current) {
      clearPendingSaveMeta(ownerUserIdRef.current);
      clearAllSessionData();
      setBankAccounts([]);
      setRecoveryNotice(null);
      ownerUserIdRef.current = userId;
      onClose();
      return;
    }
    const handleStorage = (e) => {
      if (e.key === 'money_tracker_token' && e.newValue !== ownerTokenRef.current) {
        clearPendingSaveMeta(ownerUserIdRef.current);
        clearAllSessionData();
        setBankAccounts([]);
        setRecoveryNotice(null);
        onClose();
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [isOpen, userId, clearAllSessionData, onClose]);

  // Pause safely when app is backgrounded or screen locks during active recording
  useEffect(() => {
    if (!isOpen) return;
    const handleVisibilityChange = () => {
      if (document.hidden && stepRef.current === 'recording') {
        const paused = audioRecorderService.pause();
        if (paused) {
          setStep('paused');
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [isOpen]);

  const uploadRecording = useCallback(async (recording) => {
    const activeToken = (() => {
      try {
        return localStorage.getItem('money_tracker_token');
      } catch {
        return null;
      }
    })();

    if (!activeToken || (ownerTokenRef.current && activeToken !== ownerTokenRef.current)) {
      clearAllSessionData();
      setBankAccounts([]);
      onClose();
      return;
    }

    if (!recording || !recording.blob || recording.sizeBytes <= 0) {
      retainedRecordingRef.current = null;
      setCanRetryUpload(false);
      setErrorMessage(t('bulkEmptyRecording') || 'Recording is empty. Please try again.');
      setStep('error');
      return;
    }

    // Hard final-Blob byte-limit verification (never rely solely on 95% auto-stop headroom)
    if (recording.sizeBytes > MAX_RECORDING_BYTES) {
      retainedRecordingRef.current = null;
      setCanRetryUpload(false);
      setErrorMessage(`Recording (${formatBytes(recording.sizeBytes)}) exceeds the ${formatBytes(MAX_RECORDING_BYTES)} upload limit. Please split into a shorter recording.`);
      setStep('error');
      return;
    }

    const gen = sessionGenRef.current;
    abortPendingRequest();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    retainedRecordingRef.current = recording;
    setStep('processing');
    setErrorMessage('');
    setCanRetryUpload(false);

    const referenceDate = initialDate || getTodayDateStr();

    try {
      const response = await voiceAPI.extractBulk({
        blob: recording.blob,
        mimeType: recording.mimeType,
        durationSeconds: recording.durationSeconds,
        referenceDate,
        voiceLang,
        signal: controller.signal
      });

      if (gen !== sessionGenRef.current) return;

      abortControllerRef.current = null;
      retainedRecordingRef.current = null;

      const newDrafts = (response.transactions || []).map((tx) =>
        createDraftFromExtracted(tx, response.referenceDate || referenceDate)
      );

      if (recordMode === 'append' && draftsRef.current.length > 0) {
        setDrafts((prev) => [...prev, ...newDrafts]);
        setTranscript((prev) =>
          [prev, response.transcript || ''].filter(Boolean).join('\n\n---\n\n')
        );
        setUnresolvedSegments((prev) => [
          ...prev,
          ...(Array.isArray(response.unresolvedSegments) ? response.unresolvedSegments : [])
        ]);
      } else {
        setDrafts(newDrafts);
        setTranscript(response.transcript || '');
        setUnresolvedSegments(
          Array.isArray(response.unresolvedSegments) ? response.unresolvedSegments : []
        );
      }

      setDetectedLanguage(response.detectedLanguage || 'unknown');
      setDiagnostics(response.diagnostics || null);
      setRecordMode('replace');
      setStep('review');
    } catch (err) {
      if (gen !== sessionGenRef.current) return;
      abortControllerRef.current = null;

      if (err?.code === 'ABORTED') return;

      const retryable = Boolean(err?.retryable && retainedRecordingRef.current);
      setCanRetryUpload(retryable);
      setErrorMessage(err?.message || 'Failed to process voice recording.');
      setStep('error');
    } finally {
      if (gen === sessionGenRef.current) {
        busyRef.current = false;
      }
    }
  }, [abortPendingRequest, clearAllSessionData, initialDate, onClose, recordMode, t, voiceLang]);

  const handleRecordingComplete = useCallback(async (result) => {
    if (!result) return;
    if (result.stopReason === 'INTERRUPTED') {
      setStatusNotice(t('bulkRecordingInterrupted') || 'Recording was interrupted. Your audio so far is ready to process.');
    } else if (result.stopReason === 'MAX_DURATION') {
      setStatusNotice(t('bulkMaxDurationReached') || 'Reached 5:00 limit. Your recording is ready to process.');
    } else if (result.stopReason === 'MAX_SIZE') {
      setStatusNotice('Maximum recording size reached. Processing recorded audio.');
    }
    setElapsedSeconds(result.durationSeconds || 0);
    setRecordedBytes(result.sizeBytes || 0);
    await uploadRecording(result);
  }, [t, uploadRecording]);

  const handleStart = async () => {
    if (busyRef.current || step !== 'ready') return;
    busyRef.current = true;
    sessionGenRef.current += 1;
    const gen = sessionGenRef.current;

    setErrorMessage('');
    setStatusNotice('');
    setCanRetryUpload(false);
    retainedRecordingRef.current = null;
    setElapsedSeconds(0);
    setRecordedBytes(0);

    const startRes = await audioRecorderService.start({
      onTick: ({ elapsedSeconds: secs, sizeBytes }) => {
        if (gen !== sessionGenRef.current) return;
        setElapsedSeconds(secs);
        setRecordedBytes(sizeBytes);
      },
      onStateChange: (nextState) => {
        if (gen !== sessionGenRef.current) return;
        if (nextState === 'recording' || nextState === 'paused' || nextState === 'stopping') {
          setStep(nextState);
        }
      },
      onAutoStop: (result) => {
        if (gen !== sessionGenRef.current) return;
        handleRecordingComplete(result);
      },
      onError: (err) => {
        if (gen !== sessionGenRef.current) return;
        busyRef.current = false;
        setErrorMessage(err?.message || 'Audio recording error occurred.');
        setCanRetryUpload(false);
        setStep('error');
      }
    });

    if (gen !== sessionGenRef.current) {
      audioRecorderService.cancel();
      return;
    }

    busyRef.current = false;
    if (!startRes.ok) {
      setErrorMessage(startRes.message || 'Could not start recording.');
      setCanRetryUpload(false);
      setStep('error');
      return;
    }
    setStep('recording');
  };

  const handlePause = () => {
    if (audioRecorderService.pause()) setStep('paused');
  };

  const handleResume = () => {
    if (audioRecorderService.resume()) setStep('recording');
  };

  const handleFinishAndProcess = async () => {
    if (busyRef.current) return;
    if (step !== 'recording' && step !== 'paused') return;
    busyRef.current = true;
    const gen = sessionGenRef.current;

    setStep('stopping');
    const result = await audioRecorderService.finish('MANUAL');

    if (gen !== sessionGenRef.current) {
      busyRef.current = false;
      return;
    }

    if (!result || result.sizeBytes <= 0) {
      busyRef.current = false;
      setErrorMessage(t('bulkEmptyRecording') || 'Recording is empty. Please try again.');
      setCanRetryUpload(false);
      setStep('error');
      return;
    }

    await uploadRecording(result);
  };

  const handleRetryUpload = async () => {
    if (busyRef.current || !retainedRecordingRef.current) return;
    busyRef.current = true;
    await uploadRecording(retainedRecordingRef.current);
  };

  const handleRecordAgainFromReview = (modeChoice) => {
    // Abort any old upload & reset recorder while preserving drafts on 'append'
    sessionGenRef.current += 1;
    busyRef.current = false;
    abortPendingRequest();
    audioRecorderService.cancel();
    retainedRecordingRef.current = null;
    setElapsedSeconds(0);
    setRecordedBytes(0);
    setStatusNotice('');
    setErrorMessage('');
    setCanRetryUpload(false);

    if (modeChoice === 'replace') {
      setDrafts([]);
      setTranscript('');
      setUnresolvedSegments([]);
      setDiagnostics(null);
      setRecordMode('replace');
    } else {
      setRecordMode('append');
    }
    setStep('ready');
  };

  const handleRecordAgainFromError = () => {
    if (recordMode === 'append' && draftsRef.current.length > 0) {
      handleRecordAgainFromReview('append');
    } else {
      clearAllSessionData();
    }
  };

  const handleLanguageChange = (nextLang) => {
    setVoiceLang(nextLang);
    try {
      localStorage.setItem('cashly_voice_lang', nextLang);
    } catch {
      // Ignore storage errors
    }
  };

  const handleConfirmAlias = async ({ rawAlias, canonicalName, replaceExisting }) => {
    return voiceAPI.confirmAlias({ rawAlias, canonicalName, replaceExisting });
  };

  const handleBulkSaveSuccess = useCallback(({ savedDraftIds = [] }) => {
    // Release any lingering audio buffer and refresh existing app caches/dashboard
    retainedRecordingRef.current = null;
    clearCache();
    if (onSuccess) onSuccess();
    setDrafts((prev) => prev.filter((d) => !savedDraftIds.includes(d.id)));
  }, [clearCache, onSuccess]);

  const handleBulkSaveRequest = useCallback(({ idempotencyKey, transactions, signal }) => {
    return transactionsAPI.createBulk({ idempotencyKey, transactions, signal });
  }, []);

  const handleCheckBulkStatus = useCallback((idempotencyKey) => {
    return transactionsAPI.getBulkStatus(idempotencyKey);
  }, []);

  const handleBulkSaveStarted = useCallback((meta) => {
    writePendingSaveMeta(ownerUserIdRef.current, meta);
  }, []);

  const handleBulkSaveResolved = useCallback(() => {
    clearPendingSaveMeta(ownerUserIdRef.current);
  }, []);

  const handleRetryRecoveryCheck = useCallback(async () => {
    if (!recoveryNotice?.idempotencyKey) return;
    const uid = ownerUserIdRef.current;
    try {
      const status = await transactionsAPI.getBulkStatus(recoveryNotice.idempotencyKey);
      clearPendingSaveMeta(uid);
      if (status && status.committed) {
        clearCache();
        if (onSuccess) onSuccess();
        setRecoveryNotice({ status: 'committed', count: status.count || recoveryNotice.count || 0 });
      } else {
        setRecoveryNotice({ status: 'not_found', count: recoveryNotice.count || 0 });
      }
    } catch {
      // Keep error banner so user can retry verification
    }
  }, [clearCache, onSuccess, recoveryNotice]);

  const hasUnsavedWork = () => {
    const s = stepRef.current;
    return (
      s === 'recording' ||
      s === 'paused' ||
      s === 'stopping' ||
      s === 'processing' ||
      s === 'review' ||
      draftsRef.current.length > 0 ||
      Boolean(retainedRecordingRef.current)
    );
  };

  const confirmDiscardAndClose = useCallback(() => {
    clearAllSessionData();
    onClose();
  }, [clearAllSessionData, onClose]);

  const requestDismiss = useCallback(() => {
    // 1. Discard confirmation dialog
    if (showDiscardRef.current) {
      setShowDiscardConfirm(false);
      return true;
    }
    // 2. Nested dialog / expanded row inside BulkTransactionReview
    if (stepRef.current === 'review' && typeof nestedReviewDismissRef.current === 'function') {
      const handled = nestedReviewDismissRef.current();
      if (handled) return true;
    }
    // 3. Unsaved recording, processing, or bulk drafts -> ask confirmation
    if (hasUnsavedWork()) {
      setShowDiscardConfirm(true);
      return true;
    }
    clearAllSessionData();
    onClose();
    return true;
  }, [clearAllSessionData, onClose]);

  useEffect(() => {
    if (dismissHandlerRef) {
      dismissHandlerRef.current = requestDismiss;
    }
  }, [dismissHandlerRef, requestDismiss]);

  const getStatusLabel = () => {
    if (step === 'recording') return t('bulkRecording') || 'Recording...';
    if (step === 'paused') return t('bulkPaused') || 'Paused';
    if (step === 'stopping') return t('bulkStopping') || 'Finishing recording...';
    if (step === 'processing') return t('bulkProcessing') || 'Processing your recording...';
    return t('bulkReadyToRecord') || 'Ready to Record';
  };

  const langOptions = [
    { value: 'auto', label: t('autoDetect') || 'Auto' },
    { value: 'ta-IN', label: 'தமிழ்' },
    { value: 'en-IN', label: 'English' }
  ];

  const isActiveRecording = step === 'recording' || step === 'paused';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', flex: 1, minHeight: 0 }}>
      {/* Interrupted Save Recovery Banner (Phase 8 — minimal user-scoped metadata only) */}
      {recoveryNotice && (
        <div
          style={{
            backgroundColor: recoveryNotice.status === 'committed' ? '#DCFCE7' : recoveryNotice.status === 'error' ? '#FEF3C7' : '#F1F5F9',
            color: recoveryNotice.status === 'committed' ? '#166534' : recoveryNotice.status === 'error' ? '#92400E' : '#334155',
            borderRadius: '8px',
            padding: '10px 12px',
            fontSize: '12px',
            fontWeight: '600',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px'
          }}
        >
          <span>
            {recoveryNotice.status === 'committed'
              ? (t('saveRecoveryBannerCommitted') || 'Previous bulk save completed safely ({count} transaction(s)).').replace('{count}', String(recoveryNotice.count))
              : recoveryNotice.status === 'not_found'
                ? (t('saveRecoveryBannerNotFound') || 'Your previous interrupted save was not saved on the server.')
                : (t('saveRecoveryBannerCheckError') || 'Could not verify an interrupted previous save yet.')}
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            {recoveryNotice.status === 'error' && (
              <button type="button" onClick={handleRetryRecoveryCheck} style={{ minHeight: '32px', padding: '0 10px', borderRadius: '6px', border: '1px solid #D97706', background: '#FFFFFF', color: '#92400E', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}>
                {t('saveRecoveryCheckBtn') || 'Verify Status'}
              </button>
            )}
            <button type="button" onClick={() => { clearPendingSaveMeta(ownerUserIdRef.current); setRecoveryNotice(null); }} style={{ minHeight: '32px', padding: '0 10px', borderRadius: '6px', border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#334155', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}>
              {t('saveRecoveryDismissBtn') || 'Dismiss'}
            </button>
          </div>
        </div>
      )}

      {/* Language Selector (only when ready or recovering from error) */}
      {(step === 'ready' || step === 'error') && (
        <div style={{ display: 'flex', background: '#F1F5F9', borderRadius: '8px', padding: '3px' }}>
          {langOptions.map((opt) => {
            const active = voiceLang === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => handleLanguageChange(opt.value)}
                style={{
                  flex: 1,
                  minHeight: '40px',
                  padding: '6px',
                  borderRadius: '6px',
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: '700',
                  cursor: 'pointer',
                  backgroundColor: active ? '#16247B' : 'transparent',
                  color: active ? '#FFFFFF' : '#475569'
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}

      {/* READY / RECORDING / PAUSED / STOPPING / PROCESSING */}
      {step !== 'review' && step !== 'error' && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', padding: '12px 6px 4px', gap: '14px' }}>
          {recordMode === 'append' && drafts.length > 0 && (
            <div style={{ width: '100%', background: '#EEF2FF', color: '#16247B', padding: '8px 12px', borderRadius: '8px', fontSize: '12px', fontWeight: '700' }}>
              Adding more entries to your {drafts.length} existing draft(s)
            </div>
          )}

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              padding: '6px 12px',
              borderRadius: '6px',
              backgroundColor:
                step === 'recording' ? '#FEE2E2' : step === 'paused' ? '#FEF3C7' : step === 'processing' ? '#EEF2FF' : '#F1F5F9',
              color:
                step === 'recording' ? '#B91C1C' : step === 'paused' ? '#92400E' : step === 'processing' ? '#16247B' : '#334155',
              fontSize: '13px',
              fontWeight: '700'
            }}
          >
            <Mic size={16} />
            <span>{getStatusLabel()}</span>
          </div>

          <div
            style={{
              fontSize: '44px',
              fontWeight: '800',
              fontVariantNumeric: 'tabular-nums',
              letterSpacing: '1px',
              color: step === 'recording' ? '#DC2626' : '#0F172A',
              lineHeight: 1.1
            }}
          >
            {formatDurationTimer(elapsedSeconds)}
          </div>

          <div style={{ fontSize: '12px', fontWeight: '600', color: '#64748B' }}>
            {t('bulkMaxDurationNote') || 'Maximum recording time: 5:00'}
            {recordedBytes > 0 && ` • ${formatBytes(recordedBytes)} / ${formatBytes(MAX_RECORDING_BYTES)}`}
          </div>

          <p style={{ fontSize: '13px', color: '#475569', margin: 0, lineHeight: 1.45, maxWidth: '360px' }}>
            {t('bulkVoiceGuide') || 'Read multiple transactions continuously at your own pace. Natural pauses will not stop recording.'}
          </p>

          {step === 'ready' && (
            <div style={{ width: '100%', background: '#F8FAFC', border: '1px solid #CBD5E1', color: '#475569', padding: '9px 11px', borderRadius: '8px', fontSize: '11.5px', lineHeight: 1.4, textAlign: 'left' }}>
              {t('bulkPrivacyNotice') || 'Privacy notice: Your recording and existing name labels (no amounts or balances) are sent to Google Gemini for extraction. Avoid recording real personal or financial data on free-tier API access.'}
            </div>
          )}

          {statusNotice && (
            <div style={{ width: '100%', background: '#FEF3C7', color: '#92400E', padding: '10px 12px', borderRadius: '8px', fontSize: '13px', fontWeight: '600', textAlign: 'left' }}>
              {statusNotice}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '100%', marginTop: '6px' }}>
            {step === 'ready' && (
              <button
                type="button"
                onClick={handleStart}
                style={{
                  width: '100%',
                  height: '50px',
                  backgroundColor: '#16247B',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '10px',
                  fontSize: '15px',
                  fontWeight: '800',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  cursor: 'pointer'
                }}
              >
                <Mic size={18} />
                {t('bulkStartRecording') || 'Start Recording'}
              </button>
            )}

            {isActiveRecording && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                {step === 'recording' ? (
                  <button
                    type="button"
                    onClick={handlePause}
                    style={{
                      height: '48px',
                      backgroundColor: '#F1F5F9',
                      color: '#0F172A',
                      border: '1px solid #CBD5E1',
                      borderRadius: '10px',
                      fontSize: '14px',
                      fontWeight: '700',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                      cursor: 'pointer'
                    }}
                  >
                    <Pause size={16} />
                    {t('bulkPause') || 'Pause'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleResume}
                    style={{
                      height: '48px',
                      backgroundColor: '#DCFCE7',
                      color: '#166534',
                      border: '1px solid #86EFAC',
                      borderRadius: '10px',
                      fontSize: '14px',
                      fontWeight: '700',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                      cursor: 'pointer'
                    }}
                  >
                    <Play size={16} />
                    {t('bulkResume') || 'Resume'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleFinishAndProcess}
                  style={{
                    height: '48px',
                    backgroundColor: '#DC2626',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '10px',
                    fontSize: '14px',
                    fontWeight: '800',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    cursor: 'pointer'
                  }}
                >
                  <Square size={15} />
                  {t('bulkFinishProcess') || 'Finish & Process'}
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                if (step === 'ready' && recordMode === 'append' && drafts.length > 0) {
                  setRecordMode('replace');
                  setStep('review');
                } else {
                  requestDismiss();
                }
              }}
              disabled={step === 'stopping'}
              style={{
                width: '100%',
                height: '44px',
                backgroundColor: 'transparent',
                color: '#64748B',
                border: '1px solid #E2E8F0',
                borderRadius: '10px',
                fontSize: '14px',
                fontWeight: '700',
                cursor: 'pointer'
              }}
            >
              {t('cancel') || 'Cancel'}
            </button>
          </div>
        </div>
      )}

      {/* ERROR STATE (with Retry Upload if recording retained) */}
      {step === 'error' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', padding: '8px 4px' }}>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', background: '#FEE2E2', color: '#991B1B', padding: '12px', borderRadius: '8px', fontSize: '13px', fontWeight: '600' }}>
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: '1px' }} />
            <span>{errorMessage}</span>
          </div>

          {canRetryUpload && retainedRecordingRef.current && (
            <div style={{ fontSize: '13px', color: '#334155', background: '#F8FAFC', border: '1px solid #E2E8F0', padding: '10px 12px', borderRadius: '8px' }}>
              {t('bulkRecordingRetained') || 'Your recording is kept safely. You can retry without rereading.'}{' '}
              ({formatDurationTimer(retainedRecordingRef.current.durationSeconds)}, {formatBytes(retainedRecordingRef.current.sizeBytes)})
            </div>
          )}

          {canRetryUpload && (
            <button
              type="button"
              onClick={handleRetryUpload}
              style={{
                width: '100%',
                height: '48px',
                backgroundColor: '#16247B',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '10px',
                fontSize: '15px',
                fontWeight: '800',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                cursor: 'pointer'
              }}
            >
              <Upload size={17} />
              {t('bulkRetryUpload') || 'Retry Upload'}
            </button>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            <button
              type="button"
              onClick={handleRecordAgainFromError}
              style={{
                height: '44px',
                backgroundColor: '#F1F5F9',
                color: '#0F172A',
                border: '1px solid #CBD5E1',
                borderRadius: '10px',
                fontSize: '14px',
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

            <button
              type="button"
              onClick={() => {
                if (drafts.length > 0) {
                  setStep('review');
                } else {
                  requestDismiss();
                }
              }}
              style={{
                height: '44px',
                backgroundColor: 'transparent',
                color: '#64748B',
                border: '1px solid #E2E8F0',
                borderRadius: '10px',
                fontSize: '14px',
                fontWeight: '700',
                cursor: 'pointer'
              }}
            >
              {drafts.length > 0 ? 'Back to Review' : (t('cancel') || 'Cancel')}
            </button>
          </div>
        </div>
      )}

      {/* PHASE 6: EDITABLE BULK TRANSACTION REVIEW UI */}
      {step === 'review' && (
        <BulkTransactionReview
          drafts={drafts}
          onDraftsChange={setDrafts}
          bankAccounts={bankAccounts}
          transcript={transcript}
          detectedLanguage={detectedLanguage}
          diagnostics={diagnostics}
          unresolvedSegments={unresolvedSegments}
          onResolveSegment={(idx) =>
            setUnresolvedSegments((prev) => prev.filter((_, i) => i !== idx))
          }
          onDismissSegment={(idx) =>
            setUnresolvedSegments((prev) => prev.filter((_, i) => i !== idx))
          }
          onConfirmAlias={handleConfirmAlias}
          onSaveBulk={handleBulkSaveRequest}
          onCheckSaveStatus={handleCheckBulkStatus}
          onRetryRecalculation={() => transactionsAPI.retryRecalculation()}
          onSaveStarted={handleBulkSaveStarted}
          onSaveResolved={handleBulkSaveResolved}
          onSaveSuccess={handleBulkSaveSuccess}
          onCloseDone={confirmDiscardAndClose}
          onRecordAgain={handleRecordAgainFromReview}
          onClose={requestDismiss}
          nestedDismissRef={nestedReviewDismissRef}
        />
      )}

      {/* Discard Confirmation Dialog */}
      {showDiscardConfirm && (
        <div
          onClick={() => setShowDiscardConfirm(false)}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
            zIndex: 100005
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '340px',
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              padding: '18px',
              border: '1px solid #E2E8F0',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h4 style={{ margin: 0, fontSize: '16px', fontWeight: '800', color: '#0F172A' }}>
                {t('bulkDiscardTitle') || 'Discard voice recording?'}
              </h4>
              <button
                type="button"
                onClick={() => setShowDiscardConfirm(false)}
                aria-label="Close"
                style={{ background: '#F1F5F9', border: 'none', borderRadius: '50%', width: '32px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
            <p style={{ margin: 0, fontSize: '13px', color: '#475569', lineHeight: 1.45 }}>
              {t('bulkDiscardMessage') || 'Your current recording or draft transactions have not been saved. Discard and close?'}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setShowDiscardConfirm(false)}
                style={{
                  minHeight: '44px',
                  backgroundColor: '#F1F5F9',
                  color: '#0F172A',
                  border: '1px solid #CBD5E1',
                  borderRadius: '8px',
                  fontSize: '14px',
                  fontWeight: '700',
                  cursor: 'pointer'
                }}
              >
                {t('bulkKeepRecording') || 'Keep'}
              </button>
              <button
                type="button"
                onClick={confirmDiscardAndClose}
                style={{
                  minHeight: '44px',
                  backgroundColor: '#DC2626',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '8px',
                  fontSize: '14px',
                  fontWeight: '800',
                  cursor: 'pointer'
                }}
              >
                {t('bulkDiscardClose') || 'Discard'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
