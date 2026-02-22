// Tab switching
document.querySelectorAll(".tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
    document.querySelectorAll(".panel").forEach(p => p.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById(tab.dataset.tab + "-panel").classList.add("active");
  });
});

// ── STATE ──────────────────────────────────────────────────────────────
function loadState(cb) {
  chrome.storage.local.get(["task","sessionActive","cooldownUntil","tasks","focusedTaskId"], cb);
}

function saveState(data, cb) {
  chrome.storage.local.set(data, cb);
}

// ── RENDER UI ──────────────────────────────────────────────────────────
function renderUI(state) {
  const { task, sessionActive, cooldownUntil, tasks = [], focusedTaskId } = state;
  const orb = document.getElementById("orb");
  const badge = document.getElementById("badge");
  const sessionBar = document.getElementById("session-bar");
  const sessionText = document.getElementById("session-text");

  if (sessionActive && task) {
    orb.classList.add("active");
    badge.textContent = "Active";
    badge.classList.add("on");
    sessionBar.classList.add("on");
    if (cooldownUntil && Date.now() < cooldownUntil) {
      const mins = Math.ceil((cooldownUntil - Date.now()) / 60000);
      sessionText.textContent = "☕ On break — " + mins + "m left";
    } else {
      sessionText.textContent = "Monitoring active";
    }
    document.getElementById("no-session-ui").style.display = "none";
    document.getElementById("active-session-ui").style.display = "block";
    document.getElementById("active-task-name").textContent = task;
  } else {
    orb.classList.remove("active");
    badge.textContent = "Off";
    badge.classList.remove("on");
    sessionBar.classList.remove("on");
    sessionText.textContent = "No active session";
    document.getElementById("no-session-ui").style.display = "block";
    document.getElementById("active-session-ui").style.display = "none";
  }

  renderTasks(tasks, focusedTaskId);
}

function renderTasks(tasks, focusedTaskId) {
  const list = document.getElementById("task-list");
  const empty = document.getElementById("empty-msg");
  if (!tasks || tasks.length === 0) {
    list.innerHTML = "";
    empty.style.display = "block";
    list.appendChild(empty);
    return;
  }
  empty.style.display = "none";
  // Re-render all tasks
  const existing = list.querySelectorAll(".task-item");
  existing.forEach(e => e.remove());

  tasks.forEach(t => {
    const item = document.createElement("div");
    item.className = "task-item" + (t.done ? " done" : "") + (t.id === focusedTaskId ? " focused" : "");
    item.dataset.id = t.id;

    const check = document.createElement("div");
    check.className = "task-check";
    check.textContent = t.done ? "✓" : (t.id === focusedTaskId ? "●" : "");
    check.addEventListener("click", (e) => { e.stopPropagation(); toggleDone(t.id); });

    const text = document.createElement("div");
    text.className = "task-text";
    text.textContent = t.text;

    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.alignItems = "center";
    actions.style.gap = "6px";

    if (t.id !== focusedTaskId && !t.done) {
      const focusBtn = document.createElement("button");
      focusBtn.className = "set-focus-btn";
      focusBtn.textContent = "Focus";
      focusBtn.addEventListener("click", (e) => { e.stopPropagation(); setFocusTask(t.id, t.text); });
      actions.appendChild(focusBtn);
    }
    if (t.id === focusedTaskId) {
      const tag = document.createElement("span");
      tag.className = "focus-tag";
      tag.textContent = "active";
      actions.appendChild(tag);
    }

    const del = document.createElement("div");
    del.className = "task-del";
    del.textContent = "✕";
    del.addEventListener("click", (e) => { e.stopPropagation(); deleteTask(t.id); });
    actions.appendChild(del);

    item.appendChild(check);
    item.appendChild(text);
    item.appendChild(actions);
    list.appendChild(item);
  });
}

// ── TASK ACTIONS ───────────────────────────────────────────────────────
function addTask(text) {
  chrome.storage.local.get(["tasks"], ({ tasks = [] }) => {
    tasks.push({ id: Date.now().toString(), text, done: false });
    chrome.storage.local.set({ tasks }, () => loadState(renderUI));
  });
}

function toggleDone(id) {
  chrome.storage.local.get(["tasks"], ({ tasks = [] }) => {
    tasks = tasks.map(t => t.id === id ? { ...t, done: !t.done } : t);
    chrome.storage.local.set({ tasks }, () => loadState(renderUI));
  });
}

function deleteTask(id) {
  chrome.storage.local.get(["tasks","focusedTaskId"], ({ tasks = [], focusedTaskId }) => {
    tasks = tasks.filter(t => t.id !== id);
    const updates = { tasks };
    if (focusedTaskId === id) updates.focusedTaskId = null;
    chrome.storage.local.set(updates, () => loadState(renderUI));
  });
}

function setFocusTask(id, text) {
  chrome.storage.local.get(["sessionActive"], ({ sessionActive }) => {
    const updates = { focusedTaskId: id, task: text };
    if (!sessionActive) updates.sessionActive = true;
    chrome.storage.local.set(updates, () => {
      chrome.runtime.sendMessage({ type: "SESSION_STARTED" });
      loadState(renderUI);
      // Switch to focus tab
      document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
      document.querySelectorAll(".panel").forEach(p => p.classList.remove("active"));
      document.getElementById("tab-focus").classList.add("active");
      document.getElementById("focus-panel").classList.add("active");
    });
  });
}

// ── FOCUS SESSION ──────────────────────────────────────────────────────
document.getElementById("start-btn").addEventListener("click", () => {
  const task = document.getElementById("task-input").value.trim();
  if (!task) { document.getElementById("task-input").focus(); return; }
  chrome.storage.local.set({ sessionActive: true, task, cooldownUntil: null }, () => {
    chrome.runtime.sendMessage({ type: "SESSION_STARTED" });
    loadState(renderUI);
  });
});

document.getElementById("task-input").addEventListener("keydown", e => {
  if (e.key === "Enter") document.getElementById("start-btn").click();
});

document.getElementById("end-btn").addEventListener("click", () => {
  chrome.storage.local.set({ sessionActive: false, task: "", cooldownUntil: null }, () => loadState(renderUI));
});

document.getElementById("break-btn").addEventListener("click", () => {
  chrome.storage.local.set({ cooldownUntil: Date.now() + 5 * 60000 }, () => loadState(renderUI));
});

// ── ADD TASK ───────────────────────────────────────────────────────────
document.getElementById("add-task-btn").addEventListener("click", () => {
  const val = document.getElementById("new-task-input").value.trim();
  if (val) { document.getElementById("new-task-input").value = ""; addTask(val); }
});
document.getElementById("new-task-input").addEventListener("keydown", e => {
  if (e.key === "Enter") document.getElementById("add-task-btn").click();
});

// ── INIT ───────────────────────────────────────────────────────────────
loadState(renderUI);
