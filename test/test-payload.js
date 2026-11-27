/**
 * Benchmark & Verification Test for tableau-ai-cctv
 * Simulates full 818 Maps OC rows + 168 Heatmap cells + 6x duplicated filters
 * for both OC (ID) and OCen (EN).
 *
 * Run: node test/test-payload.js
 * Optional live LLM check: node test/test-payload.js --live
 */
import assert from 'node:assert/strict';
import dotenv from 'dotenv';
import handler, { buildCctvPrompt } from '../api/generate-insight.js';
import '../public/js/cctv-aggregator.js';

dotenv.config();
const { aggregateCctvData } = globalThis.CctvAggregator;

function cell(raw, formatted) {
  return { raw, formatted: formatted ?? String(raw) };
}

function buildSyntheticRawSheets(isEn) {
  const kotas = [
    'Jakarta Pusat',
    'Jakarta Selatan',
    'Jakarta Timur',
    'Jakarta Barat',
    'Jakarta Utara',
    'Kepulauan Seribu'
  ];
  const kecs = ['Senen', 'Setiabudi', 'Cakung', 'Grogol Petamburan', 'Tanjung Priok', 'Kepulauan Seribu Utara'];
  const dinasList = ['DBM', 'Dishub', 'Kominfo', 'SDA'];

  const mapCols = [
    'Latitude',
    'Longitude',
    'Dinas',
    'Lokasi',
    'Nama Proper Desa Kelurahan',
    'Nama Proper Kabupaten Kota',
    'Nama Proper Kecamatan',
    'AVG(Bis)',
    'AVG(Mobil)',
    'AVG(Motor)',
    'AVG(Orang)',
    'AVG(PKL)',
    'AVG(Total)',
    'AVG(Truk)'
  ];

  const mapRows = [];
  for (let i = 0; i < 818; i++) {
    const kIdx = i % kotas.length;
    const bis = 10 + (i % 45);
    const mobil = 300 + (i % 900);
    const motor = 400 + (i % 1400);
    const orang = 5 + (i % 80);
    const pkl = 0.5 + (i % 15);
    const truk = 20 + (i % 120);
    const total = bis + mobil + motor + orang + pkl + truk;

    mapRows.push([
      cell(-6.18 - (i % 100) * 0.001, (-6.18 - (i % 100) * 0.001).toFixed(6)),
      cell(106.82 + (i % 100) * 0.001, (106.82 + (i % 100) * 0.001).toFixed(6)),
      cell(dinasList[i % dinasList.length]),
      cell(`Titik CCTV ${i + 1}`),
      cell(`Kelurahan ${i % 50}`),
      cell(kotas[kIdx]),
      cell(kecs[kIdx]),
      cell(bis),
      cell(mobil),
      cell(motor),
      cell(orang),
      cell(pkl),
      cell(total),
      cell(truk)
    ]);
  }

  const days = isEn
    ? ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
    : ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];

  const heatmapCols = [isEn ? 'Hari en' : 'Hari', 'JAM', 'AVG(Kategori Objek)'];
  const heatmapRows = [];
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      const peakBoost = h === 17 ? 1500 : h === 8 ? 1100 : h === 3 ? -600 : 0;
      const weekendDrop = d >= 5 ? -350 : 0;
      const val = Math.max(200, 1800 + peakBoost + weekendDrop + d * 20 + h * 15);
      heatmapRows.push([cell(days[d]), cell(h), cell(val)]);
    }
  }

  return [
    { worksheetName: 'Maps OC', columns: mapCols, rows: mapRows },
    { worksheetName: isEn ? 'Heatmap Objek en' : 'Heatmap Objek', columns: heatmapCols, rows: heatmapRows },
    {
      worksheetName: isEn ? 'Period Header en' : 'Periode Header',
      columns: [isEn ? 'Periode Label EN' : 'Periode Label ID'],
      rows: [[cell(isEn ? 'January - November 2026' : 'Januari - November 2026')]]
    },
    {
      worksheetName: isEn ? 'Lokasi CCTV en' : 'Lokasi CCTV',
      columns: ['Total Lokasi 1'],
      rows: [[cell(818, '818')]]
    },
    {
      worksheetName: isEn ? 'Avg jumlah objek en' : 'Avg jumlah objek',
      columns: ['AVG(Kategori Objek)'],
      rows: [[cell(2394.43, isEn ? '2,394.43' : '2.394,43')]]
    },
    {
      worksheetName: isEn ? 'Peak Hour' : 'Jam Tersibuk',
      columns: ['Jam'],
      rows: [[cell(17, '17')]]
    }
  ];
}

// Simulate 6x duplicated Tahun: 2026 filter from 6 worksheets
const duplicatedFilters = Array.from({ length: 6 }, (_, idx) => ({
  worksheet: `Sheet ${idx + 1}`,
  fieldName: 'Tahun',
  appliedValues: ['2026']
}));

for (const cfg of [
  { dashboardName: 'OC', language: 'id', isEn: false },
  { dashboardName: 'OCen', language: 'en', isEn: true }
]) {
  const summary = aggregateCctvData({
    dashboardName: cfg.dashboardName,
    language: cfg.language,
    activeCategory: 'All',
    appliedFilters: duplicatedFilters,
    rawSheets: buildSyntheticRawSheets(cfg.isEn)
  });

  const built = buildCctvPrompt({ cctvSummary: summary, language: cfg.language });

  // Assertions
  assert.equal(summary.filters.length, 1, 'Filters must be deduplicated');
  assert.equal(summary.kpi.totalLokasi, 818, 'All 818 locations must be aggregated');
  assert.equal(summary.mapSummary.topLocations.length, 5, 'Must include top 5 locations');
  assert.equal(summary.heatmapSummary.cellCount, 168, 'All 168 heatmap cells must be aggregated');
  assert.equal(/latitude|longitude/i.test(built.userPrompt), false, 'Lat/Long must not be in prompt');
  assert.equal(
    (built.userPrompt.match(/Tahun: 2026/g) || []).length,
    1,
    'Tahun: 2026 must appear exactly once'
  );
  assert.ok(
    built.estimatedInputTokens < 1500,
    `Estimated tokens (${built.estimatedInputTokens}) must be < 1500`
  );

  console.log(`\n=== [${cfg.dashboardName} / ${cfg.language.toUpperCase()}] ===`);
  console.log(`Estimated Input Tokens: ${built.estimatedInputTokens} (vs 10,699 previously)`);
  console.log('--- USER PROMPT ---');
  console.log(built.userPrompt);
}

console.log('\nALL ASSERTIONS PASSED');

if (process.argv.includes('--live')) {
  const summary = aggregateCctvData({
    dashboardName: 'OC',
    language: 'id',
    activeCategory: 'All',
    appliedFilters: duplicatedFilters,
    rawSheets: buildSyntheticRawSheets(false)
  });
  await handler(
    { method: 'POST', body: { cctvSummary: summary, language: 'id' } },
    {
      setHeader: () => {},
      status: (code) => ({
        json: (data) => console.log('\n[LIVE RESPONSE]', code, JSON.stringify(data, null, 2)),
        end: () => {}
      })
    }
  );
}
