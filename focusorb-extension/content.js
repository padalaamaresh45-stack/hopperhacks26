/**
 * FocusOrb Content Script v7
 * 
 * KEY FIXES:
 * 1. Never use module-level `overlayEl` variable — always query DOM directly
 *    (fixes "Cannot read classList of null" when injected twice)
 * 2. Guard `chrome.runtime` calls with try/catch for "Extension context invalidated"
 * 3. Check if overlay already exists before building (idempotent)
 * 4. Message send timeout so "Thinking..." never hangs forever
 */

// ── ONLY inject once per page ────────────────────────────────────────────────
if (window.__focusorbInjected) {
  // Already here — just re-register the message listener in case it was lost
  console.log("[FocusOrb] Content script already injected, skipping rebuild");
} else {
  window.__focusorbInjected = true;
  initFocusOrb();
}

function initFocusOrb() {
  const BACKEND = "http://localhost:8000";
  let timerInterval = null;
  let currentUrl = null;
  let currentTask = null;
  let remaining = 15;
  const TOTAL = 15;
  let sending = false; // prevent double-sends

  // ── HELPERS: always read from DOM, never trust a cached variable ──────────
  function getOverlay() { return document.getElementById("focusorb-overlay"); }
  function getEl(id) { return document.getElementById(id); }

  // ── BUILD OVERLAY (idempotent) ─────────────────────────────────────────────
  function buildOverlay() {
    if (getOverlay()) return; // already exists
    const el = document.createElement("div");
    el.id = "focusorb-overlay";
    el.innerHTML = `
      <div id="fo-top">
        <div id="fo-orb"></div>
        <div id="fo-brand">FocusOrb</div>
        <div id="fo-task-label"></div>
        <div id="fo-x">✕</div>
      </div>
      <div id="fo-body">
        <div id="fo-msg"></div>
        <div id="fo-timer-row">
          <span id="fo-tnum">15</span>
          <div id="fo-tbar-bg"><div id="fo-tbar"></div></div>
        </div>
        <div id="fo-log"></div>
        <div id="fo-row">
          <input id="fo-in" type="text" placeholder="say something..." autocomplete="off" />
          <button id="fo-go">send</button>
        </div>
        <div id="fo-btns">
          <button class="fo-q g" id="fo-need">✓ need this</button>
          <button class="fo-q b" id="fo-brk">☕ 5 min break</button>
          <button class="fo-q r" id="fo-cls">✕ close tab</button>
        </div>
      </div>
    `;
    document.documentElement.appendChild(el); // append to <html> not body to avoid YouTube body issues

    getEl("fo-x").addEventListener("click", hideOverlay);
    getEl("fo-go").addEventListener("click", sendExcuse);
    getEl("fo-in").addEventListener("keydown", e => { if (e.key === "Enter") sendExcuse(); });
    getEl("fo-need").addEventListener("click", () => { setInput("I genuinely need this for my task"); sendExcuse(); });
    getEl("fo-brk").addEventListener("click",  () => { setInput("can I have a 5 minute break please"); sendExcuse(); });
    getEl("fo-cls").addEventListener("click", closeTab);
  }

  function setInput(v) { const e = getEl("fo-in"); if (e) e.value = v; }

  // ── SHOW OVERLAY ──────────────────────────────────────────────────────────
  function showOverlay(url, reason, task) {
    buildOverlay();
    currentUrl = url;
    currentTask = task;
    remaining = TOTAL;
    sending = false;

    getEl("fo-task-label").textContent = task || "";
    getEl("fo-msg").textContent = reason || "This looks like a distraction.";
    getEl("fo-log").innerHTML = "";
    getEl("fo-in").value = "";
    getEl("fo-row").style.display = "flex";
    getEl("fo-btns").style.display = "flex";

    // Reset timer visuals
    const tnum = getEl("fo-tnum");
    const tbar = getEl("fo-tbar");
    if (tnum) { tnum.textContent = TOTAL; tnum.style.color = "#ff6060"; }
    if (tbar) { tbar.style.width = "100%"; tbar.style.background = "#ff6060"; }

    // Trigger animation — needs two frames to transition properly
    const overlay = getOverlay();
    overlay.style.transform = "translateY(calc(100% + 28px))";
    overlay.style.opacity = "0";
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        overlay.classList.add("visible");
      });
    });

    startTimer();
    setTimeout(() => { const i = getEl("fo-in"); if (i) i.focus(); }, 300);
  }

  function hideOverlay() {
    stopTimer();
    const o = getOverlay();
    if (o) o.classList.remove("visible");
  }

  function closeTab() {
    stopTimer();
    safeSend({ type: "CLOSE_THIS_TAB" });
  }

  // ── TIMER ─────────────────────────────────────────────────────────────────
  function startTimer() {
    stopTimer();
    timerInterval = setInterval(() => {
      remaining--;
      const n = getEl("fo-tnum");
      const b = getEl("fo-tbar");
      if (!n) { stopTimer(); return; }
      n.textContent = remaining;
      if (b) b.style.width = (remaining / TOTAL * 100) + "%";
      if (remaining <= 5) {
        if (b) b.style.background = "#ef4444";
        n.style.color = "#ef4444";
      }
      if (remaining <= 0) {
        stopTimer();
        addLog("⏰ time's up bestie, closing this tab 💀", "fo-ai");
        setTimeout(() => closeTab(), 900);
      }
    }, 1000);
  }

  function stopTimer() {
    clearInterval(timerInterval);
    timerInterval = null;
  }

  // ── CHAT LOG ──────────────────────────────────────────────────────────────
  function addLog(text, cls) {
    const log = getEl("fo-log");
    if (!log) return;
    const d = document.createElement("div");
    d.className = cls || "fo-ai";
    d.textContent = text;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
  }

  function removeLastAiMsg() {
    const log = getEl("fo-log");
    if (!log) return;
    const ais = log.querySelectorAll(".fo-ai");
    if (ais.length) ais[ais.length - 1].remove();
  }

  // ── SAFE chrome.runtime.sendMessage ──────────────────────────────────────
  // Wraps every sendMessage call to handle "Extension context invalidated"
  function safeSend(msg, callback) {
    try {
      if (callback) {
        chrome.runtime.sendMessage(msg, callback);
      } else {
        chrome.runtime.sendMessage(msg);
      }
    } catch (e) {
      console.log("[FocusOrb] context invalidated, can't send:", e.message);
      if (callback) callback(null);
    }
  }

  // ── SEND EXCUSE ───────────────────────────────────────────────────────────
  function sendExcuse() {
    if (sending) return; // prevent double-send
    const input = getEl("fo-in");
    if (!input) return;
    const excuse = input.value.trim();
    if (!excuse) return;

    sending = true;
    input.value = "";
    stopTimer();
    addLog("you: " + excuse, "fo-you");
    addLog("thinking...", "fo-ai");

    // Timeout so "thinking..." never hangs forever
    let responded = false;
    const timeout = setTimeout(() => {
      if (!responded) {
        responded = true;
        sending = false;
        removeLastAiMsg();
        addLog("server's slow rn, try again", "fo-ai");
      }
    }, 12000);

    safeSend(
      { type: "EVALUATE_EXCUSE", excuse, url: currentUrl, task: currentTask },
      (result) => {
        if (responded) return;
        responded = true;
        clearTimeout(timeout);
        sending = false;

        removeLastAiMsg();

        if (!result) {
          addLog("no response from server 😬 is it running?", "fo-ai");
          return;
        }

        addLog(result.reply || "(no reply)", "fo-ai");
        if (result.tool) addLog("› " + result.tool, "fo-tag");

        if (result.tool === "allow_site" || result.tool === "grant_break") {
          getEl("fo-row").style.display = "none";
          getEl("fo-btns").style.display = "none";
          setTimeout(hideOverlay, 2000);
        }
        // close_tab handled by background.js
      }
    );
  }

  // ── MESSAGE LISTENER ──────────────────────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "SHOW_OVERLAY") showOverlay(msg.url, msg.reason, msg.task);
    if (msg.type === "HIDE_OVERLAY") hideOverlay();
  });

  console.log("[FocusOrb] Content script ready on", location.href);
}
