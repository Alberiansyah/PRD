#!/usr/bin/env node
/**
 * PRD Maker CLI — prompt -> PRD lengkap (markdown) via OmniRoute (OpenAI-compatible).
 * Streaming (SSE). Mode opsional: --interview (klarifikasi) dan --tasks (TASKS.md).
 *
 * Usage:
 *   node prd.mjs "ide aplikasi kasir UMKM offline-first"
 *   node prd.mjs --file ide.txt --interview        # 5-7 pertanyaan dulu, jawab di terminal
 *   node prd.mjs "ide" --tasks                     # PRD + TASKS.md
 *   node prd.mjs --file ide.txt --interview --tasks
 *
 * Config (env, semuanya opsional):
 *   PRD_BASE_URL   default http://localhost:20128/v1   (OmniRoute)
 *   PRD_API_KEY    default sk_omniroute
 *   PRD_MODEL      default cmd/deepseek/deepseek-v4.1-flash
 *   PRD_LANG       default id (id | en)
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const BASE_URL = (process.env.PRD_BASE_URL ?? "http://localhost:20128/v1").replace(/\/+$/, "");
const API_KEY = process.env.PRD_API_KEY ?? "sk_omniroute";
const DEFAULT_MODEL = process.env.PRD_MODEL ?? "cmd/deepseek/deepseek-v4.1-flash";

const fail = (msg) => {
  console.error(`Error: ${msg}`);
  process.exit(1);
};

// ---------- CLI ----------

function parseArgs(argv) {
  const out = { positional: [], file: null, model: null, lang: null, out: null, maxTokens: null, interview: false, tasks: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v == null) fail(`${a} butuh nilai`);
      return v;
    };
    if (a === "--file" || a === "-f") out.file = next();
    else if (a === "--model" || a === "-m") out.model = next();
    else if (a === "--lang") out.lang = next();
    else if (a === "--out" || a === "-o") out.out = next();
    else if (a === "--max-tokens") out.maxTokens = next();
    else if (a === "--interview" || a === "-i") out.interview = true;
    else if (a === "--tasks" || a === "-t") out.tasks = true;
    else if (a === "--help" || a === "-h") {
      console.log(HELP);
      process.exit(0);
    } else if (a.startsWith("-")) fail(`argumen tidak dikenal: ${a}`);
    else out.positional.push(a);
  }
  if (out.maxTokens != null) {
    const n = Number(out.maxTokens);
    if (!Number.isInteger(n) || n < 256 || n > 65536) {
      fail(`--max-tokens harus bilangan bulat 256..65536, dapat: "${out.maxTokens}"`);
    }
    out.maxTokens = n;
  }
  return out;
}

const HELP = `PRD Maker — prompt -> PRD lengkap via OmniRoute

Usage:
  node prd.mjs "<ide>"                  sekali jalan: ide -> PRD.md
  node prd.mjs "<ide>" --interview      5-7 pertanyaan klarifikasi dulu, jawab di terminal
  node prd.mjs "<ide>" --tasks          PRD.md + TASKS.md (daftar task untuk coding agent)
  node prd.mjs --file ide.txt -i -t     gabungan
  cat ide.txt | node prd.mjs            ide dari stdin

Opsi:
  -m, --model <id>       model OmniRoute (default: $PRD_MODEL atau cmd/deepseek/deepseek-v4.1-flash)
  -o, --out <dir>        folder output (default: ./output)
      --lang <id|en>     bahasa PRD (default: $PRD_LANG atau id)
      --max-tokens <n>   batas token keluaran (256..65536, default: 32768)
  -i, --interview        tanya-jawab klarifikasi sebelum menyusun PRD
  -t, --tasks            buat juga TASKS.md dari PRD

Env: PRD_BASE_URL, PRD_API_KEY, PRD_MODEL, PRD_LANG
Output: <out>/<slug>-<timestamp>-PRD.md dan (opsional) -TASKS.md`;

// ---------- Prompt PRD ----------

// [id, en] — nomor section tetap 1..15 supaya validasi heading sama untuk dua bahasa.
const SECTIONS = [
  ["Ringkasan Eksekutif", "Executive Summary"],
  ["Masalah & Peluang", "Problem & Opportunity"],
  ["Tujuan & Metrik Sukses (metrik terukur)", "Goals & Success Metrics (measurable)"],
  ["Target Pengguna & Persona (2-4 persona, tiap persona: konteks, pain point, goal)", "Target Users & Personas (2-4 personas, each: context, pain points, goals)"],
  ["Ruang Lingkup (Scope In) — daftar eksplisit yang DIKERJAKAN", "In Scope — explicit list of what WILL be built"],
  ["Non-Goals (Scope Out) — eksplisit yang TIDAK dikerjakan di versi ini", "Non-Goals (Out of Scope) — explicit list of what will NOT be built in this version"],
  ["Fitur (untuk setiap fitur: ID, prioritas P0/P1/P2, deskripsi, alur pengguna singkat, criteria penerimaan/acceptance criteria dalam daftar periksa terukur)", "Features (for each feature: ID, priority P0/P1/P2, description, brief user flow, acceptance criteria as a measurable checklist)"],
  ['User Stories (format "Sebagai <peran>, saya ingin <aksi>, sehingga <manfaat>" + acceptance criteria)', 'User Stories (format "As a <role>, I want <action>, so that <benefit>" + acceptance criteria)'],
  ["Struktur Data (entitas utama + field penting + relasi)", "Data Model (main entities + key fields + relationships)"],
  ["Arsitektur & Tech Stack (rekomendasi konkret + alasan singkat, sesuaikan skala produk)", "Architecture & Tech Stack (concrete recommendations + brief rationale, matched to product scale)"],
  ["Halaman & Alur UI (daftar halaman/rute dan fungsi masing-masing)", "Pages & UI Flow (list of pages/routes and each one's function)"],
  ["API / Kontrak Utama (endpoint utama: method, path, request, response)", "Key API Contracts (main endpoints: method, path, request, response)"],
  ["Risiko & Mitigasi", "Risks & Mitigations"],
  ["Milestone & Urutan Pengerjaan (fase bertahap yang bisa dieksekusi agent coding dari atas ke bawah)", "Milestones & Execution Order (phased stages an AI coding agent can execute top-down)"],
  ["Pertanyaan Terbuka", "Open Questions"],
];

function structureList(lang) {
  return SECTIONS.map(([id, en], i) => `## ${i + 1}. ${lang === "en" ? en : id}`).join("\n");
}

function systemPrompt(lang) {
  const bahasa = lang === "en" ? "ENGLISH" : "BAHASA INDONESIA";
  const asumsi = lang === "en" ? "[assumption]" : "[asumsi]";
  const kualitas =
    lang === "en"
      ? `- Specific, not generic: name real behaviors, limits, and important edge cases.
- P0 features must be enough to launch a usable first version; do not bloat.
- Acceptance criteria must be verifiable (measurable/observable), not opinions.
- Milestones must have a sensible dependency order for an AI coding agent.`
      : `- Spesifik, tidak generik: sebut perilaku nyata, batas, dan edge case penting.
- Fitur P0 harus cukup untuk meluncurkan versi pertama yang usable; jangan bengkak.
- Acceptance criteria harus bisa diverifikasi (terukur/terlihat), bukan opini.
- Milestone harus punya urutan dependensi yang masuk akal untuk dieksekusi agent coding.`;

  return `Kamu adalah senior product manager yang menulis PRD (Product Requirements Document) yang lengkap, tajam, dan langsung bisa dieksekusi.

TULIS SEMUA OUTPUT DALAM ${bahasa}. Keluarkan HANYA dokumen PRD dalam format Markdown — tanpa pembuka, tanpa penutup, tanpa blok kode pembungkus.

Gunakan PERSIS struktur dan judul heading berikut (isi detail dan spesifik berdasarkan ide dan jawaban klarifikasi user; jika info tidak tersedia, buat asumsi yang masuk akal dan tandai ${asumsi}):

# <Nama Produk>
${structureList(lang)}

Aturan kualitas:
${kualitas}`;
}

// ---------- Prompt TASKS ----------

function tasksSystem(lang) {
  const bahasa = lang === "en" ? "ENGLISH" : "BAHASA INDONESIA";
  return `Kamu adalah tech lead yang mengubah PRD menjadi daftar task siap eksekusi untuk AI coding agent.

TULIS SEMUA OUTPUT DALAM ${bahasa}. Keluarkan HANYA dokumen TASKS.md dalam format Markdown — tanpa pembuka, tanpa penutup, tanpa blok kode pembungkus.

Format WAJIB:

# TASKS — <Nama Produk>
> Turunan dari PRD. Kerjakan berurutan dari atas; satu task kecil dan fokus (kasar: ≤ setengah hari kerja).

## Fase <n> — <nama fase, mengikuti milestone PRD>
- [ ] **T01** — <judul task> | selesai jika: <kriteria terukur, biasanya perilaku yang bisa dijalankan/dilihat>
- [ ] **T02** — ... 

Aturan:
- Setiap task harus bisa dikerjakan agent tanpa keputusan produk baru (keputusan sudah ada di PRD).
- Kriteria "selesai jika" harus terverifikasi: perintah jalan, layar tampak, data tersimpan, test lulus.
- Urutkan sesuai dependensi (setup -> data -> fitur inti P0 -> integrasi -> P1 -> polish/deploy).
- Jangan menambah fitur di luar PRD; jika ada celah, masukkan ke blok terakhir "## Catatan" dengan alasannya.`;
}

// ---------- OmniRoute call (streaming SSE) ----------

async function streamCompletion({ model, system, user, maxTokens, onProgress }) {
  let res;
  try {
    res = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({
        model,
        stream: true,
        max_tokens: maxTokens,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
  } catch (e) {
    const code = e?.cause?.code ?? e?.code;
    if (code === "ECONNREFUSED") fail(`Tidak bisa connect ke ${BASE_URL}. OmniRoute sudah jalan?`);
    fail(`Gagal connect: ${e?.cause?.message ?? e.message}`);
  }

  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => "");
    fail(`OmniRoute ${res.status} ${res.statusText}\n${body.slice(0, 500)}`);
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let thinkingChars = 0;
  let usage = null;
  let usedModel = model;
  let finish = null;
  let lastProgress = 0;

  const tick = (force = false) => {
    const now = Date.now();
    if (!onProgress || (!force && now - lastProgress < 400)) return;
    lastProgress = now;
    onProgress({ contentChars: content.length, thinkingChars });
  };

  for await (const chunk of res.body) {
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
        continue; // keepalive
      }
      if (json.model) usedModel = json.model;
      if (json.usage) usage = json.usage;
      const choice = json.choices?.[0];
      if (choice?.finish_reason) finish = choice.finish_reason;
      const delta = choice?.delta;
      if (!delta) continue;
      if (delta.reasoning_content) thinkingChars += delta.reasoning_content.length;
      if (delta.content) {
        content += delta.content;
        tick();
      }
    }
  }
  tick(true);

  return { content: content.trim(), usage, model: usedModel, finish, thinkingChars };
}

function reportWarnings(prefix, { finish, usage }) {
  if (finish === "length") console.warn(`${prefix}Peringatan: output terpotong (finish_reason=length). Naikkan --max-tokens.`);
  if (usage) {
    console.log(`${prefix}Token: prompt=${usage.prompt_tokens} completion=${usage.completion_tokens} (reasoning=${usage.completion_tokens_details?.reasoning_tokens ?? 0})`);
  }
}

// ---------- helpers ----------

const slugify = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 48) || "prd";

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");

function cleanContent(content) {
  let cleaned = content.replace(/istration[\s\S]*?<\/think>/gi, "").trim();
  cleaned = cleaned.replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i, "$1");
  const i = cleaned.search(/^# /m);
  if (i > 0) cleaned = cleaned.slice(i);
  return cleaned.trim();
}

async function readIdea({ positional, file }) {
  if (file) {
    return (await readFile(file, "utf8")).trim();
  }
  if (positional.length > 0) return positional.join(" ").trim();
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    const s = Buffer.concat(chunks).toString("utf8").trim();
    if (s) return s;
  }
  console.error(HELP);
  fail("ide kosong: kasih teks ide sebagai argumen, --file, atau stdin");
}

// ---------- interview ----------

async function generateQuestions({ model, idea, lang }) {
  const sys =
    lang === "en"
      ? `Kamu mempersiapkan penulisan PRD. Buat 5-7 pertanyaan klarifikasi PALING MENENTUKAN tentang ide produk ini — pertanyaan yang jawabannya paling mengubah arah PRD (target pengguna, platform, monetisasi, batasan teknis, scope versi pertama, integrasi wajib). Jawab HANYA dengan JSON array of strings, tanpa penjelasan lain.`
      : `Kamu mempersiapkan penulisan PRD. Buat 5-7 pertanyaan klarifikasi PALING MENENTUKAN tentang ide produk ini — pertanyaan yang jawabannya paling mengubah arah PRD (target pengguna, platform, monetisasi, batasan teknis, scope versi pertama, integrasi wajib). Jawab HANYA dengan JSON array of strings, tanpa penjelasan lain.`;
  const { content, finish } = await streamCompletion({ model, system: sys, user: `Ide produk:\n\n${idea}`, maxTokens: 2048 });
  // ekstrak JSON array dengan defensif
  const m = content.match(/\[[\s\S]*\]/);
  if (m) {
    try {
      const arr = JSON.parse(m[0]);
      const qs = arr.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim());
      if (qs.length) return qs;
    } catch { /* jatuh ke fallback */ }
  }
  if (finish === "length") fail("Daftar pertanyaan terpotong (finish_reason=length). Coba lagi.");
  // fallback: anggap tiap baris pertanyaan
  const lines = content.split("\n").map((l) => l.replace(/^[-*\d.)\s]+/, "").trim()).filter((l) => l.endsWith("?"));
  if (lines.length) return lines.slice(0, 7);
  fail(`Gagal membaca pertanyaan dari model:\n${content.slice(0, 300)}`);
}

async function askUser(questions) {
  if (!process.stdin.isTTY) {
    fail("--interview butuh terminal interaktif untuk menjawab. Jalankan langsung di terminal, bukan lewat pipe/script.");
  }
  const rl = readline.createInterface({ input, output });
  const qa = [];
  console.log(`\nPertanyaan klarifikasi (${questions.length}) — jawab lalu Enter; kosongkan untuk lewati:\n`);
  for (let i = 0; i < questions.length; i++) {
    const answer = (await rl.question(`${i + 1}. ${questions[i]}\n   > `)).trim();
    qa.push({ q: questions[i], a: answer });
  }
  rl.close();
  return qa;
}

function qaBlock(qa, lang) {
  const skipped = lang === "en" ? "(not answered)" : "(tidak dijawab)";
  const header = lang === "en" ? "Clarification answers:" : "Jawaban klarifikasi:";
  const lines = qa.map(({ q, a }, i) => `${i + 1}. Q: ${q}\n   A: ${a || skipped}`);
  return `\n\n${header}\n${lines.join("\n")}`;
}

// ---------- main ----------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const idea = await readIdea(args);
  const lang = args.lang ?? process.env.PRD_LANG ?? "id";
  if (!["id", "en"].includes(lang)) fail(`--lang harus id atau en, bukan "${lang}"`);
  const model = args.model ?? DEFAULT_MODEL;
  const maxTokens = args.maxTokens ?? 32768;
  const outDir = args.out ?? "./output";
  const fileStamp = stamp();

  console.log(`Model  : ${model}`);
  console.log(`Gateway: ${BASE_URL}`);
  console.log(`Ide    : ${idea.slice(0, 100)}${idea.length > 100 ? "…" : ""}`);

  let contextBlock = "";
  if (args.interview) {
    console.log("\n[1/2] Menyiapkan pertanyaan klarifikasi…");
    const questions = await generateQuestions({ model, idea, lang });
    const qa = await askUser(questions);
    contextBlock = qaBlock(qa, lang);
  }

  const userPrompt = `Ide produk:\n\n${idea}${contextBlock}\n\nBuat PRD lengkap sesuai struktur wajib.`;

  const progress = (label) => ({ contentChars, thinkingChars: th }) => {
    process.stdout.write(`\r${label} jawaban ${contentChars.toLocaleString("id-ID")} char (reasoning ${th.toLocaleString("id-ID")} char)   `);
  };

  console.log(`\n[${args.interview ? "2" : "1"}/${args.tasks ? "2" : "1"}] Membuat PRD…`);
  const prd = await streamCompletion({
    model,
    system: systemPrompt(lang),
    user: userPrompt,
    maxTokens,
    onProgress: progress("Membuat PRD…"),
  });
  process.stdout.write("\n");

  if (!prd.content) {
    fail(prd.thinkingChars > 0
      ? "Model hanya menghasilkan reasoning (max_tokens terlalu kecil? naikkan --max-tokens)."
      : "Model tidak mengembalikan content.");
  }

  const prdMd = cleanContent(prd.content);

  await mkdir(outDir, { recursive: true });
  const prdFile = path.join(outDir, `${slugify(idea)}-${fileStamp}-PRD.md`);
  await writeFile(prdFile, prdMd + "\n", "utf8");

  console.log(`PRD    -> ${prdFile}`);
  console.log(`Model terpakai: ${prd.model}`);
  reportWarnings("", prd);

  // validasi heading PRD: section wajib 1..15
  const missing = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].filter(
    (n) => !new RegExp(`^## ${n}\\.`, "m").test(prdMd)
  );
  if (missing.length) console.warn(`Peringatan: section wajib hilang: ${missing.join(", ")}`);

  if (args.tasks) {
    const label = args.interview ? "[2/2]" : "[2/2]";
    console.log(`\n${label} Membuat TASKS.md dari PRD…`);
    const tasks = await streamCompletion({
      model,
      system: tasksSystem(lang),
      user: `PRD:\n\n${prdMd}\n\nUbah PRD ini menjadi TASKS.md sesuai format wajib.`,
      maxTokens,
      onProgress: progress("Membuat TASKS…"),
    });
    process.stdout.write("\n");
    if (!tasks.content) fail("Model tidak mengembalikan content untuk TASKS.");
    const tasksMd = cleanContent(tasks.content);
    const tasksFile = path.join(outDir, `${slugify(idea)}-${fileStamp}-TASKS.md`);
    await writeFile(tasksFile, tasksMd + "\n", "utf8");
    console.log(`TASKS  -> ${tasksFile}`);
    reportWarnings("", tasks);
    if (missing.length) {
      console.warn("Catatan: PRD di atas tidak lengkap — TASKS.md dibuat dari PRD yang sama, review manual disarankan.");
    }
  }

  if (missing.length) process.exitCode = 2; // sinyal untuk pemanggil script, bukan gagal jalan
}

main().catch((e) => {
  const code = e?.cause?.code ?? e?.code;
  if (code === "ECONNREFUSED") fail(`Tidak bisa connect ke ${BASE_URL}. OmniRoute sudah jalan?`);
  fail(e?.stack ?? String(e));
});
