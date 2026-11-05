package com.moneytracker.app;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {

    private static final String TAG = "CashlyUpdate";

    private File getUpdateDirectory() {
        File dir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) {
            dir = new File(getContext().getCacheDir(), "updates");
        }
        if (!dir.exists()) {
            dir.mkdirs();
        }
        return dir;
    }

    private void deleteStaleApks(File directory, String currentFileName) {
        try {
            File[] files = directory.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (f.isFile() && f.getName().toLowerCase().endsWith(".apk")) {
                        if (currentFileName == null || !f.getName().equalsIgnoreCase(currentFileName)) {
                            boolean deleted = f.delete();
                            Logger.debug(TAG, "Deleted stale update file: " + f.getName() + " (" + deleted + ")");
                        }
                    }
                }
            }
        } catch (Exception e) {
            Logger.warn(TAG, "Failed to clean up stale APKs: " + e.getMessage());
        }
    }

    @PluginMethod
    public void canRequestPackageInstalls(PluginCall call) {
        JSObject ret = new JSObject();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            boolean canInstall = getContext().getPackageManager().canRequestPackageInstalls();
            ret.put("value", canInstall);
        } else {
            ret.put("value", true);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
                call.resolve();
            } catch (Exception e) {
                Logger.error(TAG, "Failed to open install permission settings", e);
                call.reject("Could not open settings: " + e.getMessage());
            }
        } else {
            call.resolve();
        }
    }

    @PluginMethod
    public void cleanupOldApks(PluginCall call) {
        deleteStaleApks(getUpdateDirectory(), null);
        JSObject ret = new JSObject();
        ret.put("cleaned", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void downloadAndVerifyApk(PluginCall call) {
        String urlString = call.getString("url");
        String fileName = call.getString("fileName", "Cashly-update.apk");
        String expectedSha256 = call.getString("expectedSha256", "").trim().toLowerCase();

        if (urlString == null || urlString.isEmpty()) {
            call.reject("Missing APK download URL");
            return;
        }

        // Run on background thread to prevent UI freezing
        new Thread(() -> {
            File outputFile = null;
            HttpURLConnection connection = null;
            InputStream inputStream = null;
            FileOutputStream outputStream = null;

            try {
                Logger.info(TAG, "Download started for: " + urlString);
                File updateDir = getUpdateDirectory();
                deleteStaleApks(updateDir, fileName);

                outputFile = new File(updateDir, fileName);
                if (outputFile.exists()) {
                    outputFile.delete();
                }

                // Handle HTTP redirects (e.g. GitHub Releases 302 -> S3 CDN)
                String currentUrl = urlString;
                int redirects = 0;
                while (redirects < 5) {
                    URL url = new URL(currentUrl);
                    connection = (HttpURLConnection) url.openConnection();
                    connection.setInstanceFollowRedirects(true);
                    connection.setConnectTimeout(20000);
                    connection.setReadTimeout(30000);
                    connection.setRequestProperty("User-Agent", "Cashly-Android-Updater/1.0");

                    int responseCode = connection.getResponseCode();
                    if (responseCode == HttpURLConnection.HTTP_MOVED_TEMP ||
                        responseCode == HttpURLConnection.HTTP_MOVED_PERM ||
                        responseCode == 307 ||
                        responseCode == 308) {
                        String location = connection.getHeaderField("Location");
                        if (location != null && !location.isEmpty()) {
                            currentUrl = location;
                            connection.disconnect();
                            redirects++;
                            continue;
                        }
                    }
                    break;
                }

                int responseCode = connection.getResponseCode();
                if (responseCode < 200 || responseCode >= 300) {
                    throw new Exception("Server returned HTTP " + responseCode);
                }

                long totalBytes = connection.getContentLengthLong();
                inputStream = connection.getInputStream();
                outputStream = new FileOutputStream(outputFile);

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                byte[] buffer = new byte[8192];
                long downloadedBytes = 0;
                int bytesRead;
                int lastReportedPercent = -1;

                while ((bytesRead = inputStream.read(buffer)) != -1) {
                    outputStream.write(buffer, 0, bytesRead);
                    digest.update(buffer, 0, bytesRead);
                    downloadedBytes += bytesRead;

                    if (totalBytes > 0) {
                        int currentPercent = (int) ((downloadedBytes * 100) / totalBytes);
                        if (currentPercent != lastReportedPercent) {
                            lastReportedPercent = currentPercent;
                            JSObject progressData = new JSObject();
                            progressData.put("percent", currentPercent);
                            progressData.put("downloadedBytes", downloadedBytes);
                            progressData.put("totalBytes", totalBytes);
                            notifyListeners("downloadProgress", progressData);
                        }
                    }
                }

                outputStream.flush();
                Logger.info(TAG, "Download completed. Total bytes: " + downloadedBytes);

                // Compute final SHA-256
                byte[] hashBytes = digest.digest();
                StringBuilder sb = new StringBuilder();
                for (byte b : hashBytes) {
                    sb.append(String.format("%02x", b));
                }
                String actualSha256 = sb.toString();
                Logger.info(TAG, "Computed SHA-256: " + actualSha256);

                // Check SHA-256 if expected hash is provided
                if (!expectedSha256.isEmpty()) {
                    if (!actualSha256.equalsIgnoreCase(expectedSha256)) {
                        Logger.error(TAG, "SHA-256 mismatch! Expected: " + expectedSha256 + ", Actual: " + actualSha256, null);
                        if (outputFile.exists()) {
                            outputFile.delete();
                        }
                        call.reject("SHA256_MISMATCH", "SHA-256 verification failed. Expected: " + expectedSha256 + ", got: " + actualSha256);
                        return;
                    }
                    Logger.info(TAG, "SHA-256 verification passed");
                }

                JSObject ret = new JSObject();
                ret.put("filePath", outputFile.getAbsolutePath());
                ret.put("fileName", fileName);
                ret.put("sha256", actualSha256);
                ret.put("bytesDownloaded", downloadedBytes);
                call.resolve(ret);

            } catch (Exception e) {
                Logger.error(TAG, "Download failed: " + e.getMessage(), e);
                if (outputFile != null && outputFile.exists()) {
                    outputFile.delete();
                }
                call.reject("DOWNLOAD_FAILED", e.getMessage());
            } finally {
                try {
                    if (inputStream != null) inputStream.close();
                } catch (Exception ignored) {}
                try {
                    if (outputStream != null) outputStream.close();
                } catch (Exception ignored) {}
                try {
                    if (connection != null) connection.disconnect();
                } catch (Exception ignored) {}
            }
        }).start();
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        String filePath = call.getString("filePath");
        File apkFile;

        if (filePath != null && !filePath.isEmpty()) {
            apkFile = new File(filePath);
        } else {
            // Find most recent APK in update directory
            File updateDir = getUpdateDirectory();
            File[] files = updateDir.listFiles();
            File latest = null;
            if (files != null) {
                for (File f : files) {
                    if (f.isFile() && f.getName().toLowerCase().endsWith(".apk")) {
                        if (latest == null || f.lastModified() > latest.lastModified()) {
                            latest = f;
                        }
                    }
                }
            }
            apkFile = latest;
        }

        if (apkFile == null || !apkFile.exists()) {
            call.reject("APK file not found");
            return;
        }

        // Check unknown source install permission on Android 8.0+
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (!getContext().getPackageManager().canRequestPackageInstalls()) {
                call.reject("PERMISSION_REQUIRED", "Application does not have permission to install packages from this source");
                return;
            }
        }

        try {
            Logger.info(TAG, "Launching Android installer for: " + apkFile.getAbsolutePath());
            Uri apkUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                apkFile
            );

            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            getContext().startActivity(installIntent);
            call.resolve();
        } catch (Exception e) {
            Logger.error(TAG, "Failed to launch package installer", e);
            call.reject("INSTALL_FAILED", "Failed to launch package installer: " + e.getMessage());
        }
    }
}

