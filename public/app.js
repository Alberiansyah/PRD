/* PRD Maker — UI logic. Vanilla JS, tanpa dependensi. */

const $ = (id) => document.getElementById(id);

const els = {
  model: $("model"), modelToggle: $("modelToggle"), modelMenu: $("modelMenu"),
  maxTokens: $("maxTokens"),
  langSeg: $("langSeg"),
  idea: $("idea"),
  generate: $("generate"), stop: $("stop"),
  status: $("status"),
  metaRow: $("metaRow"), metaModel: $("metaModel"), metaTokens: $("metaTokens"), metaElapsed: $("metaElapsed"),
  save: $("save"), copy: $("copy"),
  gatewayLabel: $("gatewayLabel"),
  tabPrd: $("tabPrd"), tabThink: $("tabThink"),
  outPrd: $("outPrd"), outThink: $("outThink"),
  thinkCount: $("thinkCount"),
  toast: $("toast"),
};

const state = {
  lang: "id",
  running: false,
  abort: null,
  thinking: "",
  markdown: "",
  usage: null,
  filename: null,
  renderTimer: null,
  startedAt: 0,
  elapsedTimer: null,
};

/* ---------- model list ---------- */

const FALLBACK_MODELS = [
  "cmd/deepseek/deepseek-v4.1-flash",
  "cmd/deepseek/deepseek-v4-flash",
  "cmd/moonshotai/Kimi-K2.7-Code",
  "cmd/MiniMaxAI/MiniMax-M3",
  "cmd/xiaomi/mimo-v2.5",
];

els.modelSource = $("modelSource");

let allModels = FALLBACK_MODELS;
let hlIndex = -1;

function filterModels(q) {
  const s = q.trim().toLowerCase();
  return s ? allModels.filter((m) => m.toLowerCase().includes(s)) : allModels;
}

function renderMenu(query) {
  const list = filterModels(query ?? "");
  els.modelMenu.innerHTML = "";
  if (!list.length) {
    const p = document.createElement("div");
    p.className = "empty-opt";
    p.textContent = "Tidak ada model yang cocok — ketik ID model manual lalu tekan Buat PRD";
    els.modelMenu.appendChild(p);
    return;
  }
  hlIndex = -1;
  list.forEach((id) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "opt" + (id === els.model.value ? " current" : "");
    b.textContent = id;
    b.title = id;
    b.onclick = () => {
      els.model.value = id;
      closeMenu();
    };
    els.modelMenu.appendChild(b);
  });
}

function openMenu() {
  renderMenu(null); // buka = tampilkan semua model
  els.modelMenu.hidden = false;
  els.modelToggle.setAttribute("aria-expanded", "true");
}
function closeMenu() {
  els.modelMenu.hidden = true;
  els.modelToggle.setAttribute("aria-expanded", "false");
}
function toggleMenu() {
  els.modelMenu.hidden ? openMenu() : closeMenu();
}

els.modelToggle.onclick = toggleMenu;
els.model.onclick = openMenu; // klik input juga membuka daftar
els.model.onfocus = openMenu;

// ketik = filter live
els.model.oninput = () => {
  if (els.modelMenu.hidden) openMenu();
  else renderMenu(els.model.value);
};

// keyboard: panah + enter + esc
els.model.onkeydown = (e) => {
  const opts = [...els.modelMenu.querySelectorAll(".opt")];
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (els.modelMenu.hidden) openMenu();
    if (!opts.length) return;
    hlIndex = e.key === "ArrowDown" ? Math.min(hlIndex + 1, opts.length - 1) : Math.max(hlIndex - 1, 0);
    opts.forEach((o, i) => o.classList.toggle("hl", i === hlIndex));
    opts[hlIndex].scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter") {
    if (hlIndex >= 0 && opts[hlIndex]) {
      e.preventDefault();
      els.model.value = opts[hlIndex].textContent;
      closeMenu();
    } else if (!els.modelMenu.hidden) {
      closeMenu();
    }
  } else if (e.key === "Escape") {
    closeMenu();
  }
};

// klik di luar menutup
document.addEventListener("click", (e) => {
  if (!e.target.closest(".model-wrap")) closeMenu();
});

function setModelOptions(models, source) {
  allModels = models;
  if (els.modelSource) els.modelSource.textContent = `${models.length} model · sumber: ${source}`;
  if (!models.includes(els.model.value) && models.length) els.model.value = models[0];
}

async function loadModels() {
  try {
    const res = await fetch("/api/models");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { source, models } = await res.json();
    setModelOptions(models, source);
  } catch {
    setModelOptions(FALLBACK_MODELS, "bawaan UI");
  }
}

/* ---------- helpers ---------- */

function toast(msg, isErr = false) {
  els.toast.textContent = msg;
  els.toast.classList.toggle("err", isErr);
  els.toast.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (els.toast.hidden = true), 2600);
}

function setStatus(msg, isErr = false) {
  els.status.textContent = msg;
  els.status.classList.toggle("err", isErr);
}

function escapeHtml(s) {
  return s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inline(s) {
  return s
    .replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}

/** Renderer markdown minimal: heading, hr, tabel, list (termasuk checkbox), blockquote, paragraf. */
function renderMarkdown(src) {
  const lines = src.split("\n");
  const out = [];
  let i = 0;

  const flushParagraph = (buf) => {
    if (buf.length) out.push(`<p>${inline(escapeHtml(buf.join(" ").trim()))}</p>`);
  };

  let para = [];
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Tabel: baris mengandung | lalu baris separator |---|
    if (trimmed.startsWith("|") && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      flushParagraph(para); para = [];
      const header = trimmed.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        rows.push(lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
        i++;
      }
      out.push(
        "<table><thead><tr>" +
          header.map((h) => `<th>${inline(escapeHtml(h))}</th>`).join("") +
        "</tr></thead><tbody>" +
          rows
            .map((r) => "<tr>" + r.map((c) => `<td>${inline(escapeHtml(c))}</td>`).join("") + "</tr>")
            .join("") +
        "</tbody></table>"
      );
      continue;
    }

    // Fence code
    if (trimmed.startsWith("```")) {
      flushParagraph(para); para = [];
      i++;
      const code = [];
      while (i < lines.length && !lines[i].trim().startsWith("```")) code.push(lines[i++]);
      i++; // closing fence
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }

    if (/^#{1,6}\s/.test(trimmed)) {
      flushParagraph(para); para = [];
      const level = trimmed.match(/^#+/)[0].length;
      out.push(`<h${level}>${inline(escapeHtml(trimmed.replace(/^#+\s*/, "")))}</h${level}>`);
      i++;
      continue;
    }

    if (/^(\*\*\*|---|___)\s*$/.test(trimmed)) {
      flushParagraph(para); para = [];
      out.push("<hr>");
      i++;
      continue;
    }

    if (trimmed.startsWith(">")) {
      flushParagraph(para); para = [];
      const quote = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) quote.push(lines[i].trim().replace(/^>\s?/, ""), i++);
      out.push(`<blockquote>${inline(escapeHtml(quote.join(" ").trim()))}</blockquote>`);
      continue;
    }

    // List (ul/ol), mendukung checkbox
    const listMatch = trimmed.match(/^([-*+]|\d+\.)\s+/);
    if (listMatch) {
      flushParagraph(para); para = [];
      const ordered = /^\d+\./.test(listMatch[1]);
      const items = [];
      while (i < lines.length) {
        const t = lines[i].trim();
        const m = t.match(/^([-*+]|\d+\.)\s+(.*)$/);
        if (!m) break;
        let content = m[2];
        const task = content.match(/^\[([ xX])\]\s*(.*)$/);
        const inner = task
          ? `<input type="checkbox" disabled ${task[1] !== " " ? "checked" : ""}>${inline(escapeHtml(task[2]))}`
          : inline(escapeHtml(content));
        items.push(task ? `<li class="task">${inner}</li>` : `<li>${inner}</li>`);
        i++;
      }
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }

    if (!trimmed) {
      flushParagraph(para); para = [];
      i++;
      continue;
    }

    para.push(trimmed);
    i++;
  }
  flushParagraph(para);
  return out.join("\n");
}

/* ---------- tabs & autoscroll ---------- */

function nearBottom(el) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
}
function stick(el, wasNear) {
  if (wasNear) el.scrollTop = el.scrollHeight;
}

function showTab(which) {
  const prd = which === "prd";
  els.tabPrd.classList.toggle("active", prd);
  els.tabThink.classList.toggle("active", !prd);
  els.tabPrd.setAttribute("aria-selected", String(prd));
  els.tabThink.setAttribute("aria-selected", String(!prd));
  els.outPrd.hidden = !prd;
  els.outThink.hidden = prd;
}
els.tabPrd.onclick = () => showTab("prd");
els.tabThink.onclick = () => showTab("think");

els.langSeg.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-lang]");
  if (!btn) return;
  state.lang = btn.dataset.lang;
  els.langSeg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
});

/* ---------- generate ---------- */

function setRunning(on) {
  state.running = on;
  els.generate.disabled = on;
  els.generate.classList.toggle("busy", on);
  els.stop.disabled = !on;
  els.save.disabled = on || !state.markdown;
  els.copy.disabled = on || !state.markdown;
}

function startElapsed() {
  state.startedAt = Date.now();
  els.metaRow.hidden = false;
  state.elapsedTimer = setInterval(() => {
    const s = Math.floor((Date.now() - state.startedAt) / 1000);
    els.metaElapsed.textContent = `${s}s`;
  }, 1000);
}
function stopElapsed() {
  clearInterval(state.elapsedTimer);
}

function resetOutput() {
  state.thinking = "";
  state.markdown = "";
  state.usage = null;
  state.filename = null;
  els.outThink.textContent = "";
  els.outPrd.innerHTML = "";
  els.thinkCount.hidden = true;
  els.metaRow.hidden = true;
  els.metaTokens.textContent = "";
  showTab("think"); // mulai dari thinking, pindah otomatis saat jawaban mulai
}

function readMaxTokens() {
  const n = Number(els.maxTokens.value);
  if (!Number.isInteger(n) || n < 256 || n > 65536) {
    toast("Maks token harus 256..65536 — kembali ke 32768", true);
    els.maxTokens.value = 32768;
    return 32768;
  }
  return n;
}

async function generate() {
  const idea = els.idea.value.trim();
  if (!idea) {
    setStatus("Ide masih kosong", true);
    els.idea.focus();
    return;
  }
  if (state.running) return;

  resetOutput();
  setRunning(true);
  setStatus("Menghubungkan ke gateway…");
  startElapsed();

  state.abort = new AbortController();
  let answerStarted = false;

  try {
    const res = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idea,
        model: els.model.value,
        lang: state.lang,
        maxTokens: readMaxTokens(),
      }),
      signal: state.abort.signal,
    });

    if (!res.ok || !res.body) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    // render markdown throttled supaya UI tetap mulus
    const scheduleRender = () => {
      if (state.renderTimer) return;
      state.renderTimer = setTimeout(() => {
        state.renderTimer = null;
        const wasNear = nearBottom(els.outPrd);
        els.outPrd.innerHTML = renderMarkdown(state.markdown) + '<span class="cursor"></span>';
        stick(els.outPrd, wasNear);
      }, 120);
    };

    const handleEvent = (ev) => {
      switch (ev.type) {
        case "meta": {
          state.filename = ev.filename;
          els.metaModel.textContent = ev.model;
          els.gatewayLabel.textContent = "";
          setStatus("AI sedang berpikir…");
          break;
        }
        case "thinking": {
          const wasNear = nearBottom(els.outThink);
          state.thinking += ev.text;
          els.outThink.textContent = state.thinking;
          stick(els.outThink, wasNear);
          els.thinkCount.hidden = false;
          els.thinkCount.textContent = `${state.thinking.length.toLocaleString("id-ID")} char`;
          break;
        }
        case "content": {
          if (!answerStarted) {
            answerStarted = true;
            setStatus("Menulis PRD…");
            showTab("prd");
          }
          state.markdown += ev.text;
          scheduleRender();
          break;
        }
        case "usage": {
          state.usage = ev.usage;
          const u = ev.usage;
          els.metaTokens.textContent =
            `tokens: ${u.prompt_tokens ?? "?"}+${u.completion_tokens ?? "?"}` +
            (u.completion_tokens_details?.reasoning_tokens
              ? ` (reasoning ${u.completion_tokens_details.reasoning_tokens})`
              : "");
          break;
        }
        case "warn": {
          setStatus(ev.message, false);
          break;
        }
        case "error": {
          setStatus(ev.message, true);
          break;
        }
        case "done": {
          setStatus(ev.cancelled ? "Dibatalkan" : "Selesai");
          break;
        }
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of raw.split("\n")) {
          if (!line.startsWith("data:")) continue;
          try {
            handleEvent(JSON.parse(line.slice(5).trim()));
          } catch { /* abaikan */ }
        }
      }
    }
  } catch (e) {
    if (e.name === "AbortError") setStatus("Dibatalkan");
    else setStatus(e.message, true);
  } finally {
    if (state.renderTimer) {
      clearTimeout(state.renderTimer);
      state.renderTimer = null;
    }
    // render final tanpa cursor
    els.outPrd.innerHTML = renderMarkdown(state.markdown) || '<p class="empty">Tidak ada jawaban yang dihasilkan.</p>';
    stopElapsed();
    setRunning(false);
  }
}

els.generate.onclick = generate;
els.stop.onclick = () => state.abort?.abort();
els.idea.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") generate();
});

/* ---------- save & copy ---------- */

els.save.onclick = async () => {
  if (!state.markdown) return;
  try {
    const res = await fetch("/api/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idea: els.idea.value.trim(), markdown: state.markdown }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    toast(`Tersimpan: ${data.path}`);
  } catch (e) {
    toast(`Gagal menyimpan: ${e.message}`, true);
  }
};

els.copy.onclick = async () => {
  if (!state.markdown) return;
  try {
    await navigator.clipboard.writeText(state.markdown);
    toast("Markdown disalin ke clipboard");
  } catch {
    toast("Clipboard diblokir browser", true);
  }
};

/* ---------- init ---------- */

els.model.value = FALLBACK_MODELS[0];
loadModels();
els.idea.focus();
