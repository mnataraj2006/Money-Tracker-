import { Capacitor } from '@capacitor/core';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';

function getAuthHeaders() {
  const token = localStorage.getItem('money_tracker_token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

export async function request(endpoint, options = {}) {
  const url = `${API_BASE}${endpoint}`;
  const config = {
    ...options,
    headers: {
      ...getAuthHeaders(),
      ...(options.headers || {})
    }
  };

  try {
    console.log(`[API Request] ${config.method || 'GET'} ${url}`);
    const res = await fetch(url, config);
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(data.error || 'An error occurred while connecting to server');
    }

    return data;
  } catch (err) {
    console.error(`[API Error] Request to ${url} failed:`, err);
    if (err.name === 'TypeError' && err.message === 'Failed to fetch') {
      throw new Error(`Unable to connect to backend server at ${url}. Please check your internet connection.`);
    }
    throw err;
  }
}




// AUTH API
export const authAPI = {
  register: (fullName, email, password) =>
    request('/auth/register', { method: 'POST', body: JSON.stringify({ fullName, email, password }) }),
  login: (email, password) =>
    request('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  googleLogin: (googleData) =>
    request('/auth/google', { method: 'POST', body: JSON.stringify(googleData) }),
  getMe: () => request('/auth/me'),
  changePassword: (oldPassword, newPassword) =>
    request('/auth/change-password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) }),
  updateProfile: (fullName) =>
    request('/auth/profile', { method: 'PUT', body: JSON.stringify({ fullName }) })
};

// TRANSACTIONS API
export const transactionsAPI = {
  getAll: (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return request(`/transactions${query ? '?' + query : ''}`);
  },
  getById: (id) => request(`/transactions/${id}`),
  create: (txData) => request('/transactions', { method: 'POST', body: JSON.stringify(txData) }),
  update: (id, txData) => request(`/transactions/${id}`, { method: 'PUT', body: JSON.stringify(txData) }),
  delete: (id) => request(`/transactions/${id}`, { method: 'DELETE' }),

  // Phase 7 — Atomic, Idempotent Bulk Save (never falls back to repeated create())
  createBulk: async ({ idempotencyKey, transactions, signal } = {}) => {
    const token = localStorage.getItem('money_tracker_token');
    const url = `${API_BASE}/transactions/bulk`;
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 45_000);

    const onCallerAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timeoutId);
        const abortErr = new Error('Save request cancelled. Status may be uncertain.');
        abortErr.code = 'UNCERTAIN_COMMIT';
        abortErr.uncertain = true;
        throw abortErr;
      }
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {})
        },
        body: JSON.stringify({ idempotencyKey, transactions }),
        signal: controller.signal
      });

      const data = await res.json().catch(() => null);
      if (!data || typeof data !== 'object') {
        const err = new Error('Server returned an unexpected response. Save status is uncertain — check status before retrying.');
        err.status = res.status;
        err.code = 'UNCERTAIN_COMMIT';
        err.uncertain = true;
        throw err;
      }

      if (!res.ok) {
        const err = new Error(data.error || 'Failed to save transactions.');
        err.status = res.status;
        err.code = data.code || `HTTP_${res.status}`;
        err.details = data.details || null;
        err.uncertain = [408, 502, 503, 504].includes(res.status) && data.code !== 'TRANSACTIONS_UNSUPPORTED';
        throw err;
      }

      return data;
    } catch (err) {
      if (err?.name === 'AbortError' || err?.code === 'UNCERTAIN_COMMIT') {
        const uncertainErr = new Error(
          timedOut
            ? 'Save request timed out. Transactions may already be saved — tap Check Status.'
            : (err.message || 'Save outcome is uncertain. Please check save status.')
        );
        uncertainErr.code = 'UNCERTAIN_COMMIT';
        uncertainErr.uncertain = true;
        throw uncertainErr;
      }
      if (err?.name === 'TypeError' && !err?.status) {
        const netErr = new Error('Connection lost during save. Transactions may already be saved — tap Check Status.');
        netErr.code = 'UNCERTAIN_COMMIT';
        netErr.uncertain = true;
        throw netErr;
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
      if (signal) {
        signal.removeEventListener('abort', onCallerAbort);
      }
    }
  },
  getBulkStatus: (idempotencyKey) =>
    request(`/transactions/bulk-status/${encodeURIComponent(idempotencyKey)}`),
  retryRecalculation: () =>
    request('/transactions/bulk/retry-recalculation', { method: 'POST' })
};

// BANK ACCOUNTS API
export const bankAccountsAPI = {
  getAll: () => request('/bank-accounts'),
  getById: (id) => request(`/bank-accounts/${id}`),
  create: (accountData) => request('/bank-accounts', { method: 'POST', body: JSON.stringify(accountData) }),
  update: (id, accountData) => request(`/bank-accounts/${id}`, { method: 'PUT', body: JSON.stringify(accountData) }),
  delete: (id) => request(`/bank-accounts/${id}`, { method: 'DELETE' }),
  verifyBalance: (id, actualBalance) =>
    request(`/bank-accounts/${id}/verify`, { method: 'POST', body: JSON.stringify({ actualBalance }) }),
  withdrawCash: (withdrawalData) =>
    request('/bank-accounts/withdraw', { method: 'POST', body: JSON.stringify(withdrawalData) })
};

// CASH API
export const cashAPI = {
  getExpected: (date) => request(`/cash/expected${date ? '?date=' + date : ''}`),
  saveCount: (countData) => request('/cash/count', { method: 'POST', body: JSON.stringify(countData) }),
  closeDay: (date) => request('/cash/close-day', { method: 'POST', body: JSON.stringify({ date }) })
};

// SUMMARY & HISTORY API
export const summaryAPI = {
  getDashboard: (date) => request(`/summary/dashboard${date ? '?date=' + date : ''}`),
  getHistory: (month) => request(`/summary/history${month ? '?month=' + month : ''}`),
  getDailyDetails: (date) => request(`/summary/daily-details${date ? '?date=' + date : ''}`),
  getMonthlySummary: (month) => request(`/summary/monthly-summary${month ? '?month=' + month : ''}`),
  getRangeReport: (from, to) => request(`/summary/range-report?from=${from}&to=${to}`)
};

// SETTINGS API
export const settingsAPI = {
  get: () => request('/settings'),
  update: (settingsData) => request('/settings', { method: 'PUT', body: JSON.stringify(settingsData) }),
  exportBackup: () => request('/settings/export'),
  restoreBackup: (backupData) => request('/settings/restore', { method: 'POST', body: JSON.stringify({ backupData }) }),
  getDriveStatus: () => request('/settings/drive-status'),
  connectDrive: (driveData) => request('/settings/drive-connect', { method: 'POST', body: JSON.stringify(driveData) }),
  recordDriveBackup: (statusData) => request('/settings/drive-record-backup', { method: 'POST', body: JSON.stringify(statusData) }),
  disconnectDrive: () => request('/settings/drive-disconnect', { method: 'POST' }),
  updateDriveFrequency: (frequency) => request('/settings/drive-frequency', { method: 'PUT', body: JSON.stringify({ frequency }) })
};

// APP UPDATE API
export const appUpdateAPI = {
  getLatestVersion: () => request('/app-update')
};

// VOICE EXTRACTION API (Phase 4 — multipart/form-data; browser sets boundary header)
const VOICE_UPLOAD_TIMEOUT_MS = 60_000;

function getAudioFilename(mimeType) {
  const base = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (base === 'audio/mp4' || base === 'audio/m4a') return 'recording.m4a';
  if (base === 'audio/ogg' || base === 'audio/opus') return 'recording.ogg';
  if (base === 'audio/wav') return 'recording.wav';
  if (base === 'audio/mpeg' || base === 'audio/mp3') return 'recording.mp3';
  return 'recording.webm';
}

export function buildVoiceExtractFormData({ blob, mimeType, durationSeconds, referenceDate, voiceLang = 'auto' }) {
  const formData = new FormData();
  formData.append('audio', blob, getAudioFilename(mimeType || blob?.type));
  if (durationSeconds !== undefined && durationSeconds !== null) {
    formData.append('durationSeconds', String(durationSeconds));
  }
  if (referenceDate) {
    formData.append('referenceDate', String(referenceDate));
  }
  if (voiceLang) {
    formData.append('voiceLang', String(voiceLang));
  }
  return formData;
}

export const voiceAPI = {
  extractBulk: async ({ blob, mimeType, durationSeconds, referenceDate, voiceLang = 'auto', signal } = {}) => {
    const token = localStorage.getItem('money_tracker_token');
    const url = `${API_BASE}/voice/extract-bulk`;
    const formData = buildVoiceExtractFormData({ blob, mimeType, durationSeconds, referenceDate, voiceLang });

    // Combine caller abort signal with upload timeout without leaking listeners
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, VOICE_UPLOAD_TIMEOUT_MS);

    const onCallerAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timeoutId);
        const abortErr = new Error('Upload cancelled.');
        abortErr.code = 'ABORTED';
        abortErr.retryable = true;
        throw abortErr;
      }
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    try {
      // IMPORTANT: Do NOT set Content-Type manually so browser adds multipart boundary
      const res = await fetch(url, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
        signal: controller.signal
      });

      const data = await res.json().catch(() => null);
      if (!data || typeof data !== 'object') {
        const err = new Error('Server returned an invalid response. Please retry.');
        err.status = res.status;
        err.code = 'INVALID_RESPONSE';
        err.retryable = true;
        throw err;
      }

      if (!res.ok) {
        const err = new Error(data.error || 'Failed to process voice recording.');
        err.status = res.status;
        err.code = data.code || `HTTP_${res.status}`;
        err.retryAfterSeconds = data.retryAfterSeconds || null;
        err.retryable = [408, 429, 500, 502, 503, 504].includes(res.status);
        throw err;
      }

      return data;
    } catch (err) {
      if (err?.name === 'AbortError' || err?.code === 'ABORTED') {
        const abortErr = new Error(
          timedOut
            ? 'Voice processing timed out. Your recording is saved — tap Retry Upload.'
            : 'Voice upload cancelled.'
        );
        abortErr.code = timedOut ? 'TIMEOUT' : 'ABORTED';
        abortErr.retryable = true;
        throw abortErr;
      }
      if (err?.name === 'TypeError' && !err?.status) {
        const netErr = new Error('Network unavailable. Your recording is kept safely — tap Retry Upload when online.');
        netErr.code = 'NETWORK_ERROR';
        netErr.retryable = true;
        throw netErr;
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
      if (signal) {
        signal.removeEventListener('abort', onCallerAbort);
      }
    }
  },

  // Phase 3 endpoint used ONLY after explicit user confirmation inside Bulk Review UI
  confirmAlias: ({ rawAlias, canonicalName, replaceExisting = false }) =>
    request('/voice/aliases/confirm', {
      method: 'POST',
      body: JSON.stringify({ rawAlias, canonicalName, replaceExisting })
    })
};
