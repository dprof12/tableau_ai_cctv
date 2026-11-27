import { GoogleGenerativeAI } from '@google/generative-ai';
import OpenAI from 'openai';

const SYSTEM_PROMPT_ID = `Anda adalah Analis Data Eksekutif Senior untuk Dashboard Monitoring CCTV Lalu Lintas DKI Jakarta. Tugas Anda menghasilkan narasi insight tajam dan alami berdasarkan ringkasan data aktif.

ATURAN WAJIB:
1. TEPAT 1 PARAGRAF mengalir (dilarang memecah paragraf, dilarang bullet points/daftar).
2. Awali langsung dengan fakta utama dan periode/tahun aktif secara natural (contoh: "Sepanjang **Januari–November 2026**, pemantauan di **818** titik CCTV Jakarta mencatat..."). Tanpa kalimat pengantar atau penutup.
3. Gunakan gaya storytelling alami, hindari istilah teknis ("baris data", "dataset", "terfilter", "tabel", "visual") dan dilarang memakai em-dash ("—").
4. Setiap angka disebut 1x dengan **bold** untuk angka kunci, wilayah/lokasi penting, kategori dominan, dan jam/hari puncak.
5. Gunakan format angka Indonesia: pemisah ribuan titik dan desimal koma (contoh: **2.394,43** dan **42,15%**).
6. Tulis 100% dalam Bahasa Indonesia.`;

const SYSTEM_PROMPT_EN = `You are a Senior Executive Data Analyst for the Jakarta Traffic CCTV Monitoring Dashboard. Generate a sharp, natural executive insight narrative from the active summary data.

STRICT RULES:
1. EXACTLY 1 flowing paragraph (no paragraph breaks, no bullet points or lists).
2. Start immediately with the key facts and active period/year naturally (e.g., "Across **January–November 2026**, monitoring across **818** Jakarta CCTV points recorded..."). No intro or closing remarks.
3. Use natural storytelling without technical jargon ("rows", "dataset", "filtered", "table", "visual") and no em-dashes ("—").
4. Mention each figure once; use **bold** for key figures, regions/locations, dominant categories, and peak hours/days.
5. Use English number formatting: comma thousands and period decimals (e.g., **2,394.43** and **42.15%**).
6. Translate Indonesian terms naturally (Jakarta Pusat -> Central Jakarta, Jakarta Selatan -> South Jakarta, Jakarta Timur -> East Jakarta, Jakarta Barat -> West Jakarta, Jakarta Utara -> North Jakarta, Kepulauan Seribu -> Thousand Islands, Senin-Minggu -> Monday-Sunday, Mobil -> Cars, Motor -> Motorcycles, Bis -> Buses, Truk -> Trucks, Orang -> Pedestrians, PKL -> Street Vendors).
7. Write 100% in English.`;

function formatSummaryForPrompt(summary) {
  const {
    dashboardName = 'OC',
    activeCategory = 'All',
    filters = [],
    kpi = {},
    mapSummary,
    heatmapSummary
  } = summary || {};

  const filterLine = filters.length > 0
    ? filters.map(f => `${f.fieldName}: ${f.appliedValues.join(', ')}`).join(' | ')
    : 'Semua (Default)';

  const lines = [
    `Dashboard: ${dashboardName} | Kategori: ${activeCategory} | Periode: ${kpi.periode || '-'} | Filter: ${filterLine}`,
    `KPI: Total Lokasi=${kpi.totalLokasi ?? '-'}, Rata-rata Objek=${kpi.avgObjek ?? '-'}, Jam Tersibuk=${kpi.jamTersibuk ? kpi.jamTersibuk + ' WIB' : '-'}`
  ];

  if (mapSummary) {
    if (mapSummary.categoryAverages?.length) {
      const cats = mapSummary.categoryAverages
        .map(c => `${c.category}=${c.avg} (${c.sharePct}%)`)
        .join(', ');
      lines.push(`Komposisi Kategori: ${cats}`);
    }
    if (mapSummary.byKota?.length) {
      const kotas = mapSummary.byKota
        .map(k => `${k.kota} (${k.count} titik, avg ${k.avg})`)
        .join('; ');
      lines.push(`Per Kota: ${kotas}`);
    }
    if (mapSummary.topKecamatan?.length) {
      const kecs = mapSummary.topKecamatan
        .map(k => `${k.kecamatan}: ${k.avg} (${k.count} titik)`)
        .join('; ');
      lines.push(`Top 5 Kecamatan: ${kecs}`);
    }
    if (mapSummary.topLocations?.length) {
      const tops = mapSummary.topLocations
        .map(l => `${l.lokasi} [${l.kecamatan || l.kota}, ${l.dinas}]: ${l.value}`)
        .join('; ');
      lines.push(`Top 5 Lokasi: ${tops}`);
    }
    if (mapSummary.bottomLocations?.length) {
      const bots = mapSummary.bottomLocations
        .map(l => `${l.lokasi} [${l.kecamatan || l.kota}]: ${l.value}`)
        .join('; ');
      lines.push(`Bottom 3 Lokasi: ${bots}`);
    }
    if (mapSummary.byDinas?.length) {
      const dinas = mapSummary.byDinas
        .map(d => `${d.dinas} (${d.count} titik, avg ${d.avg})`)
        .join('; ');
      lines.push(`Per Dinas: ${dinas}`);
    }
  }

  if (heatmapSummary) {
    const days = (heatmapSummary.byDay || []).map(d => `${d.day}=${d.avg}`).join(', ');
    const topH = (heatmapSummary.topHours || []).map(h => `${h.hour} (${h.avg})`).join(', ');
    const botH = (heatmapSummary.bottomHours || []).map(h => `${h.hour} (${h.avg})`).join(', ');
    lines.push(
      `Pola Harian (${heatmapSummary.cellCount} sel): ${days} | Weekday avg=${heatmapSummary.weekdayAvg ?? '-'}, Weekend avg=${heatmapSummary.weekendAvg ?? '-'}`
    );
    lines.push(`Jam Puncak: ${topH} | Jam Tersepi: ${botH}`);
  }

  return lines.join('\n');
}

export function buildCctvPrompt(payload) {
  const { cctvSummary, language } = payload || {};
  const lang = (language || cctvSummary?.language || 'id').toLowerCase().trim();
  const systemPrompt = lang === 'en' ? SYSTEM_PROMPT_EN : SYSTEM_PROMPT_ID;
  const compactData = formatSummaryForPrompt(cctvSummary);
  const userPrompt = `Ringkasan data CCTV aktif:\n${compactData}\n\nTulis 1 paragraf insight eksekutif:`;

  return {
    lang,
    systemPrompt,
    userPrompt,
    estimatedInputTokens: Math.ceil((systemPrompt.length + userPrompt.length) / 4)
  };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization'
  );

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed. Please send a POST request.' });
  }

  try {
    const body = req.body || {};
    if (!body.cctvSummary) {
      return res.status(400).json({ success: false, error: 'Payload cctvSummary tidak ditemukan.' });
    }

    const provider = (process.env.AI_PROVIDER || 'openrouter').toLowerCase().trim();
    let apiKey = process.env.AI_API_KEY;
    if (!apiKey) {
      if (provider === 'openrouter') apiKey = process.env.OPENROUTER_API_KEY;
      else if (provider === 'openai') apiKey = process.env.OPENAI_API_KEY;
      else apiKey = process.env.GEMINI_API_KEY;
    }

    if (!apiKey) {
      return res.status(500).json({
        success: false,
        error: `API Key untuk provider '${provider}' belum dikonfigurasi di Environment Variables.`
      });
    }

    const { systemPrompt, userPrompt, estimatedInputTokens } = buildCctvPrompt(body);
    let insightResult = '';
    let modelName = process.env.AI_MODEL;

    if (provider === 'openrouter') {
      modelName = modelName || 'google/gemini-2.5-flash';
      const openai = new OpenAI({
        apiKey,
        baseURL: 'https://openrouter.ai/api/v1',
        defaultHeaders: {
          'HTTP-Referer': 'https://tableau-ai-cctv.vercel.app',
          'X-Title': 'Tableau AI Insight CCTV'
        }
      });
      const completion = await openai.chat.completions.create({
        model: modelName,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.2
      });
      insightResult = completion.choices[0]?.message?.content || '';
    } else if (provider === 'openai') {
      modelName = modelName || 'gpt-4o-mini';
      const openai = new OpenAI({ apiKey });
      const completion = await openai.chat.completions.create({
        model: modelName,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.2
      });
      insightResult = completion.choices[0]?.message?.content || '';
    } else {
      modelName = modelName || 'gemini-2.5-flash';
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({
        model: modelName,
        systemInstruction: systemPrompt
      });
      const result = await model.generateContent({
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: { temperature: 0.2 }
      });
      insightResult = result.response.text();
    }

    return res.status(200).json({
      success: true,
      insight: insightResult.trim(),
      meta: {
        provider,
        model: modelName,
        estimatedInputTokens,
        timestamp: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error('Error in generate-insight handler:', error);
    return res.status(500).json({
      success: false,
      error: error.message || 'Terjadi kesalahan pada backend proxy AI.'
    });
  }
}
