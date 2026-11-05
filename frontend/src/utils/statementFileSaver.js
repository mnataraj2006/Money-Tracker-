import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

/**
 * Trigger web browser file download
 */
function triggerBrowserDownload({ filename, data, mimeType, isBase64 = false }) {
  let blob;
  if (isBase64) {
    const byteCharacters = atob(data);
    const byteNumbers = new Array(byteCharacters.length);
    for (let i = 0; i < byteCharacters.length; i++) {
      byteNumbers[i] = byteCharacters.charCodeAt(i);
    }
    const byteArray = new Uint8Array(byteNumbers);
    blob = new Blob([byteArray], { type: mimeType });
  } else {
    blob = new Blob([data], { type: mimeType });
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  // Release temporary object URL after slight delay
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

/**
 * Save or share bank statement file across Web and Android Capacitor environments
 */
export async function saveOrShareStatementFile({ filename, data, mimeType, isBase64 = false, title = '' }) {
  if (Capacitor.isNativePlatform()) {
    try {
      const writeOptions = {
        path: filename,
        data: data,
        directory: Directory.Documents,
        recursive: true
      };

      if (!isBase64) {
        writeOptions.encoding = Encoding.UTF8;
      }

      const savedFile = await Filesystem.writeFile(writeOptions);

      // Attempt system share / open intent
      try {
        await Share.share({
          title: title || filename,
          text: title || 'Cashly Bank Account Statement',
          url: savedFile.uri,
          dialogTitle: 'Save or Share Bank Statement'
        });
      } catch (shareErr) {
        // User may cancel or dismiss share sheet; that is not a fatal failure
        console.log('Share dismissed or cancelled by user:', shareErr);
      }

      return {
        success: true,
        filename,
        uri: savedFile.uri,
        platform: 'android'
      };
    } catch (nativeErr) {
      console.warn('Native Filesystem write failed, falling back to browser download:', nativeErr);
      triggerBrowserDownload({ filename, data, mimeType, isBase64 });
      return {
        success: true,
        filename,
        platform: 'web-fallback'
      };
    }
  } else {
    // Standard web browser download
    triggerBrowserDownload({ filename, data, mimeType, isBase64 });
    return {
      success: true,
      filename,
      platform: 'web'
    };
  }
}
