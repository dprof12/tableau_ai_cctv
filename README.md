# Tableau AI Insight — CCTV Jakarta (`tableau-ai-cctv`)

Versi khusus dan teroptimasi dari `tableau_ai` untuk dashboard **CCTV Object Counting Jakarta** (`OC` & `OCen`).

## Masalah yang Diselesaikan
Pada `tableau_ai` generik sebelumnya:
- `Maps OC` mengirim 100 baris mentah × 14 kolom (termasuk `Latitude` & `Longitude`) sebagai tabel Markdown (~10.699 input token) dan tetap terpotong sehingga AI tidak melihat keseluruhan 800+ titik lokasi.
- `Heatmap Objek` (168 sel) juga terpotong di baris ke-100.
- `Filter Aktif` (`Tahun: 2026`) terduplikasi 6× dari setiap worksheet.
- Tab bahasa Inggris `OCen` tidak terdeteksi oleh regex lama.

## Optimasi di `tableau-ai-cctv`
1. **Client Pre-Aggregation (`public/js/cctv-aggregator.js`)**:
   - Membaca penuh hingga 3.000 baris `Maps OC` & 250 baris `Heatmap Objek` di browser (0 token), lalu meringkas menjadi KPI, komposisi 6 kategori, Top 5 & Bottom 3 lokasi, agregasi per Kota, Top 5 Kecamatan, per Dinas, rata-rata 7 hari, Weekday vs Weekend, dan Top/Bottom 3 jam.
   - Membuang `Latitude` & `Longitude` serta melakukan deduplikasi `appliedFilters`.
   - Membaca parameter aktif `Kategori Objek` (`Object Category`).
2. **Client Caching (`sessionStorage`)**: kombinasi filter & kategori yang sama langsung dimuat instan (0 token).
3. **Prompt Khusus CCTV (`api/generate-insight.js`)**: memangkas input token dari **~10.700** menjadi **~800–1.200 token** (~90% lebih hemat).
4. **Deteksi Bahasa `OCen`**: otomatis mengenali tab `OCen` sebagai `en`.

## Pengujian Lokal
```bash
npm install
npm run test-insight
```

## Deploy ke Vercel
1. Push folder ini ke repo GitHub baru (mis. `tableau-ai-cctv`).
2. Import ke Vercel dan atur Environment Variables:
   - `AI_PROVIDER` (`openrouter` / `gemini` / `openai`)
   - `AI_API_KEY` (atau `OPENROUTER_API_KEY` / `GEMINI_API_KEY` / `OPENAI_API_KEY`)
   - `AI_MODEL` (mis. `google/gemini-2.5-flash`)
3. Pastikan URL di `tableau-ai-cctv.trex` sesuai domain Vercel Anda (`https://tableau-ai-cctv.vercel.app/ui.html`).
