/**
 * Tableau AI Insight Extension - CCTV Jakarta (Token-Optimized)
 * Pre-aggregates all CCTV locations & heatmap cells in browser before calling API.
 */

const state = {
  dashboard: null,
  availableWorksheets: [],
  filterUnregisterHandlers: [],
  debounceTimer: null,
  debounceDelayMs: 500,
  activeAbortController: null,
  isTableauEnvironment: false,
  language: 'id'
};

const elements = {
  loadingView: document.getElementById('loadingView'),
  insightView: document.getElementById('insightView'),
  errorView: document.getElementById('errorView'),
  errorMessage: document.getElementById('errorMessage')
};

document.addEventListener('DOMContentLoaded', () => {
  initTableauExtension();
});

function initTableauExtension() {
  if (typeof tableau !== 'undefined' && tableau.extensions && tableau.extensions.initializeAsync) {
    tableau.extensions.initializeAsync().then(() => {
      state.isTableauEnvironment = true;
      state.dashboard = tableau.extensions.dashboardContent.dashboard;
      state.availableWorksheets = state.dashboard.worksheets || [];

      detectDashboardLanguage();
      attachAllEventListeners();
      triggerDataExtractionAndAnalysis();
    }).catch((err) => {
      console.error('Tableau initializeAsync error:', err);
      setupBrowserPreviewMode();
    });
  } else {
    setupBrowserPreviewMode();
  }
}

function setupBrowserPreviewMode() {
  state.isTableauEnvironment = false;
  detectDashboardLanguage();

  const isEn = state.language === 'en';
  const previewText = isEn
    ? '*Waiting for Tableau CCTV data... (Open this extension inside the CCTV Dashboard to see dynamic insights).*'
    : '*Menunggu data Tableau CCTV... (Buka extension ini di dalam Dashboard CCTV untuk melihat insight dinamis).*';

  renderInsightMarkdown(previewText);
}

function attachAllEventListeners() {
  state.filterUnregisterHandlers.forEach(unregister => {
    try { unregister(); } catch (e) {}
  });
  state.filterUnregisterHandlers = [];

  state.availableWorksheets.forEach(ws => {
    try {
      state.filterUnregisterHandlers.push(
        ws.addEventListener(tableau.TableauEventType.FilterChanged, onTableauFilterChanged)
      );
      state.filterUnregisterHandlers.push(
        ws.addEventListener(tableau.TableauEventType.MarkSelectionChanged, onTableauFilterChanged)
      );
    } catch (e) {
      console.warn('Failed to attach listener on worksheet:', ws.name, e);
    }
  });

  if (state.dashboard && state.dashboard.getParametersAsync) {
    state.dashboard.getParametersAsync().then(params => {
      params.forEach(param => {
        try {
          state.filterUnregisterHandlers.push(
            param.addEventListener(tableau.TableauEventType.ParameterChanged, onTableauFilterChanged)
          );
        } catch (e) {}
      });
    }).catch(() => {});
  }
}

function onTableauFilterChanged() {
  clearTimeout(state.debounceTimer);
  const isEn = state.language === 'en';
  setLoadingState(true, isEn ? 'Filters updated...' : 'Filter diperbarui...');

  state.debounceTimer = setTimeout(() => {
    triggerDataExtractionAndAnalysis();
  }, state.debounceDelayMs);
}

function getMaxRowsForWorksheet(wsName) {
  const lower = String(wsName || '').toLowerCase().trim();
  if (lower === 'maps oc' || lower.includes('maps')) return 3000;
  if (lower.startsWith('heatmap objek')) return 250;
  return 20;
}

async function getActiveCategoryParameter() {
  if (!state.dashboard || !state.dashboard.getParametersAsync) return 'All';
  try {
    const params = await state.dashboard.getParametersAsync();
    const target = params.find(p => {
      const n = String(p.name || '').toLowerCase();
      return n.includes('kategori objek') || n.includes('object category');
    });
    if (target && target.currentValue) {
      return target.currentValue.formattedValue || target.currentValue.value || 'All';
    }
  } catch (e) {
    console.warn('Could not read category parameter:', e);
  }
  return 'All';
}

function buildCacheKey(summary) {
  const keyObj = {
    d: summary.dashboardName,
    l: summary.language,
    c: summary.activeCategory,
    f: summary.filters,
    n: summary.kpi?.totalLokasi,
    a: summary.kpi?.avgObjek
  };
  return `cctv_ai_v1:${JSON.stringify(keyObj)}`;
}

async function triggerDataExtractionAndAnalysis() {
  if (state.activeAbortController) {
    state.activeAbortController.abort();
  }
  state.activeAbortController = new AbortController();
  const currentSignal = state.activeAbortController.signal;

  detectDashboardLanguage();
  setLoadingState(true);

  try {
    let cctvSummary;

    if (state.isTableauEnvironment && state.dashboard) {
      const rawSheets = [];
      const allAppliedFilters = [];
      const activeCategory = await getActiveCategoryParameter();

      for (const ws of state.availableWorksheets) {
        try {
          const maxRows = getMaxRowsForWorksheet(ws.name);
          const summaryData = await ws.getSummaryDataAsync({ maxRows });
          const wsFilters = await ws.getFiltersAsync();

          const columns = summaryData.columns.map(c => c.fieldName);
          const rows = summaryData.data.map(r =>
            r.map(cell => ({
              raw: cell.value,
              formatted: cell.formattedValue
            }))
          );

          wsFilters.forEach(f => {
            if (f.appliedValues && f.appliedValues.length > 0) {
              allAppliedFilters.push({
                worksheet: ws.name,
                fieldName: f.fieldName,
                appliedValues: f.appliedValues.map(v => v.formattedValue || v.value)
              });
            }
          });

          rawSheets.push({
            worksheetName: ws.name,
            columns,
            rows
          });
        } catch (err) {
          console.warn(`Could not read data from worksheet ${ws.name}:`, err);
        }
      }

      cctvSummary = window.CctvAggregator.aggregateCctvData({
        dashboardName: state.dashboard.name || 'OC',
        language: state.language,
        activeCategory,
        appliedFilters: allAppliedFilters,
        rawSheets
      });
    } else {
      cctvSummary = getDemoSummary();
    }

    // Check client-side sessionStorage cache (0 tokens on repeat filter state)
    const cacheKey = buildCacheKey(cctvSummary);
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        renderInsightMarkdown(cached);
        setLoadingState(false);
        return;
      }
    } catch (e) {}

    const result = await fetchWithRetry('/api/generate-insight', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cctvSummary, language: state.language }),
      signal: currentSignal
    }, 2, 1500);

    try {
      sessionStorage.setItem(cacheKey, result.insight);
    } catch (e) {}

    renderInsightMarkdown(result.insight);
    setLoadingState(false);
  } catch (error) {
    if (error.name === 'AbortError') return;
    console.error('Error generating insight:', error);
    const isEn = state.language === 'en';
    let userFriendlyError = error.message;
    if (
      !userFriendlyError ||
      userFriendlyError.includes('Failed to fetch') ||
      userFriendlyError.includes('NetworkError') ||
      userFriendlyError.includes('Transient server error') ||
      userFriendlyError.includes('Load failed')
    ) {
      userFriendlyError = isEn
        ? 'Insight service is busy or connection was interrupted. Please adjust filters again.'
        : 'Layanan insight sedang sibuk atau koneksi tidak stabil. Silakan ubah filter kembali.';
    }
    showError(userFriendlyError);
  }
}

async function fetchWithRetry(url, options, maxRetries = 2, delayMs = 1500) {
  let attempt = 0;
  while (attempt <= maxRetries) {
    try {
      const response = await fetch(url, options);
      if (!response.ok && [502, 503, 504].includes(response.status) && attempt < maxRetries) {
        throw new Error(`Transient server error: ${response.status}`);
      }
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || `Server error: ${response.status}`);
      }
      return result;
    } catch (err) {
      if (err.name === 'AbortError' || (options.signal && options.signal.aborted)) {
        throw err;
      }
      attempt++;
      if (attempt > maxRetries) throw err;

      const isEn = state.language === 'en';
      setLoadingState(
        true,
        isEn ? 'Reconnecting insight service...' : 'Koneksi terputus sesaat, mencoba menghubungkan ulang...'
      );
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
}

function renderInsightMarkdown(markdownText) {
  hideAllViews();
  elements.insightView.classList.remove('hidden');

  let rendered = false;
  if (typeof marked !== 'undefined' && marked.parse) {
    try {
      elements.insightView.innerHTML = marked.parse(markdownText);
      rendered = true;
    } catch (e) {}
  }

  if (!rendered) {
    elements.insightView.innerHTML = markdownText
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>')
      .replace(/\n\n/g, '<p></p>')
      .replace(/\n/g, '<br>');
  }
}

function setLoadingState(isLoading, customMessage) {
  if (isLoading) {
    hideAllViews();
    elements.loadingView.classList.remove('hidden');
    if (customMessage) {
      const loadingHint = document.getElementById('loadingHint');
      if (loadingHint) loadingHint.textContent = customMessage;
    }
  }
}

function showError(message) {
  hideAllViews();
  elements.errorView.classList.remove('hidden');
  elements.errorMessage.textContent = message;
}

function hideAllViews() {
  elements.loadingView.classList.add('hidden');
  elements.insightView.classList.add('hidden');
  elements.errorView.classList.add('hidden');
}

function getDemoSummary() {
  const isEn = state.language === 'en';
  return {
    dashboardName: isEn ? 'OCen' : 'OC',
    language: state.language,
    activeCategory: 'All',
    filters: [{ fieldName: 'Tahun', appliedValues: ['2026'] }],
    kpi: {
      periode: isEn ? 'January - November 2026' : 'Januari - November 2026',
      totalLokasi: 818,
      avgObjek: 2394.43,
      jamTersibuk: '17:00'
    },
    mapSummary: {
      totalRows: 818,
      categoryAverages: [
        { category: 'Motor', avg: 1210.5, sharePct: 50.55 },
        { category: 'Mobil', avg: 980.2, sharePct: 40.94 },
        { category: 'Truk', avg: 112.4, sharePct: 4.69 },
        { category: 'Orang', avg: 55.1, sharePct: 2.3 },
        { category: 'Bis', avg: 31.0, sharePct: 1.29 },
        { category: 'PKL', avg: 5.23, sharePct: 0.22 }
      ],
      topLocations: [
        { lokasi: 'Simpang Kuningan', kecamatan: 'Setiabudi', kota: 'Jakarta Selatan', dinas: 'Dishub', value: 6420.5 }
      ],
      bottomLocations: [],
      byKota: [{ kota: 'Jakarta Selatan', count: 210, avg: 2650.1 }],
      topKecamatan: [],
      byDinas: []
    },
    heatmapSummary: {
      cellCount: 168,
      byDay: [{ day: 'Senin', avg: 2580.4 }],
      weekdayAvg: 2510.2,
      weekendAvg: 2105.0,
      topHours: [{ hour: '17:00', avg: 3420.8 }],
      bottomHours: [{ hour: '03:00', avg: 410.2 }]
    }
  };
}

/**
 * Auto-detect ID vs EN, including exact Tableau tab name "OCen".
 */
function detectDashboardLanguage() {
  let lang = 'id';
  const url = window.location.href.toLowerCase();
  const enRegex = /(^|[^a-zA-Z])en($|[^a-zA-Z])/i;

  if (enRegex.test(url)) {
    lang = 'en';
  } else if (state.isTableauEnvironment && state.dashboard && state.dashboard.name) {
    const dbName = state.dashboard.name.trim().toLowerCase();
    if (
      dbName === 'ocen' ||
      /en$/.test(dbName) ||
      enRegex.test(dbName) ||
      dbName.includes('english')
    ) {
      lang = 'en';
    }
  } else if (!state.isTableauEnvironment && navigator.language && navigator.language.startsWith('en')) {
    lang = 'en';
  }

  state.language = lang;
  applyLanguageToUI();
}

function applyLanguageToUI() {
  const isEn = state.language === 'en';
  const loadingHint = document.getElementById('loadingHint');
  if (loadingHint) {
    loadingHint.textContent = isEn ? 'Generating data insight...' : 'Menyusun insight data...';
  }
  if (elements.insightView) {
    const placeholder = elements.insightView.querySelector('.placeholder-text');
    if (placeholder) {
      placeholder.textContent = isEn ? 'Connecting to Tableau...' : 'Menghubungkan ke Tableau...';
    }
  }
}
