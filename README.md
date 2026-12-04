# PRD Maker

Prompt → PRD lengkap (markdown) via [OmniRoute](https://github.com) — gateway OpenAI-compatible lokal. Tanpa dependensi, Node.js 18+.

Dua antarmuka, satu fungsi inti: **ide → PRD 15 section siap eksekusi**.

## Web UI

```bash
node server.mjs          # http://localhost:5175
```

- Streaming real-time: tab **Thinking** (reasoning) lalu auto-switch ke tab **PRD** yang dirender markdown sambil streaming
- Pilih model dari daftar omniroute (dibaca live dari gateway `/v1/models`, fallback: config `opencode.jsonc`), atau ketik ID model manual
- Atur **Maks token** (256–65536), bahasa ID/EN, Stop, Salin markdown
- **Simpan ke output/** menulis `<slug>-<timestamp>-PRD.md`

## CLI

```bash
node prd.mjs "ide produk kamu"              # sekali jalan -> output/<slug>-<stamp>-PRD.md
node prd.mjs "ide" --interview              # 5-7 pertanyaan klarifikasi dulu, jawab di terminal
node prd.mjs "ide" --tasks                  # PRD.md + TASKS.md (daftar task untuk coding agent)
node prd.mjs --file ide.txt -i -t           # gabungan
```

Opsi: `-m <model>`, `-o <dir>`, `--lang id|en`, `--max-tokens <n>`.

## Konfigurasi (env)

| Var | Default |
|---|---|
| `PRD_BASE_URL` | `http://localhost:20128/v1` |
| `PRD_API_KEY` | `sk_omniroute` |
| `PRD_MODEL` | `cmd/deepseek/deepseek-v4.1-flash` |
| `PRD_LANG` | `id` |
| `PRD_PORT` (server) | `5175` |

## Keluaran

- `PRD.md` — 15 section wajib: ringkasan, masalah, metrik, persona, scope/non-goals, fitur P0–P2 + acceptance criteria, user stories, data model, tech stack, UI, API, risiko, milestone, pertanyaan terbuka. Exit code `2` kalau ada section hilang.
- `TASKS.md` — task kecil berurutan dengan kriteria "selesai jika", siap dikerjakan agent coding.

Folder `output/` di-gitignore — PRD yang dihasilkan tidak ikut ter-commit.
