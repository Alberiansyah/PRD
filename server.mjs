#!/usr/bin/env node
/**
 * PRD Maker — server lokal.
 *  - Sajikan UI dari ./public
 *  - POST /api/generate  : SSE — stream "thinking" (reasoning) + jawaban PRD dari OmniRoute
 *  - POST /api/save      : simpan markdown ke folder output/
 *
 * Env (opsional): PRD_BASE_URL, PRD_API_KEY, PRD_MODEL, PRD_PORT (default 5175)
 */

import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const OUTPUT_DIR = path.join(__dirname, "output");

const BASE_URL = (process.env.PRD_BASE_URL ?? "http://localhost:20128/v1").replace(/\/+$/, "");
const API_KEY = process.env.PRD_API_KEY ?? "sk_omniroute";
const DEFAULT_MODEL = process.env.PRD_MODEL ?? "cmd/deepseek/deepseek-v4.1-flash";
const PORT = Number(process.env.PRD_PORT ?? 5175);

const BUILTIN_MODELS = [
  "cmd/deepseek/deepseek-v4.1-flash",
  "cmd/deepseek/deepseek-v4-flash",
  "cmd/moonshotai/Kimi-K2.7-Code",
  "cmd/MiniMaxAI/MiniMax-M3",
  "cmd/xiaomi/mimo-v2.5",
];

let modelCache = null;
let modelCacheAt = 0;
const MODEL_CACHE_MS = 10 * 60 * 1000;

/** Hapus komentar dari JSONC dengan sederhana (cukup untuk file config opencode). */
function stripJsonc(text) {
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 1;
      continue;
    }
    if (c === "/" && n === "/") {
      const end = text.indexOf("\n", i + 2);
      i = end === -1 ? text.length : end;
      continue;
    }
    out += c;
  }
  return out;
}

async function fetchGatewayModels() {
  try {
    const res = await fetch(`${BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const ids = (data.data ?? []).map((m) => m.id).filter(Boolean).sort();
    return ids.length ? ids : null;
  } catch {
    return null;
  }
}

async function fetchOpencodeConfigModels() {
  const candidates = [
    path.join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".config", "opencode", "opencode.jsonc"),
    path.join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".config", "opencode", "opencode.json"),
  ];
  for (const file of candidates) {
    try {
      if (!existsSync(file)) continue;
      const cfg = JSON.parse(stripJsonc(await readFile(file, "utf8")));
      const models = cfg?.provider?.omniroute?.models;
      if (models && typeof models === "object") {
        const ids = Object.keys(models).filter(Boolean).sort();
        if (ids.length) return ids;
      }
    } catch {
      // coba kandidat berikutnya
    }
  }
  return null;
}

async function getModelList() {
  if (modelCache && Date.now() - modelCacheAt < MODEL_CACHE_MS) return modelCache;
  const live = await fetchGatewayModels();
  if (live) modelCache = { source: "gateway /v1/models", models: live };
  else {
    const fromConfig = await fetchOpencodeConfigModels();
    modelCache = fromConfig
      ? { source: "opencode.jsonc (provider omniroute)", models: fromConfig }
      : { source: "bawaan (gateway tidak merespons /v1/models)", models: BUILTIN_MODELS };
  }
  modelCacheAt = Date.now();
  return modelCache;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function systemPrompt(lang) {
  const bahasa = lang === "en" ? "English" : "Bahasa Indonesia";
  return `Kamu adalah senior product manager yang menulis PRD (Product Requirements Document) yang lengkap, tajam, dan langsung bisa dieksekusi.

TULIS SEMUA OUTPUT DALAM ${bahasa.toUpperCase()}. Keluarkan HANYA dokumen PRD dalam format Markdown — tanpa pembuka, tanpa penutup, tanpa blok kode pembungkus.

Struktur WAJIB (masing-masing sebagai heading, isi detail dan spesifik berdasarkan ide user; jika info tidak tersedia, buat asumsi yang masuk akal dan tandai "[asumsi]"):

# <Nama Produk>
## 1. Ringkasan Eksekutif
## 2. Masalah & Peluang
## 3. Tujuan & Metrik Sukses (metrik terukur)
## 4. Target Pengguna & Persona (2-4 persona, tiap persona: konteks, pain point, goal)
## 5. Ruang Lingkup (Scope In) — daftar eksplisit yang DIKERJAKAN
## 6. Non-Goals (Scope Out) — eksplisit yang TIDAK dikerjakan di versi ini
## 7. Fitur (untuk setiap fitur: ID, prioritas P0/P1/P2, deskripsi, alur pengguna singkat, criteria penerimaan/acceptance criteria dalam daftar periksa terukur)
## 8. User Stories (format "Sebagai <peran>, saya ingin <aksi>, sehingga <manfaat>" + acceptance criteria)
## 9. Struktur Data (entitas utama + field penting + relasi)
## 10. Arsitektur & Tech Stack (rekomendasi konkret + alasan singkat, sesuaikan skala produk)
## 11. Halaman & Alur UI (daftar halaman/rute dan fungsi masing-masing)
## 12. API / Kontrak Utama (endpoint utama: method, path, request, response)
## 13. Risiko & Mitigasi
## 14. Milestone & Urutan Pengerjaan (fase bertahap yang bisa dieksekusi agent coding dari atas ke bawah)
## 15. Pertanyaan Terbuka

Aturan kualitas:
- Spesifik, tidak generik: sebut perilaku nyata, batas, dan edge case penting.
- Fitur P0 harus cukup untuk meluncurkan versi pertama yang usable; jangan bengkak.
- Acceptance criteria harus bisa diverifikasi (terukur/terlihat), bukan opini.
- Milestone harus punya urutan dependensi yang masuk akal untuk dieksekusi agent coding.`;
}

const slugify = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 48) || "prd";

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");

function sse(res, event) {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (e) {
        reject(new Error("Body bukan JSON valid"));
      }
    });
    req.on("error", reject);
  });
}

async function handleGenerate(req, res) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (e) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: e.message }));
    return;
  }
  const idea = String(body.idea ?? "").trim();
  if (!idea) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "idea kosong" }));
    return;
  }
  const model = String(body.model || DEFAULT_MODEL);
  const lang = body.lang === "en" ? "en" : "id";
  const maxTokens = Math.min(Math.max(Number(body.maxTokens) || 32768, 1024), 65536);

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  const abort = new AbortController();
  req.on("close", () => abort.abort());

  let upstream;
  try {
    upstream = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({
        model,
        stream: true,
        max_tokens: maxTokens,
        messages: [
          { role: "system", content: systemPrompt(lang) },
          { role: "user", content: `Ide produk:\n\n${idea}\n\nBuat PRD lengkap sesuai struktur wajib.` },
        ],
      }),
      signal: abort.signal,
    });
  } catch (e) {
    const code = e?.cause?.code ?? e?.code;
    const message = code === "ECONNREFUSED" ? `Tidak bisa connect ke ${BASE_URL}. OmniRoute sudah jalan?` : `Gagal terhubung ke gateway: ${e?.cause?.message ?? e.message}`;
    sse(res, { type: "error", message });
    res.end();
    return;
  }

  if (!upstream.ok || !upstream.body) {
    const text = await upstream.text().catch(() => "");
    sse(res, { type: "error", message: `OmniRoute ${upstream.status} ${upstream.statusText}: ${text.slice(0, 400)}` });
    res.end();
    return;
  }

  sse(res, { type: "meta", model, filename: `${slugify(idea)}-PRD.md` });

  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for await (const chunk of upstream.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        let json;
        try {
          json = JSON.parse(payload);
        } catch {
          continue; // keepalive / chunk rusak
        }
        if (json.usage) sse(res, { type: "usage", usage: json.usage });
        const delta = json.choices?.[0]?.delta;
        if (!delta) continue;
        if (delta.reasoning_content) sse(res, { type: "thinking", text: delta.reasoning_content });
        if (delta.content) sse(res, { type: "content", text: delta.content });
        const finish = json.choices?.[0]?.finish_reason;
        if (finish && finish !== "stop") sse(res, { type: "warn", message: `finish_reason: ${finish}` });
      }
    }
    sse(res, { type: "done" });
  } catch (e) {
    if (abort.signal.aborted) {
      sse(res, { type: "done", cancelled: true });
    } else {
      sse(res, { type: "error", message: `Stream terputus: ${e.message}` });
    }
  }
  res.end();
}

async function handleSave(req, res) {
  try {
    const body = await readJsonBody(req);
    const name = slugify(String(body.idea ?? "prd"));
    const markdown = String(body.markdown ?? "");
    if (!markdown.trim()) throw new Error("markdown kosong");
    await mkdir(OUTPUT_DIR, { recursive: true });
    const file = path.join(OUTPUT_DIR, `${name}-${stamp()}-PRD.md`);
    await writeFile(file, markdown.endsWith("\n") ? markdown : markdown + "\n", "utf8");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: file }));
  } catch (e) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: e.message }));
  }
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
    return;
  }
  res.writeHead(200, {
    "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream",
    "Cache-Control": "no-cache",
  });
  createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/api/generate") return handleGenerate(req, res);
  if (req.method === "POST" && req.url === "/api/save") return handleSave(req, res);
  if (req.method === "GET" && req.url === "/api/models") {
    const { source, models } = await getModelList();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ source, models }));
    return;
  }
  if (req.method === "GET") return serveStatic(req, res);
  res.writeHead(405).end();
});

server.listen(PORT, () => {
  console.log(`PRD Maker UI: http://localhost:${PORT}`);
  console.log(`Gateway     : ${BASE_URL}`);
});
