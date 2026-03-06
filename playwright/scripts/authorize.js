#!/usr/bin/env node
/**
 * authorize.js <profileDir> <authUrl>
 *
 * Fully automated OAuth flow:
 * 1. Opens Chrome with the chosen profile at the auth URL (does NOT kill Chrome)
 * 2. Finds the right tab by URL via AppleScript
 * 3. Auto-clicks the Authorize/Allow button on the OAuth consent page
 * 4. Polls until the tab redirects to the success page
 * 5. Extracts and returns the token/code as JSON
 */

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs   = require('fs');

const CHROME_BIN    = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SUCCESS_PATHS = ['/oauth/code/success', '/oauth/code/callback'];
const POLL_INTERVAL = 3000;   // ms between polls
const MAX_WAIT_MS   = 60000;  // 60s max

const [,, profileDir, rawAuthUrl] = process.argv;

if (!profileDir || !rawAuthUrl) {
  console.log(JSON.stringify({ error: 'Usage: authorize.js <profileDir> <authUrl>' }));
  process.exit(1);
}

// Strip all whitespace/newlines injected by terminal word-wrap when copying long URLs
const authUrl = rawAuthUrl.replace(/\s+/g, '');

function enableAppleScriptJs(dir) {
  const prefPath = path.join(
    process.env.HOME,
    'Library/Application Support/Google/Chrome',
    dir,
    'Preferences'
  );
  try {
    const prefs = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
    if (!prefs.browser?.allow_javascript_apple_events) {
      prefs.browser = prefs.browser ?? {};
      prefs.browser.allow_javascript_apple_events = true;
      fs.writeFileSync(prefPath, JSON.stringify(prefs));
    }
  } catch {}
}

function sleep(ms) {
  execSync(`sleep ${ms / 1000}`);
}

// Run AppleScript and return stdout
function appleScript(script) {
  try {
    return execSync(`osascript -e '${script}'`, { encoding: 'utf8' }).trim();
  } catch (e) {
    return '';
  }
}

// Execute JS in a specific tab identified by its URL pattern.
// Writes JS to a temp file so AppleScript reads it with "do shell script cat"
// — this completely avoids AppleScript string-escaping issues.
function execJsInTab(urlPattern, js) {
  const tmpFile = `/tmp/oauth_js_${Date.now()}.js`;
  fs.writeFileSync(tmpFile, js);
  const script = `
    tell application "Google Chrome"
      set jsCode to (do shell script "cat ${tmpFile}")
      repeat with w in windows
        repeat with t in tabs of w
          if URL of t contains "${urlPattern}" then
            return execute t javascript jsCode
          end if
        end repeat
      end repeat
      return ""
    end tell
  `.trim();
  try {
    return execSync(`osascript << 'APPLESCRIPT'\n${script}\nAPPLESCRIPT`, { encoding: 'utf8' }).trim();
  } catch { return ''; } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

// Get URL of the tab that matches a URL pattern
function getTabUrl(urlPattern) {
  const script = `
    tell application "Google Chrome"
      repeat with w in windows
        repeat with t in tabs of w
          if URL of t contains "${urlPattern}" then
            return URL of t
          end if
        end repeat
      end repeat
      return ""
    end tell
  `.trim();
  try {
    return execSync(`osascript << 'APPLESCRIPT'\n${script}\nAPPLESCRIPT`, { encoding: 'utf8' }).trim();
  } catch { return ''; }
}

// Get URL of tab that matches any of the success patterns
function findSuccessTabUrl() {
  const script = `
    tell application "Google Chrome"
      repeat with w in windows
        repeat with t in tabs of w
          set tabUrl to URL of t
          if tabUrl contains "/oauth/code/success" or tabUrl contains "/oauth/code/callback" then
            return tabUrl
          end if
        end repeat
      end repeat
      return ""
    end tell
  `.trim();
  try {
    return execSync(`osascript << 'APPLESCRIPT'\n${script}\nAPPLESCRIPT`, { encoding: 'utf8' }).trim();
  } catch { return ''; }
}

// Get the auth code from the success tab.
// document.body.innerText does NOT include <input> values, so we explicitly
// read the first input element's value to capture the full code (incl. # part).
function getSuccessPageText() {
  const js = `(function(){
    var inp = document.querySelector('input[type="text"],input[readonly],textarea,input');
    if (inp && inp.value && inp.value.length > 20) return inp.value;
    return document.body.innerText;
  })()`;
  const tmpFile = `/tmp/oauth_pagetext_${Date.now()}.js`;
  fs.writeFileSync(tmpFile, js);
  const script = `
    tell application "Google Chrome"
      set jsCode to (do shell script "cat ${tmpFile}")
      repeat with w in windows
        repeat with t in tabs of w
          set tabUrl to URL of t
          if tabUrl contains "/oauth/code/success" or tabUrl contains "/oauth/code/callback" then
            return execute t javascript jsCode
          end if
        end repeat
      end repeat
      return ""
    end tell
  `.trim();
  try {
    return execSync(`osascript << 'APPLESCRIPT'\n${script}\nAPPLESCRIPT`, { encoding: 'utf8' }).trim();
  } catch { return ''; } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

function extractToken(pageText, finalUrl) {
  // 1. Claude OAuth auth code: base64part#base64part
  // Check page text FIRST — getSuccessPageText() now reads the <input> value
  // which contains the full code including the # part.
  const hashCodeMatch = pageText.match(/([a-zA-Z0-9\-_]{20,}#[a-zA-Z0-9\-_]{20,})/);
  if (hashCodeMatch) return hashCodeMatch[1];

  // 2. URL query param: ?code=... combined with URL fragment (fallback)
  // URL parsing strips the # fragment from the query param value, so combine both.
  try {
    const u = new URL(finalUrl);
    for (const key of ['code', 'token', 'access_token']) {
      const val = u.searchParams.get(key);
      if (val && val.length > 10) {
        const fragment = u.hash ? u.hash.slice(1) : '';
        return fragment ? `${val}#${fragment}` : val;
      }
    }
  } catch {}

  // 3. sk-ant-oa... OAuth token
  const oaMatch = pageText.match(/sk-ant-oa[a-zA-Z0-9\-_]{20,}/);
  if (oaMatch) return oaMatch[0];

  // 4. sk-ant-... API key
  const skMatch = pageText.match(/sk-ant-[a-zA-Z0-9\-_]{20,}/);
  if (skMatch) return skMatch[0];

  // 5. Code label followed by value (including # in value)
  const labelMatch = pageText.match(/(?:code|token|key)\s*[:\n]\s*([a-zA-Z0-9\-_\.#]{20,})/i);
  if (labelMatch) return labelMatch[1].trim();

  // 6. Any long token-like string
  const longMatch = pageText.match(/([a-zA-Z0-9\-_]{40,})/);
  if (longMatch) return longMatch[1];

  // 7. Return full page text as fallback
  return pageText.trim().slice(0, 2000);
}

// JS to auto-click the Authorize/Allow button on the OAuth consent page
const CLICK_AUTHORIZE_JS = `
(function() {
  const candidates = [
    ...document.querySelectorAll('button, [role="button"], input[type="submit"]')
  ];
  const btn = candidates.find(b => {
    const text = (b.innerText || b.value || b.getAttribute('aria-label') || '').toLowerCase();
    return text.includes('allow') || text.includes('authoriz') ||
           text.includes('approve') || text.includes('accept') ||
           text.includes('continue') || text.includes('confirm') ||
           text.includes('grant') || text.includes('yes');
  }) || candidates.find(b => b.type === 'submit');

  if (btn) {
    btn.click();
    return 'clicked: ' + (btn.innerText || btn.value || 'button');
  }
  return 'no button found — buttons on page: ' + candidates.map(b => b.innerText || b.value).join(' | ');
})()
`.replace(/\n/g, ' ');

try {
  // ── Step 1: Enable AppleScript JS, open new Chrome window (NO pkill) ──────
  enableAppleScriptJs(profileDir);

  process.stderr.write(`[authorize] Opening Chrome → profile: ${profileDir}\n`);

  // Open as a NEW window placed far off-screen so it's invisible to the user.
  // Chrome still runs normally (AppleScript JS execution works), just not visible.
  spawn(CHROME_BIN, [
    `--profile-directory=${profileDir}`,
    '--new-window',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-position=9999,9999',
    '--window-size=1280,800',
    authUrl,
  ], { detached: true, stdio: 'ignore' }).unref();

  sleep(15000); // wait for Chrome to open and page to load

  // ── Step 2: Find the OAuth tab and click the Authorize button ─────────────
  // Retry up to 4 times (3s apart) in case the page is still rendering
  let clickResult = '';
  for (let attempt = 1; attempt <= 4; attempt++) {
    process.stderr.write(`[authorize] Click attempt ${attempt}/4 on oauth/authorize tab...\n`);
    clickResult = execJsInTab('oauth/authorize', CLICK_AUTHORIZE_JS);
    process.stderr.write(`[authorize] Click result: ${clickResult}\n`);
    if (clickResult && clickResult.startsWith('clicked')) break;
    sleep(3000);
  }

  if (!clickResult || !clickResult.startsWith('clicked')) {
    // Last-resort fallback: write JS to file and run it in the front window tab
    process.stderr.write(`[authorize] Fallback: trying active tab of front window\n`);
    const tmpFallback = `/tmp/oauth_fallback_${Date.now()}.js`;
    fs.writeFileSync(tmpFallback, CLICK_AUTHORIZE_JS);
    const fbScript = `
      tell application "Google Chrome"
        set jsCode to (do shell script "cat ${tmpFallback}")
        return execute active tab of front window javascript jsCode
      end tell
    `.trim();
    try {
      const fbResult = execSync(`osascript << 'APPLESCRIPT'\n${fbScript}\nAPPLESCRIPT`, { encoding: 'utf8' }).trim();
      process.stderr.write(`[authorize] Fallback result: ${fbResult}\n`);
    } catch {}
    try { fs.unlinkSync(tmpFallback); } catch {}
  }

  // ── Step 3: Poll for success page redirect ────────────────────────────────
  process.stderr.write(`[authorize] Waiting for OAuth success redirect...\n`);
  const deadline = Date.now() + MAX_WAIT_MS;
  let successUrl = '';

  while (Date.now() < deadline) {
    sleep(POLL_INTERVAL);
    successUrl = findSuccessTabUrl();
    if (successUrl) {
      process.stderr.write(`[authorize] ✅ Success URL: ${successUrl}\n`);
      break;
    }
    process.stderr.write(`[authorize] Still waiting... (${Math.round((deadline - Date.now()) / 1000)}s left)\n`);
  }

  if (!successUrl) {
    console.log(JSON.stringify({ error: 'Timed out waiting for OAuth redirect. The authorize button may not have been found or clicked.' }));
    process.exit(1);
  }

  // ── Step 4: Read token from the success page ──────────────────────────────
  sleep(2000);
  const pageText = getSuccessPageText();
  process.stderr.write(`[authorize] Success page text (first 400):\n${pageText.slice(0, 400)}\n`);

  const token = extractToken(pageText, successUrl);
  process.stderr.write(`[authorize] Extracted token (first 80): ${token.slice(0, 80)}\n`);

  // ── Step 5: Close the off-screen Chrome window we opened ──────────────────
  const closeScript = `
    tell application "Google Chrome"
      repeat with w in windows
        repeat with t in tabs of w
          set tabUrl to URL of t
          if tabUrl contains "/oauth/code/success" or tabUrl contains "/oauth/code/callback" or tabUrl contains "oauth/authorize" then
            close w
            exit repeat
          end if
        end repeat
      end repeat
    end tell
  `.trim();
  try {
    execSync(`osascript << 'APPLESCRIPT'\n${closeScript}\nAPPLESCRIPT`);
    process.stderr.write(`[authorize] Closed the OAuth Chrome window\n`);
  } catch {}

  console.log(JSON.stringify({ token, finalUrl: successUrl, profileDir }));

} catch (err) {
  process.stderr.write(`[authorize] ERROR: ${err.message}\n`);
  console.log(JSON.stringify({ error: err.message }));
  process.exit(1);
}
