import React, { useState, useEffect } from 'react';
import { Download, Sparkles, AlertCircle, RefreshCw, ShieldAlert, CheckCircle2, ArrowRight } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import updateService from '../services/updateService';

/**
 * UpdateModal
 * Displays the in-app APK update notification, download progress,
 * integrity verification, permission guidance, and installer launch.
 */
export default function UpdateModal() {
  const { t } = useLanguage();

  const [isOpen, setIsOpen] = useState(false);
  const [updateInfo, setUpdateInfo] = useState(null);
  const [status, setStatus] = useState('available'); // 'available' | 'downloading' | 'verifying' | 'permission_needed' | 'ready' | 'failed'
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadedBytesStr, setDownloadedBytesStr] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [downloadedFilePath, setDownloadedFilePath] = useState('');

  useEffect(() => {
    // Check for update once app UI is ready (delayed slightly for smooth launch)
    const checkTimer = setTimeout(() => {
      runUpdateCheck();
    }, 1800);

    return () => clearTimeout(checkTimer);
  }, []);

  const runUpdateCheck = async (force = false) => {
    try {
      const result = await updateService.checkForUpdate(force);
      if (result && result.isAvailable && result.latest) {
        // Clean up stale APK files from any prior updates
        updateService.cleanupOldApks().catch(() => {});

        setUpdateInfo({
          ...result.latest,
          installedVersionName: result.installed?.versionName,
          installedVersionCode: result.installed?.versionCode
        });
        setStatus('available');
        setDownloadProgress(0);
        setErrorMessage('');
        setIsOpen(true);
      }
    } catch (err) {
      // Ignore startup check errors silently
      console.log('[CashlyUpdate] Check error suppressed:', err.message);
    }
  };

  if (!isOpen || !updateInfo) return null;

  const isForceUpdate = !!updateInfo.forceUpdate;

  const handleLater = () => {
    if (isForceUpdate) return;
    setIsOpen(false);
  };

  const handleStartDownload = async () => {
    try {
      setStatus('downloading');
      setDownloadProgress(0);
      setErrorMessage('');

      const result = await updateService.downloadAndVerifyApk(updateInfo, (progressData) => {
        if (progressData && typeof progressData.percent === 'number' && progressData.percent >= 0) {
          setDownloadProgress(progressData.percent);
          if (progressData.downloadedBytes && progressData.totalBytes) {
            const mbDown = (progressData.downloadedBytes / (1024 * 1024)).toFixed(1);
            const mbTotal = (progressData.totalBytes / (1024 * 1024)).toFixed(1);
            setDownloadedBytesStr(`${mbDown} MB / ${mbTotal} MB`);
          }
        }
      });

      setStatus('verifying');
      setDownloadedFilePath(result?.filePath || '');

      // Brief delay to display verification state before launching
      setTimeout(async () => {
        proceedToInstall(result?.filePath);
      }, 500);

    } catch (err) {
      console.error('[CashlyUpdate] Download error:', err);
      setStatus('failed');
      const errStr = err?.message || String(err);
      if (errStr.includes('SHA256_MISMATCH') || errStr.includes('verification failed')) {
        setErrorMessage(t('updateVerificationFailed') || 'Update verification failed. Integrity check did not pass.');
      } else {
        setErrorMessage(t('updateDownloadFailed') || 'Update could not be downloaded. Please check your internet connection.');
      }
    }
  };

  const proceedToInstall = async (filePath) => {
    const targetPath = filePath || downloadedFilePath;

    // Check unknown source install permission
    const canInstall = await updateService.canRequestPackageInstalls();
    if (!canInstall) {
      setStatus('permission_needed');
      return;
    }

    try {
      setStatus('ready');
      await updateService.launchInstaller(targetPath);
    } catch (err) {
      console.error('[CashlyUpdate] Installation launch error:', err);
      if (err?.message?.includes('PERMISSION_REQUIRED')) {
        setStatus('permission_needed');
      } else {
        setStatus('failed');
        setErrorMessage(err?.message || 'Failed to open package installer.');
      }
    }
  };

  const handleOpenSettings = async () => {
    await updateService.openInstallPermissionSettings();
    // After opening settings, show 'ready' state so when they return they can tap Install Now
    setStatus('ready');
  };

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.72)',
        backdropFilter: 'blur(5px)',
        zIndex: 999999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px'
      }}
      onClick={(e) => {
        if (!isForceUpdate && status === 'available') {
          handleLater();
        }
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '420px',
          backgroundColor: '#FFFFFF',
          borderRadius: '24px',
          padding: '24px',
          boxShadow: '0 20px 40px rgba(0, 0, 0, 0.25)',
          boxSizing: 'border-box',
          position: 'relative'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Icon */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '16px' }}>
          <div
            style={{
              width: '48px',
              height: '48px',
              borderRadius: '16px',
              backgroundColor: status === 'failed' ? '#FEE2E2' : '#EFF6FF',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: status === 'failed' ? '#DC2626' : '#2563EB',
              flexShrink: 0
            }}
          >
            {status === 'failed' ? (
              <AlertCircle size={26} />
            ) : status === 'permission_needed' ? (
              <ShieldAlert size={26} />
            ) : status === 'ready' ? (
              <CheckCircle2 size={26} />
            ) : (
              <Sparkles size={26} />
            )}
          </div>

          <div>
            <h3
              style={{
                margin: 0,
                fontSize: '18px',
                fontWeight: '700',
                color: '#0F172A',
                lineHeight: '1.3'
              }}
            >
              {isForceUpdate
                ? t('updateRequiredTitle') || 'Update Required'
                : status === 'permission_needed'
                ? t('installPermissionTitle') || 'Permission Required'
                : status === 'failed'
                ? 'Update Failed'
                : t('updateAvailableTitle') || 'New Cashly Update Available'}
            </h3>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px' }}>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: '600',
                  padding: '2px 8px',
                  borderRadius: '12px',
                  backgroundColor: '#F1F5F9',
                  color: '#475569'
                }}
              >
                v{updateInfo.installedVersionName || '1.0.4'}
              </span>
              <ArrowRight size={12} color="#94A3B8" />
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: '700',
                  padding: '2px 8px',
                  borderRadius: '12px',
                  backgroundColor: '#DBEAFE',
                  color: '#1D4ED8'
                }}
              >
                v{updateInfo.latestVersion} ({updateInfo.versionCode})
              </span>
            </div>
          </div>
        </div>

        {/* Status: Available */}
        {status === 'available' && (
          <div>
            <p
              style={{
                fontSize: '13.5px',
                color: '#475569',
                margin: '0 0 14px 0',
                lineHeight: '1.5'
              }}
            >
              {isForceUpdate
                ? t('updateRequiredDesc') || 'Please update Cashly to continue using the application.'
                : t('updateAvailableDesc') || 'A new version of Cashly is available.'}
            </p>

            {/* Release notes */}
            {updateInfo.releaseNotes && updateInfo.releaseNotes.length > 0 && (
              <div
                style={{
                  backgroundColor: '#F8FAFC',
                  borderRadius: '14px',
                  padding: '12px 14px',
                  marginBottom: '18px',
                  border: '1px solid #E2E8F0'
                }}
              >
                <div
                  style={{
                    fontSize: '12px',
                    fontWeight: '700',
                    color: '#334155',
                    marginBottom: '6px'
                  }}
                >
                  {t('whatsNew') || "What's new:"}
                </div>
                <ul
                  style={{
                    margin: 0,
                    paddingLeft: '18px',
                    fontSize: '13px',
                    color: '#475569',
                    lineHeight: '1.6'
                  }}
                >
                  {updateInfo.releaseNotes.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Action Buttons */}
            <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
              {!isForceUpdate && (
                <button
                  type="button"
                  onClick={handleLater}
                  style={{
                    flex: 1,
                    padding: '12px 16px',
                    borderRadius: '12px',
                    backgroundColor: '#F1F5F9',
                    border: 'none',
                    color: '#475569',
                    fontSize: '14px',
                    fontWeight: '600',
                    cursor: 'pointer'
                  }}
                >
                  {t('later') || 'Later'}
                </button>
              )}

              <button
                type="button"
                onClick={handleStartDownload}
                style={{
                  flex: isForceUpdate ? 1 : 1.4,
                  padding: '12px 16px',
                  borderRadius: '12px',
                  backgroundColor: '#2563EB',
                  border: 'none',
                  color: '#FFFFFF',
                  fontSize: '14px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  boxShadow: '0 4px 12px rgba(37, 99, 235, 0.3)'
                }}
              >
                <Download size={16} />
                <span>{t('updateNow') || 'Update Now'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Status: Downloading or Verifying */}
        {(status === 'downloading' || status === 'verifying') && (
          <div style={{ padding: '8px 0 4px 0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
              <span style={{ fontSize: '13px', fontWeight: '600', color: '#1E293B' }}>
                {status === 'verifying'
                  ? t('verifyingUpdateIntegrity') || 'Verifying update integrity...'
                  : t('downloadingCashlyUpdate') || 'Downloading Cashly update...'}
              </span>
              <span style={{ fontSize: '13px', fontWeight: '700', color: '#2563EB' }}>
                {downloadProgress > 0 ? `${downloadProgress}%` : ''}
              </span>
            </div>

            {/* Progress Track */}
            <div
              style={{
                width: '100%',
                height: '10px',
                backgroundColor: '#E2E8F0',
                borderRadius: '8px',
                overflow: 'hidden',
                position: 'relative'
              }}
            >
              <div
                style={{
                  width: `${downloadProgress}%`,
                  height: '100%',
                  backgroundColor: '#2563EB',
                  borderRadius: '8px',
                  transition: 'width 0.25s ease-out'
                }}
              />
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginTop: '10px',
                fontSize: '12px',
                color: '#64748B'
              }}
            >
              <span>{t('pleaseWait') || 'Please wait...'}</span>
              {downloadedBytesStr && <span>{downloadedBytesStr}</span>}
            </div>
          </div>
        )}

        {/* Status: Permission Needed */}
        {status === 'permission_needed' && (
          <div>
            <p
              style={{
                fontSize: '13.5px',
                color: '#475569',
                margin: '0 0 18px 0',
                lineHeight: '1.5'
              }}
            >
              {t('installPermissionDesc') ||
                'To install updates, Android requires permission to install apps from Cashly. Please allow this source in Settings.'}
            </p>

            <div style={{ display: 'flex', gap: '10px' }}>
              {!isForceUpdate && (
                <button
                  type="button"
                  onClick={handleLater}
                  style={{
                    flex: 1,
                    padding: '12px 14px',
                    borderRadius: '12px',
                    backgroundColor: '#F1F5F9',
                    border: 'none',
                    color: '#475569',
                    fontSize: '14px',
                    fontWeight: '600',
                    cursor: 'pointer'
                  }}
                >
                  {t('later') || 'Later'}
                </button>
              )}

              <button
                type="button"
                onClick={handleOpenSettings}
                style={{
                  flex: 1.3,
                  padding: '12px 14px',
                  borderRadius: '12px',
                  backgroundColor: '#2563EB',
                  border: 'none',
                  color: '#FFFFFF',
                  fontSize: '14px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  boxShadow: '0 4px 12px rgba(37, 99, 235, 0.3)'
                }}
              >
                {t('openSettings') || 'Open Settings'}
              </button>
            </div>
          </div>
        )}

        {/* Status: Ready to Install */}
        {status === 'ready' && (
          <div>
            <p
              style={{
                fontSize: '13.5px',
                color: '#475569',
                margin: '0 0 18px 0',
                lineHeight: '1.5'
              }}
            >
              {t('readyToInstall') || 'Update downloaded and verified. Ready to install.'}
            </p>

            <button
              type="button"
              onClick={() => proceedToInstall()}
              style={{
                width: '100%',
                padding: '13px 16px',
                borderRadius: '12px',
                backgroundColor: '#16A34A',
                border: 'none',
                color: '#FFFFFF',
                fontSize: '14px',
                fontWeight: '600',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                boxShadow: '0 4px 12px rgba(22, 163, 74, 0.3)'
              }}
            >
              <Download size={16} />
              <span>{t('installNow') || 'Install Now'}</span>
            </button>
          </div>
        )}

        {/* Status: Failed */}
        {status === 'failed' && (
          <div>
            <div
              style={{
                backgroundColor: '#FEF2F2',
                borderRadius: '12px',
                padding: '12px 14px',
                border: '1px solid #FEE2E2',
                color: '#991B1B',
                fontSize: '13px',
                lineHeight: '1.5',
                marginBottom: '16px'
              }}
            >
              {errorMessage || t('updateDownloadFailed') || 'Update could not be downloaded.'}
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              {!isForceUpdate && (
                <button
                  type="button"
                  onClick={handleLater}
                  style={{
                    flex: 1,
                    padding: '12px 14px',
                    borderRadius: '12px',
                    backgroundColor: '#F1F5F9',
                    border: 'none',
                    color: '#475569',
                    fontSize: '14px',
                    fontWeight: '600',
                    cursor: 'pointer'
                  }}
                >
                  {t('cancel') || 'Cancel'}
                </button>
              )}

              <button
                type="button"
                onClick={handleStartDownload}
                style={{
                  flex: 1.3,
                  padding: '12px 14px',
                  borderRadius: '12px',
                  backgroundColor: '#2563EB',
                  border: 'none',
                  color: '#FFFFFF',
                  fontSize: '14px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px'
                }}
              >
                <RefreshCw size={15} />
                <span>{t('retry') || 'Retry'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

