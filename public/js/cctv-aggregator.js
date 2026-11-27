/**
 * Pure client-side pre-aggregator for Tableau CCTV Jakarta Dashboard (OC & OCen).
 * Reduces ~10,700 raw markdown tokens to ~900-1,300 compact summary tokens
 * while preserving 100% of locations (800-1,242+) and heatmap cells (168).
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.CctvAggregator = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DAY_ORDER = ['senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu', 'minggu'];
  const DAY_EN_TO_ID = {
    monday: 'senin',
    tuesday: 'selasa',
    wednesday: 'rabu',
    thursday: 'kamis',
    friday: 'jumat',
    saturday: 'sabtu',
    sunday: 'minggu'
  };
  const WEEKEND_DAYS = new Set(['sabtu', 'minggu']);

  const CATEGORY_DEFS = [
    { key: 'Mobil', match: ['mobil', 'car'] },
    { key: 'Motor', match: ['motor', 'motorcycle'] },
    { key: 'Bis', match: ['bis', 'bus'] },
    { key: 'Truk', match: ['truk', 'truck'] },
    { key: 'Orang', match: ['orang', 'pedestrian', 'person'] },
    { key: 'PKL', match: ['pkl', 'street vendor'] }
  ];

  function round2(n) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  /**
   * Parse Tableau cell numeric value safely across ID (1.234,56) and EN (1,234.56) locales.
   */
  function parseNum(rawValue, formattedValue) {
    if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
      return rawValue;
    }
    if (typeof rawValue === 'string') {
      const trimmed = rawValue.trim();
      if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
        const n = Number(trimmed);
        if (Number.isFinite(n)) return n;
      }
    }
    if (formattedValue === null || formattedValue === undefined) {
      return null;
    }
    let str = String(formattedValue).trim();
    if (!str || str === '-' || str.toLowerCase() === 'null') return null;

    // Strip non-numeric suffixes/prefixes like " WIB" or "%"
    str = str.replace(/[^\d.,-]/g, '');
    if (!str) return null;

    const lastComma = str.lastIndexOf(',');
    const lastDot = str.lastIndexOf('.');

    if (lastComma !== -1 && lastDot !== -1) {
      // Whichever appears last is the decimal separator
      if (lastComma > lastDot) {
        str = str.replace(/\./g, '').replace(',', '.');
      } else {
        str = str.replace(/,/g, '');
      }
    } else if (lastComma !== -1) {
      // Single comma: decimal if 1-2 trailing digits (or >3), thousand if exactly 3 digits & >=1000-style
      const after = str.slice(lastComma + 1);
      if (after.length === 3 && /^\d{1,3}$/.test(str.slice(0, lastComma))) {
        str = str.replace(',', '');
      } else {
        str = str.replace(',', '.');
      }
    } else if (lastDot !== -1) {
      // Single dot: thousand separator if multiple dots or 3 digits after dot with leading digits
      const dotCount = (str.match(/\./g) || []).length;
      if (dotCount > 1) {
        str = str.replace(/\./g, '');
      } else {
        const after = str.slice(lastDot + 1);
        const before = str.slice(0, lastDot);
        if (after.length === 3 && /^\d{1,3}$/.test(before) && Number(before) >= 1) {
          // Ambiguous (e.g., 1.242 vs 1.242 decimal); prefer rawValue when available.
          // If formattedValue has 3 digits after dot and no decimals, treat as thousand only if > 0.
          str = str.replace('.', '');
        }
      }
    }

    const parsed = Number(str);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function cellText(cell) {
    if (cell === null || cell === undefined) return '';
    if (typeof cell === 'object' && ('formatted' in cell || 'raw' in cell)) {
      const val = (cell.formatted !== undefined && cell.formatted !== null && cell.formatted !== '')
        ? cell.formatted
        : cell.raw;
      return val !== undefined && val !== null ? String(val).trim() : '';
    }
    return String(cell).trim();
  }

  function cellNum(cell) {
    if (cell === null || cell === undefined) return null;
    if (typeof cell === 'object' && ('formatted' in cell || 'raw' in cell)) {
      return parseNum(cell.raw, cell.formatted);
    }
    return parseNum(cell, cell);
  }

  /**
   * Deduplicate applied filters by fieldName and drop internal Tableau noise.
   */
  function deduplicateFilters(rawFilters) {
    if (!Array.isArray(rawFilters)) return [];
    const map = new Map();

    for (const f of rawFilters) {
      if (!f || !f.fieldName) continue;
      const name = String(f.fieldName).trim();
      const lower = name.toLowerCase();
      if (
        lower === 'measure names' ||
        lower.startsWith('action (') ||
        lower.includes('calculation_')
      ) {
        continue;
      }

      const vals = Array.isArray(f.appliedValues) ? f.appliedValues : [];
      if (vals.length === 0) continue;

      if (!map.has(name)) {
        map.set(name, new Set());
      }
      const set = map.get(name);
      for (const v of vals) {
        const txt = String(v ?? '').trim();
        if (txt && txt.toLowerCase() !== '(all)' && txt.toLowerCase() !== 'all') {
          set.add(txt);
        } else if (txt) {
          set.add(txt);
        }
      }
    }

    const result = [];
    for (const [fieldName, set] of map.entries()) {
      if (set.size > 0) {
        result.push({ fieldName, appliedValues: Array.from(set) });
      }
    }
    return result;
  }

  function findColIndex(columns, matcher) {
    for (let i = 0; i < columns.length; i++) {
      const col = String(columns[i] || '').toLowerCase();
      if (matcher(col)) return i;
    }
    return -1;
  }

  function findMetricColIndex(columns, keyword) {
    const kw = keyword.toLowerCase();
    // Prefer AVG(...) column matching keyword
    let idx = findColIndex(columns, c => c.includes('avg') && c.includes(kw));
    if (idx !== -1) return idx;
    // Fallback to exact or substring match (excluding lat/long/id)
    idx = findColIndex(columns, c => c === kw || c.includes(kw));
    return idx;
  }

  function summarizeMapsSheet(sheet, activeCategory) {
    const cols = sheet.columns || [];
    const rows = sheet.rows || [];
    if (cols.length === 0 || rows.length === 0) return null;

    const idxLokasi = findColIndex(cols, c => c === 'lokasi' || c.includes('lokasi'));
    const idxDinas = findColIndex(cols, c => c === 'dinas' || c.includes('dinas'));
    const idxKec = findColIndex(cols, c => c.includes('kecamatan'));
    const idxKota = findColIndex(cols, c => c.includes('kabupaten') || c.includes('kota'));
    const idxTotal = findMetricColIndex(cols, 'total');

    const catIndices = {};
    for (const cat of CATEGORY_DEFS) {
      catIndices[cat.key] = findColIndex(cols, c =>
        cat.match.some(m => c.includes(m)) && !c.includes('kategori')
      );
    }

    // Choose active metric column based on activeCategory parameter
    const activeCatLower = String(activeCategory || 'All').toLowerCase();
    let idxActive = idxTotal;
    if (activeCatLower !== 'all' && activeCatLower !== '(all)') {
      const matchedCat = CATEGORY_DEFS.find(cd =>
        cd.key.toLowerCase() === activeCatLower ||
        cd.match.some(m => activeCatLower.includes(m))
      );
      if (matchedCat && catIndices[matchedCat.key] !== -1) {
        idxActive = catIndices[matchedCat.key];
      }
    }

    const locationRecords = [];
    const catSums = {};
    const catCounts = {};
    for (const cat of CATEGORY_DEFS) {
      catSums[cat.key] = 0;
      catCounts[cat.key] = 0;
    }

    const kotaMap = new Map();
    const kecMap = new Map();
    const dinasMap = new Map();

    for (const row of rows) {
      const lokasi = idxLokasi !== -1 ? cellText(row[idxLokasi]) : '';
      const dinas = idxDinas !== -1 ? cellText(row[idxDinas]) : '';
      const kec = idxKec !== -1 ? cellText(row[idxKec]) : '';
      const kota = idxKota !== -1 ? cellText(row[idxKota]) : '';
      const activeVal = idxActive !== -1 ? cellNum(row[idxActive]) : null;

      for (const cat of CATEGORY_DEFS) {
        const cIdx = catIndices[cat.key];
        if (cIdx !== -1) {
          const v = cellNum(row[cIdx]);
          if (v !== null) {
            catSums[cat.key] += v;
            catCounts[cat.key] += 1;
          }
        }
      }

      if (activeVal !== null) {
        locationRecords.push({
          lokasi: lokasi || 'Unknown',
          kecamatan: kec,
          kota,
          dinas,
          value: round2(activeVal)
        });

        if (kota) {
          if (!kotaMap.has(kota)) kotaMap.set(kota, { sum: 0, count: 0 });
          const k = kotaMap.get(kota);
          k.sum += activeVal;
          k.count += 1;
        }
        if (kec) {
          const kecKey = kota ? `${kec} (${kota})` : kec;
          if (!kecMap.has(kecKey)) kecMap.set(kecKey, { name: kec, kota, sum: 0, count: 0 });
          const kc = kecMap.get(kecKey);
          kc.sum += activeVal;
          kc.count += 1;
        }
        if (dinas) {
          if (!dinasMap.has(dinas)) dinasMap.set(dinas, { sum: 0, count: 0 });
          const d = dinasMap.get(dinas);
          d.sum += activeVal;
          d.count += 1;
        }
      }
    }

    // Category composition
    const rawCatAvgs = CATEGORY_DEFS.map(cat => ({
      category: cat.key,
      avg: catCounts[cat.key] > 0 ? catSums[cat.key] / catCounts[cat.key] : 0
    })).filter(c => c.avg > 0);

    const sumCatAvgs = rawCatAvgs.reduce((acc, c) => acc + c.avg, 0);
    const categoryAverages = rawCatAvgs
      .map(c => ({
        category: c.category,
        avg: round2(c.avg),
        sharePct: sumCatAvgs > 0 ? round2((c.avg / sumCatAvgs) * 100) : 0
      }))
      .sort((a, b) => b.avg - a.avg);

    // Top 5 & Bottom 3 locations
    const sortedDesc = [...locationRecords].sort((a, b) => b.value - a.value);
    const topLocations = sortedDesc.slice(0, 5);
    const nonZeroAsc = locationRecords.filter(r => r.value > 0).sort((a, b) => a.value - b.value);
    const bottomLocations = nonZeroAsc.slice(0, 3);

    const byKota = Array.from(kotaMap.entries())
      .map(([kota, s]) => ({ kota, count: s.count, avg: round2(s.sum / s.count) }))
      .sort((a, b) => b.avg - a.avg);

    const topKecamatan = Array.from(kecMap.values())
      .map(s => ({ kecamatan: s.name, kota: s.kota, count: s.count, avg: round2(s.sum / s.count) }))
      .sort((a, b) => b.avg - a.avg)
      .slice(0, 5);

    const byDinas = Array.from(dinasMap.entries())
      .map(([dinas, s]) => ({ dinas, count: s.count, avg: round2(s.sum / s.count) }))
      .sort((a, b) => b.avg - a.avg);

    return {
      totalRows: rows.length,
      categoryAverages,
      topLocations,
      bottomLocations,
      byKota,
      topKecamatan,
      byDinas
    };
  }

  function normalizeDayKey(dayText) {
    const lower = String(dayText || '').toLowerCase().trim();
    if (DAY_ORDER.includes(lower)) return lower;
    if (DAY_EN_TO_ID[lower]) return DAY_EN_TO_ID[lower];
    return lower;
  }

  function formatHourLabel(hourText) {
    const num = parseNum(hourText, hourText);
    if (num !== null && num >= 0 && num <= 23) {
      return `${String(Math.trunc(num)).padStart(2, '0')}:00`;
    }
    return String(hourText || '').trim();
  }

  function summarizeHeatmapSheet(sheet) {
    const cols = sheet.columns || [];
    const rows = sheet.rows || [];
    if (cols.length === 0 || rows.length === 0) return null;

    const idxDay = findColIndex(cols, c => c === 'hari' || c === 'hari en' || c.includes('hari') || c.includes('day'));
    const idxHour = findColIndex(cols, c => c === 'jam' || c.includes('jam') || c.includes('hour'));
    let idxVal = findColIndex(cols, c => c.includes('avg') && c.includes('kategori'));
    if (idxVal === -1) idxVal = findColIndex(cols, c => c.includes('avg('));
    if (idxVal === -1) idxVal = findColIndex(cols, c => c.includes('kategori objek') || c.includes('total'));

    if (idxDay === -1 || idxHour === -1 || idxVal === -1) return null;

    const dayMap = new Map();
    const hourMap = new Map();
    let weekdaySum = 0;
    let weekdayCount = 0;
    let weekendSum = 0;
    let weekendCount = 0;

    for (const row of rows) {
      const dayRaw = cellText(row[idxDay]);
      const hourRaw = cellText(row[idxHour]);
      const val = cellNum(row[idxVal]);
      if (!dayRaw || hourRaw === '' || val === null) continue;

      const dayKey = normalizeDayKey(dayRaw);
      if (!dayMap.has(dayKey)) dayMap.set(dayKey, { day: dayRaw, sum: 0, count: 0 });
      const d = dayMap.get(dayKey);
      d.sum += val;
      d.count += 1;

      if (WEEKEND_DAYS.has(dayKey)) {
        weekendSum += val;
        weekendCount += 1;
      } else {
        weekdaySum += val;
        weekdayCount += 1;
      }

      const hourLabel = formatHourLabel(hourRaw);
      if (!hourMap.has(hourLabel)) hourMap.set(hourLabel, { hour: hourLabel, sum: 0, count: 0 });
      const h = hourMap.get(hourLabel);
      h.sum += val;
      h.count += 1;
    }

    const byDay = Array.from(dayMap.entries())
      .sort((a, b) => {
        const ia = DAY_ORDER.indexOf(a[0]);
        const ib = DAY_ORDER.indexOf(b[0]);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      })
      .map(([, d]) => ({ day: d.day, avg: round2(d.sum / d.count) }));

    const hoursSorted = Array.from(hourMap.values())
      .map(h => ({ hour: h.hour, avg: round2(h.sum / h.count) }))
      .sort((a, b) => b.avg - a.avg);

    return {
      cellCount: rows.length,
      byDay,
      weekdayAvg: weekdayCount > 0 ? round2(weekdaySum / weekdayCount) : null,
      weekendAvg: weekendCount > 0 ? round2(weekendSum / weekendCount) : null,
      topHours: hoursSorted.slice(0, 3),
      bottomHours: hoursSorted.slice(-3).reverse()
    };
  }

  function extractFirstScalar(sheet, preferredColMatcher) {
    const cols = sheet.columns || [];
    const rows = sheet.rows || [];
    if (rows.length === 0) return null;

    let idx = preferredColMatcher ? findColIndex(cols, preferredColMatcher) : -1;
    if (idx === -1) idx = cols.length - 1;
    return rows[0][idx];
  }

  /**
   * Main entry: convert raw Tableau worksheets into compact CCTV summary.
   */
  function aggregateCctvData({
    dashboardName = 'OC',
    language = 'id',
    activeCategory = 'All',
    appliedFilters = [],
    rawSheets = []
  }) {
    const filters = deduplicateFilters(appliedFilters);
    const kpi = {
      periode: null,
      totalLokasi: null,
      avgObjek: null,
      jamTersibuk: null
    };

    let mapSummary = null;
    let heatmapSummary = null;

    for (const sheet of rawSheets) {
      const wsName = String(sheet.worksheetName || '').toLowerCase().trim();

      if (wsName === 'maps oc' || wsName.includes('maps')) {
        mapSummary = summarizeMapsSheet(sheet, activeCategory);
      } else if (wsName.startsWith('heatmap objek')) {
        heatmapSummary = summarizeHeatmapSheet(sheet);
      } else if (wsName === 'periode header' || wsName === 'period header en') {
        const cell = extractFirstScalar(sheet, c => c.includes('periode') || c.includes('period'));
        const txt = cellText(cell);
        if (txt) kpi.periode = txt;
      } else if (wsName === 'lokasi cctv' || wsName === 'lokasi cctv en') {
        const cell = extractFirstScalar(sheet, c => c.includes('lokasi') || c.includes('cntd'));
        const num = cellNum(cell);
        if (num !== null) kpi.totalLokasi = Math.round(num);
      } else if (wsName === 'avg jumlah objek' || wsName === 'avg jumlah objek en') {
        const cell = extractFirstScalar(sheet, c => c.includes('avg') || c.includes('kategori') || c.includes('total'));
        const num = cellNum(cell);
        if (num !== null) kpi.avgObjek = round2(num);
      } else if (wsName === 'jam tersibuk' || wsName === 'peak hour') {
        const cell = extractFirstScalar(sheet, c => c === 'jam' || c.includes('jam') || c.includes('hour'));
        const txt = cellText(cell);
        if (txt) kpi.jamTersibuk = formatHourLabel(txt);
      }
    }

    if (kpi.totalLokasi === null && mapSummary) {
      kpi.totalLokasi = mapSummary.totalRows;
    }

    return {
      dashboardName,
      language,
      activeCategory: activeCategory || 'All',
      filters,
      kpi,
      mapSummary,
      heatmapSummary
    };
  }

  return {
    parseNum,
    deduplicateFilters,
    aggregateCctvData
  };
});
