/**
 * FocusOrb Background v8
 * 
 * KEY FIXES over v7:
 * 1. chrome.tabs.onRemoved → clear all dedup entries for closed tab
 *    (fixes: manually closing YouTube then reopening it = not re-checked)
 * 2. onActivated bypasses dedup with force flag — switching back to a tab
 *    always re-checks, regardless of 8s window
 * 3. Dedup window kept at 8s only for same-session rapid navigation
 */

const BACKEND = "http://localhost:8000";

const SKIP = ["chrome://", "chrome-extension://", "about:", "devtools://", "data:", "file://"];

// ── PER-DOMAIN ALLOW COOLDOWNS ────────────────────────────────────────────
const domainCooldowns = {};

function getDomain(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}
function isDomainAllowed(url) {
  const exp = domainCooldowns[getDomain(url)];
  return exp && Date.now() < exp;
}
function setDomainAllowed(url, ms) {
  const d = getDomain(url);
  domainCooldowns[d] = Date.now() + ms;
  console.log(`[FocusOrb] Domain allowed ${ms/60000}min: ${d}`);
}
function clearDomainCooldown(url) {
  delete domainCooldowns[getDomain(url)];
}

// ── DEDUP: same tab+url within 8s → skip ─────────────────────────────────
const recentChecks = {};

function isDupe(tabId, url) {
  const key = `${tabId}::${url}`;
  const last = recentChecks[key];
  if (last && Date.now() - last < 8000) return true;
  recentChecks[key] = Date.now();
  // Prune old entries
  const cutoff = Date.now() - 60000;
  for (const k of Object.keys(recentChecks)) if (recentChecks[k] < cutoff) delete recentChecks[k];
  return false;
}

function clearDedup(tabId, url) {
  delete recentChecks[`${tabId}::${url}`];
}

// FIX 1: When any tab is closed (manually or by extension), clear its dedup entries.
// This ensures re-opening the same site always triggers a fresh check.
chrome.tabs.onRemoved.addListener((tabId) => {
  for (const key of Object.keys(recentChecks)) {
    if (key.startsWith(`${tabId}::`)) {
      delete recentChecks[key];
      console.log(`[FocusOrb] Cleared dedup for closed tab ${tabId}`);
    }
  }
});

// ── CORE CHECK ────────────────────────────────────────────────────────────
// force=true skips dedup (used by onActivated so switching back to a tab always checks)
async function checkAndIntercept(tabId, url, title, force = false) {
  if (!url || SKIP.some(p => url.startsWith(p))) return;
  if (!force && isDupe(tabId, url)) return;

  // If forced (tab switch), still update the dedup timestamp to prevent
  // the next automatic check from firing within 8s
  if (force) {
    recentChecks[`${tabId}::${url}`] = Date.now();
  }

  const { sessionActive, task, globalBreakUntil } = await chrome.storage.local.get(
    ["sessionActive", "task", "globalBreakUntil"]
  );
  if (!sessionActive || !task) return;
  if (globalBreakUntil && Date.now() < globalBreakUntil) return;
  if (isDomainAllowed(url)) return;

  console.log(`[FocusOrb] Checking: ${getDomain(url)} | task: "${task}"${force ? " (forced)" : ""}`);

  try {
    const res = await fetch(`${BACKEND}/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, title: title || url, task }),
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) { console.log(`[FocusOrb] /check returned ${res.status}`); return; }
    const result = await res.json();

    console.log(`[FocusOrb] ${result.is_distraction ? "🚫 DISTRACTION" : "✅ OK"}: ${getDomain(url)} — ${result.reason}`);

    if (result.is_distraction) {
      await triggerOverlay(tabId, url, result.reason, task);
    }
  } catch (e) {
    console.log(`[FocusOrb] /check error: ${e.message}`);
  }
}

// ── TRIGGER OVERLAY ───────────────────────────────────────────────────────
async function triggerOverlay(tabId, url, reason, task) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "SHOW_OVERLAY", url, reason, task });
  } catch (e) {
    console.log(`[FocusOrb] sendMessage failed (${e.message}), retrying in 1s...`);
    setTimeout(async () => {
      try {
        await chrome.tabs.sendMessage(tabId, { type: "SHOW_OVERLAY", url, reason, task });
      } catch (e2) {
        console.log(`[FocusOrb] Retry also failed: ${e2.message}`);
      }
    }, 1000);
  }
}

// ── NAV: onCompleted = page loaded, content script ready ──────────────────
chrome.webNavigation.onCompleted.addListener(async (d) => {
  if (d.frameId !== 0) return;
  try {
    const tab = await chrome.tabs.get(d.tabId);
    checkAndIntercept(d.tabId, d.url, tab.title);
  } catch {
    checkAndIntercept(d.tabId, d.url, "");
  }
});

// SPA navigation (YouTube video clicks, Twitter, Reddit)
chrome.webNavigation.onHistoryStateUpdated.addListener(async (d) => {
  if (d.frameId !== 0) return;
  await new Promise(r => setTimeout(r, 800));
  try {
    const tab = await chrome.tabs.get(d.tabId);
    checkAndIntercept(d.tabId, d.url, tab.title);
  } catch {
    checkAndIntercept(d.tabId, d.url, "");
  }
});

// FIX 2: Tab switch — force=true bypasses dedup so switching back always re-checks
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const { sessionActive } = await chrome.storage.local.get("sessionActive");
  if (!sessionActive) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.url && tab.status === "complete") {
      checkAndIntercept(tabId, tab.url, tab.title, true); // force=true
    }
  } catch {}
});

// ── SCAN ALL OPEN TABS ────────────────────────────────────────────────────
async function scanAllOpenTabs() {
  const tabs = await chrome.tabs.query({ status: "complete" });
  console.log(`[FocusOrb] Scanning ${tabs.length} open tabs on session start`);
  for (const tab of tabs) {
    if (tab.url && tab.id && !SKIP.some(p => tab.url.startsWith(p))) {
      await new Promise(r => setTimeout(r, 300));
      checkAndIntercept(tab.id, tab.url, tab.title, true); // force=true for initial scan
    }
  }
}

// ── SCREENSHOT MONITORING ─────────────────────────────────────────────────
let ssTimer = null;

async function runScreenshotCheck() {
  const { sessionActive, task, globalBreakUntil } = await chrome.storage.local.get(
    ["sessionActive", "task", "globalBreakUntil"]
  );
  if (!sessionActive || !task) return;
  if (globalBreakUntil && Date.now() < globalBreakUntil) return;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url || SKIP.some(p => tab.url.startsWith(p))) return;
    if (isDomainAllowed(tab.url)) return;

    console.log(`[FocusOrb] 📸 Screenshot check on ${getDomain(tab.url)}`);
    const dataUrl = await chrome.tabs.captureVisibleTab(null, { format: "jpeg", quality: 50 });
    const b64 = dataUrl.split(",")[1];

    const res = await fetch(`${BACKEND}/screenshot_check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ screenshot_b64: b64, task, url: tab.url, title: tab.title || "" }),
      signal: AbortSignal.timeout(12000)
    });
    if (!res.ok) { console.log(`[FocusOrb] /screenshot_check ${res.status}`); return; }
    const result = await res.json();

    console.log(`[FocusOrb] Screenshot: ${result.is_distraction ? "🚫" : "✅"} ${result.reason}`);
    if (result.is_distraction) await triggerOverlay(tab.id, tab.url, result.reason, task);
  } catch (e) {
    console.log(`[FocusOrb] screenshot error: ${e.message}`);
  }
}

function startScreenshots() {
  if (ssTimer) return;
  setTimeout(runScreenshotCheck, 8000);
  ssTimer = setInterval(runScreenshotCheck, 30000);
  console.log("[FocusOrb] Screenshot monitoring started");
}
function stopScreenshots() {
  clearInterval(ssTimer);
  ssTimer = null;
}

// ── MESSAGE HANDLER ───────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  if (msg.type === "SESSION_STARTED") {
    Object.keys(domainCooldowns).forEach(k => delete domainCooldowns[k]);
    Object.keys(recentChecks).forEach(k => delete recentChecks[k]); // clear ALL dedup on session start
    chrome.storage.local.set({ globalBreakUntil: null });
    scanAllOpenTabs();
    startScreenshots();
    console.log("[FocusOrb] Session started");
    return;
  }

  if (msg.type === "SESSION_ENDED") {
    stopScreenshots();
    chrome.storage.local.set({ globalBreakUntil: null });
    console.log("[FocusOrb] Session ended");
    return;
  }

  if (msg.type === "CLOSE_THIS_TAB") {
    const tabId = sender.tab?.id;
    const url = sender.tab?.url || msg.url || "";
    if (tabId) {
      clearDedup(tabId, url);
      clearDomainCooldown(url);
      chrome.tabs.remove(tabId);
    }
    return;
  }

  if (msg.type === "EVALUATE_EXCUSE") {
    const tabId = sender.tab?.id;
    const tabUrl = msg.url;

    fetch(`${BACKEND}/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ excuse: msg.excuse, url: tabUrl, task: msg.task }),
      signal: AbortSignal.timeout(12000)
    })
    .then(r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then(result => {
      console.log(`[FocusOrb] Evaluated: ${result.tool} — "${result.reply}"`);

      if (result.tool === "allow_site") {
        setDomainAllowed(tabUrl, 10 * 60 * 1000);
        chrome.tabs.sendMessage(tabId, { type: "HIDE_OVERLAY" }).catch(() => {});

      } else if (result.tool === "grant_break") {
        const mins = Math.min(result.args?.minutes || 5, 15);
        chrome.storage.local.set({ globalBreakUntil: Date.now() + mins * 60 * 1000 });
        chrome.tabs.sendMessage(tabId, { type: "HIDE_OVERLAY" }).catch(() => {});

      } else if (result.tool === "close_tab") {
        clearDedup(tabId, tabUrl);
        clearDomainCooldown(tabUrl);
        setTimeout(() => chrome.tabs.remove(tabId), 1400);
      }

      sendResponse(result);
    })
    .catch(err => {
      console.log("[FocusOrb] /evaluate error:", err.message);
      sendResponse({ tool: "send_warning", reply: "server's offline 😬 is it running? check your terminal" });
    });
    return true;
  }
});
