const params = new URLSearchParams(location.search);
const targetUrl = decodeURIComponent(params.get("url") || "");
const reason = decodeURIComponent(params.get("reason") || "This doesn't look related to your task.");

document.getElementById("site-url").textContent = targetUrl;
document.getElementById("reason-text").textContent = reason;
chrome.storage.local.get(["task"], ({ task }) => {
  document.getElementById("task-name").textContent = task || "your task";
});

const TOTAL = 15;
let remaining = TOTAL;
let timerInterval = null;

const numEl = document.getElementById("timer-num");
const barEl = document.getElementById("timer-bar");

timerInterval = setInterval(() => {
  remaining--;
  numEl.textContent = remaining;
  barEl.style.width = (remaining / TOTAL * 100) + "%";
  if (remaining <= 5) {
    barEl.style.background = "#ff4444";
    numEl.style.color = "#ff4444";
  }
  if (remaining <= 0) {
    clearInterval(timerInterval);
    addMsg("⏰ Time's up — closing tab.", false);
    setTimeout(() => window.close(), 800);
  }
}, 1000);

function stopTimer() {
  clearInterval(timerInterval);
  barEl.style.background = "#4ade80";
  barEl.style.width = "100%";
  numEl.style.color = "#4ade80";
}

function addMsg(text, isUser) {
  const div = document.createElement("div");
  div.className = "msg" + (isUser ? " user" : "");
  div.textContent = text;
  document.getElementById("chat").appendChild(div);
  document.getElementById("chat").scrollTop = 9999;
}

function addToolTag(tool) {
  const span = document.createElement("span");
  span.className = "tool-tag";
  span.textContent = "tool: " + tool;
  document.getElementById("chat").appendChild(span);
}

function sendExcuse(excuse) {
  stopTimer();
  addMsg("You: " + excuse, true);
  addMsg("Thinking...", false);
  chrome.storage.local.get(["task"], ({ task }) => {
    chrome.runtime.sendMessage(
      { type: "EVALUATE_EXCUSE", excuse, url: targetUrl, task },
      (result) => {
        // Remove thinking msg
        const msgs = document.querySelectorAll(".msg");
        msgs[msgs.length - 1].remove();
        if (!result) { addMsg("No response from server.", false); return; }
        addMsg(result.reply || "", false);
        addToolTag(result.tool);
        if (result.tool === "allow_site" || result.tool === "grant_break") {
          document.querySelector(".input-row").style.display = "none";
          document.querySelector(".quick").style.display = "none";
        }
      }
    );
  });
}

document.getElementById("send-btn").addEventListener("click", () => {
  const val = document.getElementById("excuse").value.trim();
  if (val) { document.getElementById("excuse").value = ""; sendExcuse(val); }
});

document.getElementById("excuse").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const val = e.target.value.trim();
    if (val) { e.target.value = ""; sendExcuse(val); }
  }
});

document.getElementById("btn-need").addEventListener("click", () => sendExcuse("I need this for my current task"));
document.getElementById("btn-break").addEventListener("click", () => sendExcuse("Can I have a 5 minute break please"));
document.getElementById("btn-close").addEventListener("click", () => { stopTimer(); window.close(); });
