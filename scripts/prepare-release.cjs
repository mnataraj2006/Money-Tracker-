const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

/**
 * Calculates file size and SHA-256 hash for a given APK.
 */
function calculateApkHash(apkPath) {
  if (!fs.existsSync(apkPath)) {
    throw new Error(`APK file not found at: ${apkPath}`);
  }
  const fileBuffer = fs.readFileSync(apkPath);
  const sizeMb = (fileBuffer.length / (1024 * 1024)).toFixed(2);
  const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
  return {
    size: fileBuffer.length,
    sizeMb,
    sha256
  };
}

/**
 * Builds the canonical update metadata object expected by GET/POST /api/app-update.
 */
function buildUpdateMetadata({ latestVersion, versionCode, apkUrl, sha256, releaseNotes, forceUpdate }) {
  return {
    latestVersion: String(latestVersion).trim(),
    versionCode: parseInt(versionCode, 10),
    apkUrl: String(apkUrl).trim(),
    sha256: String(sha256).trim(),
    releaseNotes: Array.isArray(releaseNotes) && releaseNotes.length > 0
      ? releaseNotes
      : [
          'Cashly performance improvements',
          'Enhanced reports and filtering',
          'Stability updates'
        ],
    forceUpdate: !!forceUpdate
  };
}

/**
 * Cashly APK Update Release Helper CLI
 * Usage:
 *   node prepare-release.cjs [apkPath] [versionName] [versionCode] [apkUrl]
 *
 * Example:
 *   node prepare-release.cjs ../Cashly.apk 1.0.5 105 https://example.com/releases/Cashly-1.0.5.apk
 */
function main() {
  const args = process.argv.slice(2);
  const defaultApk = path.resolve(__dirname, '..', 'Cashly.apk');
  const apkPath = args[0] ? path.resolve(args[0]) : defaultApk;
  const versionName = args[1] || '1.0.5';
  const versionCode = parseInt(args[2] || '105', 10);
  const apkUrl = args[3] || `https://your-domain.com/releases/Cashly-${versionName}.apk`;

  if (!fs.existsSync(apkPath)) {
    console.error(`❌ APK file not found at: ${apkPath}`);
    console.log('Run "npm run build:apk" first to generate the release APK.');
    process.exit(1);
  }

  console.log(`📦 Reading APK: ${apkPath}`);
  const { size, sizeMb, sha256 } = calculateApkHash(apkPath);
  console.log(`📊 Size: ${sizeMb} MB (${size} bytes)`);
  console.log(`🔑 SHA-256: ${sha256}\n`);

  const metadata = buildUpdateMetadata({
    latestVersion: versionName,
    versionCode,
    apkUrl,
    sha256,
    releaseNotes: [
      'Cashly performance improvements',
      'Enhanced reports and filtering',
      'Stability updates'
    ],
    forceUpdate: false
  });

  console.log('===================================================');
  console.log('📋 UPDATE METADATA JSON FOR GET /api/app-update:');
  console.log('===================================================');
  console.log(JSON.stringify(metadata, null, 2));
  console.log('===================================================\n');

  console.log('💡 How to publish this update:');
  console.log(`1. Upload "${path.basename(apkPath)}" to your hosting provider or GitHub Releases at:`);
  console.log(`   ${apkUrl}`);
  console.log('2. Send POST /api/app-update to your backend (or update via MongoDB):');
  console.log(`   curl -X POST https://money-tracker-backend-xsct.onrender.com/api/app-update \\`);
  console.log(`        -H "Content-Type: application/json" \\`);
  console.log(`        -d '${JSON.stringify(metadata)}'`);
  console.log('===================================================');
}

if (require.main === module) {
  main();
}

module.exports = {
  calculateApkHash,
  buildUpdateMetadata,
  main
};
