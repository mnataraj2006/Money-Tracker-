import React, { useState } from 'react';
import { Check, AlertTriangle } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

export default function VoiceNameConfirmation({
  draft,
  onSelectCanonical,
  onConfirmNewName,
  onConfirmAlias,
  onAcknowledgeStale
}) {
  const { t } = useLanguage();
  const [rememberAlias, setRememberAlias] = useState(false);
  const [aliasBusy, setAliasBusy] = useState(false);
  const [aliasStatus, setAliasStatus] = useState(''); // '' | 'saved' | 'error' | 'conflict'
  const [aliasError, setAliasError] = useState('');
  const [conflictInfo, setConflictInfo] = useState(null);

  if (!draft || draft.type === 'CASH_WITHDRAWAL') return null;

  const suggestions = Array.isArray(draft.suggestedNames) ? draft.suggestedNames.slice(0, 3) : [];
  const canLearnAlias =
    draft.rawName &&
    draft.rawName.trim() &&
    typeof onConfirmAlias === 'function';

  const handleChooseSuggestion = async (canonicalName, replaceExisting = false) => {
    setAliasError('');
    setAliasStatus('');
    setConflictInfo(null);

    // Apply name immediately to draft so user never loses work even if alias API fails
    onSelectCanonical(canonicalName);

    const shouldSaveAlias =
      canLearnAlias &&
      (rememberAlias || replaceExisting) &&
      draft.rawName.trim().toLowerCase() !== canonicalName.trim().toLowerCase();

    if (!shouldSaveAlias) return;

    setAliasBusy(true);
    try {
      await onConfirmAlias({
        rawAlias: draft.rawName.trim(),
        canonicalName,
        replaceExisting
      });
      setAliasStatus('saved');
      setRememberAlias(false);
    } catch (err) {
      if (err?.code === 'ALIAS_CONFLICT' || String(err?.message || '').includes('already mapped')) {
        setAliasStatus('conflict');
        setConflictInfo({ canonicalName, message: err.message });
      } else {
        setAliasStatus('error');
        setAliasError(err?.message || t('reviewAliasFailed') || 'Could not save pronunciation alias. Your draft is still kept.');
      }
    } finally {
      setAliasBusy(false);
    }
  };

  // EXACT or CONFIRMED_ALIAS — subtle existing indicator
  if (
    (draft.matchStatus === 'EXACT' || draft.matchStatus === 'CONFIRMED_ALIAS') &&
    draft.nameConfirmed
  ) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: '700', color: '#166534' }}>
        <Check size={14} />
        <span>
          {draft.matchStatus === 'CONFIRMED_ALIAS'
            ? `${t('reviewMatchAlias') || 'Alias'}: ${draft.rawName} → ${draft.name}`
            : `${t('reviewMatchExact') || 'Existing'}: ${draft.name}`}
        </span>
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '10px',
        borderRadius: '8px',
        backgroundColor: '#FFFBEB',
        border: '1px solid #FDE68A'
      }}
    >
      {draft.rawName && (
        <div style={{ fontSize: '12px', color: '#78350F', fontWeight: '600' }}>
          {t('reviewWhatYouSaid') || 'What you said'}: <strong>"{draft.rawName}"</strong>
        </div>
      )}

      {draft.staleAliasDetected && !draft.staleAliasAcknowledged && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontSize: '12px', color: '#92400E', fontWeight: '700' }}>
          <span>
            <AlertTriangle size={13} style={{ verticalAlign: 'text-bottom', marginRight: '4px' }} />
            {t('warnStaleAlias') || 'Previous saved name no longer exists in history.'}
          </span>
          <button
            type="button"
            onClick={onAcknowledgeStale}
            style={{
              minHeight: '36px',
              padding: '4px 10px',
              borderRadius: '6px',
              border: '1px solid #D97706',
              background: '#FFFFFF',
              color: '#92400E',
              fontSize: '12px',
              fontWeight: '700',
              cursor: 'pointer'
            }}
          >
            OK
          </button>
        </div>
      )}

      {/* Existing-name suggestions (even older names absent from autocomplete's recent 100!) */}
      {suggestions.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div style={{ fontSize: '12px', fontWeight: '700', color: '#78350F' }}>
            {t('reviewUseSuggestedName') || 'Use existing name'}:
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {suggestions.map((candidate) => (
              <button
                key={candidate}
                type="button"
                disabled={aliasBusy}
                onClick={() => handleChooseSuggestion(candidate, false)}
                style={{
                  minHeight: '44px',
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: draft.name === candidate && draft.nameConfirmed ? '2px solid #15803D' : '1.5px solid #D97706',
                  backgroundColor: draft.name === candidate && draft.nameConfirmed ? '#DCFCE7' : '#FFFFFF',
                  color: '#0F172A',
                  fontSize: '14px',
                  fontWeight: '700',
                  cursor: 'pointer'
                }}
              >
                {candidate}
              </button>
            ))}
          </div>

          {canLearnAlias && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: '600', color: '#334155', minHeight: '40px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={rememberAlias}
                onChange={(e) => setRememberAlias(e.target.checked)}
                style={{ width: '18px', height: '18px' }}
              />
              <span>{t('reviewRememberPronunciation') || 'Remember this pronunciation for future recordings'}</span>
            </label>
          )}
        </div>
      )}

      {/* Confirm as genuinely new name */}
      {!draft.nameConfirmed && (
        <button
          type="button"
          onClick={onConfirmNewName}
          style={{
            minHeight: '44px',
            padding: '8px 12px',
            borderRadius: '8px',
            border: '1px solid #CBD5E1',
            backgroundColor: '#FFFFFF',
            color: '#0F172A',
            fontSize: '13px',
            fontWeight: '700',
            cursor: 'pointer',
            textAlign: 'left'
          }}
        >
          ✓ {t('reviewKeepNewName') || 'Keep as new name'}: "{draft.name || draft.rawName || '—'}"
        </button>
      )}

      {aliasStatus === 'saved' && (
        <div style={{ fontSize: '12px', fontWeight: '700', color: '#166534' }}>
          ✓ {t('reviewAliasSaved') || 'Pronunciation remembered for future recordings.'}
        </div>
      )}

      {aliasStatus === 'error' && (
        <div style={{ fontSize: '12px', fontWeight: '600', color: '#991B1B' }}>
          {aliasError}
        </div>
      )}

      {aliasStatus === 'conflict' && conflictInfo && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', background: '#FEE2E2', padding: '8px', borderRadius: '6px' }}>
          <div style={{ fontSize: '12px', color: '#991B1B', fontWeight: '600' }}>
            {t('reviewAliasConflictMsg') || 'Already mapped to another name. Replace mapping?'} ({conflictInfo.message})
          </div>
          <button
            type="button"
            disabled={aliasBusy}
            onClick={() => handleChooseSuggestion(conflictInfo.canonicalName, true)}
            style={{
              minHeight: '40px',
              padding: '6px 12px',
              borderRadius: '6px',
              border: 'none',
              backgroundColor: '#DC2626',
              color: '#FFFFFF',
              fontSize: '12px',
              fontWeight: '700',
              cursor: 'pointer',
              alignSelf: 'flex-start'
            }}
          >
            {t('reviewAliasReplace') || 'Replace'}
          </button>
        </div>
      )}
    </div>
  );
}
