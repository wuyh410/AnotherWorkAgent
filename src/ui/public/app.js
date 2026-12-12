const TOKEN_KEY = "awa_ui_token";

function initToken() {
  const url = new URL(window.location.href);
  const fromQuery = url.searchParams.get("token");
  if (fromQuery) {
    sessionStorage.setItem(TOKEN_KEY, fromQuery);
    url.searchParams.delete("token");
    window.history.replaceState({}, "", url.pathname + url.search + url.hash);
    return fromQuery;
  }
  return sessionStorage.getItem(TOKEN_KEY) || "";
}

const sessionToken = initToken();
const expandedRunIds = new Set();
let pollTimer = null;
let serverOffline = false;
let busyPluginHost = null;

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(msg, isError = false) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.className = `toast show${isError ? " error" : ""}`;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    el.className = "toast";
  }, 3600);
}

async function api(pathname, options = {}) {
  const res = await fetch(pathname, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-AWA-Token": sessionToken,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

function formatDuration(startedAt, finishedAt) {
  const start = Date.parse(startedAt);
  const end = finishedAt ? Date.parse(finishedAt) : Date.now();
  if (Number.isNaN(start)) return "-";
  const sec = Math.max(0, Math.floor((end - start) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

function formatTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour12: false });
}

const STATUS_LABEL = {
  starting: "启动中",
  running: "运行中",
  done: "已完成",
  failed: "失败",
  timed_out: "超时",
  orphaned: "已中断",
};

function renderRuns(payload) {
  document.getElementById("app-version").textContent = `v${payload.version}`;
  document.getElementById("data-dir").textContent = payload.dataDir;

  const badge = document.getElementById("active-badge");
  badge.textContent = `${payload.activeCount} 运行中`;
  badge.className = `counter-badge${payload.activeCount > 0 ? " active" : ""}`;

  const dot = document.getElementById("live-dot");
  dot.className = `dot${payload.activeCount > 0 ? " pulsing" : ""}`;
  document.getElementById("live-text").textContent = "实时轮询中 (2s)";

  const listEl = document.getElementById("runs-list");
  if (!payload.runs || payload.runs.length === 0) {
    listEl.innerHTML = `<div class="empty-state">当前没有后台运行或最近的 Agent 调用记录。在 AGY 使用 <span class="mono">/awa-run</span> 或在 Codex 使用 <span class="mono">$awa-run</span> 后会实时显示在这里。</div>`;
    return;
  }

  listEl.innerHTML = payload.runs
    .map((run) => {
      const expanded = expandedRunIds.has(run.id);
      const route = run.originAgent
        ? `${esc(run.originAgent)} → ${esc(run.agent)}`
        : esc(run.agent);
      const statusText = STATUS_LABEL[run.status] || esc(run.status);
      const duration = formatDuration(run.startedAt, run.finishedAt);
      const outputBlock = run.outputSummary
        ? `<pre class="detail-output">${esc(run.outputSummary)}</pre>`
        : "";
      return `
        <article class="run-card status-${esc(run.status)}${expanded ? " expanded" : ""}" data-run-id="${esc(run.id)}">
          <div class="run-row">
            <div class="run-badges">
              <span class="pill pill-${esc(run.status)}">${statusText}</span>
              <span class="pill pill-mode">${esc(run.mode)}</span>
            </div>
            <div class="run-main">
              <div class="run-title">
                <span>${route}</span>
                <span class="hint-text mono">${esc(run.cwd)}</span>
              </div>
              <div class="run-summary">${esc(run.summary)}</div>
            </div>
            <div class="run-meta">
              <div class="run-duration">${duration}</div>
              <div>${formatTime(run.startedAt)}</div>
            </div>
          </div>
          <div class="run-detail">
            <div class="detail-grid">
              <div class="detail-item"><span>运行 ID</span><code class="mono">${esc(run.id)}</code></div>
              <div class="detail-item"><span>子进程 PID</span><code class="mono">${esc(run.pid ?? "-")}</code></div>
              <div class="detail-item"><span>Session ID</span><code class="mono">${esc(run.sessionId ?? "-")}</code></div>
              <div class="detail-item"><span>退出码</span><code class="mono">${esc(run.exitCode ?? "-")}</code></div>
            </div>
            ${outputBlock}
          </div>
        </article>
      `;
    })
    .join("");

  listEl.querySelectorAll(".run-row").forEach((row) => {
    row.addEventListener("click", () => {
      const card = row.closest(".run-card");
      const id = card.getAttribute("data-run-id");
      if (expandedRunIds.has(id)) {
        expandedRunIds.delete(id);
        card.classList.remove("expanded");
      } else {
        expandedRunIds.add(id);
        card.classList.add("expanded");
      }
    });
  });
}

function renderPlugins(payload) {
  if (payload.shimPath) {
    document.getElementById("shim-hint").textContent = `稳定垫片：${payload.shimPath}`;
  }
  const grid = document.getElementById("plugins-grid");
  grid.innerHTML = payload.plugins
    .map((p) => {
      const stateBadge =
        p.state === "installed"
          ? `<span class="pill pill-running">已安装 v${esc(p.installedVersion)}</span>`
          : p.state === "outdated"
            ? `<span class="pill pill-orphaned">建议更新</span>`
            : `<span class="pill pill-mode">未安装</span>`;

      const cliText = p.cliAvailable
        ? `已检测到 (${esc(p.cliBinary)})`
        : `未检测到 (${esc(p.cliBinary)})`;

      const isBusy = busyPluginHost === p.host;
      const installLabel =
        p.state === "not_installed" ? "一键安装" : p.state === "outdated" ? "更新 / 修复" : "重新安装";

      return `
        <div class="plugin-card">
          <div class="plugin-top">
            <div class="plugin-name">${esc(p.displayName)}</div>
            ${stateBadge}
          </div>
          <div class="plugin-meta">
            <div>CLI 状态：<span class="mono">${cliText}</span></div>
            <div>目标目录：<span class="mono">${esc(p.targetDir)}</span></div>
            <div>${esc(p.details)}</div>
          </div>
          <div class="plugin-actions">
            <button class="btn btn-primary btn-sm" data-plugin-action="install" data-host="${esc(p.host)}" ${isBusy ? "disabled" : ""}>
              ${isBusy ? "处理中…" : installLabel}
            </button>
            ${
              p.state !== "not_installed"
                ? `<button class="btn btn-danger-ghost btn-sm" data-plugin-action="uninstall" data-host="${esc(p.host)}" ${isBusy ? "disabled" : ""}>卸载</button>`
                : ""
            }
          </div>
        </div>
      `;
    })
    .join("");

  grid.querySelectorAll("[data-plugin-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const host = btn.getAttribute("data-host");
      const action = btn.getAttribute("data-plugin-action");
      if (action === "uninstall" && !window.confirm("确认卸载 " + host + " 的 AWA 插件？")) return;
      busyPluginHost = host;
      renderPlugins(payload);
      try {
        const res = await api(`/api/plugins/${host}/${action}`, { method: "POST" });
        showToast(res.message);
      } catch (err) {
        showToast(err.message, true);
      } finally {
        busyPluginHost = null;
        await loadPlugins();
      }
    });
  });
}

function renderConfig(payload) {
  const cfg = payload.config || {};
  document.getElementById("cfg-agyBin").value = cfg.agyBin || "";
  document.getElementById("cfg-codexBin").value = cfg.codexBin || "";
  document.getElementById("cfg-agyPluginDir").value = cfg.agyPluginDir || "";
  document.getElementById("cfg-codexHome").value = cfg.codexHome || "";

  if (payload.defaults) {
    document.getElementById("cfg-agyPluginDir").placeholder = `默认 ${payload.defaults.agyPluginDir}`;
    document.getElementById("cfg-codexHome").placeholder = `默认 ${payload.defaults.codexHome}`;
  }
}

async function loadRuns() {
  if (serverOffline) return;
  try {
    const data = await api("/api/runs");
    renderRuns(data);
  } catch (err) {
    document.getElementById("live-dot").className = "dot offline";
    document.getElementById("live-text").textContent = "服务已断开";
  }
}

async function loadPlugins() {
  try {
    const data = await api("/api/plugins");
    renderPlugins(data);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function loadConfig() {
  try {
    const data = await api("/api/config");
    renderConfig(data);
  } catch (err) {
    showToast(err.message, true);
  }
}

document.getElementById("btn-refresh").addEventListener("click", async () => {
  await Promise.all([loadRuns(), loadPlugins(), loadConfig()]);
  showToast("已刷新");
});

document.getElementById("btn-clear-runs").addEventListener("click", async () => {
  try {
    const res = await api("/api/runs/clear", { method: "POST" });
    showToast(`已清理 ${res.removed} 条已结束记录`);
    await loadRuns();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("config-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("btn-save-config");
  btn.disabled = true;
  try {
    const body = {
      agyBin: document.getElementById("cfg-agyBin").value,
      codexBin: document.getElementById("cfg-codexBin").value,
      agyPluginDir: document.getElementById("cfg-agyPluginDir").value,
      codexHome: document.getElementById("cfg-codexHome").value,
    };
    const res = await api("/api/config", {
      method: "PUT",
      body: JSON.stringify(body),
    });
    renderConfig({ config: res.config });
    renderPlugins({ plugins: res.plugins });
    showToast("配置已保存");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-shutdown").addEventListener("click", async () => {
  if (!window.confirm("确定停止本地 Web 控制台服务吗？")) return;
  try {
    serverOffline = true;
    clearInterval(pollTimer);
    await api("/api/shutdown", { method: "POST" });
    document.getElementById("live-dot").className = "dot offline";
    document.getElementById("live-text").textContent = "服务已停止";
    showToast("本地控制台服务已停止，可直接关闭此页面。");
  } catch (err) {
    showToast(err.message, true);
  }
});

async function bootstrap() {
  if (!sessionToken) {
    document.getElementById("runs-list").innerHTML =
      `<div class="empty-state">缺少会话 Token，请通过终端运行 <code class="mono">awa ui</code> 打开控制台。</div>`;
    return;
  }
  await Promise.all([loadRuns(), loadPlugins(), loadConfig()]);
  pollTimer = setInterval(loadRuns, 2000);
}

bootstrap();
