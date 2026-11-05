import { Capacitor, registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';

// Register the native Android AppUpdate plugin
const NativeAppUpdate = registerPlugin('AppUpdate');

// Fallback version metadata if running outside native Android
const FALLBACK_VERSION_NAME = '1.0.4';
const FALLBACK_VERSION_CODE = 104;

// Cache flag to prevent continuous repeated checks within the same app session
let sessionChecked = false;

/**
 * UpdateService
 * Encapsulates version checks, download orchestration, SHA-256 integrity verification,
 * and Android package installer launch.
 */
class UpdateService {
  /**
   * Retrieves the currently installed versionName and numeric versionCode.
   */
  async getInstalledVersion() {
    if (Capacitor.isNativePlatform()) {
      try {
        const info = await App.getInfo();
        const code = parseInt(info.build, 10);
        return {
          versionName: info.version || FALLBACK_VERSION_NAME,
          versionCode: isNaN(code) ? FALLBACK_VERSION_CODE : code,
          appId: info.id || 'com.moneytracker.app'
        };
      } catch (err) {
        console.warn('[CashlyUpdate] Unable to read native App info:', err.message);
      }
    }
    return {
      versionName: FALLBACK_VERSION_NAME,
      versionCode: FALLBACK_VERSION_CODE,
      appId: 'com.moneytracker.app'
    };
  }

  /**
   * Checks for updates against the backend update metadata endpoint.
   * Completely non-blocking and safe: failures are ignored and never prevent Cashly from opening.
   */
  async checkForUpdate(force = false) {
    if (sessionChecked && !force) {
      return { isAvailable: false, reason: 'Already checked in this session' };
    }

    try {
      console.log('[CashlyUpdate] Checking for update');
      const installed = await this.getInstalledVersion();

      // Read API base URL
      const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';
      const updateUrl = `${API_BASE}/app-update`;

      // Non-blocking timeout of 4500ms
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4500);

      const response = await fetch(updateUrl, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      sessionChecked = true;

      const serverVersionCode = parseInt(data.versionCode, 10);
      const installedVersionCode = parseInt(installed.versionCode, 10);

      console.log(`[CashlyUpdate] Installed version: ${installedVersionCode} (${installed.versionName})`);
      console.log(`[CashlyUpdate] Latest version: ${serverVersionCode} (${data.latestVersion})`);

      if (isNaN(serverVersionCode) || !data.apkUrl) {
        console.warn('[CashlyUpdate] Invalid update metadata received from server');
        return { isAvailable: false, reason: 'Invalid server response' };
      }

      // Comparison MUST use versionCode (105 > 104)
      const isAvailable = serverVersionCode > installedVersionCode;

      if (isAvailable) {
        console.log('[CashlyUpdate] Update available');
      }

      return {
        isAvailable,
        installed,
        latest: {
          latestVersion: data.latestVersion,
          versionCode: serverVersionCode,
          apkUrl: data.apkUrl,
          sha256: (data.sha256 || '').trim().toLowerCase(),
          releaseNotes: Array.isArray(data.releaseNotes) ? data.releaseNotes : [],
          forceUpdate: !!data.forceUpdate
        }
      };
    } catch (err) {
      // Network failure, timeout, or server unavailable: ignore and let Cashly continue normally
      console.log(`[CashlyUpdate] Update check skipped: ${err.message}`);
      return { isAvailable: false, error: err.message };
    }
  }

  /**
   * Checks whether the app has permission to request package installation.
   */
  async canRequestPackageInstalls() {
    if (Capacitor.isNativePlatform()) {
      try {
        const res = await NativeAppUpdate.canRequestPackageInstalls();
        return !!res.value;
      } catch (err) {
        console.warn('[CashlyUpdate] canRequestPackageInstalls failed:', err.message);
        return true;
      }
    }
    return true;
  }

  /**
   * Opens Android Settings to let the user allow app installs from this source.
   */
  async openInstallPermissionSettings() {
    if (Capacitor.isNativePlatform()) {
      try {
        await NativeAppUpdate.openInstallPermissionSettings();
      } catch (err) {
        console.error('[CashlyUpdate] openInstallPermissionSettings failed:', err.message);
      }
    }
  }

  /**
   * Cleans up older downloaded APK files to preserve device storage.
   */
  async cleanupOldApks() {
    if (Capacitor.isNativePlatform()) {
      try {
        await NativeAppUpdate.cleanupOldApks();
      } catch (err) {
        console.warn('[CashlyUpdate] Cleanup old APKs failed:', err.message);
      }
    }
  }

  /**
   * Downloads the APK, computes SHA-256 in real time, and verifies integrity.
   * Dispatches progress updates via the onProgress callback.
   */
  async downloadAndVerifyApk(updateData, onProgress = () => {}) {
    const { apkUrl, latestVersion, versionCode, sha256 } = updateData;
    const fileName = `Cashly-${latestVersion || versionCode}.apk`;

    console.log('[CashlyUpdate] Download started');

    if (!Capacitor.isNativePlatform()) {
      // Browser preview simulation
      console.log('[CashlyUpdate] Simulating APK download on web browser...');
      for (let p = 10; p <= 100; p += 20) {
        await new Promise(r => setTimeout(r, 250));
        onProgress({ percent: p });
      }
      console.log('[CashlyUpdate] Download completed');
      console.log('[CashlyUpdate] SHA-256 verification passed (simulated)');
      return { filePath: '/mock/Cashly-update.apk', simulated: true };
    }

    let progressListener = null;
    try {
      progressListener = await NativeAppUpdate.addListener('downloadProgress', (data) => {
        if (typeof onProgress === 'function') {
          onProgress(data);
        }
      });

      const result = await NativeAppUpdate.downloadAndVerifyApk({
        url: apkUrl,
        fileName: fileName,
        expectedSha256: sha256 || ''
      });

      console.log('[CashlyUpdate] Download completed');
      console.log('[CashlyUpdate] SHA-256 verification passed');
      return result;
    } catch (err) {
      console.error('[CashlyUpdate] Download or verification error:', err);
      throw err;
    } finally {
      if (progressListener && typeof progressListener.remove === 'function') {
        progressListener.remove();
      }
    }
  }

  /**
   * Launches Android's native package installer with a secure content:// URI.
   */
  async launchInstaller(filePath) {
    if (!Capacitor.isNativePlatform()) {
      console.log('[CashlyUpdate] Web environment: Native installer cannot be triggered on web');
      return;
    }

    console.log('[CashlyUpdate] Launching Android installer');
    await NativeAppUpdate.installApk({ filePath });
  }
}

export const updateService = new UpdateService();
export default updateService;

