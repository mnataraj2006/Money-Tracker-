const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execSync } = require('child_process');
const https = require('https');
const { calculateApkHash, buildUpdateMetadata } = require('./prepare-release.cjs');

// Root paths
const rootDir = path.resolve(__dirname, '..');
const frontendDir = path.join(rootDir, 'frontend');
const gradlePath = path.join(frontendDir, 'android', 'app', 'build.gradle');
const releaseDir = path.join(rootDir, 'release');

/**
 * Reads environment configuration or .env fallback
 */
function getBackendUrl() {
  if (process.env.CASHLY_UPDATE_API_URL) {
    return process.env.CASHLY_UPDATE_API_URL.replace(/\/api\/?$/, '');
  }

  // Check frontend/.env for VITE_API_BASE_URL
  const envPath = path.join(frontendDir, '.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    const match = envContent.match(/VITE_API_BASE_URL=(https?:\/\/[^\s]+)/);
    if (match) {
      return match[1].replace(/\/api\/?$/, '');
    }
  }

  return 'https://money-tracker-backend-xsct.onrender.com';
}

/**
 * Extracts owner and repo name from Git remote origin URL
 */
function getGitOriginRepo() {
  try {
    const remoteUrl = execSync('git remote get-url origin', {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore']
    }).trim();

    const match = remoteUrl.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/i);
    if (match) {
      return {
        owner: match[1],
        repo: match[2],
        fullName: `${match[1]}/${match[2]}`
      };
    }
  } catch (err) {
    // Graceful fallback
  }
  return {
    owner: 'mnataraj2006',
    repo: 'Money-Tracker-',
    fullName: 'mnataraj2006/Money-Tracker-'
  };
}

/**
 * Checks for uncommitted changes in git
 */
function getUncommittedChanges() {
  try {
    const status = execSync('git status --porcelain', {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore']
    }).trim();

    return status ? status.split('\n').map(s => s.trim()).filter(Boolean) : [];
  } catch (err) {
    return [];
  }
}

/**
 * Reads current versionCode and versionName from build.gradle
 */
function readGradleVersion() {
  if (!fs.existsSync(gradlePath)) {
    throw new Error(`build.gradle not found at: ${gradlePath}`);
  }
  const content = fs.readFileSync(gradlePath, 'utf8');
  const codeMatch = content.match(/versionCode\s+(\d+)/);
  const nameMatch = content.match(/versionName\s+"([^"]+)"/);

  if (!codeMatch || !nameMatch) {
    throw new Error(`Failed to extract versionCode or versionName from ${gradlePath}`);
  }

  return {
    versionCode: parseInt(codeMatch[1], 10),
    versionName: nameMatch[1],
    originalContent: content
  };
}

/**
 * Updates versionCode and versionName in build.gradle
 */
function updateGradleVersion(newVersionCode, newVersionName) {
  let content = fs.readFileSync(gradlePath, 'utf8');
  content = content.replace(/(versionCode\s+)\d+/, `$1${newVersionCode}`);
  content = content.replace(/(versionName\s+)"[^"]+"/, `$1"${newVersionName}"`);
  fs.writeFileSync(gradlePath, content, 'utf8');
}

/**
 * Restores original build.gradle content in case of build failure
 */
function restoreGradleVersion(originalContent) {
  if (originalContent) {
    fs.writeFileSync(gradlePath, originalContent, 'utf8');
  }
}

/**
 * Checks if a git tag already exists on remote origin
 */
function checkRemoteTagExists(tagName) {
  try {
    const output = execSync(`git ls-remote --tags origin refs/tags/${tagName}`, {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore']
    }).trim();
    return output.length > 0;
  } catch (err) {
    return false;
  }
}

/**
 * Checks GitHub authentication via env tokens or gh CLI
 */
function checkGitHubAuth() {
  const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
  if (token) {
    return { authenticated: true, method: 'token', token };
  }

  try {
    const status = execSync('gh auth status', {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    return { authenticated: true, method: 'gh-cli' };
  } catch (err) {
    const output = ((err.stdout || '') + (err.stderr || '')).trim();
    // Some gh versions exit with non-zero but are logged in, or exit with invalid token
    if (output.includes('Logged in to') && !output.includes('invalid') && !output.includes('Failed to log in')) {
      return { authenticated: true, method: 'gh-cli' };
    }
    return { authenticated: false, method: 'none', error: output };
  }
}

/**
 * Makes an HTTPS JSON request
 */
function httpsJsonRequest(urlStr, method = 'GET', body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const options = {
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: method.toUpperCase(),
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'Cashly-Release-Tool/1.0',
        ...headers
      }
    };

    let postData = null;
    if (body) {
      postData = JSON.stringify(body);
      options.headers['Content-Type'] = 'application/json';
      options.headers['Content-Length'] = Buffer.byteLength(postData);
    }

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let parsed;
        try {
          parsed = data ? JSON.parse(data) : {};
        } catch (e) {
          parsed = { raw: data };
        }
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          data: parsed
        });
      });
    });

    req.on('error', reject);
    req.setTimeout(15000, () => {
      req.destroy(new Error('Request timed out (15s)'));
    });

    if (postData) {
      req.write(postData);
    }
    req.end();
  });
}

/**
 * Prompts user for single-line question via readline
 */
function askQuestion(rl, query) {
  return new Promise(resolve => rl.question(query, resolve));
}

/**
 * Uploads release asset via GitHub REST API (fallback if gh CLI fails or is missing)
 */
async function createReleaseViaGitHubApi(owner, repo, tag, title, notes, apkPath, token) {
  // 1. Create Release
  const releaseRes = await httpsJsonRequest(
    `https://api.github.com/repos/${owner}/${repo}/releases`,
    'POST',
    {
      tag_name: tag,
      target_commitish: 'main',
      name: title,
      body: notes,
      draft: false,
      prerelease: false
    },
    {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github.v3+json'
    }
  );

  if (releaseRes.statusCode < 200 || releaseRes.statusCode >= 300) {
    throw new Error(`GitHub API create release returned HTTP ${releaseRes.statusCode}: ${JSON.stringify(releaseRes.data)}`);
  }

  const uploadUrlRaw = releaseRes.data.upload_url;
  if (!uploadUrlRaw) {
    throw new Error('No upload_url returned in GitHub release response');
  }

  const assetName = path.basename(apkPath);
  const uploadUrl = new URL(uploadUrlRaw.replace(/\{.*?\}/, ''));
  uploadUrl.searchParams.set('name', assetName);

  // 2. Upload APK binary
  const fileBuffer = fs.readFileSync(apkPath);

  return new Promise((resolve, reject) => {
    const req = https.request(uploadUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': fileBuffer.length,
        'User-Agent': 'Cashly-Release-Tool/1.0',
        'Accept': 'application/vnd.github.v3+json'
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(true);
        } else {
          reject(new Error(`Failed to upload asset to GitHub: HTTP ${res.statusCode} ${data}`));
        }
      });
    });

    req.on('error', reject);
    req.write(fileBuffer);
    req.end();
  });
}

/**
 * Validates version format (e.g. 1.0.6, 1.1.0, 2.0.0)
 */
function isValidVersionName(v) {
  return /^\d+\.\d+(\.\d+)?$/.test(v.trim());
}

/**
 * Main release routine
 */
async function run() {
  const args = process.argv.slice(2);
  const isDryRun = args.includes('--dry-run');
  const isForceUpdate = args.includes('--force-update');
  const autoConfirm = args.includes('--yes') || args.includes('-y');
  const nonFlagArgs = args.filter(a => !a.startsWith('--') && a !== '-y');

  console.log('\n========================================');
  console.log('       CASHLY RELEASE AUTOMATION');
  console.log('========================================\n');

  if (isDryRun) {
    console.log('🧪 RUNNING IN DRY-RUN MODE (No changes will be published)\n');
  }

  // 1. Audit current version
  const current = readGradleVersion();
  console.log(`Current version:     ${current.versionName}`);
  console.log(`Current versionCode: ${current.versionCode}\n`);

  // 2. Git Working Tree Check
  const uncommitted = getUncommittedChanges();
  if (uncommitted.length > 0) {
    console.log(`⚠️  WARNING: You have ${uncommitted.length} uncommitted change(s) in your repository:`);
    uncommitted.slice(0, 5).forEach(f => console.log(`   ${f}`));
    if (uncommitted.length > 5) {
      console.log(`   ... and ${uncommitted.length - 5} more`);
    }
    console.log('');
  }

  // 3. Resolve Target Version and Code
  let targetVersionName = nonFlagArgs[0] ? nonFlagArgs[0].trim().replace(/^v/i, '') : '';
  let targetVersionCode = nonFlagArgs[1] ? parseInt(nonFlagArgs[1], 10) : 0;
  let releaseNotes = [];

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  try {
    // If working tree is dirty and interactive, prompt confirmation
    if (uncommitted.length > 0 && !targetVersionName) {
      const proceedDirty = (await askQuestion(rl, 'Continue release with uncommitted changes? (y/N): ')).trim().toLowerCase();
      if (proceedDirty !== 'y') {
        console.log('\nRelease aborted by user.\n');
        process.exit(0);
      }
      console.log('');
    }

    // Prompt for new version if not supplied
    if (!targetVersionName) {
      const parts = current.versionName.split('.').map(Number);
      let suggestedVersion = current.versionName;
      if (parts.length >= 2) {
        parts[parts.length - 1] += 1;
        suggestedVersion = parts.join('.');
      }

      while (true) {
        const input = (await askQuestion(rl, `Enter new version [default: ${suggestedVersion}]: `)).trim();
        const candidate = (input || suggestedVersion).replace(/^v/i, '');
        if (isValidVersionName(candidate)) {
          targetVersionName = candidate;
          break;
        }
        console.log(`❌ Invalid version "${candidate}". Expected format like 1.0.6, 1.1.0, 2.0.0.`);
      }
    } else if (!isValidVersionName(targetVersionName)) {
      console.error(`❌ ERROR: Invalid version format "${targetVersionName}". Expected format like 1.0.6, 1.1.0, 2.0.0.`);
      process.exit(1);
    }

    // Prompt for versionCode if not supplied
    if (!targetVersionCode) {
      const suggestedCode = current.versionCode + 1;
      while (true) {
        const input = (await askQuestion(rl, `Enter new versionCode [default: ${suggestedCode}]: `)).trim();
        const codeNum = input ? parseInt(input, 10) : suggestedCode;
        if (!isNaN(codeNum) && codeNum > current.versionCode) {
          targetVersionCode = codeNum;
          break;
        }
        console.log(`❌ New versionCode must be an integer greater than current versionCode (${current.versionCode}).`);
      }
    } else if (isNaN(targetVersionCode) || targetVersionCode <= current.versionCode) {
      console.error(`❌ ERROR: New versionCode (${targetVersionCode}) must be greater than current versionCode (${current.versionCode}).`);
      process.exit(1);
    }

    // Prompt for Release Notes if interactive
    if (nonFlagArgs.length > 2) {
      releaseNotes = nonFlagArgs.slice(2).map(n => n.trim()).filter(Boolean);
    } else if (isDryRun || autoConfirm) {
      releaseNotes = [
        'Cashly performance improvements',
        'Enhanced reports and stability updates'
      ];
    } else {
      console.log('\nEnter release notes (one per line, press Enter on an empty line when finished):');
      while (true) {
        const line = await askQuestion(rl, '> ');
        if (!line.trim()) break;
        releaseNotes.push(line.trim());
      }
      if (releaseNotes.length === 0) {
        releaseNotes = [
          'Cashly performance improvements',
          'Enhanced reports and stability updates'
        ];
      }
    }

    // Target Tag and Repo
    const targetTag = `v${targetVersionName}`;
    const gitRepo = getGitOriginRepo();
    const assetFileName = `Cashly-${targetVersionName}.apk`;
    const directApkUrl = `https://github.com/${gitRepo.fullName}/releases/download/${targetTag}/${assetFileName}`;
    const backendBaseUrl = getBackendUrl();

    // Summary & Confirmation
    console.log('\n========================================');
    console.log('       CASHLY RELEASE SUMMARY');
    console.log('========================================');
    console.log(`Target Version:     ${targetVersionName}`);
    console.log(`Target VersionCode: ${targetVersionCode}`);
    console.log(`GitHub Tag:         ${targetTag}`);
    console.log(`GitHub Repository:  ${gitRepo.fullName}`);
    console.log(`Release Asset:      ${assetFileName}`);
    console.log(`Direct APK URL:     ${directApkUrl}`);
    console.log(`Backend URL:        ${backendBaseUrl}/api/app-update`);
    console.log(`Force Update:       ${isForceUpdate}`);
    console.log('Release Notes:');
    releaseNotes.forEach(note => console.log(`  - ${note}`));
    console.log('========================================\n');

    // Confirm before proceeding
    if (!autoConfirm && !isDryRun) {
      const confirm = (await askQuestion(rl, 'Proceed with release? (y/N): ')).trim().toLowerCase();
      if (confirm !== 'y') {
        console.log('\nRelease cancelled by user.\n');
        process.exit(0);
      }
    }

    rl.close();

    // 4. Verify GitHub Authentication (BEFORE building to save time)
    console.log('\n🔑 Step 1: Checking GitHub authentication...');
    const auth = checkGitHubAuth();
    if (!auth.authenticated) {
      console.error('\n❌ ERROR: GitHub authentication is required to create a release.');
      console.error('Please authenticate using either method:');
      console.error('  1. GitHub CLI:  gh auth login');
      console.error('  2. Environment: $env:GITHUB_TOKEN="your_personal_access_token"\n');
      process.exit(1);
    }
    console.log(`   Authenticated via: ${auth.method}`);

    // 5. Check if GitHub tag already exists
    console.log(`\n🏷️  Step 2: Checking if remote tag ${targetTag} already exists...`);
    const tagExists = checkRemoteTagExists(targetTag);
    if (tagExists) {
      console.error(`\n❌ ERROR: GitHub release/tag ${targetTag} already exists on origin.`);
      console.error('No release was overwritten. Aborting safely.\n');
      process.exit(1);
    }
    console.log(`   Tag ${targetTag} is available.`);

    // 6. Handle Dry-Run Mode
    if (isDryRun) {
      console.log('\n----------------------------------------');
      console.log('🧪 DRY RUN COMPLETE - PLANNED ACTIONS:');
      console.log('----------------------------------------');
      console.log(`1. Update ${gradlePath} to versionCode ${targetVersionCode}, versionName "${targetVersionName}"`);
      console.log('2. Execute: npm run build:apk');
      console.log(`3. Copy Cashly.apk -> release/${assetFileName}`);
      console.log('4. Compute SHA-256');
      console.log(`5. Create GitHub release ${targetTag} and upload release/${assetFileName}`);
      console.log(`6. Send POST to ${backendBaseUrl}/api/app-update with update metadata`);
      console.log('7. Verify with GET /api/app-update');
      console.log('----------------------------------------\n');
      return;
    }

    // 7. Update build.gradle
    console.log('\n📝 Step 3: Updating build.gradle version...');
    updateGradleVersion(targetVersionCode, targetVersionName);
    console.log(`   Updated to versionCode ${targetVersionCode}, versionName "${targetVersionName}"`);

    // 8. Build Release APK
    console.log('\n🔨 Step 4: Compiling signed Android Release APK...');
    try {
      execSync('npm run build:apk', {
        cwd: rootDir,
        stdio: 'inherit',
        env: process.env,
        shell: true
      });
    } catch (buildErr) {
      console.error('\n❌ ERROR: APK build failed.');
      console.error('Restoring previous build.gradle version...');
      restoreGradleVersion(current.originalContent);
      console.error('GitHub release was NOT created. Backend metadata was NOT updated.\n');
      process.exit(1);
    }

    // 9. Verify APK file and normalize to release/ directory
    console.log('\n📦 Step 5: Locating and verifying release APK...');
    const builtApkPath = path.join(rootDir, 'Cashly.apk');
    if (!fs.existsSync(builtApkPath)) {
      console.error(`\n❌ ERROR: Built APK not found at ${builtApkPath}`);
      restoreGradleVersion(current.originalContent);
      process.exit(1);
    }

    if (!fs.existsSync(releaseDir)) {
      fs.mkdirSync(releaseDir, { recursive: true });
    }

    const releaseApkPath = path.join(releaseDir, assetFileName);
    fs.copyFileSync(builtApkPath, releaseApkPath);

    const { size, sizeMb, sha256 } = calculateApkHash(releaseApkPath);
    if (size < 1024 * 1024) {
      console.error(`\n❌ ERROR: APK size (${sizeMb} MB) is unexpectedly small. Release aborted.`);
      restoreGradleVersion(current.originalContent);
      process.exit(1);
    }
    console.log(`   Release APK: ${releaseApkPath}`);
    console.log(`   Size:        ${sizeMb} MB (${size} bytes)`);
    console.log(`   SHA-256:     ${sha256}`);

    // 10. Create GitHub Release and Upload APK
    console.log(`\n🚀 Step 6: Creating GitHub Release ${targetTag} and uploading ${assetFileName}...`);
    const notesMarkdown = releaseNotes.map(n => `- ${n}`).join('\n');
    const releaseTitle = `Cashly ${targetTag}`;

    let githubSuccess = false;

    // Try GitHub CLI first if authenticated
    try {
      const ghEnv = { ...process.env };
      if (auth.token) {
        ghEnv.GH_TOKEN = auth.token;
        ghEnv.GITHUB_TOKEN = auth.token;
      }

      const notesFile = path.join(releaseDir, `notes-${targetVersionName}.txt`);
      fs.writeFileSync(notesFile, notesMarkdown, 'utf8');

      const ghCmd = `gh release create "${targetTag}" "${releaseApkPath}" --title "${releaseTitle}" --notes-file "${notesFile}"`;
      execSync(ghCmd, {
        cwd: rootDir,
        stdio: 'inherit',
        env: ghEnv,
        shell: true
      });

      try { fs.unlinkSync(notesFile); } catch (e) {}
      githubSuccess = true;
      console.log(`   GitHub Release ${targetTag} published successfully via GitHub CLI!`);
    } catch (ghErr) {
      if (auth.token) {
        console.log('   GitHub CLI attempt failed or not configured, trying GitHub REST API fallback...');
        try {
          await createReleaseViaGitHubApi(
            gitRepo.owner,
            gitRepo.repo,
            targetTag,
            releaseTitle,
            notesMarkdown,
            releaseApkPath,
            auth.token
          );
          githubSuccess = true;
          console.log(`   GitHub Release ${targetTag} published successfully via GitHub REST API!`);
        } catch (apiErr) {
          console.error('\n❌ ERROR: GitHub REST API fallback failed:', apiErr.message);
        }
      } else {
        console.error('\n❌ ERROR: GitHub CLI release creation failed:', ghErr.message);
      }
    }

    if (!githubSuccess) {
      console.error('\n❌ ERROR: GitHub release creation or APK upload failed.');
      console.error('Backend update was NOT performed.\n');
      process.exit(1);
    }

    // 11. Update Backend Metadata on Render
    console.log(`\n📡 Step 7: Publishing update metadata to backend (${backendBaseUrl}/api/app-update)...`);
    const updatePayload = buildUpdateMetadata({
      latestVersion: targetVersionName,
      versionCode: targetVersionCode,
      apkUrl: directApkUrl,
      sha256,
      releaseNotes,
      forceUpdate: isForceUpdate
    });

    let backendSuccess = false;
    try {
      const postRes = await httpsJsonRequest(
        `${backendBaseUrl}/api/app-update`,
        'POST',
        updatePayload
      );

      if (postRes.statusCode >= 200 && postRes.statusCode < 300 && postRes.data.success) {
        backendSuccess = true;
        console.log('   Backend metadata updated successfully!');
      } else {
        console.warn(`   Backend returned HTTP ${postRes.statusCode}:`, postRes.data);
      }
    } catch (postErr) {
      console.warn('   Failed to communicate with backend:', postErr.message);
    }

    if (!backendSuccess) {
      console.error('\n⚠️  WARNING: GitHub release was created, but Backend metadata update FAILED.');
      console.error('Do NOT create another release automatically.');
      console.error('\nPlease manually register this release metadata with:');
      console.error(`curl -X POST ${backendBaseUrl}/api/app-update \\`);
      console.error('     -H "Content-Type: application/json" \\');
      console.error(`     -d '${JSON.stringify(updatePayload)}'\n`);
      process.exit(1);
    }

    // 12. Verification check against GET /api/app-update
    console.log('\n🔍 Step 8: Verifying updated metadata via GET /api/app-update...');
    try {
      const getRes = await httpsJsonRequest(`${backendBaseUrl}/api/app-update`, 'GET');
      if (
        getRes.statusCode === 200 &&
        parseInt(getRes.data.versionCode, 10) === targetVersionCode &&
        getRes.data.latestVersion === targetVersionName
      ) {
        console.log('   Verification verified! Backend is broadcasting the new version.');
      } else {
        console.warn('   Notice: Backend responded but values did not match expectation:', getRes.data);
      }
    } catch (getErr) {
      console.warn('   Notice: Verification check timed out or failed, but POST succeeded:', getErr.message);
    }

    // 13. Final Success Output (Section 23)
    console.log('\n========================================');
    console.log('       CASHLY RELEASE SUCCESSFUL');
    console.log('========================================');
    console.log(`Version:          ${targetVersionName}`);
    console.log(`Version Code:     ${targetVersionCode}`);
    console.log(`APK:              ${assetFileName}`);
    console.log(`SHA-256:          ${sha256}`);
    console.log(`GitHub Release:   ${targetTag}`);
    console.log(`APK URL:          ${directApkUrl}`);
    console.log('Backend:          Updated successfully');
    console.log(`Update endpoint:  GET ${backendBaseUrl}/api/app-update`);
    console.log("Father's phone:   Ready to receive update");
    console.log('========================================\n');

  } catch (err) {
    rl.close();
    console.error('\n❌ Unexpected error during release:', err.message);
    process.exit(1);
  }
}

run();
