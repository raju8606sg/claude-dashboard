import { test, expect } from '@playwright/test';
import { execSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const CHROME_BIN     = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const USAGE_URL      = 'https://claude.ai/settings/usage';
const OUTPUT_JSON    = path.join(__dirname, '../../src/main/resources/static/usage-data.json');
const PROGRESS_JSON  = path.join(__dirname, '../scrape-progress.json');
const PROFILES_FILE  = path.join(__dirname, '../profiles.json');

// ─── Load profiles from profiles.json ──────────────────────────────────────
const PROFILES: { id: number; name: string; dir: string; email: string }[] =
  JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8'));

console.log(`\nLoaded ${PROFILES.length} profiles from profiles.json`);
PROFILES.forEach(p => console.log(`  [${String(p.id).padStart(2)}] ${p.name.padEnd(25)} (${p.dir})`));

// Collect results — written incrementally after each profile
const results: any[] = [];

// ─── Write scrape progress file (for /api/scrape/status) ───────────────────
function writeProgress(current: string | null, running: boolean): void {
  const progress = {
    running,
    current,
    done:  results.length,
    total: PROFILES.length,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(PROGRESS_JSON, JSON.stringify(progress, null, 2));
}

// ─── Save one profile result to the DB via REST API ────────────────────────
function saveProfileToDb(account: any): void {
  const tmpFile = `/tmp/claude_account_${Date.now()}.json`;
  fs.writeFileSync(tmpFile, JSON.stringify(account));
  try {
    execSync(
      `curl -s -X POST http://localhost:8080/api/usage/account ` +
      `-H 'Content-Type: application/json' -d @${tmpFile}`,
      { stdio: 'pipe' }
    );
  } catch (e) {
    console.log(`  ⚠️  DB save failed: ${e}`);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

// ─── Ensure AppleScript JS execution is enabled in the Chrome profile ───────
function enableAppleScriptJs(profileDir: string): void {
  const prefPath = path.join(
    process.env.HOME!,
    'Library/Application Support/Google/Chrome',
    profileDir,
    'Preferences',
  );
  try {
    const prefs = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
    if (!prefs.browser?.allow_javascript_apple_events) {
      prefs.browser = prefs.browser ?? {};
      prefs.browser.allow_javascript_apple_events = true;
      fs.writeFileSync(prefPath, JSON.stringify(prefs));
    }
  } catch { /* profile may not exist yet */ }
}

// ─── Open Chrome profile and navigate to usage page (off-screen, invisible) ─
function openProfileAndWait(profileDir: string): void {
  enableAppleScriptJs(profileDir);
  try { execSync('pkill -9 -f "Google Chrome"', { stdio: 'ignore' }); } catch {}
  execSync('sleep 2');

  spawn(CHROME_BIN, [
    `--profile-directory=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-position=9999,9999',
    '--window-size=1280,800',
    USAGE_URL,
  ], { detached: true, stdio: 'ignore' }).unref();

  execSync('sleep 20'); // wait for Chrome and the page to fully load
}

// ─── Read the usage page text by finding the tab by URL ─────────────────────
function readClaudeTabText(): string {
  const script = `
    tell application "Google Chrome"
      repeat with w in windows
        repeat with t in tabs of w
          if URL of t contains "claude.ai/settings/usage" then
            return execute t javascript "document.body.innerText"
          end if
        end repeat
      end repeat
      return ""
    end tell
  `.trim();
  try {
    return execSync(`osascript << 'APPLESCRIPT'\n${script}\nAPPLESCRIPT`, { encoding: 'utf8' });
  } catch { return ''; }
}

// ─── Kickstart session by opening claude.ai/new and sending a message ────────
function kickstartSession(profileDir: string, name: string): void {
  console.log(`  ⚡ Session is 0% — kickstarting via claude.ai/new`);

  try { execSync('pkill -9 -f "Google Chrome"', { stdio: 'ignore' }); } catch {}
  execSync('sleep 2');

  spawn(CHROME_BIN, [
    `--profile-directory=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    'https://claude.ai/new',
  ], { detached: true, stdio: 'ignore' }).unref();

  execSync('sleep 20'); // wait for page to fully load

  // Use System Events to type directly — cursor is already in the chat box
  try {
    execSync(`osascript -e '
      tell application "Google Chrome" to activate
      delay 1
      tell application "System Events"
        keystroke "what is the current time?"
        delay 1.5
        key code 36
      end tell
    '`, { encoding: 'utf8' });

    console.log(`  ✉  Message typed & submitted — waiting for response…`);
    execSync('sleep 15'); // wait for Claude to respond
    console.log(`  ✅ Session kickstarted for ${name}`);
  } catch (e) {
    console.log(`  ⚠️  Kickstart failed: ${e}`);
  }
}

// ─── Parsers ───────────────────────────────────────────────────────────────
function parsePct(str: string): number {
  const m = str.match(/(\d+)%/);
  return m ? parseInt(m[1]) : 0;
}

function formatReset(str: string): string {
  if (!str || str === 'N/A') return '—';
  const inMatch = str.match(/(\d+)\s*hr[s]?\s*(\d+)?\s*min[s]?/i);
  if (inMatch) return `${inMatch[1]}h ${inMatch[2] ?? '0'}m`;
  const dayMatch = str.match(/[Rr]esets?\s+(.+)/);
  if (dayMatch) return dayMatch[1].trim();
  return str;
}

function parseUsage(text: string) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);

  const after = (keyword: string, n = 1): string => {
    const i = lines.findIndex(l => l.toLowerCase().includes(keyword.toLowerCase()));
    return i !== -1 && lines[i + n] ? lines[i + n] : 'N/A';
  };

  const sessionPctRaw   = after('Current session', 2);
  const sessionResetRaw = after('Current session', 1);
  const weeklyPctRaw    = after('All models', 2);
  const weeklyResetRaw  = after('All models', 1);
  const sonnetPctRaw    = after('Sonnet only', 2);
  const sonnetResetRaw  = after('Sonnet only', 1);

  const sessionPct = parsePct(sessionPctRaw);
  const weeklyPct  = parsePct(weeklyPctRaw);
  const sonnetPct  = parsePct(sonnetPctRaw);

  const status = (() => {
    const worst = Math.max(sessionPct, weeklyPct);
    if (worst >= 90) return 'critical';
    if (worst >= 60) return 'warning';
    return 'healthy';
  })();

  return {
    sessionPct,
    sessionReset: formatReset(sessionResetRaw),
    weeklyPct,
    weeklyReset:  formatReset(weeklyResetRaw),
    sonnetPct,
    sonnetReset:  formatReset(sonnetResetRaw),
    status,
    lastSeen: 'just now',
  };
}

function icon(pct: number): string {
  if (pct >= 90) return '🔴';
  if (pct >= 60) return '🟡';
  return '🟢';
}

function printUsage(name: string, d: ReturnType<typeof parseUsage>): void {
  const line = '─'.repeat(56);
  console.log(`\n${line}`);
  console.log(`  Account  : ${name}`);
  console.log(line);
  console.log(`  Session  : ${icon(d.sessionPct)} ${String(d.sessionPct + '%').padEnd(12)}  ${d.sessionReset}`);
  console.log(`  Weekly   : ${icon(d.weeklyPct)}  ${String(d.weeklyPct  + '%').padEnd(12)}  ${d.weeklyReset}`);
  console.log(`  Sonnet   : ${icon(d.sonnetPct)}  ${String(d.sonnetPct  + '%').padEnd(12)}  ${d.sonnetReset}`);
  console.log(`  Status   : ${d.status.toUpperCase()}`);
  console.log(line);
}

// ─── All profiles in ONE serial describe so results[] is never reset ────────
// (Multiple test.describe.serial blocks would each get their own module scope
//  in separate Playwright workers, losing accumulated results.)
test.describe.serial('All profiles', () => {

  test.afterAll(() => {
    writeProgress(null, false); // mark scrape finished
    console.log(`\n✅ Usage data saved → ${OUTPUT_JSON}`);
    console.log(`   ${results.length} accounts written`);
  });

  for (const profile of PROFILES) {
    test(`[${String(profile.id).padStart(2)}] ${profile.name}`, async () => {
      console.log(`\n[${profile.id}/${PROFILES.length}] ${profile.name} (${profile.dir})`);

      // ── Signal this profile is now in progress ────────────────────────
      writeProgress(profile.name, true);

      openProfileAndWait(profile.dir);
      const pageText = readClaudeTabText().trim();

      // Never use expect() inside serial describe — a throw stops all remaining profiles.
      // Handle every error case gracefully so the run continues.
      if (pageText.length <= 50) {
        console.log(`  ✗ Could not read page (got ${pageText.length} chars) — needs login or tab not found`);
        const acc = { id: profile.id, name: profile.name, status: 'needs_login', lastSeen: 'just now' };
        results.push(acc);
        saveProfileToDb(acc);
        writeProgress(null, true);
        return;
      }

      if (/service disruption|return soon/i.test(pageText)) {
        console.log(`  ✗ Claude.ai is temporarily down`);
        const acc = { id: profile.id, name: profile.name, status: 'error', lastSeen: 'just now' };
        results.push(acc);
        saveProfileToDb(acc);
        writeProgress(null, true);
        return;
      }

      if (!pageText.toLowerCase().includes('usage')) {
        console.log(`  ✗ Unexpected page — needs login`);
        const acc = { id: profile.id, name: profile.name, status: 'needs_login', lastSeen: 'just now' };
        results.push(acc);
        saveProfileToDb(acc);
        writeProgress(null, true);
        return;
      }

      const data = parseUsage(pageText);
      printUsage(profile.name, data);

      // If session hasn't started, kickstart it by sending a message
      if (data.sessionPct === 0) {
        kickstartSession(profile.dir, profile.name);
      }

      const acc = { id: profile.id, name: profile.name, ...data };
      results.push(acc);
      saveProfileToDb(acc);          // ← saved to DB immediately
      writeProgress(null, true);     // ← progress file updated
    });
  }

});
