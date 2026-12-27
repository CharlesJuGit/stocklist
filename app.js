let currentStockId = null;
let chipCache = {};

// 載入股票清單
async function loadStocks() {
  const res = await fetch('stocks.json');
  const data = await res.json();

  window.STOCKS_BY_ID = window.STOCKS_BY_ID || {};   // 合併不清空（refreshAll 時保留自選股的 mkt 註冊）
  const hist = Array.isArray(data.history) ? data.history : [];      // P2-24：[{date, long:[{id,name,mkt}]}]，最多 3 筆（新→舊）
  [...(data.long || []), ...(data.short || []),
   ...hist.flatMap(h => h.long || [])].forEach(s => { STOCKS_BY_ID[s.id] = s; });   // 折疊區塊的股也要能開彈窗
  // P2-39：保留選股原始順序（RS/分數），供排序「預設」鈕還原用，不動 data 本身
  window.STOCKS_DATA = { long: data.long || [], short: data.short || [], streak: _streakMap(data.long || [], hist) };
  renderList('long-list', data.long, 'red', { streak: window.STOCKS_DATA.streak });
  renderList('short-list', data.short, 'green');
  renderHistoryBlock(data.long || [], hist);
  if (data.updated) {
    document.getElementById('stocks-updated').textContent =
      `推薦清單更新：${data.updated}`;
  }
  renderRegimeBanner(data.regime);
}

// P2-27：市況燈號（只顯示顏色/名稱/emoji；不含行動建議或內部數字——
// 那些是本機端另一套系統的內部細節，Ball 2026-07-25 裁示不上傳）。
// 顏色沿用同一份既有報告畫面的配色，與 Ball 已熟悉的畫面一致。
const REGIME_COLORS = {
  green:  { bg: '#ecfdf5', border: '#16a34a', text: '#166534' },
  yellow: { bg: '#fffbeb', border: '#d97706', text: '#92400e' },
  red:    { bg: '#fef2f2', border: '#dc2626', text: '#991b1b' },
  gray:   { bg: '#f4f4f5', border: '#9ca3af', text: '#4b5563' },
};
function renderRegimeBanner(regime) {
  const box = document.getElementById('regime-banner');
  if (!box) return;
  if (!regime || !regime.light) { box.classList.add('hidden'); return; }
  const c = REGIME_COLORS[regime.light] || REGIME_COLORS.gray;
  box.style.background = c.bg;
  box.style.borderColor = c.border;
  box.style.color = c.text;
  box.textContent = `市況燈號：${regime.emoji || ''} ${regime.name || ''}`;
  box.classList.remove('hidden');
}

// ── P2-24 前三週多頭留存（依規格只做多方清單，空方不留存）──────────
// history 由轉檔器滾動維護：[{date, long:[{id,name,mkt}]}]，新→舊最多 3 筆。
// 「連續 ×N」＝含本週的**連續**出現次數，**斷週即重算**（中間有一週未入選就停止累計）。
function _streakMap(cur, hist) {
  const out = {};
  const sets = hist.map(h => new Set((h.long || []).map(x => x.id)));   // [上週, 2週前, 3週前]
  for (const s of cur) {
    let n = 1;
    for (const st of sets) { if (st.has(s.id)) n++; else break; }       // 斷一週就停
    out[s.id] = n;
  }
  return out;
}
// 折疊區塊：只列「前期入選但本週未續選」；同股多週只列最近一次；history 空則整塊不渲染
function renderHistoryBlock(cur, hist) {
  const box = document.getElementById('long-history');
  if (!box) return;
  box.innerHTML = '';
  if (!hist.length) return;                       // 第一週上線時 history 為空＝正常
  const curIds = new Set(cur.map(s => s.id));
  const seen = new Set();
  const LABEL = ['上週', '2週前', '3週前'];
  const groups = [];
  hist.forEach((h, i) => {
    const rows = (h.long || []).filter(s => !curIds.has(s.id) && !seen.has(s.id));
    rows.forEach(s => seen.add(s.id));            // 同股多週只列最近一次
    if (rows.length) groups.push({ label: LABEL[i] || `${i + 1}週前`, date: (h.date || '').slice(5), rows });
  });
  const total = groups.reduce((a, g) => a + g.rows.length, 0);
  if (!total) return;
  const body = groups.map(g => `
    <div class="mt-2">
      <div class="text-xs mb-1">
        <span class="px-1.5 py-0.5 rounded bg-blue-900/60 text-blue-300">${g.label}${g.date ? `（${g.date}）` : ''}</span>
        <span class="text-gray-500 ml-1">${g.rows.length} 支</span>
      </div>
      <div class="space-y-2" id="hist-grp-${g.label}"></div>
    </div>`).join('');
  box.innerHTML = `
    <details class="bg-gray-900/60 border border-gray-800 rounded-lg px-3 py-2">
      <summary class="cursor-pointer text-sm text-gray-400 select-none">前三週入選・本週未續選（${total} 支）</summary>
      <div class="text-[11px] text-gray-600 mt-1">曾在前三週的多頭清單、本週未再入選；點列可開個股彈窗</div>
      ${body}
    </details>`;
  groups.forEach(g => renderList(`hist-grp-${g.label}`, g.rows, 'gray'));   // 重用既有清單列（含星號/漲跌幅）
}

// ── P2-24 星號快速加自選 ─────────────────────────────────────────
// 清單股的 id/name/mkt 現成（stocks.json／history／watchlist 都有）→ **直接寫 watchlist_v1、不發驗證請求**
// （與手動輸入股號的 watchlistAdd 不同，那條才需要 _resolveStock 查中文名/市場）。
function _starHtml(id) {
  const on = getWatch().some(x => x.id === id);
  return `<span onclick="event.stopPropagation();watchStarToggle('${id}')" role="button" tabindex="0"
    aria-label="${on ? '移出自選' : '加入自選'}" title="${on ? '移出自選' : '加入自選'}"
    class="px-1 select-none cursor-pointer ${on ? 'text-yellow-400' : 'text-gray-600 hover:text-yellow-300'}"
    data-star="${id}">${on ? '★' : '☆'}</span>`;
}
function watchStarToggle(id) {
  const a = getWatch();
  const i = a.findIndex(x => x.id === id);
  if (i >= 0) {
    a.splice(i, 1); setWatch(a);
  } else {
    if (a.length >= WATCH_MAX) { alert(`自選股已達 ${WATCH_MAX} 支上限，請先移除`); return; }
    if (!localStorage.getItem(WATCH_NOTICE)) showWatchNotice();
    const m = (window.STOCKS_BY_ID || {})[id] || {};
    a.push({ id, name: m.name || id, mkt: m.mkt });      // 只存三鍵，與手動新增同 schema
    setWatch(a);
  }
  _refreshStars();
  _resetListSort('watch');   // P2-39：清單成員變動，排序狀態一併還原，避免鈕標示與實際順序不一致
  renderWatchlist();
  loadListChanges();                                    // 新入自選列補漲跌幅（快取命中不重打）
}
// 三份清單＋折疊區塊的同名星號一起更新（不重繪整表，避免捲動位置跳動）
function _refreshStars() {
  const on = new Set(getWatch().map(x => x.id));
  document.querySelectorAll('[data-star]').forEach(el => {
    const id = el.getAttribute('data-star'), lit = on.has(id);
    el.textContent = lit ? '★' : '☆';
    el.className = `px-1 select-none cursor-pointer ${lit ? 'text-yellow-400' : 'text-gray-600 hover:text-yellow-300'}`;
    el.setAttribute('aria-label', lit ? '移出自選' : '加入自選');
    el.setAttribute('title', lit ? '移出自選' : '加入自選');
  });
}

function renderList(containerId, stocks, color, opts = {}) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.innerHTML = stocks.map(s => {
    const n = opts.streak ? (opts.streak[s.id] || 0) : 0;   // P2-24：連續 ×N（N≥2 才顯示）
    const streak = n >= 2
      ? `<span class="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-orange-900/60 text-orange-300 align-middle">連續 ×${n}</span>` : '';
    return `
    <div class="w-full bg-gray-800 hover:bg-gray-700 rounded-lg transition flex items-center">
      ${_starHtml(s.id)}
      <button onclick="openModal('${s.id}', '${s.name}')"
        class="flex-1 text-left px-2 py-3 flex items-center justify-between gap-2">
        <span><span class="font-bold text-${color}-400">${s.id}</span><span class="ml-2 text-${color}-400">${s.name}</span>${streak}</span>
        <span data-chg="${s.id}" class="text-xs text-gray-500 whitespace-nowrap">${_chgCell(s.id)}</span>
      </button>
    </div>`;
  }).join('');
}

// 開啟詳細面板
function openModal(id, name) {
  currentStockId = id;
  document.getElementById('modal-title').textContent = `${id} ${name}`;
  document.getElementById('modal').classList.remove('hidden');
  ['modal-price', 'chip-verdict', 'modal-meta', 'modal-links'].forEach(x => {
    const el = document.getElementById(x); if (el) { el.classList.add('hidden'); el.innerHTML = ''; }
  });
  switchTab('1d');           // 既有法人表
  const pricePromise = loadModalPrice(id);   // ② 價格/走勢（獨立 try，失敗隱藏）
  loadChipVerdict(id);       // ① 籌碼白話
  renderStockMeta(id);       // ③ 基本資料
  loadDividendInfo(id, pricePromise);  // ③b 殖利率/除息日（P2-20；等價格到齊才能反推上市股利金額）
  renderStockLinks(id);      // ④ 外部連結
}

// ── P2-10 個股彈窗加強（隱私：只公開市場資料，無策略字眼）─────────────
// ① 籌碼白話解讀（純函式，依序判定首中即用；只描述不建議）
function chipVerdict(rows) {
  if (!rows || !rows.length) return null;
  const sum = k => rows.reduce((s, r) => s + r[k], 0);
  const f = sum('foreign'), t = sum('trust'), total = f + t + sum('dealer');
  const badge = total > 500 ? { t: '偏多', c: 'text-red-400' }
    : total < -500 ? { t: '偏空', c: 'text-green-400' } : { t: '中性', c: 'text-gray-400' };
  let streak = 0, streakSum = 0; const dir = Math.sign(rows[0].foreign);
  for (const r of rows) { if (dir !== 0 && Math.sign(r.foreign) === dir) { streak++; streakSum += r.foreign; } else break; }
  let text;
  if (f > 0 && t > 0 && (f + t) >= 500) text = `外資投信同步買超（外 ${fmt(f)}張／投 ${fmt(t)}張），籌碼偏多`;
  else if (f < 0 && t < 0 && (Math.abs(f) + Math.abs(t)) >= 500) text = `外資投信同步賣超，籌碼偏空`;
  else if (Math.abs(f) >= 500 && Math.abs(t) >= 500) text = `外資投信對作（外 ${fmt(f)}／投 ${fmt(t)}），籌碼分歧`;
  else if (streak >= 3) text = `外資連 ${streak} 日${dir > 0 ? '買超' : '賣超'}累計 ${fmt(streakSum)}張`;
  else text = `法人動向不明顯（5日合計 ${fmt(total)}張）`;
  return { text, badge };
}

async function loadChipVerdict(id) {
  const box = document.getElementById('chip-verdict');
  try {
    // P2-17：判定基準維持「近 5 日」不變（P2-10/P2-12 語意紅線），只換資料來源——
    // FinMind 可用就用它（規格 §3：T86 純備援不平行打，省一輪請求）；否則走原 T86 路徑。
    let rows = [];
    const fm = await ensureFinmindChip(id);
    if (fm) {
      rows = fmAggregate(fm, 5).perDay.map(r => ({ foreign: r.foreign, trust: r.trust, dealer: r.dealer }));
    } else {
      for (const date of getRecentTradingDates(7)) {
        if (rows.length >= 5) break;
        const data = await fetchT86(date);
        if (!data) continue;
        const row = data.find(r => r[0] === id);
        if (row) rows.push(parseStockRow(row));
      }
    }
    const v = chipVerdict(rows);
    if (!v) return;
    box.innerHTML = `${v.text}　<span class="${v.badge.c} font-bold">[${v.badge.t}]</span>`;
    box.classList.remove('hidden');
  } catch (e) { /* 靜默 */ }
}

// ② 價格＋20日位階＋迷你走勢（經現有 CF Worker /yahoo，失敗整塊隱藏、不影響法人表）
function _sparkline(closes, w = 460, h = 40) {
  const v = closes.filter(x => x != null);
  if (v.length < 2) return '';
  const mn = Math.min(...v), mx = Math.max(...v), rng = mx - mn || 1;
  const pts = v.map((c, i) => `${(w * i / (v.length - 1)).toFixed(1)},${(h - 2 - (c - mn) / rng * (h - 4)).toFixed(1)}`).join(' ');
  const up = v[v.length - 1] >= v[0];
  return `<svg viewBox="0 0 ${w} ${h}" height="${h}" class="w-full mt-1" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${up ? '#f87171' : '#4ade80'}" stroke-width="1.5"/></svg>`;
}
// ── P2-30：Proxy CVD（純顯示，不進 scoreEntry／選股，定位＝觀察輔助）──────
// delta = volume × ((close−low) − (high−close)) / (high−low)；CVD = delta 逐日累加。
// 資料衛生（P1-13 教訓）：high>low 且 volume>0 且 close 有效（非 null/0）才計入；
// 不合格的棒（含 Yahoo 當日未完成棒 close=null 或 volume=0）跳過不計入 delta，
// 但仍輸出「維持前值」的累計點（不產生斷點/NaN，同一般 CVD 圖表慣例）。
function _proxyCVD(highs, lows, closes, volumes) {
  let cvd = 0;
  const out = [];
  for (let i = 0; i < closes.length; i++) {
    const h = highs[i], l = lows[i], c = closes[i], v = volumes[i];
    if (h != null && l != null && c != null && v != null && h > l && v > 0 && c > 0) {
      cvd += v * ((c - l) - (h - c)) / (h - l);
    }
    out.push(cvd);
  }
  return out;
}
// 迷你 CVD 曲線＋背離標示：近 win 日內，若該日價格創（win日）高但 CVD 未同步創高＝橙點；
// 價格創低但 CVD 未同步破低＝藍點。純視覺參考，title 明標「僅估算參考」。
function _cvdChart(closes, cvd, w = 460, h = 44, win = 20) {
  const n = closes.length;
  if (n < 2) return '';
  const cv = cvd.filter(x => x != null);
  if (cv.length < 2) return '';
  const cmin = Math.min(...cv), cmax = Math.max(...cv), crange = (cmax - cmin) || 1;
  const X = i => w * i / (n - 1);
  const Y = v => h - 2 - (v - cmin) / crange * (h - 4);
  const pts = cvd.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
  let dots = '';
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - win + 1);
    const priceWin = closes.slice(lo, i + 1).filter(x => x != null);
    const cvdWin = cvd.slice(lo, i + 1);
    if (priceWin.length < 2 || closes[i] == null) continue;
    const isPriceHigh = closes[i] === Math.max(...priceWin);
    const isPriceLow = closes[i] === Math.min(...priceWin);
    const isCvdHigh = cvd[i] === Math.max(...cvdWin);
    const isCvdLow = cvd[i] === Math.min(...cvdWin);
    if (isPriceHigh && !isCvdHigh) {
      dots += `<circle cx="${X(i).toFixed(1)}" cy="${Y(cvd[i]).toFixed(1)}" r="3" fill="#fb923c"><title>價漲但估算買盤未同步（背離·僅估算參考）</title></circle>`;
    } else if (isPriceLow && !isCvdLow) {
      dots += `<circle cx="${X(i).toFixed(1)}" cy="${Y(cvd[i]).toFixed(1)}" r="3" fill="#60a5fa"><title>價跌但估算賣壓未同步破低（背離·僅估算參考）</title></circle>`;
    }
  }
  return `<div class="text-[10px] text-gray-500 mt-1">Proxy CVD（日K估算，非逐筆真值）</div>
    <svg viewBox="0 0 ${w} ${h}" height="${h}" class="w-full" preserveAspectRatio="none">
      <polyline points="${pts}" fill="none" stroke="#94a3b8" stroke-width="1.5"/>${dots}</svg>
    <div class="text-[10px] text-gray-600 mt-0.5">
      <span style="color:#fb923c">●</span> 價漲買盤未同步　<span style="color:#60a5fa">●</span> 價跌賣壓未同步破低　（背離・僅估算參考）
    </div>`;
}

// ── P2-14/P2-15 漲跌幅共用計算（彈窗與清單只寫一份，避免定義分岔）──────────
// 台灣日期字串 YYYY-MM-DD（epoch 秒）
function _twDate(sec) { return new Date(sec * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }); }
// 輸入 Yahoo chart result[0]，輸出 {price, chgDay, chgWeek}（算不出的欄為 null）
function calcChanges(res) {
  const price = res && res.meta ? res.meta.regularMarketPrice : null;
  const closeArr = (res && res.indicators && res.indicators.quote[0].close) || [];
  const tsArr = (res && res.timestamp) || [];
  const pts = [];   // timestamp 與 close 成對過濾（同索引），否則日期對位錯亂；順帶濾零價
  for (let i = 0; i < closeArr.length; i++) {
    if (closeArr[i] != null && closeArr[i] > 0 && tsArr[i] != null) pts.push({ t: tsArr[i], c: closeArr[i] });
  }
  if (price == null || pts.length < 2) return { price, chgDay: null, chgWeek: null, chgMonth: null, pts: [] };
  // 本日：前一日收盤＝倒數第二筆有效 close（禁用 meta.chartPreviousClose＝範圍起點前收盤，非昨收）
  const prevClose = pts[pts.length - 2].c;
  const chgDay = prevClose ? (price - prevClose) / prevClose * 100 : null;
  // 本週：基準＝台灣本週一 00:00 之前最後一筆有效收盤（＝上週五收盤，自動涵蓋週五假日/連假）
  const nowTw = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
  const mon = new Date(nowTw); mon.setDate(nowTw.getDate() - ((nowTw.getDay() + 6) % 7));
  const monStr = `${mon.getFullYear()}-${String(mon.getMonth() + 1).padStart(2, '0')}-${String(mon.getDate()).padStart(2, '0')}`;
  let weekBase = null;
  for (const p of pts) { if (_twDate(p.t) < monStr) weekBase = p.c; }
  const chgWeek = weekBase ? (price - weekBase) / weekBase * 100 : null;
  // 本月（P2-20 §1）：基準＝台灣本月 1 日 00:00 之前最後一筆有效收盤（＝上月最後交易日收盤，
  // 同「上週五收盤」句式，自動涵蓋月底假日/連假）。需 range=3mo 才抓得到上月底（月初時 1mo 抓不滿）。
  const firstStr = `${nowTw.getFullYear()}-${String(nowTw.getMonth() + 1).padStart(2, '0')}-01`;
  let monthBase = null;
  for (const p of pts) { if (_twDate(p.t) < firstStr) monthBase = p.c; }
  const chgMonth = monthBase ? (price - monthBase) / monthBase * 100 : null;
  return { price, chgDay, chgWeek, chgMonth, pts };
}

async function loadModalPrice(id) {
  const box = document.getElementById('modal-price');
  if (typeof INDEX_PROXY === 'undefined' || !INDEX_PROXY) return;
  const m = STOCKS_BY_ID[id] || {};
  const suf = m.mkt === 'tpex' ? '.TWO' : '.TW';
  // P2-20 §1：range 1mo→3mo（月初時 1mo 抓不滿上月底＝算不出本月%）
  const tryFetch = async s => (await idxFetch(`/yahoo/${id}${s}?range=3mo&interval=1d`)).chart.result[0];
  try {
    let res;
    try { res = await tryFetch(suf); }
    catch (e) { res = await tryFetch(suf === '.TW' ? '.TWO' : '.TW'); }  // mkt 缺失 fallback
    const { price, chgDay, chgWeek, chgMonth, pts } = calcChanges(res);
    priceCache[id] = { price, chgDay, chgWeek, chgMonth };   // 彈窗抓到順便餵清單快取（同股不重打）
    const closes = (res.indicators.quote[0].close || []).filter(x => x != null && x > 0);
    if (price == null || !closes.length) return;
    const l20 = closes.slice(-20), hi = Math.max(...l20), lo = Math.min(...l20);
    const pos = hi > lo ? (price - lo) / (hi - lo) * 100 : null;
    const dc = chgDay == null ? '' : `<span class="${chgDay >= 0 ? 'text-red-400' : 'text-green-400'} text-sm ml-1">${chgDay >= 0 ? '+' : ''}${chgDay.toFixed(2)}%</span>`;
    const wc = chgWeek == null ? '' : `<span class="${chgWeek >= 0 ? 'text-red-400' : 'text-green-400'} text-xs ml-2">本週 ${chgWeek >= 0 ? '+' : ''}${chgWeek.toFixed(2)}%</span>`;
    const mc = chgMonth == null ? '' : `<span class="${chgMonth >= 0 ? 'text-red-400' : 'text-green-400'} text-xs ml-2">本月 ${chgMonth >= 0 ? '+' : ''}${chgMonth.toFixed(2)}%</span>`;
    // sparkline 口徑不變（P2-20 §1 紅線）：range 改 3mo 後只取「近 31 天」序列尾段，
    // 重現改版前 range=1mo 的視覺範圍；位階仍取 closes.slice(-20)＝與改版前同一組數（天然零回歸）
    const cutTs = Math.floor(Date.now() / 1000) - 31 * 86400;
    const sparkCloses = pts.filter(p => p.t >= cutTs).map(p => p.c);
    // P2-30：Proxy CVD——沿用同一次 fetch 的原始 high/low/close/volume（不新增請求），
    // 累計用完整 3mo 序列（早期歷史也要算進累計基準），畫圖裁到跟 sparkline 同一個「近31天」窗口一致。
    const ts = res.timestamp || [];
    const q0 = res.indicators.quote[0];
    const cvdFull = _proxyCVD(q0.high || [], q0.low || [], q0.close || [], q0.volume || []);
    const cropFrom = ts.findIndex(t => t != null && t >= cutTs);
    const cvdSlice = cropFrom >= 0 ? cvdFull.slice(cropFrom) : cvdFull;
    const closeSlice = cropFrom >= 0 ? (q0.close || []).slice(cropFrom) : (q0.close || []);
    box.innerHTML = `<div class="flex items-center justify-between">
        <div><span class="text-lg font-bold">${idxNum(price)}</span>${dc}${wc}${mc}</div>
        <div class="text-xs text-gray-400">位階 ${pos == null ? '—' : pos.toFixed(0) + '%'}（20日高 ${idxNum(hi)}／低 ${idxNum(lo)}）</div>
      </div>${_sparkline(sparkCloses.length ? sparkCloses : closes)}${_cvdChart(closeSlice, cvdSlice)}`;
    box.classList.remove('hidden');
  } catch (e) {
    // 抓不到報價（.TW/.TWO 皆 404）→ 顯示標註而非整塊隱藏，否則使用者點進來看不到任何說明
    box.innerHTML = `<div class="text-xs text-amber-500" title="Yahoo 查無此標的報價——可能為暫停交易、處置或已下市，請自行查證">⚠ 查無報價資料（可能暫停交易或已下市）</div>`;
    box.classList.remove('hidden');
  }
}

// ── P2-14 §3 清單漸進式漲跌幅（多頭/空頭/自選三表通用，批次節流）───────────
const priceCache = {};   // id → {price, chgDay, chgWeek}，session 內共用、同股只抓一次
const LIST_PRICE_BATCH = 6, LIST_PRICE_GAP_MS = 300;   // 每批 6 支、批次間隔 300ms（可調）
function _chgHtml(c) {
  if (!c) return '<span class="text-gray-600">—</span>';
  // P2-24（Ball 指定）：本日% 維持 red-400/green-400；**本週% 淺一階**（red-300 #fca5a5／green-300 #86efac），
  // 且顏色跟**該欄自身**的正負走——「本日跌＋本週漲」會是綠日%＋淺紅週%，兩欄各自表述不互相牽動。
  const seg = (label, v, light) => v == null ? '' :
    `<span class="${v > 0 ? (light ? 'text-red-300' : 'text-red-400')
                  : v < 0 ? (light ? 'text-green-300' : 'text-green-400') : 'text-gray-400'}">${label} ${v >= 0 ? '+' : ''}${v.toFixed(1)}%</span>`;
  const parts = [seg('本日', c.chgDay, false), seg('本週', c.chgWeek, true)].filter(Boolean);
  return parts.length ? parts.join('　') : '<span class="text-gray-600">—</span>';
}
function _chgCell(id) { return priceCache[id] ? _chgHtml(priceCache[id]) : '···'; }   // 初次/重繪：有快取先填，否則佔位
// 抓不到報價（.TW/.TWO 皆 404）→ 標註而非靜靜顯示「—」（Ball 2026-07-19 選 b 案：先觀察不排除）。
// ⚠ 措辭刻意不寫「下市」：暫停交易與下市在資料上長得一樣，寫死會誤導（黑名單復牌同一類坑）。
const NOQUOTE_HTML = '<span class="text-amber-500" title="Yahoo 查無此標的報價——可能為暫停交易、處置或已下市，請自行查證">⚠ 資料異常</span>';
async function _fetchChanges(id, mkt) {
  if (priceCache[id]) return priceCache[id];
  const suf = mkt === 'tpex' ? '.TWO' : '.TW';
  const tryFetch = async s => (await idxFetch(`/yahoo/${id}${s}?range=1mo&interval=1d`)).chart.result[0];
  let res;
  try { res = await tryFetch(suf); }
  catch (e) { res = await tryFetch(suf === '.TW' ? '.TWO' : '.TW'); }
  return (priceCache[id] = calcChanges(res));
}
function _updateChgCells(id, html) {
  document.querySelectorAll(`[data-chg="${id}"]`).forEach(el => { el.innerHTML = html; });
}
// 掃三份清單可見的 data-chg 股號（去重），分批補上漲跌幅；快取命中不重打、首屏不受影響
async function loadListChanges() {
  if (typeof INDEX_PROXY === 'undefined' || !INDEX_PROXY) return;
  const ids = [...new Set([...document.querySelectorAll('[data-chg]')].map(el => el.getAttribute('data-chg')))];
  for (let i = 0; i < ids.length; i += LIST_PRICE_BATCH) {
    const batch = ids.slice(i, i + LIST_PRICE_BATCH);
    await Promise.all(batch.map(async id => {
      try { _updateChgCells(id, _chgHtml(await _fetchChanges(id, (STOCKS_BY_ID[id] || {}).mkt))); }
      catch (e) { _updateChgCells(id, NOQUOTE_HTML); }   // 抓不到報價→標註資料異常，不擋該列點擊
    }));
    if (i + LIST_PRICE_BATCH < ids.length) await new Promise(r => setTimeout(r, LIST_PRICE_GAP_MS));
  }
}

// ── P2-39：清單日/週漲幅排序（純前端重排顯示順序，不動 data/選股邏輯，三清單各自獨立狀態）───
const _listSort = { long: { key: null, dir: 'desc' }, short: { key: null, dir: 'desc' }, watch: { key: null, dir: 'desc' } };
const _LIST_CONTAINER = { long: 'long-list', short: 'short-list', watch: 'watch-list' };
const _SORT_LABEL = { chgDay: '日漲幅', chgWeek: '週漲幅' };

function _listSourceStocks(listName) {
  if (listName === 'watch') return getWatch();          // 自選＝目前localStorage順序即「預設」
  return (window.STOCKS_DATA && window.STOCKS_DATA[listName]) || [];
}
function _renderListByName(listName, stocks) {
  if (listName === 'long') renderList('long-list', stocks, 'red', { streak: (window.STOCKS_DATA || {}).streak || {} });
  else if (listName === 'short') renderList('short-list', stocks, 'green');
  else if (listName === 'watch') renderWatchlist(stocks);
}
function _updateSortBtnUI(listName) {
  const st = _listSort[listName];
  [null, 'chgDay', 'chgWeek'].forEach(k => {
    const btn = document.querySelector(`[data-sortbtn="${listName}-${k || 'default'}"]`);
    if (!btn) return;
    const active = st.key === k;
    btn.classList.toggle('bg-gray-600', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('bg-gray-800', !active);
    btn.classList.toggle('text-gray-400', !active);
    const base = k ? _SORT_LABEL[k] : '預設';
    btn.textContent = (active && k) ? `${base} ${st.dir === 'desc' ? '▼' : '▲'}` : base;
  });
}
// 自選股清單被外部操作（加/移除/匯入/清空）時排序狀態一併重置，避免排序鈕標示與實際顯示順序不一致
function _resetListSort(listName) {
  _listSort[listName] = { key: null, dir: 'desc' };
  _updateSortBtnUI(listName);
}
async function toggleListSort(listName, key) {
  const st = _listSort[listName];
  const stocks = _listSourceStocks(listName);
  if (key === null) {
    st.key = null; st.dir = 'desc';
    _renderListByName(listName, stocks);
    _updateSortBtnUI(listName);
    return;
  }
  st.key === key ? (st.dir = st.dir === 'desc' ? 'asc' : 'desc') : (st.key = key, st.dir = 'desc');

  // 🔴 規格定案行為①：未到齊先抓完該清單全部股票的漲跌幅再排，不可拿半套資料排
  const missing = stocks.map(s => s.id).filter(id => !priceCache[id]);
  if (missing.length) {
    const el = document.getElementById(_LIST_CONTAINER[listName]);
    if (el) el.innerHTML = '<div class="text-gray-500 text-sm py-4 text-center">排序中…</div>';
    for (let i = 0; i < missing.length; i += LIST_PRICE_BATCH) {
      const batch = missing.slice(i, i + LIST_PRICE_BATCH);
      await Promise.all(batch.map(async id => {
        try { await _fetchChanges(id, (STOCKS_BY_ID[id] || {}).mkt); }
        catch (e) { /* 抓不到＝priceCache仍無此id，排序比較時undefined視同null墊底 */ }
      }));
      if (i + LIST_PRICE_BATCH < missing.length) await new Promise(r => setTimeout(r, LIST_PRICE_GAP_MS));
    }
  }

  const sorted = [...stocks].sort((a, b) => {
    const va = priceCache[a.id]?.[st.key], vb = priceCache[b.id]?.[st.key];
    if (va == null && vb == null) return 0;
    if (va == null) return 1;    // null（抓不到報價）一律墊底，不分升降序
    if (vb == null) return -1;
    return st.dir === 'desc' ? vb - va : va - vb;
  });
  _renderListByName(listName, sorted);
  _updateSortBtnUI(listName);
}

// ③ 基本資料（讀 stocks.json 擴欄；缺欄顯示—；大戶只給水位）
function renderStockMeta(id) {
  const box = document.getElementById('modal-meta');
  const m = STOCKS_BY_ID[id];
  if (!m) return;
  const mktName = m.mkt === 'tpex' ? '上櫃' : m.mkt === 'twse' ? '上市' : '';
  const r = [];
  if (m.ind) r.push(`<div><span class="text-gray-500">產業：</span>${m.ind}${mktName ? `（${mktName}）` : ''}</div>`);
  if (m.rev != null) {
    const yc = (m.rev_yoy >= 0) ? 'text-red-400' : 'text-green-400';
    r.push(`<div><span class="text-gray-500">月營收：</span>${m.rev_m}　${m.rev} 億${m.rev_yoy != null ? `　<span class="${yc}">YoY ${m.rev_yoy >= 0 ? '+' : ''}${m.rev_yoy}%</span>` : ''}</div>`);
  }
  if (m.eps != null) r.push(`<div><span class="text-gray-500">EPS：</span>${m.eps_q}　${m.eps} 元</div>`);
  if (m.big400 != null) r.push(`<div><span class="text-gray-500">400張大戶：</span>${m.big400}%${m.big400_w ? `（${m.big400_w.slice(5)} 週）` : ''}</div>`);
  if (!r.length) return;
  box.innerHTML = r.join('');
  box.classList.remove('hidden');
}

// ── P2-20 §2 殖利率／除息日（官方 openapi 經 CF Worker；四表皆無 CORS，直打必失敗）──
// 四表都是「日更全表」：session 內抓一次全表→依股號 lookup，**上市/上櫃/自選股全蓋**，
// 不依賴 stocks.json（自選股不在清單裡也查得到）。
let _divCache = null, _divPromise = null;
async function loadDivTables() {
  if (_divCache) return _divCache;
  if (_divPromise) return _divPromise;
  _divPromise = (async () => {
    // 🔴 分流（2026-07-19 兩次實測）：**TPEx 擋 Cloudflare 出口 IP**（經 CF Worker 一律 302 導 /errors，
    // 帶完整瀏覽器標頭仍被擋）→ TPEx 兩表走 Val Town（非 CF egress）；TWSE 兩表經 CF Worker 正常，維持不動。
    const getCF = async k => { try { return await idxFetch(`/div/${k}`); } catch (e) { return []; } };
    const getVT = async k => {
      try {
        if (typeof TAIFEX_PROXY === 'undefined' || !TAIFEX_PROXY) return [];
        const r = await fetch(`${TAIFEX_PROXY}/div/${k}`);
        return r.ok ? await r.json() : [];
      } catch (e) { return []; }
    };
    const [ty, py, te, pe, dp] = await Promise.all(
      [getCF('twse-yield'), getVT('tpex-yield'), getCF('twse-exdiv'), getVT('tpex-exdiv'),
       getCF('twse-divpay')]);   // 上市股利分派（官方金額＋期別）；Worker 未部署此路由時回 [] → 只是不顯示季配
    const yield_ = {}, exdiv = {};
    // 上市殖利率：Code / DividendYield（%）
    for (const r of ty || []) if (r.Code) yield_[r.Code] = { y: parseFloat(r.DividendYield) };
    // 上櫃殖利率：SecuritiesCompanyCode / YieldRatio（%）＋ DividendPerShare（元）
    for (const r of py || []) if (r.SecuritiesCompanyCode)
      yield_[r.SecuritiesCompanyCode] = { y: parseFloat(r.YieldRatio), dps: parseFloat(r.DividendPerShare) };
    // 除權息預告（民國日期）：上市 Date/Exdividend（息|權）、上櫃 ExRrightsExDividendDate/ExRrightsExDividend（除息|除權）
    for (const r of te || []) if (r.Code) exdiv[r.Code] = { d: _rocToAd(r.Date), kind: r.Exdividend };
    for (const r of pe || []) if (r.SecuritiesCompanyCode)
      exdiv[r.SecuritiesCompanyCode] = { d: _rocToAd(r.ExRrightsExDividendDate), kind: r.ExRrightsExDividend };
    // 上市股利分派：同一家可能有多筆（不同股利年度/期別，實測最多 2 筆）→ 取最新一筆
    // （依 股利年度 + 董事會分派日 排序）。期別「年度」＝官方年配息；其餘（第N季/上下半年）＝該期金額。
    const pay = {};
    for (const r of dp || []) {
      const sid = r['公司代號'];
      // ⚠ 現金股利有三個來源欄，必須相加：盈餘分配＋法定盈餘公積＋資本公積。
      // 實證：台泥 1101 盈餘分配 0 元、**資本公積 0.80 元**——只讀第一欄會顯示「年 0.00 元（3.40%）」自相矛盾。
      const num = k => { const v = parseFloat(r[k]); return isFinite(v) ? v : 0; };
      const cash = num('股東配發-盈餘分配之現金股利(元/股)')
                 + num('股東配發-法定盈餘公積發放之現金(元/股)')
                 + num('股東配發-資本公積發放之現金(元/股)');
      if (!sid || !(cash > 0)) continue;
      const period = (r['股利所屬年(季)度'] || '').trim();
      const rank = `${r['股利年度'] || ''}-${r['董事會（擬議）股利分派日'] || ''}`;
      if (!pay[sid] || rank > pay[sid].rank) pay[sid] = { cash, period, rank, year: r['股利年度'] };
    }
    return (_divCache = { yield_, exdiv, pay });
  })();
  return _divPromise;
}
// 把殖利率/除息日補進基本資料區（獨立於 stocks.json → 自選股也蓋得到）
async function loadDividendInfo(id, pricePromise) {
  const box = document.getElementById('modal-meta');
  if (!box || typeof INDEX_PROXY === 'undefined' || !INDEX_PROXY) return;
  try {
    const [{ yield_, exdiv, pay }] = await Promise.all([
      loadDivTables(),
      Promise.resolve(pricePromise).catch(() => null),   // 價格失敗不擋殖利率顯示
    ]);
    // 競態守衛：連點兩支股票時，前一支的非同步結果不得 append 進後一支的彈窗
    // （openModal 開啟時已清空 modal-meta，故只需擋「回來時已換股」這種情況）
    if (currentStockId !== id) return;
    // Worker 尚未部署 /div 路由（或四表全掛）→ 整區不渲染，而不是每支股票都顯示兩個「—」（那看起來像壞掉）
    if (!Object.keys(yield_).length && !Object.keys(exdiv).length) return;
    const y = yield_[id], e = exdiv[id];
    // 股利金額：上櫃有官方 DividendPerShare 直接用；上市（BWIBBU 無金額欄）以「現價 × 殖利率」反推、標「約」。
    // 口徑：TWSE/TPEx 的殖利率皆為「近四季(年度)現金股利 ÷ 收盤價」——2330 實證 近四季 22.00 元 ÷ 2290 = 0.96% ✅；
    // 反推公式對 5 支上櫃股（同時有官方金額）驗證誤差 ±0.16% 內。⚠ 盤中現價與官方計算基準日收盤不同會有小差，故標「約」。
    // 顯示格式（Ball 2026-07-19 指定）：「季 X 元　年 Y 元（Z%）」
    //  年：上櫃＝官方 DividendPerShare；上市年度配息股＝官方 t187ap45_L；上市季配股＝現價×殖利率反推（標「約」）
    //  季：只有上市分期配息股有（t187ap45_L 期別為「第N季/上下半年」）；上櫃對應表已停更 5 年故無
    const p = (pay || {})[id];
    const isPeriodic = p && p.period && p.period !== '年度';
    let dpsTxt = '';
    if (y && isFinite(y.y) && y.y > 0) {
      const px = (priceCache[id] || {}).price;
      let annual = null, approx = false;
      if (isFinite(y.dps) && y.dps > 0) annual = +y.dps;                       // 上櫃官方
      else if (p && !isPeriodic) annual = p.cash;                              // 上市年度配息官方
      else if (px > 0) { annual = px * y.y / 100; approx = true; }             // 上市季配→反推
      const parts = [];
      if (isPeriodic) parts.push(`${p.period} ${p.cash.toFixed(2)} 元`);
      if (annual != null) parts.push(`年 ${approx ? '約 ' : ''}${annual.toFixed(2)} 元`);
      if (parts.length) dpsTxt = `　${parts.join('　')}`;
    }
    const yTxt = (y && isFinite(y.y)) ? `${dpsTxt ? dpsTxt.trim() + `（${y.y.toFixed(2)}%）` : y.y.toFixed(2) + '%'}` : '—';
    // 除權息預告表含**已過期**日期（實測 483 筆中 214 筆已過、最舊 2026-07-08）→ 已過的標「已除息/已除權」並灰顯，
    // 否則看起來像即將發生的事（與 §3 法說灰顯同一個誤導問題，同樣處理）
    const _tw2 = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
    const today2 = `${_tw2.getFullYear()}-${String(_tw2.getMonth() + 1).padStart(2, '0')}-${String(_tw2.getDate()).padStart(2, '0')}`;
    let eTxt = '—';
    if (e && e.d) {
      const kind = String(e.kind || '').includes('權') && !String(e.kind || '').includes('息') ? '除權' : '除息';
      eTxt = e.d < today2
        ? `<span class="text-gray-500">${kind} ${e.d}（已${kind}）</span>`
        : `${kind} ${e.d}`;
    }
    const rows =
      `<div><span class="text-gray-500">殖利率：</span>${yTxt}</div>` +
      `<div title="資料＝證交所/櫃買「除權息預告表」，只涵蓋已公告的近期除權息（實測 483 支、窗口約 7 週）。不在此窗口的股票顯示 —，屬正常。"><span class="text-gray-500">除息日：</span>${eTxt}</div>`;
    box.insertAdjacentHTML('beforeend', rows);
    box.classList.remove('hidden');
  } catch (err) { /* 靜默：不影響彈窗其他區塊 */ }
}

// 民國 1150731 → 2026-07-31（前 3 碼為民國年）
function _rocToAd(s) {
  const t = String(s || '').trim();
  if (!/^\d{7}$/.test(t)) return null;
  return `${Number(t.slice(0, 3)) + 1911}-${t.slice(3, 5)}-${t.slice(5, 7)}`;
}

// ④ 外部連結（跳站外，無資料抓取）
function renderStockLinks(id) {
  const box = document.getElementById('modal-links');
  const m = STOCKS_BY_ID[id] || {};
  const suf = m.mkt === 'tpex' ? '.TWO' : '.TW';
  const links = [
    ['Yahoo股市', `https://tw.stock.yahoo.com/quote/${id}${suf}`],
    ['Goodinfo', `https://goodinfo.tw/tw/StockDetail.asp?STOCK_ID=${id}`],
    ['財報狗', `https://statementdog.com/analysis/${id}`],
  ];
  box.innerHTML = links.map(([t, u]) => `<a href="${u}" target="_blank" rel="noopener" class="text-blue-400 hover:text-blue-300 text-xs underline">${t} ↗</a>`).join('');
  box.classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modal').classList.add('hidden');
}

// 切換 tab
// ── P2-17 個股籌碼多天期（1/5/20/60/120 日）──────────────────────────────
// 主源＝FinMind TaiwanStockInstitutionalInvestorsBuySell（一次請求含全天期，**上櫃亦有資料**）；
// 備援＝現行 T86 路徑（原封保留）。FinMind 失效時：當日/5日 走 T86、20/60/120 灰化、頂部黃底警示列。
// 前置驗證（2026-07-19 實測）：匿名無 token 可抓 ✅／`Server: uvicorn` 非 CF ✅／**CORS `ACAO: *` → 前端直打免代理** ✅
const CHIP_TABS = ['1d', '5d', '20d', '60d', '120d'];
const CHIP_LONG = ['20d', '60d', '120d'];        // FinMind 失效時灰化這三個
const FM_TIMEOUT = 6000;                          // 規格 §3：逾時 6 秒即視為失效
const fmChipCache = {};                           // stockId → rows | null（null＝已知失效，不重打）
const fmChipInflight = {};                        // stockId → Promise（去重：switchTab 與 loadChipVerdict 會同時要）
// 失效演練開關（規格 §6 錨3）：Console 打 `__forceChipFallback = true` 後重開任一彈窗，
// 應見「黃底警示列＋20/60/120 灰化＋當日/5日 由 T86 接手」；改回 false 重開即恢復。
// ⚠ 必須在 ensureFinmindChip 的**快取檢查之前**判斷，否則已快取的股票切開關無效。
// 也可用網址參數觸發（免開 Console，手機亦可測）：`?chipfallback=1`
var __forceChipFallback = new URLSearchParams(location.search).get('chipfallback') === '1';

async function switchTab(tab) {
  const src = await ensureFinmindChip(currentStockId);   // 先確定資料源（決定灰化與警示）
  const dead = !src && CHIP_LONG.includes(tab);
  for (const t of CHIP_TABS) {
    const btn = document.getElementById(`tab-${t}`);
    if (!btn) continue;
    const disabled = !src && CHIP_LONG.includes(t);
    btn.disabled = disabled;
    btn.className = 'px-3 py-1 rounded text-sm ' +
      (disabled ? 'bg-gray-800 text-gray-600 cursor-not-allowed'
                : t === tab ? 'bg-blue-600 text-white' : 'bg-gray-700 text-white');
    document.getElementById(`chip-${t}`)?.classList.add('hidden');
  }
  if (dead) {   // 灰化的 tab 不載入（點不動，但防呆）
    document.getElementById('chip-loading').classList.add('hidden');
    return;
  }
  document.getElementById('chip-loading').classList.remove('hidden');
  await loadChipData(currentStockId, tab);
  document.getElementById('chip-loading').classList.add('hidden');
  document.getElementById(`chip-${tab}`).classList.remove('hidden');
}

// 取 FinMind 個股法人資料（每股一次請求 ~7 個月）；失敗/逾時/空資料/格式異常 → 回 null 觸發備援
async function ensureFinmindChip(stockId) {
  if (!stockId) return null;
  // 失效演練開關要在**快取之前**判斷：否則同股已快取成功時，切開關不會生效（2026-07-19 實測踩到）
  if (typeof __forceChipFallback !== 'undefined' && __forceChipFallback) { renderChipWarn(false); return null; }
  if (stockId in fmChipCache) { renderChipWarn(!!fmChipCache[stockId]); return fmChipCache[stockId]; }
  if (fmChipInflight[stockId]) return fmChipInflight[stockId];   // 同股同時只打一次
  fmChipInflight[stockId] = (async () => {
  let rows = null;
  try {
    const start = new Date(Date.now() - 210 * 86400000).toISOString().slice(0, 10);  // 120 交易日＋餘裕
    const url = 'https://api.finmindtrade.com/api/v4/data'
      + `?dataset=TaiwanStockInstitutionalInvestorsBuySell&data_id=${encodeURIComponent(stockId)}&start_date=${start}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FM_TIMEOUT);
    const r = await fetch(url, { signal: ctl.signal });    // ⚠ 不帶自訂標頭＝simple request，不觸發 preflight
    clearTimeout(timer);
    const j = await r.json();
    if (j && j.msg === 'success' && Array.isArray(j.data) && j.data.length) rows = j.data;
  } catch (e) { rows = null; }
  fmChipCache[stockId] = rows;
  renderChipWarn(!!rows);
  return rows;
  })().finally(() => { delete fmChipInflight[stockId]; });
  return fmChipInflight[stockId];
}

function renderChipWarn(ok) {
  const box = document.getElementById('chip-warn');
  if (!box) return;
  if (ok) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  box.innerHTML = '⚠ 長天期資料源（FinMind）暫時失效，目前僅顯示 當日／近5日（TWSE 備援）';
  box.classList.remove('hidden');
}

// 依 FinMind 原始列聚合 N 個「有資料的交易日」
// 口徑對齊 T86 標準（P2-12 紅線）：外資＝Foreign_Investor＋Foreign_Dealer_Self、投信＝Investment_Trust、
// 自營商＝Dealer_self＋Dealer_Hedging；淨額＝buy−sell（股）；股→張沿用「先加總再除」。
const FM_FOREIGN = ['Foreign_Investor', 'Foreign_Dealer_Self'];
const FM_TRUST = ['Investment_Trust'];
const FM_DEALER = ['Dealer_self', 'Dealer_Hedging'];
function fmAggregate(rows, nDays) {
  const dates = [...new Set(rows.map(r => r.date))].sort();
  const use = new Set(dates.slice(-nDays));
  const perDay = {};
  for (const r of rows) {
    if (!use.has(r.date)) continue;
    const d = (perDay[r.date] ||= { foreign: 0, trust: 0, dealer: 0 });
    const net = (r.buy || 0) - (r.sell || 0);
    if (FM_FOREIGN.includes(r.name)) d.foreign += net;
    else if (FM_TRUST.includes(r.name)) d.trust += net;
    else if (FM_DEALER.includes(r.name)) d.dealer += net;
  }
  const lot = s => Math.round(s / 1000);
  const days = Object.keys(perDay).sort();
  return {
    days,
    perDay: days.map(d => ({ date: d, foreign: lot(perDay[d].foreign), trust: lot(perDay[d].trust), dealer: lot(perDay[d].dealer) })),
    total: {
      foreign: lot(days.reduce((s, d) => s + perDay[d].foreign, 0)),
      trust:   lot(days.reduce((s, d) => s + perDay[d].trust, 0)),
      dealer:  lot(days.reduce((s, d) => s + perDay[d].dealer, 0)),
    },
  };
}

// 從 TWSE T86 抓單日個股三大法人，回傳 {date, foreign, trust, dealer} 或 null
const t86Cache = {};
async function fetchT86(date) {
  if (t86Cache[date]) return t86Cache[date];
  const url = `https://www.twse.com.tw/rwd/zh/fund/T86?date=${date}&selectType=ALLBUT0999&response=json`;
  const res = await fetch(url);
  const json = await res.json();
  if (!json.data || json.data.length === 0) return null;
  t86Cache[date] = json.data;
  return json.data;
}

// 從 T86 資料列取得個股數值
// T86 欄位：[4]外陸資買賣超(不含外資自營商) [7]外資自營商買賣超 [10]投信買賣超 [11]自營商買賣超 [18]三大法人合計
function parseStockRow(row) {
  const v = (i) => parseInt(row[i].replace(/,/g, '')) || 0;
  const lot = s => Math.round(s / 1000);   // P2-12：T86 原始為「股數」，轉「張」(1張=1000股)；先加總再除避免逐項捨入漂移
  return {
    foreign: lot(v(4) + v(7)),   // 完整外資（含外資自營商），與市場層三大法人口徑一致
    trust:   lot(v(10)),          // 投信買賣超（原誤用 row[7]=外資自營商，恆為相異值）
    dealer:  lot(v(11)),          // 自營商買賣超合計（原誤用 row[8]=投信「買進量」，非淨額）
  };
}

// 抓三大法人資料
async function loadChipData(stockId, tab) {
  const fm = fmChipCache[stockId];
  // 快取鍵含資料源標記（規格 §4）：避免失效期間的 T86 畫面在恢復後被沿用
  const cacheKey = `${stockId}-${tab}-${fm ? 'finmind' : 't86'}`;
  if (chipCache[cacheKey]) {
    document.getElementById(`chip-${tab}`).innerHTML = chipCache[cacheKey];
    return;
  }

  try {
    let html;
    if (fm) {
      html = tab === '1d' ? buildChipFm1d(fm) : buildChipFmMulti(fm, parseInt(tab));
    } else {
      const dates = getRecentTradingDates(7); // 多抓幾天以防假日
      html = tab === '1d' ? await buildChip1d(stockId, dates) : await buildChip5d(stockId, dates);
    }
    chipCache[cacheKey] = html;
    document.getElementById(`chip-${tab}`).innerHTML = html;
  } catch (e) {
    document.getElementById(`chip-${tab}`).innerHTML = '<p class="text-red-400 text-sm">資料載入失敗</p>';
  }
}

// FinMind 當日（版面與 T86 版一致）
function buildChipFm1d(rows) {
  const a = fmAggregate(rows, 1);
  if (!a.days.length) return '<p class="text-gray-400 text-sm">查無資料</p>';
  const { foreign, trust, dealer } = a.total;
  const total = foreign + trust + dealer;
  return `
    <table class="w-full text-sm">
      <thead><tr class="text-gray-400 border-b border-gray-700">
        <th class="text-left py-1">法人</th><th class="text-right py-1">買賣超（張）</th>
      </tr></thead>
      <tbody>
        ${chipRow('外資', foreign)}
        ${chipRow('投信', trust)}
        ${chipRow('自營商', dealer)}
        <tr class="border-t border-gray-700 font-bold">
          <td class="py-1">主力合計</td>
          <td class="text-right py-1 ${total >= 0 ? 'text-red-400' : 'text-green-400'}">${fmt(total)}</td>
        </tr>
      </tbody>
    </table>
    <p class="text-xs text-gray-500 mt-2">資料日期：${a.days[a.days.length - 1]}</p>`;
}

// FinMind 多天期（5/20/60/120）：合計列＋逐日明細（長天期只列最近 20 日，避免爆版）
function buildChipFmMulti(rows, nDays) {
  const a = fmAggregate(rows, nDays);
  if (!a.days.length) return '<p class="text-gray-400 text-sm">查無資料</p>';
  const t = a.total, tt = t.foreign + t.trust + t.dealer;
  const col = v => v >= 0 ? 'text-red-400' : 'text-green-400';
  const SHOW = 20;
  const shown = a.perDay.slice(-SHOW).reverse();   // 最新在上
  const dataRows = shown.map(r => {
    const tot = r.foreign + r.trust + r.dealer;
    return `<tr class="border-b border-gray-800 text-xs">
      <td class="py-1 text-gray-400">${r.date.slice(5)}</td>
      <td class="text-right py-1 ${col(r.foreign)}">${fmt(r.foreign)}</td>
      <td class="text-right py-1 ${col(r.trust)}">${fmt(r.trust)}</td>
      <td class="text-right py-1 ${col(r.dealer)}">${fmt(r.dealer)}</td>
      <td class="text-right py-1 font-bold ${col(tot)}">${fmt(tot)}</td>
    </tr>`;
  }).join('');
  const more = a.days.length > SHOW
    ? `<p class="text-xs text-gray-500 mt-2">合計為近 ${a.days.length} 個交易日；明細只列最近 ${SHOW} 日</p>`
    : `<p class="text-xs text-gray-500 mt-2">近 ${a.days.length} 個交易日</p>`;
  // 合計列放最上面（Ball 2026-07-19 指定）：長天期看的就是總量，不該捲過 20 列明細才看到
  return `
    <table class="w-full text-xs">
      <thead>
        <tr class="text-gray-400 border-b border-gray-700">
          <th class="text-left py-1">日期</th><th class="text-right py-1">外資</th>
          <th class="text-right py-1">投信</th><th class="text-right py-1">自營</th>
          <th class="text-right py-1">合計</th>
        </tr>
        <tr class="border-b-2 border-gray-600 font-bold bg-gray-800/60">
          <td class="py-1 text-gray-200">${nDays}日合計</td>
          <td class="text-right py-1 ${col(t.foreign)}">${fmt(t.foreign)}</td>
          <td class="text-right py-1 ${col(t.trust)}">${fmt(t.trust)}</td>
          <td class="text-right py-1 ${col(t.dealer)}">${fmt(t.dealer)}</td>
          <td class="text-right py-1 ${col(tt)}">${fmt(tt)}</td>
        </tr>
      </thead>
      <tbody>${dataRows}</tbody>
    </table>${more}`;
}

// 當日
async function buildChip1d(stockId, dates) {
  for (const date of dates) {
    const data = await fetchT86(date);
    if (!data) continue;
    const row = data.find(r => r[0] === stockId);
    if (!row) continue;
    const { foreign, trust, dealer } = parseStockRow(row);
    const total = foreign + trust + dealer;
    const fmt_date = date.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
    return `
      <table class="w-full text-sm">
        <thead><tr class="text-gray-400 border-b border-gray-700">
          <th class="text-left py-1">法人</th>
          <th class="text-right py-1">買賣超（張）</th>
        </tr></thead>
        <tbody>
          ${chipRow('外資', foreign)}
          ${chipRow('投信', trust)}
          ${chipRow('自營商', dealer)}
          <tr class="border-t border-gray-700 font-bold">
            <td class="py-1">主力合計</td>
            <td class="text-right py-1 ${total >= 0 ? 'text-red-400' : 'text-green-400'}">${fmt(total)}</td>
          </tr>
        </tbody>
      </table>
      <p class="text-xs text-gray-500 mt-2">資料日期：${fmt_date}</p>`;
  }
  return '<p class="text-gray-400 text-sm">查無資料</p>';
}

// 近5日
async function buildChip5d(stockId, dates) {
  const rows = [];
  for (const date of dates) {
    if (rows.length >= 5) break;
    const data = await fetchT86(date);
    if (!data) continue;
    const row = data.find(r => r[0] === stockId);
    if (!row) continue;
    const { foreign, trust, dealer } = parseStockRow(row);
    rows.push({ date, foreign, trust, dealer });
  }
  if (rows.length === 0) return '<p class="text-gray-400 text-sm">查無資料</p>';

  const totForeign = rows.reduce((s, r) => s + r.foreign, 0);
  const totTrust   = rows.reduce((s, r) => s + r.trust,   0);
  const totDealer  = rows.reduce((s, r) => s + r.dealer,  0);
  const totTotal   = totForeign + totTrust + totDealer;

  const dataRows = rows.map(r => {
    const total = r.foreign + r.trust + r.dealer;
    const fmt_date = r.date.replace(/(\d{4})(\d{2})(\d{2})/, '$2/$3');
    const c = total >= 0 ? 'text-red-400' : 'text-green-400';
    return `<tr class="border-b border-gray-800 text-xs">
      <td class="py-1 text-gray-400">${fmt_date}</td>
      <td class="text-right py-1 ${r.foreign >= 0 ? 'text-red-400' : 'text-green-400'}">${fmt(r.foreign)}</td>
      <td class="text-right py-1 ${r.trust   >= 0 ? 'text-red-400' : 'text-green-400'}">${fmt(r.trust)}</td>
      <td class="text-right py-1 ${r.dealer  >= 0 ? 'text-red-400' : 'text-green-400'}">${fmt(r.dealer)}</td>
      <td class="text-right py-1 font-bold ${c}">${fmt(total)}</td>
    </tr>`;
  }).join('');

  return `
    <table class="w-full text-xs">
      <thead><tr class="text-gray-400 border-b border-gray-700">
        <th class="text-left py-1">日期</th>
        <th class="text-right py-1">外資</th>
        <th class="text-right py-1">投信</th>
        <th class="text-right py-1">自營</th>
        <th class="text-right py-1">合計</th>
      </tr></thead>
      <tbody>${dataRows}</tbody>
      <tfoot><tr class="border-t border-gray-600 font-bold text-xs">
        <td class="py-1 text-gray-300">5日合計</td>
        <td class="text-right py-1 ${totForeign >= 0 ? 'text-red-400' : 'text-green-400'}">${fmt(totForeign)}</td>
        <td class="text-right py-1 ${totTrust   >= 0 ? 'text-red-400' : 'text-green-400'}">${fmt(totTrust)}</td>
        <td class="text-right py-1 ${totDealer  >= 0 ? 'text-red-400' : 'text-green-400'}">${fmt(totDealer)}</td>
        <td class="text-right py-1 ${totTotal   >= 0 ? 'text-red-400' : 'text-green-400'}">${fmt(totTotal)}</td>
      </tr></tfoot>
    </table>
    <p class="text-xs text-gray-500 mt-2">近 ${rows.length} 個交易日</p>`;
}

function chipRow(label, val) {
  // 台股慣例：買超紅、賣超綠（原為反色，與同表合計列、5日表不一致）
  const color = val >= 0 ? 'text-red-400' : 'text-green-400';
  return `<tr><td class="py-1 text-gray-300">${label}</td><td class="text-right py-1 ${color}">${fmt(val)}</td></tr>`;
}

function fmt(n) {
  return (n >= 0 ? '+' : '') + n.toLocaleString();
}

// 點擊背景關閉
document.getElementById('modal').addEventListener('click', function(e) {
  if (e.target === this) closeModal();
});

// ── 市場資訊面板 ──────────────────────────────────────

// 取得最近 N 個交易日的日期字串（YYYYMMDD），跳過週末
function getRecentTradingDates(n = 5) {
  const dates = [];
  const d = new Date();
  while (dates.length < n) {
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      dates.push(`${y}${m}${day}`);
    }
    d.setDate(d.getDate() - 1);
  }
  return dates;
}

async function loadMarketInfo() {
  await Promise.all([
    loadInstitutes(),
    loadOptions(),
    loadFutures(),
    loadVolatility(),
    loadBasis(),
    loadMarketVolume(),
    loadMarketBreadth(),
    loadMarginRatio(),
    loadEarnings(),
    loadStaleBanner(),
  ]);
  await loadSignalSummary();
}

// ── P2-16：資料落後 ⚠ 橫幅（stale 旗標，後端每班計算好，前端只讀不重算）──────
async function loadStaleBanner() {
  try {
    const data = await loadTaifexJson();
    const box = document.getElementById('stale-banner');
    if (!box) return;
    if (!data?.stale) { box.classList.add('hidden'); return; }
    const instDate = data?.institute?.date || '';
    const last = instDate ? instDate.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3') : '--';
    box.textContent = `⚠ 三大法人資料落後（最後 ${last}），可按上方「抓新資料」`;
    box.classList.remove('hidden');
  } catch (e) { console.error('loadStaleBanner:', e); }
}

// ── 上市櫃成交量 ──────────────────────────────────────────────

async function loadMarketVolume() {
  try {
    const data = await loadTaifexJson();
    const hist = data?.market_volume;
    if (!hist || !hist.length) return;
    const last = hist[hist.length - 1];
    // 單邊缺值（後端沉默回 0，如某日上市尚未出爐）顯示「—」，合計只加已到的一邊，不撒謊
    const twseOk = last.twse > 0, tpexOk = last.tpex > 0;
    document.getElementById('vol-twse').textContent  = twseOk ? last.twse.toLocaleString() : '—';
    document.getElementById('vol-tpex').textContent  = tpexOk ? last.tpex.toLocaleString() : '—';
    document.getElementById('vol-total').textContent =
      (twseOk && tpexOk) ? (last.total?.toLocaleString() ?? '--')
      : (twseOk || tpexOk) ? ((twseOk ? last.twse : 0) + (tpexOk ? last.tpex : 0)).toLocaleString()
      : '--';
    document.getElementById('vol-date').textContent  = last.date ?? '';
  } catch (e) { console.error('loadMarketVolume:', e); }
}

// ── P2-34：漲跌家數比（純顯示，不進 scoreEntry/選股）───────────────
// 上漲÷下跌家數×100%，只算「股票」（TWSE漲跌證券數合計的股票欄；TPEx用4位數股號過濾ETF/債券/權證）。
// 平盤不計；下跌家數=0 時顯示「∞」（極端全漲）不 crash（規格§1除零防呆）。
function breadthRatioTxt(up, down) {
  if (up == null || down == null) return '—';
  if (down === 0) return up > 0 ? '∞' : '—';
  return (up / down * 100).toFixed(1) + '%';
}
function breadthColor(up, down) {
  if (up == null || down == null || down === 0) return 'text-gray-500';
  return (up / down * 100) >= 100 ? 'text-red-400' : 'text-green-400';
}
async function loadMarketBreadth() {
  try {
    const data = await loadTaifexJson();
    const hist = data?.market_breadth;
    if (!hist || !hist.length) return;
    const last = hist[hist.length - 1];
    const twseEl = document.getElementById('breadth-twse'), tpexEl = document.getElementById('breadth-tpex');
    twseEl.textContent = breadthRatioTxt(last.twse_up, last.twse_down);
    twseEl.className = 'text-lg font-bold ' + breadthColor(last.twse_up, last.twse_down);
    tpexEl.textContent = breadthRatioTxt(last.tpex_up, last.tpex_down);
    tpexEl.className = 'text-lg font-bold ' + breadthColor(last.tpex_up, last.tpex_down);
    document.getElementById('breadth-date').textContent = last.date ?? '';
  } catch (e) { console.error('loadMarketBreadth:', e); }
}
function openBreadthModal() {
  loadTaifexJson().then(data => {
    const hist = data?.market_breadth;
    if (!hist?.length) return;
    showRangeModal('breadth-modal', n => `漲跌家數比 近${n}天`, hist, list => {
    const rows = list.map(r => `
      <div class="flex justify-between py-1 border-b border-gray-700">
        <span class="text-gray-400">${r.date}</span>
        <span class="${breadthColor(r.twse_up, r.twse_down)}">${breadthRatioTxt(r.twse_up, r.twse_down)}</span>
        <span class="${breadthColor(r.tpex_up, r.tpex_down)}">${breadthRatioTxt(r.tpex_up, r.tpex_down)}</span>
      </div>`).join('');
    return `<div class="flex justify-between text-xs text-gray-500 mb-2 pb-1 border-b border-gray-600">
        <span>日期</span><span>上市</span><span>上櫃</span>
      </div>` + rows;
    });
  });
}
document.getElementById('breadth-modal')?.addEventListener('click', function (e) {
  if (e.target === this) this.classList.add('hidden');
});

// ── P2-34：融資維持率（A自算，純顯示，不進 scoreEntry/選股）─────────
// Σ(個股融資餘額張×收盤) ÷ 官方融資金額餘額 × 100%，上市/上櫃分開算（分子分母同市場同日）。
function marginColor(v) {
  if (v == null) return 'text-gray-500';
  return v < 130 ? 'text-red-400' : 'text-gray-200';   // <130%偏低（槓桿去化/風險）提示
}
async function loadMarginRatio() {
  try {
    const data = await loadTaifexJson();
    const hist = data?.margin_ratio;
    if (!hist || !hist.length) return;
    const last = hist[hist.length - 1];
    const twseEl = document.getElementById('margin-twse'), tpexEl = document.getElementById('margin-tpex');
    twseEl.textContent = last.twse != null ? last.twse.toFixed(1) + '%' : '—';
    twseEl.className = 'text-lg font-bold ' + marginColor(last.twse);
    tpexEl.textContent = last.tpex != null ? last.tpex.toFixed(1) + '%' : '—';
    tpexEl.className = 'text-lg font-bold ' + marginColor(last.tpex);
    document.getElementById('margin-date').textContent = last.date ?? '';
  } catch (e) { console.error('loadMarginRatio:', e); }
}
function openMarginModal() {
  loadTaifexJson().then(data => {
    const hist = data?.margin_ratio;
    if (!hist?.length) return;
    const cell = v => (v != null ? v.toFixed(1) + '%' : '—');
    showRangeModal('margin-modal', n => `融資維持率 近${n}天`, hist, list => {
    const rows = list.map(r => `
      <div class="flex justify-between py-1 border-b border-gray-700">
        <span class="text-gray-400">${r.date}</span>
        <span class="${marginColor(r.twse)}">${cell(r.twse)}</span>
        <span class="${marginColor(r.tpex)}">${cell(r.tpex)}</span>
      </div>`).join('');
    return `<div class="flex justify-between text-xs text-gray-500 mb-2 pb-1 border-b border-gray-600">
        <span>日期</span><span>上市</span><span>上櫃</span>
      </div>` + rows;
    });
  });
}
document.getElementById('margin-modal')?.addEventListener('click', function (e) {
  if (e.target === this) this.classList.add('hidden');
});

// ── 台指期正價差 ──────────────────────────────────────────────

const basisColor = v => (v == null ? 'text-gray-500' : v < 0 ? 'text-green-400' : 'text-red-400');
const basisTxt   = v => (v == null ? '—' : (v > 0 ? '+' : '') + v);

async function loadBasis() {
  try {
    const data = await loadTaifexJson();
    const b = data?.basis;
    if (!b || !b.curve || !b.curve.length) return;
    const near = b.curve[0], next = b.curve[1];
    document.getElementById('basis-near-m').textContent = near ? ` ${near.label}` : '';
    document.getElementById('basis-near').textContent = near ? basisTxt(near.basis) : '--';
    document.getElementById('basis-near').className = 'text-xl font-bold ' + basisColor(near?.basis);
    document.getElementById('basis-next-m').textContent = next ? ` ${next.label}` : '';
    document.getElementById('basis-next').textContent = next ? basisTxt(next.basis) : '--';
    document.getElementById('basis-next').className = 'text-lg font-bold ' + basisColor(next?.basis);
    document.getElementById('basis-date').textContent = b.date ?? '';
  } catch (e) { console.error('loadBasis:', e); }
}

// 期限結構曲線 SVG（由 curve 陣列繪製，含正/逆分界零線）
function basisCurveSVG(curve) {
  const w = 440, h = 170, pl = 40, pr = 14, pt = 24, pb = 30;
  const iw = w - pl - pr, ih = h - pt - pb;
  const vals = curve.map(c => c.basis);
  let vmax = Math.max(...vals, 0), vmin = Math.min(...vals, 0);
  const pad = (vmax - vmin) * 0.15 || 10; vmax += pad; vmin -= pad;
  const n = curve.length;
  const X = i => pl + (n === 1 ? iw / 2 : iw * i / (n - 1));
  const Y = v => pt + ih * (1 - (v - vmin) / (vmax - vmin || 1));
  let s = `<svg width="100%" viewBox="0 0 ${w} ${h}" font-family="system-ui,sans-serif">`;
  if (vmin < 0 && vmax > 0)
    s += `<line x1="${pl}" y1="${Y(0).toFixed(1)}" x2="${w-pr}" y2="${Y(0).toFixed(1)}" stroke="#f59e0b" stroke-width="1.2" stroke-dasharray="4 3"/>`
       + `<text x="${w-pr}" y="${(Y(0)-3).toFixed(1)}" font-size="9" fill="#f59e0b" text-anchor="end">正/逆分界</text>`;
  const pts = curve.map((c, i) => `${X(i).toFixed(1)},${Y(c.basis).toFixed(1)}`).join(' ');
  if (n > 1) s += `<polyline points="${pts}" fill="none" stroke="#a78bfa" stroke-width="2.5"/>`;
  curve.forEach((c, i) => {
    s += `<circle cx="${X(i).toFixed(1)}" cy="${Y(c.basis).toFixed(1)}" r="4" fill="#a78bfa"/>`;
    s += `<text x="${X(i).toFixed(1)}" y="${(Y(c.basis)-9).toFixed(1)}" font-size="11" font-weight="700" fill="#e5e7eb" text-anchor="middle">${basisTxt(c.basis)}</text>`;
    s += `<text x="${X(i).toFixed(1)}" y="${h-pb+16}" font-size="10" fill="#9ca3af" text-anchor="middle">${c.label}</text>`;
  });
  s += `</svg>`;
  return s;
}

function openBasisModal() {
  loadTaifexJson().then(data => {
    const b = data?.basis;
    const body = document.getElementById('basis-modal-body');
    if (!b || !b.history?.length) { body.innerHTML = '<div class="text-gray-400">暫無資料</div>'; }
    else {
      showRangeModal('basis-modal', n => `台指期正價差 · 近${n}天`, b.history, list => {
      const rows = list.map(r => {
        const cell = v => `<td class="px-1 py-1 text-right ${basisColor(v)}">${basisTxt(v)}</td>`;
        return `<tr class="border-b border-gray-800">
          <td class="px-1 py-1 text-gray-300">${r.date.slice(5)}</td>
          <td class="px-1 py-1 text-right text-gray-400">${r.spot.toLocaleString()}</td>
          ${cell(r.near)}${cell(r.next)}${cell(r.quarter)}</tr>`;
      }).join('');
      return `
        <div class="text-xs text-gray-400 mb-1">期限結構（${b.date}）· 期貨收盤 − 加權指數</div>
        <div class="bg-gray-900 rounded-lg p-2 mb-3">${basisCurveSVG(b.curve)}</div>
        <table class="w-full">
          <thead><tr class="text-gray-500 border-b border-gray-700">
            <th class="px-1 py-1 text-left">日期</th><th class="px-1 py-1 text-right">現貨</th>
            <th class="px-1 py-1 text-right">近月</th><th class="px-1 py-1 text-right">次月</th>
            <th class="px-1 py-1 text-right">季月</th>
          </tr></thead><tbody>${rows}</tbody></table>
        <div class="text-[10px] text-gray-500 mt-2">紅=正價差(升水/偏多)、綠=逆價差；—＝該合約量薄不顯示。</div>`;
      });
      return;
    }
    document.getElementById('basis-modal').classList.remove('hidden');
  });
}
document.getElementById('basis-modal').addEventListener('click', function(e) {
  if (e.target === this) this.classList.add('hidden');
});

function openVolumeModal() {
  loadTaifexJson().then(data => {
    const hist = data?.market_volume;
    if (!hist?.length) return;
    const vcell = v => (v > 0 ? v.toLocaleString() : '—');  // 單邊缺值顯示「—」
    showRangeModal('volume-modal', n => `上市+上櫃 近${n}天成交量（億元）`, hist, list => {
    const rows = list.map(r => {
      const tw = r.twse > 0, tp = r.tpex > 0;
      const tot = (tw && tp) ? (r.total?.toLocaleString() ?? '—')
        : (tw || tp) ? ((tw ? r.twse : 0) + (tp ? r.tpex : 0)).toLocaleString() : '—';
      return `<div class="flex justify-between py-1 border-b border-gray-700">
        <span class="text-gray-400">${r.date}</span>
        <span class="text-gray-300">${vcell(r.twse)}</span>
        <span class="text-gray-300">${vcell(r.tpex)}</span>
        <span class="font-bold text-yellow-300">${tot}</span>
      </div>`;
    }).join('');
    return `<div class="flex justify-between text-xs text-gray-500 mb-2 pb-1 border-b border-gray-600">
        <span>日期</span><span>上市</span><span>上櫃</span><span>合計(億)</span>
      </div>` + rows;
    });
  });
}

// P2-42：歷史彈窗「20天｜60天」切換（共用）。每次開啟回到 20 天；標題顯示實際列數。
const RANGE_OPTIONS = [20, 60];
function showRangeModal(modalId, titleOf, hist, buildHtml, titleEl) {
  const modal = document.getElementById(modalId);
  const body = document.getElementById(`${modalId}-body`);
  const newestFirst = [...hist].reverse();
  const bg = body.parentElement.classList.contains('bg-gray-800') ? 'bg-gray-800' : 'bg-gray-900';
  const draw = days => {
    const rows = newestFirst.slice(0, days);
    (titleEl || modal.querySelector('h2')).textContent = titleOf(rows.length);
    const buttons = RANGE_OPTIONS.map(n =>
      `<button data-range="${n}" class="px-3 py-1 rounded ${n === days ? 'bg-blue-600 text-white' : 'bg-gray-700 text-gray-300'}">${n}天</button>`).join('');
    const short = rows.length < days ? `<span class="self-center text-yellow-500">目前累積 ${rows.length} 天</span>` : '';
    body.innerHTML = `<div class="sticky top-0 ${bg} flex gap-2 pb-2 text-xs z-10">${buttons}${short}</div>` + buildHtml(rows);
    body.querySelectorAll('[data-range]').forEach(b => b.addEventListener('click', () => draw(Number(b.dataset.range))));
    body.scrollTop = 0;
  };
  draw(RANGE_OPTIONS[0]);
  modal.classList.remove('hidden');
}

function openRetailModal() {
  loadTaifexJson().then(data => {
    const hist = data?.settlement_history;
    if (!hist?.length) return;
    showRangeModal('retail-modal', n => `散戶期貨淨部位 近${n}天`, hist, list => {
    const rows = list.map(r => {
      const val = r.retail_total ?? '--';
      const color = (typeof val === 'number') ? (val >= 0 ? 'text-red-400' : 'text-green-400') : 'text-gray-400';
      const label = (typeof val === 'number') ? (val >= 0 ? '偏多' : '偏空') : '';
      return `<div class="flex justify-between py-1 border-b border-gray-700">
        <span class="text-gray-400">${r.date}</span>
        <span class="font-bold ${color}">${typeof val === 'number' ? val.toLocaleString() : val} <span class="text-xs">${label}</span></span>
      </div>`;
    }).join('');
    return `<div class="flex justify-between text-xs text-gray-500 mb-2 pb-1 border-b border-gray-600">
        <span>日期</span><span>散戶合計（小台當量）</span>
      </div>` + rows;
    });
  });
}

const STRATEGY_COLOR = { '雙買': 'text-yellow-300', '雙賣': 'text-purple-400', '看多': 'text-red-400', '看空': 'text-green-400', '偏多': 'text-red-300', '偏空': 'text-green-300', '中性': 'text-gray-400' };

// 外資選擇權策略分類（改動須同步後端 fetch_taifex.py classify_opt_strategy）：
// 方向成立需同時 |淨部位| ≥ 1000 口 且 ≥ 該邊總 OI 的 10%（相對門檻，OI 大時 1000 口只是雜訊）；
// 單邊明確、另一邊中性 → 偏多/偏空（買Call或賣Put=偏多；賣Call或買Put=偏空），不再併入中性
function optBias(net, total) {
  const thr = Math.max(1000, total * 0.10);
  return net >= thr ? 'long' : net <= -thr ? 'short' : 'neutral';
}
function classifyStrategy(bc, sc, bp, sp) {
  const c = optBias(bc - sc, bc + sc);
  const p = optBias(bp - sp, bp + sp);
  if (c === 'long'  && p === 'long')  return { label: '雙買', full: '雙買（Long Strangle）',  desc: '預期大波動，方向未定',        color: 'text-yellow-400' };
  if (c === 'short' && p === 'short') return { label: '雙賣', full: '雙賣（Short Strangle）', desc: '預期盤整、小波動',            color: 'text-blue-400' };
  if (c === 'long'  && p === 'short') return { label: '看多', full: '看多（Bullish）',        desc: '買 Call 賣 Put，偏多',        color: 'text-red-400' };
  if (c === 'short' && p === 'long')  return { label: '看空', full: '看空/避險（Bearish）',   desc: '賣 Call 買 Put，偏空或避險',  color: 'text-green-400' };
  if (c === 'long'  || p === 'short') return { label: '偏多', full: '偏多（單邊）',           desc: c === 'long' ? '單邊買 Call，溫和偏多' : '單邊賣 Put，溫和偏多', color: 'text-red-300' };
  if (c === 'short' || p === 'long')  return { label: '偏空', full: '偏空（單邊）',           desc: c === 'short' ? '單邊賣 Call，溫和偏空' : '單邊買 Put，溫和偏空', color: 'text-green-300' };
  return { label: '中性', full: '中性／觀望', desc: '淨部位接近中立', color: 'text-gray-400' };
}

function openStrategyModal() {
  loadTaifexJson().then(data => {
    const hist = data?.settlement_history;
    if (!hist?.length) return;
    const fmt = v => (v == null ? '—' : (v >= 0 ? '+' : '') + Number(v).toLocaleString());
    const netColor = v => (v == null ? 'text-gray-400' : v > 0 ? 'text-red-400' : v < 0 ? 'text-green-400' : 'text-gray-400');
    showRangeModal('strategy-modal', n => `外資選擇權策略 近${n}天`, hist, list => {
    const rows = list.map(r => {
      // 有原始 bc/sc/bp/sp 就即時用新邏輯回算（歷史存的 opt_strategy 是舊門檻），沒有才用存值
      const hasRaw = r.bc != null && r.sc != null && r.bp != null && r.sp != null;
      const st = hasRaw ? classifyStrategy(r.bc, r.sc, r.bp, r.sp) : null;
      const label = st ? st.label : (r.opt_strategy ?? '--');
      const color = st ? st.color : (STRATEGY_COLOR[label] || 'text-gray-400');
      const callNet = hasRaw ? r.bc - r.sc : null;
      const putNet  = hasRaw ? r.bp - r.sp : null;
      return `<tr class="border-b border-gray-800">
        <td class="py-1 text-gray-400">${r.date}</td>
        <td class="text-right py-1 ${netColor(callNet)}">${fmt(callNet)}</td>
        <td class="text-right py-1 ${netColor(putNet)}">${fmt(putNet)}</td>
        <td class="text-right py-1 font-bold ${color}">${label}</td>
      </tr>`;
    }).join('');
    return `
      <table class="w-full text-xs">
        <thead><tr class="text-gray-500 border-b border-gray-600">
          <th class="text-left py-1 font-normal">日期</th>
          <th class="text-right font-normal">Call淨</th>
          <th class="text-right font-normal">Put淨</th>
          <th class="text-right font-normal">策略</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
    });
  });
}

// 選擇權未平倉數值熱度色階（越大越紅；門檻 30000/20000/15000/10000/8000）
function optColor(v) {
  v = Number(v) || 0;
  return v >= 30000 ? 'text-red-400' : v >= 20000 ? 'text-orange-400' : v >= 15000 ? 'text-yellow-400'
    : v >= 10000 ? 'text-green-400' : v >= 8000 ? 'text-cyan-400' : 'text-gray-400';
}
function setOpt(id, v) { const el = document.getElementById(id); if (el) { el.textContent = (Number(v) || 0).toLocaleString(); el.className = optColor(v); } }

// 選擇權 BC/SC/BP/SP 近20天（讀 settlement_history，每日已含四值）
// P2-26 Part B：SP（賣Put）訊號＝sp(t)>sp(t-1) 且 sp_amt(t)>sp_amt(t-1)（單日相鄰對比）。
// 🔴 結算日防呆：結算日當日與其次一交易日不觸發（未平倉重建期機械跳動非真訊號）。
// ⚠ 評分接線（+1）未做：驗證顯示訊號無條件邊際與市場基準幾乎重疊、不支持有可操作預測力，
// 本區塊只做顯示不接評分。
function _spSignalDates(hist, settleDates) {
  const settleSet = new Set(settleDates || []);
  // 結算日次一交易日：用 hist 本身的日期序列找每個結算日的下一筆
  const blocked = new Set(settleSet);
  hist.forEach((r, i) => {
    if (settleSet.has(r.date) && i + 1 < hist.length) blocked.add(hist[i + 1].date);
  });
  const fired = new Set();
  hist.forEach((r, i) => {
    if (i === 0 || blocked.has(r.date)) return;
    const prev = hist[i - 1];
    if (r.sp == null || r.sp_amt == null || prev.sp == null || prev.sp_amt == null) return;  // 舊列缺 sp_amt 不標
    if (r.sp > prev.sp && r.sp_amt > prev.sp_amt) fired.add(r.date);
  });
  return fired;
}

function openOptionModal() {
  loadTaifexJson().then(data => {
    const hist = data?.settlement_history;
    if (!hist?.length) return;
    const spFired = _spSignalDates(hist, data.recent_settlement_dates);
    const c = v => (v == null || v === '' ? '—' : Number(v).toLocaleString());
    showRangeModal('option-modal', n => `選擇權未平倉 近${n}天`, hist, list => {
    const rows = list.map(r => {
      const badge = spFired.has(r.date)
        ? `<span class="mr-1 text-[10px] px-1 py-0.5 rounded bg-orange-900/60 text-orange-300 align-middle"
             title="外資賣Put口數與金額同增＝大資金看不跌（觀察用，未接入評分）">SP↑</span>` : '';
      return `
      <tr class="border-b border-gray-800">
        <td class="py-1 text-gray-400">${r.date}</td>
        <td class="text-right py-1 ${optColor(r.bc)}">${c(r.bc)}</td>
        <td class="text-right py-1 ${optColor(r.sc)}">${c(r.sc)}</td>
        <td class="text-right py-1 ${optColor(r.bp)}">${c(r.bp)}</td>
        <td class="text-right py-1 ${optColor(r.sp)}">${badge}${c(r.sp)}</td>
      </tr>`;
    }).join('');
    return `
      <table class="w-full text-xs">
        <thead><tr class="text-gray-500 border-b border-gray-600">
          <th class="text-left py-1">日期</th>
          <th class="text-right py-1">BC<span class="text-gray-600">買Call</span></th>
          <th class="text-right py-1">SC<span class="text-gray-600">賣Call</span></th>
          <th class="text-right py-1">BP<span class="text-gray-600">買Put</span></th>
          <th class="text-right py-1">SP<span class="text-gray-600">賣Put</span></th>
        </tr></thead><tbody>${rows}</tbody></table>`;
    });
  });
}

// ── 波動區塊 ──────────────────────────────────────────────────

const CAT_COLOR = { '低': 'text-blue-400', '小': 'text-cyan-400', '中': 'text-yellow-400', '大': 'text-orange-400', '高': 'text-red-400' };
const CAT_BG    = { '低': 'bg-blue-900',   '小': 'bg-cyan-900',   '中': 'bg-yellow-900',   '大': 'bg-orange-900',   '高': 'bg-red-900' };

async function loadVolatility() {
  try {
    const data = await loadTaifexJson();
    const vol = data.volatility;
    if (!vol) return;
    renderVol('tx', vol.tx, '台指期');
    renderVol('nq', vol.nq, 'Nasdaq 期貨');
  } catch (e) { console.error('loadVolatility:', e); }
}

function renderVol(key, vol, label) {
  if (!vol || !vol.yesterday) return;
  const yd = vol.yesterday;
  document.getElementById(`${key}-high`).textContent  = yd.high.toLocaleString();
  document.getElementById(`${key}-low`).textContent   = yd.low.toLocaleString();
  document.getElementById(`${key}-range`).textContent = yd.range.toLocaleString();
  document.getElementById(`${key}-avg`).textContent   = vol.avg20.toLocaleString();
  const cat = vol.category || '--';
  const el = document.getElementById(`${key}-cat`);
  el.textContent = cat;
  el.className = `text-sm font-bold px-3 py-1 rounded-full ${CAT_BG[cat] || 'bg-gray-700'} ${CAT_COLOR[cat] || 'text-white'}`;
  if (key === 'tx' && vol.history?.length) {
    const latestDate = vol.history[vol.history.length - 1].date;
    const dateEl = document.getElementById('tx-latest-date');
    if (dateEl) dateEl.textContent = `(${latestDate})`;
  }
}

let _volData = null;
// 某日的分級基準（混合）：有「之前 20 個交易日」者用該均值（不含當日，同後端 avg20 定義）；
// 不足 20 日但落在最新 20 列內者沿用 fallback（目前 avg20）；更舊者回 null、不分級。歷史累積後自然全部轉為前者
function priorAvgByDate(history, fallback) {
  const out = {};
  history.forEach((r, i) => {
    const prior = history.slice(Math.max(0, i - 20), i);
    out[r.date] = prior.length === 20 ? Math.round(prior.reduce((s, x) => s + x.range, 0) / 20)
      : (i >= history.length - 20 ? fallback : null);
  });
  return out;
}

function openVolModal(key) {
  loadTaifexJson().then(data => {
    const vol = data?.volatility?.[key];
    if (!vol?.history) return;
    const names = { tx: '台指期', nq: 'Nasdaq 期貨' };
    const avgOf = priorAvgByDate(vol.history, vol.avg20);
    showRangeModal('vol-modal', n => `${names[key] || ''} 前${n}天波動`, vol.history, list => {
    const rows = list.map(r => {
      const avg = avgOf[r.date];
      const cat = r.range && avg
        ? (r.range < avg * 0.4 ? '低' : r.range < avg * 0.7 ? '小' : r.range < avg * 1.0 ? '中' : r.range <= avg * 1.4 ? '大' : '高')
        : '--';
      const c = CAT_COLOR[cat] || 'text-gray-300';
      return `<div class="flex justify-between items-center py-1 border-b border-gray-800">
        <span class="text-gray-400">${r.date}</span>
        <span class="text-gray-300">${r.high.toLocaleString()} / ${r.low.toLocaleString()}</span>
        <span class="w-14 text-right font-bold ${c}">${r.range.toLocaleString()}</span>
        <span class="w-6 text-right text-xs ${c}">${cat}</span>
      </div>`;
    }).join('');
    return `<div class="flex justify-between text-xs text-gray-500 mb-1 px-0">
         <span>日期</span><span>高/低</span><span class="w-14 text-right">波動</span><span class="w-6"></span>
       </div>` + rows;
    }, document.getElementById('vol-modal-title'));
  });
}

function closeVolModal() {
  document.getElementById('vol-modal').classList.add('hidden');
}

document.getElementById('vol-modal').addEventListener('click', function(e) {
  if (e.target === this) closeVolModal();
});

// 結算日與剩餘交易日：後端計算（含國定假日），前端從 taifex_data.json 讀取
// 讀取由 GitHub Actions 每日更新的 taifex_data.json（同源，無 CORS 問題）
let _taifexCache = null;
let _taifexPromise = null;

async function loadTaifexJson() {
  if (_taifexCache) return _taifexCache;
  if (!_taifexPromise) {
    _taifexPromise = fetch('taifex_data.json?_=' + Date.now(), { cache: 'no-cache' })
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then(data => {
        _taifexCache = data;
        _taifexPromise = null;
        if (data.updated_at) {
          const tw = new Date(new Date(data.updated_at).getTime() + 8 * 3600 * 1000);
          const fmt = tw.toISOString().slice(0, 16).replace('T', ' ');
          document.getElementById('taifex-updated').textContent = `期貨/選擇權資料更新：${fmt}（台灣時間）`;
        }
        return data;
      })
      .catch(e => {
        _taifexPromise = null;
        console.error('taifex_data.json fetch failed:', e);
        throw e;
      });
  }
  return _taifexPromise;
}

// 每天 18:30 台灣時間自動更新市場資訊
function scheduleAutoRefresh() {
  let lastRefreshDay = null;
  setInterval(() => {
    const twNow = new Date(Date.now() + 8 * 3600 * 1000);
    const h = twNow.getUTCHours();
    const m = twNow.getUTCMinutes();
    const day = twNow.toISOString().slice(0, 10);
    if (h === 18 && m === 30 && day !== lastRefreshDay) {
      lastRefreshDay = day;
      refreshAll();
    }
  }, 60000); // 每分鐘檢查一次
}

// 結算比歷史彈窗
function openSettlementModal() {
  loadTaifexJson().then(data => {
    const hist = data.settlement_history || [];
    const settlementDate = data.settlement_date || '--';
    const titleEl = document.getElementById('settlement-modal-title');
    const titleOf = n => `結算比歷史 近${n}天（結算日 ${settlementDate}）`;
    if (!hist.length) {
      titleEl.textContent = titleOf(0);
      document.getElementById('settlement-modal-body').innerHTML = '<div class="text-gray-400">暫無資料</div>';
      document.getElementById('settlement-modal').classList.remove('hidden');
      return;
    }
    showRangeModal('settlement-modal', titleOf, hist, recent => `
        <table class="w-full text-xs text-right">
          <thead>
            <tr class="text-gray-500 border-b border-gray-700">
              <th class="text-left pb-1">日期</th>
              <th>期淨</th>
              <th>選淨</th>
              <th>壓力</th>
              <th>剩日</th>
              <th>結算比</th>
            </tr>
          </thead>
          <tbody>
            ${recent.map(r => {
              const futNet  = r.fut_net  ?? 0;
              const optNet  = r.opt_net  ?? 0;
              const pressure= r.pressure ?? 0;
              const tdays   = r.tdays    ?? 0;
              const ratio   = r.ratio    ?? 0;
              const ratioColor = ratio <= 0 ? 'text-green-400' : 'text-red-400';
              const optFlag = optNet > 3000 ? `<span class="text-yellow-400">+${optNet.toLocaleString()}</span>` : `<span class="text-gray-500">${optNet.toLocaleString()}</span>`;
              return `<tr class="border-b border-gray-800">
                <td class="text-left py-1 text-gray-300">${r.date}</td>
                <td class="${futNet <= 0 ? 'text-green-400' : 'text-red-400'}">${futNet.toLocaleString()}</td>
                <td>${optFlag}</td>
                <td class="text-gray-200">${pressure.toLocaleString()}</td>
                <td class="text-gray-400">${tdays}</td>
                <td class="${ratioColor} font-bold">${ratio.toLocaleString()}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>`, titleEl);
  });
}
function closeSettlementModal() {
  document.getElementById('settlement-modal').classList.add('hidden');
}
document.getElementById('settlement-modal').addEventListener('click', function(e) {
  if (e.target === this) closeSettlementModal();
});

// 外資期貨未平倉（大台+小台/4）與結算比
async function loadFutures() {
  try {
    const data = await loadTaifexJson();
    const f = data.futures;
    if (!f) throw new Error('no futures');

    const rawDate = data.date || '';
    const fmtDate = rawDate.length === 8
      ? `${rawDate.slice(0,4)}/${rawDate.slice(4,6)}/${rawDate.slice(6,8)}` : '';
    document.getElementById('fut-date').textContent = fmtDate;
    document.getElementById('ret-date').textContent = fmtDate;

    const txF  = f.txF  ?? 0;
    const txT  = f.txT  ?? 0;
    const txD  = f.txD  ?? 0;
    const mtxF = f.mtxF ?? 0;
    const mtxT = f.mtxT ?? 0;
    const mtxD = f.mtxD ?? 0;

    const tmxF = f.tmxF ?? 0;
    const tmxT = f.tmxT ?? 0;
    const tmxD = f.tmxD ?? 0;

    const mtxFEq    = mtxF / 4;
    const futTotal  = txF + mtxFEq;
    // 散戶 = 小台 + 微台（微台 ÷5 換算為小台當量後相加）
    const mtxRetail    = -(mtxF + mtxT + mtxD);
    const tmxRetailRaw = -(tmxF + tmxT + tmxD);
    const tmxRetail    = tmxRetailRaw / 5;   // 微台→小台當量
    const retTotal     = mtxRetail + tmxRetail;

    const setVal = (id, val) => {
      const el = document.getElementById(id);
      el.textContent = (val >= 0 ? '+' : '') + Math.round(val).toLocaleString();
      el.className = val >= 0 ? 'text-red-400 font-bold' : 'text-green-400 font-bold';
    };

    const setRetailVal = (id, val) => {
      const el = document.getElementById(id);
      const label = val >= 0 ? '偏多' : '偏空';
      el.textContent = (val >= 0 ? '+' : '') + Math.round(val).toLocaleString() + `（${label}）`;
      el.className = val >= 0 ? 'text-red-400 font-bold' : 'text-green-400 font-bold';
    };

    setVal('fut-tx',    txF);
    setVal('fut-mtx',   mtxFEq);
    setVal('fut-total', futTotal);
    setRetailVal('ret-mtx',   mtxRetail);
    setRetailVal('ret-tmx',   tmxRetail);
    setRetailVal('ret-total', retTotal);

    // 結算比：從 settlement_history 最新一筆讀取
    const hist = data.settlement_history || [];
    const latest = hist.length ? hist[hist.length - 1] : null;
    if (latest) {
      document.getElementById('fut-days').textContent = `${latest.tdays} 交易日`;
      const ratioEl = document.getElementById('fut-ratio');
      ratioEl.textContent = latest.ratio.toLocaleString();
      ratioEl.className = latest.ratio >= 0 ? 'text-red-400 font-bold' : 'text-green-400 font-bold';
    } else {
      document.getElementById('fut-days').textContent = '--';
      document.getElementById('fut-ratio').textContent = '--';
    }
  } catch (e) {
    console.error('loadFutures:', e);
    ['fut-tx','fut-mtx','fut-total','fut-days','fut-ratio','ret-mtx','ret-tmx','ret-total'].forEach(id => {
      document.getElementById(id).textContent = '--';
    });
  }
}

// 三大法人：優先讀 taifex_data.json（GitHub Actions 每日抓），CORS 問題不存在
async function loadInstitutes() {
  const setEl = (id, val) => {
    const el = document.getElementById(id);
    if (val === null || val === undefined) { el.textContent = '--'; return; }
    el.textContent = (val >= 0 ? '+' : '') + Number(val).toFixed(1) + '億';
    el.className = val >= 0 ? 'text-red-400 font-bold' : 'text-green-400 font-bold';
  };

  try {
    const data = await loadTaifexJson();
    const inst = data.institute;
    if (inst && (inst.foreign !== null || inst.trust !== null)) {
      setEl('inst-foreign', inst.foreign);
      setEl('inst-trust',   inst.trust);
      setEl('inst-dealer',  inst.dealer);
      setEl('inst-total',   inst.total);
      const fmt = inst.date ? inst.date.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3') : '--';
      document.getElementById('market-date').textContent = `資料日期：${fmt}（收盤後更新）`;
      document.getElementById('inst-date').textContent =
        inst.date ? `${inst.date.slice(0,4)}/${inst.date.slice(4,6)}/${inst.date.slice(6,8)}` : '';
      return;
    }
  } catch (e) { /* fallthrough */ }

  ['inst-foreign','inst-trust','inst-dealer','inst-total'].forEach(id => {
    document.getElementById(id).textContent = '--';
  });
}

// 三大法人 近20天（P2-18）：資料源＝settlement_history 的 foreign/trust/dealer
// （後端 backfill_inst_history 由 TWSE BFI82U 逐日補；口徑同首頁＝自營含避險、外資含外資自營商）
// dealer 為 P2-18 新增欄位，後端首次回補前舊列會是 null → 顯示「--」而非 0，不假裝有資料
function openInstModal() {
  loadTaifexJson().then(data => {
    const hist = data?.settlement_history;
    if (!hist?.length) return;
    const num = v => (typeof v === 'number');
    const cell = v => {
      if (!num(v)) return `<span class="text-gray-500">--</span>`;
      const color = v >= 0 ? 'text-red-400' : 'text-green-400';
      return `<span class="${color}">${(v >= 0 ? '+' : '') + v.toFixed(1)}</span>`;
    };
    showRangeModal('inst-modal', n => `三大法人買賣超 近${n}天（億元）`, hist, list => {
    const rows = list.map(r => {
      const vals = [r.foreign, r.trust, r.dealer];
      const total = vals.every(num) ? vals.reduce((a, b) => a + b, 0) : null;
      return `<tr class="border-b border-gray-800">
        <td class="py-1 text-gray-400">${r.date}</td>
        <td class="py-1 text-right">${cell(r.foreign)}</td>
        <td class="py-1 text-right">${cell(r.trust)}</td>
        <td class="py-1 text-right">${cell(r.dealer)}</td>
        <td class="py-1 text-right font-bold">${cell(total)}</td>
      </tr>`;
    }).join('');
    return `<table class="w-full">
        <thead><tr class="text-gray-500 border-b border-gray-600">
          <th class="py-1 text-left font-normal">日期</th>
          <th class="py-1 text-right font-normal">外資</th>
          <th class="py-1 text-right font-normal">投信</th>
          <th class="py-1 text-right font-normal">自營商</th>
          <th class="py-1 text-right font-normal">合計</th>
        </tr></thead><tbody>${rows}</tbody></table>
       <div class="text-gray-500 mt-2">紅＝買超、綠＝賣超；「--」＝該日資料尚未回補。</div>`;
    });
  });
}

// 台指選擇權（讀 taifex_data.json）
async function loadOptions() {
  try {
    const data = await loadTaifexJson();
    const o = data.options;
    if (!o) throw new Error('no options');

    const bc = o.bc ?? 0, sc = o.sc ?? 0, bp = o.bp ?? 0, sp = o.sp ?? 0;
    if (bc + sc + bp + sp === 0) throw new Error('all zero');

    const rawDate = data.date || '';
    if (rawDate.length === 8) {
      document.getElementById('opt-date').textContent =
        `${rawDate.slice(0,4)}/${rawDate.slice(4,6)}/${rawDate.slice(6,8)}`;
    }

    const callNet = bc - sc;
    const putNet  = bp - sp;

    setOpt('opt-bc', bc); setOpt('opt-sc', sc); setOpt('opt-bp', bp); setOpt('opt-sp', sp);

    const setNet = (id, val) => {
      const el = document.getElementById(id);
      el.textContent = (val >= 0 ? '+' : '') + val.toLocaleString();
      el.className = val >= 0 ? 'text-red-400 font-bold' : 'text-green-400 font-bold';
    };
    setNet('opt-call-net', callNet);
    setNet('opt-put-net',  putNet);

    // 策略判斷（相對門檻＋單邊分類，與後端/彈窗共用 classifyStrategy）
    const st = classifyStrategy(bc, sc, bp, sp);
    const el = document.getElementById('opt-strategy');
    el.textContent = `${st.full}　${st.desc}`;
    el.className = `text-sm font-bold ${st.color}`;

    // 日增減 Δ：與前一交易日留倉比較（settlement_history 每日已含 bc/sc/bp/sp）
    const todayIso = rawDate.length === 8 ? `${rawDate.slice(0,4)}-${rawDate.slice(4,6)}-${rawDate.slice(6,8)}` : '';
    const prior = [...(data.settlement_history || [])].reverse()
      .find(r => r.date < todayIso && r.bc != null && r.sc != null && r.bp != null && r.sp != null);
    const setDelta = (id, v) => {
      const dEl = document.getElementById(id);
      if (!dEl) return;
      if (v == null) { dEl.textContent = ''; return; }
      dEl.textContent = `Δ ${v >= 0 ? '+' : ''}${v.toLocaleString()}`;
      dEl.className = 'text-xs ' + (v > 0 ? 'text-red-300' : v < 0 ? 'text-green-300' : 'text-gray-500');
    };
    setDelta('opt-call-delta', prior ? callNet - (prior.bc - prior.sc) : null);
    setDelta('opt-put-delta',  prior ? putNet  - (prior.bp - prior.sp) : null);

    // P/C Ratio（以數值比較，避免字串/數字混用）
    const callTotal = bc + sc;
    const putTotal  = bp + sp;
    const pcVal     = callTotal > 0 ? putTotal / callTotal : null;
    let pcDesc, pcColor;
    if (pcVal === null) {
      pcDesc = ''; pcColor = 'text-gray-400';
    } else if (pcVal > 1.2) {
      pcDesc = '偏空恐慌'; pcColor = 'text-green-400';
    } else if (pcVal < 0.8) {
      pcDesc = '偏多追漲'; pcColor = 'text-red-400';
    } else {
      pcDesc = '中性'; pcColor = 'text-gray-300';
    }
    const pcEl = document.getElementById('opt-pc-ratio');
    pcEl.textContent = pcVal === null ? '--' : `${pcVal.toFixed(2)}　${pcDesc}`;
    pcEl.className = `text-sm font-bold ${pcColor}`;
  } catch (e) {
    console.error('loadOptions:', e);
    ['opt-bc','opt-sc','opt-bp','opt-sp','opt-call-net','opt-put-net','opt-strategy','opt-pc-ratio'].forEach(id => {
      document.getElementById(id).textContent = '--';
    });
  }
}

// 籌碼綜合評分：單日資料 → {score, signals, futNet}
// entry 欄位：foreign/trust(億元，可缺)、txF/mtxF(口)、bc/sc/bp/sp(口)、ratio/tdays
// 主畫面（當日即時）與近20天彈窗（settlement_history 逐日）共用，避免兩套邏輯漂移
// P2-25：外資期貨淨部位評分改「近N日滾動百分位」，取代絕對口數門檻（±2000/±500）。
// 起因：外資淨OI有結構性單向漂移（年度中位 2022 +760／2024 −27,112／2025 −31,474／2026 −40,428），
// 固定門檻在 2024 年起幾乎恆判 −2 分（×2 權重＝恆扣 4 分）、已無鑑別力兩年多，持續把綜合評分往空方拉。
// 改法語意變更：從「絕對站多/站空」→「相對近期部位偏多/偏空」，regime-adaptive、隨結構水位自動重新置中。
// P2-29（Opus 稽核發現同類問題）：結算比／外資現貨兩項固定門檻也已失效——
// 結算比 ratio 實際範圍 0~109,300，但門檻 >=5000 封頂已無鑑別（33/49天同判−2）；
// 外資現貨 >=30億 門檻太低，92% 的日子判 ±2、中間帶死碼。兩項比照同一套滾動百分位改法，
// 共用下面這個通用函式（原僅供外資期貨用，改名去掉 fut 專屬字樣）。
const PCT_WIN = 40;   // 窗口天數（settlement_history 現滾動可得 ~44-60 天）
function rollingPercentile(current, windowVals) {
  // p = 窗內 <= current 的比例（windowVals 含 current 本身）；樣本 <20 天不計分（回 null）
  const n = windowVals.length;
  if (n < 20) return null;
  const rank = windowVals.filter(v => v <= current).length;
  return rank / n * 100;
}

function scoreEntry(e) {
  const signals = [];
  let score = 0; // 正=多 負=空

  // 1. 外資現貨買賣超（高權重）— P2-29 一度改滾動百分位，reviewer 抓到 sign-confusion bug 退回：
  // 外資現貨是有自然零點的正負震盪序列（非結構性單向漂移），連續大賣超窗口下「較小賣超」會落高百分位、
  // 誤判偏多，跟數字本身的正負矛盾。改回絕對門檻，只放寬granularity（原±30億/±5億太細，92%天數判±2）。
  const foreign = e.foreign ?? null;
  if (foreign !== null) {
    const s = foreign >= 300 ? 2 : foreign >= 50 ? 1 : foreign <= -300 ? -2 : foreign <= -50 ? -1 : 0;
    score += s * 2;
    const label = foreign >= 0 ? `+${foreign}億` : `${foreign}億`;
    signals.push(`外資現貨 ${label} → ${s > 0 ? '偏多' : s < 0 ? '偏空' : '中性'}`);
  }

  // 2. 外資期貨淨部位（高權重）— P2-25 改制，見上方 rollingPercentile 說明
  const futNet = (e.txF ?? 0) + (e.mtxF ?? 0) / 4;
  {
    const win = e.futWindow || [];
    const p = rollingPercentile(futNet, win);
    const s = p == null ? 0 : (p <= 10 ? -2 : p <= 30 ? -1 : p >= 90 ? 2 : p >= 70 ? 1 : 0);
    score += s * 2;
    const label = `${Math.round(futNet) >= 0 ? '+' : ''}${Math.round(futNet).toLocaleString()}口`;
    signals.push(p == null
      ? `外資期貨 ${label}（近期樣本<20日，不計分）`
      : `外資期貨 ${label}（近${win.length}日 p${p.toFixed(0)}%） → ${s > 0 ? '偏多' : s < 0 ? '偏空' : '中性'}`);
  }

  // 3. 結算比（高權重，正值代表空方壓力大）— P2-29 改滾動百分位，取代絕對門檻（>=5000封頂，實際範圍達109,300、高端零鑑別）
  if (e.ratio != null) {
    const ratio = e.ratio ?? 0;
    const tdays = e.tdays ?? 20;
    const win = e.ratioWindow || [];
    const p = rollingPercentile(ratio, win);
    const s = p == null ? 0 : (p >= 90 ? -2 : p >= 70 ? -1 : p <= 10 ? 1 : 0);
    score += s * 2;
    signals.push(p == null
      ? `結算比 ${ratio.toLocaleString()}（${tdays}日，近期樣本<20日，不計分）`
      : `結算比 ${ratio.toLocaleString()}（${tdays}日，近${win.length}日 p${p.toFixed(0)}%）→ ${s < 0 ? '空壓大' : s > 0 ? '壓力低' : '中性'}`);
  }

  // 4. P/C Ratio（中權重）
  const bc = e.bc ?? 0, sc = e.sc ?? 0, bp = e.bp ?? 0, sp = e.sp ?? 0;
  if (bc + sc > 0) {
    const pcr = (bp + sp) / (bc + sc);
    // 門檻與顯示用（loadOptions）一致：>1.2 偏空、<0.8 偏多，避免「顯示偏空恐慌卻不計分」
    const s = pcr > 1.2 ? -1 : pcr < 0.8 ? 1 : 0;
    score += s;
    signals.push(`P/C Ratio ${pcr.toFixed(2)} → ${s < 0 ? '偏空恐慌' : s > 0 ? '偏多追漲' : '中性'}`);
  }

  // 5. 外資選擇權方向（中權重）：與策略分類同一套判斷（看多/偏多=+1、看空/偏空=−1）
  if (bc + sc + bp + sp > 0) {
    const st = classifyStrategy(bc, sc, bp, sp);
    const s = (st.label === '看多' || st.label === '偏多') ? 1
            : (st.label === '看空' || st.label === '偏空') ? -1 : 0;
    score += s;
    const callNet = bc - sc, putNet = bp - sp;
    signals.push(`選擇權 ${st.label} Call${callNet >= 0 ? '+' : ''}${callNet.toLocaleString()} Put${putNet >= 0 ? '+' : ''}${putNet.toLocaleString()}`);
  }

  // 6. 投信買賣超（低權重）
  const trust = e.trust ?? null;
  if (trust !== null) {
    const s = trust >= 5 ? 1 : trust <= -5 ? -1 : 0;
    score += s;
    signals.push(`投信 ${trust >= 0 ? '+' : ''}${trust}億 → ${s > 0 ? '偏多' : s < 0 ? '偏空' : '中性'}`);
  }

  return { score, signals, futNet };
}

function rateScore(score) {
  if (score >= 5)  return { label: '▲ 強烈偏多',  color: 'text-red-400' };
  if (score >= 2)  return { label: '▲ 偏多',       color: 'text-red-300' };
  if (score <= -5) return { label: '▼ 強烈偏空',  color: 'text-green-400' };
  if (score <= -2) return { label: '▼ 偏空',       color: 'text-green-300' };
  return { label: '◆ 中性／分歧', color: 'text-yellow-400' };
}

// 籌碼綜合評估（主畫面：當日即時資料）
async function loadSignalSummary() {
  try {
    const data = await loadTaifexJson();
    const f = data.futures || {};
    const o = data.options || {};
    const inst = data.institute || {};
    const hist = data.settlement_history || [];
    const latest = hist.length ? hist[hist.length - 1] : null;
    // P2-25：今日 futures.txF/mtxF 與 settlement_history 最新一筆同日同值（已核對）
    // → 近 N 日窗口可直接取 hist 尾段，不需另外拼接今日值。P2-29：結算比同理（外資現貨已退回絕對門檻，不需窗口）。
    const futWindow = hist.slice(-PCT_WIN).map(r => (r.txF ?? 0) + (r.mtxF ?? 0) / 4);
    const ratioWindow = hist.slice(-PCT_WIN).filter(r => r.ratio != null).map(r => r.ratio);

    const { score, signals, futNet } = scoreEntry({
      foreign: inst.foreign ?? null,
      trust:   inst.trust ?? null,
      txF: f.txF, mtxF: f.mtxF,
      bc: o.bc, sc: o.sc, bp: o.bp, sp: o.sp,
      ratio: latest ? (latest.ratio ?? 0) : null,
      tdays: latest ? latest.tdays : null,
      futWindow, ratioWindow,
    });
    const { label: summary, color: summaryColor } = rateScore(score);

    // 一致性警示
    const foreign = inst.foreign ?? null;
    const consistency = (futNet < -500 && foreign !== null && foreign > 30)
      ? '⚠ 現貨多/期貨空：訊號分歧，注意避險'
      : (futNet > 500 && foreign !== null && foreign < -30)
      ? '⚠ 現貨空/期貨多：訊號分歧'
      : '';

    document.getElementById('signal-summary').textContent = `${summary}（${score > 0 ? '+' : ''}${score} 分）`;
    document.getElementById('signal-summary').className = `text-sm font-bold ${summaryColor} mb-1`;
    document.getElementById('signal-detail').innerHTML =
      (consistency ? `<div class="text-yellow-400">${consistency}</div>` : '') +
      signals.map(s => `<div>${s}</div>`).join('');
  } catch (e) {
    console.error('loadSignalSummary:', e);
  }
}

// 籌碼綜合評估 近20天（settlement_history 逐日回算；缺外資現貨/投信的日子標 *）
function openSignalModal() {
  loadTaifexJson().then(data => {
    const hist = data?.settlement_history;
    if (!hist?.length) return;
    let hasPartial = false;
    // P2-25：逐日回算改「walk-forward」——第 i 天的百分位窗口只用第 i 天(含)以前的資料，
    // 不可用未來資料算過去分數（否則會有 lookahead bias：用未來才知道的資料計算過去分數）。hist 為升冪（舊→新）。
    // P2-29：結算比同樣改滾動百分位，窗口取法與外資期貨共用同一段 slice（外資現貨已退回絕對門檻，不需窗口）。
    const rows = hist.map((r, i) => {
      const slice = hist.slice(Math.max(0, i - PCT_WIN + 1), i + 1);
      const win = slice.map(x => (x.txF ?? 0) + (x.mtxF ?? 0) / 4);
      const ratioWindow = slice.filter(x => x.ratio != null).map(x => x.ratio);
      const { score } = scoreEntry({ ...r, futWindow: win, ratioWindow });
      const partial = r.foreign == null;
      if (partial) hasPartial = true;
      const { label, color } = rateScore(score);
      return `<div class="flex justify-between py-1 border-b border-gray-700">
        <span class="text-gray-400">${r.date}${partial ? '<span class="text-yellow-500">*</span>' : ''}</span>
        <span class="font-bold ${color}">${score > 0 ? '+' : ''}${score}分　${label}</span>
      </div>`;
    }).reverse().slice(0, 20).join('');
    document.getElementById('signal-modal-body').innerHTML =
      `<div class="flex justify-between text-xs text-gray-500 mb-2 pb-1 border-b border-gray-600">
        <span>日期</span><span>分數／評語</span>
      </div>` + rows +
      (hasPartial ? '<div class="text-xs text-gray-500 mt-2">* 該日缺外資現貨/投信資料，分數未含這兩項</div>' : '');
    document.getElementById('signal-modal').classList.remove('hidden');
  });
}

async function loadEarnings() {
  try {
    const data = await loadTaifexJson();
    const list = (data && data.earnings && data.earnings.list) || [];
    const box = document.getElementById('earnings-box');
    if (!list.length) { box.textContent = '暫無資料'; return; }
    const NAME = {NVDA:'輝達',AAPL:'蘋果',MSFT:'微軟',GOOGL:'Google',AMZN:'亞馬遜',META:'Meta',TSLA:'特斯拉',TSM:'台積電'};
    // P2-20 §3：法說日已過 → 整列灰顯＋標「已公布」。
    // 背景：AlphaVantage 法說後要數天~一週才滾到下一季（如 TSM 7/16 已結束仍顯示舊日期），
    // 灰顯只解決「看起來像未來事件」的誤導，不改後端資料。
    // ⚠ 不可用 toISOString()——它會轉回 UTC，台灣 08:00 前會算成前一天（與 calcChanges 同一寫法手組）
    const _tw = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
    const todayTw = `${_tw.getFullYear()}-${String(_tw.getMonth() + 1).padStart(2, '0')}-${String(_tw.getDate()).padStart(2, '0')}`;
    box.innerHTML = list.map(r => {
      const past = r.next && r.next < todayTw;
      return `
      <div class="flex justify-between py-1 border-b border-gray-800${past ? ' text-gray-500' : ''}">
        <span class="${past ? 'text-gray-500' : 'text-gray-300'}">${r.sym} ${NAME[r.sym]||''}</span>
        <span class="${past ? 'text-gray-500' : 'text-yellow-300'}">${r.next || '--'}${past ? ' <span class="text-xs">已公布</span>' : ''}</span>
      </div>`;
    }).join('');
  } catch (e) { console.error('loadEarnings:', e); }
}

async function refreshAll() {
  const btn = document.getElementById('refresh-btn');
  btn.textContent = '載入中...';
  btn.disabled = true;
  chipCache = {};
  _taifexCache = null;
  _taifexPromise = null;
  try {
    await Promise.all([loadStocks(), loadMarketInfo()]);
  } catch (e) {
    console.error('refreshAll error:', e);
  } finally {
    btn.textContent = '↻ 重新整理';
    btn.disabled = false;
  }
}

async function triggerFetch() {
  const btn = document.getElementById('fetch-btn');
  const REPO = 'CharlesJuGit/stocklist';
  const WORKFLOW = 'fetch-taifex.yml';

  btn.textContent = '檢查中...';
  btn.disabled = true;

  // 比對 JSON 最後更新時間，30分鐘內視為已是最新（避免重複觸發）。
  // P2-16（2026-07-17 教訓）：只看檔案時間會誤擋——排程班剛寫過檔但三大法人尚未發布時
  // （inst.date 落後頂層 date），手動救援被「已是最新」拒觸發。故加條件：內容也要跟上才算最新。
  try {
    const localData = await loadTaifexJson().catch(() => null);
    const updatedAt = localData?.updated_at;
    if (updatedAt) {
      const diffMin = (Date.now() - new Date(updatedAt).getTime()) / 60000;
      const instDate = localData?.institute?.date;
      const instFresh = !instDate || !localData?.date || instDate === localData.date;
      if (diffMin < 30 && instFresh) {
        btn.textContent = '已是最新';
        setTimeout(() => { btn.textContent = '⬇ 抓新資料'; btn.disabled = false; }, 2000);
        return;
      }
    }
  } catch (e) {}

  // PAT 存 localStorage：個人儀表板、手機常用，記住免重輸（靜態網頁無使用者輸入，XSS 風險低）
  let pat = localStorage.getItem('gh_pat') || '';
  if (!pat) {
    // ⚠ 權限說明（2026-07-19 實測踩過）：dispatch 需要的是「Actions 寫入」，不是 workflow scope——
    // fine-grained：Only select repositories 勾 stocklist ＋ Repository permissions 的 Actions = Read and write
    // classic：需 repo（或 public_repo）scope；只勾 workflow 會 403
    pat = prompt('請輸入 GitHub Personal Access Token\n\nfine-grained：需勾 stocklist ＋ Actions = Read and write\nclassic：需 public_repo（或 repo）scope');
    if (!pat) { btn.textContent = '⬇ 抓新資料'; btn.disabled = false; return; }
    pat = pat.trim();
    localStorage.setItem('gh_pat', pat);
  }

  btn.textContent = '觸發中...';
  btn.disabled = true;
  try {
    const res = await fetch(
      `https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${pat}`,
          'Accept': 'application/vnd.github+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ref: 'main' }),
      }
    );
    if (res.status === 204) {
      // P2-16（2026-08-28）：清掉 in-memory 快取。loadTaifexJson() 進站抓過一次就固定
      // （`if (_taifexCache) return _taifexCache`），而「更新紀錄」彈窗正是走它——
      // 不清的話，即使 Actions 已跑完並部署，彈窗仍顯示進站當下那份舊 log，
      // 使用者會誤以為手動觸發沒生效（Ball 2026-08-28 實測踩到，須按「↻ 重新整理」才看得到）。
      _taifexCache = null;
      _taifexPromise = null;
      btn.textContent = '✓ 已觸發';
      setTimeout(() => { btn.textContent = '⬇ 抓新資料'; btn.disabled = false; }, 3000);
    } else if (res.status === 401) {
      localStorage.removeItem('gh_pat');
      btn.textContent = 'Token 錯誤';
      alert('Token 無效或已過期，已清除，請重試。');
      setTimeout(() => { btn.textContent = '⬇ 抓新資料'; btn.disabled = false; }, 2000);
    } else {
      // 403/404 都是權限問題，但成因不同（GitHub 對「有登入無權限」回 404 以免洩漏 repo 存在）
      if (res.status === 403 || res.status === 404) {
        alert(res.status === 403
          ? 'Token 權限不足（403）\n\nclassic token 只勾 workflow 是不夠的——\n觸發 workflow 需要 repo（或 public_repo）scope。\n請重建 token 並勾選 public_repo。'
          : 'Token 看不到這個 repo（404）\n\nfine-grained token 常見原因：\n① Repository access 沒勾 stocklist\n② Repository permissions 的 Actions 不是 Read and write\n\n改好後要重新 Generate 一次（權限異動不影響舊 token 值時亦可直接編輯儲存）。');
        localStorage.removeItem('gh_pat');   // 清掉讓下次可重輸
      }
      btn.textContent = `失敗 (${res.status})`;
      setTimeout(() => { btn.textContent = '⬇ 抓新資料'; btn.disabled = false; }, 3000);
    }
  } catch (e) {
    console.error('triggerFetch error:', e);
    btn.textContent = '網路錯誤';
    setTimeout(() => { btn.textContent = '⬇ 抓新資料'; btn.disabled = false; }, 3000);
  }
}

// 更新紀錄彈窗：顯示最近每次（定期/手動）觸發抓到的各資料日期，綠=已更新到最新、灰=仍為舊資料
function openUpdateLogModal() {
  loadTaifexJson().then(data => {
    const log = data?.update_log || [];
    const body = document.getElementById('updatelog-body');
    if (!log.length) {
      body.innerHTML = '<div class="text-gray-400">暫無紀錄</div>';
    } else {
      // 綠標基準改用頂層 date（本次實際抓到的期貨交易日），非 log 內自我參照的最大值——
      // 否則全部 stale 時最舊的也會誤標綠。頂層 date 為 YYYYMMDD，轉 YYYY-MM-DD 對齊 log 欄位
      const td = data?.date || '';
      const newest = td.length === 8 ? `${td.slice(0,4)}-${td.slice(4,6)}-${td.slice(6)}` : td;
      const md = d => d ? d.slice(5) : '--';
      const cell = d => `<td class="px-1 py-1 text-right ${d === newest ? 'text-green-400' : 'text-gray-500'}">${md(d)}</td>`;
      const tlabel = t => t === 'schedule' ? '定期' : (t === 'workflow_dispatch' ? '手動' : (t || '--'));
      const rows = [...log].reverse().map(r => `
        <tr class="border-b border-gray-800">
          <td class="px-1 py-1 text-gray-300 whitespace-nowrap">${r.at || ''}</td>
          <td class="px-1 py-1 text-gray-400">${tlabel(r.trigger)}</td>
          ${cell(r.inst)}${cell(r.fut)}${cell(r.tx)}
        </tr>`).join('');
      body.innerHTML = `
        <table class="w-full">
          <thead><tr class="text-gray-500 border-b border-gray-700">
            <th class="px-1 py-1 text-left">時間</th>
            <th class="px-1 py-1 text-left">方式</th>
            <th class="px-1 py-1 text-right">三大法人</th>
            <th class="px-1 py-1 text-right">期貨</th>
            <th class="px-1 py-1 text-right">TX波動</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <div class="text-[10px] text-gray-500 mt-2">綠=該次已更新到最新交易日(${md(newest)})、灰=仍為較舊資料。最近 ${log.length} 次。</div>`;
    }
    // 已解鎖則直接顯示管理區（GitHub 連結）
    if (sessionStorage.getItem('admin') === '1') {
      document.getElementById('admin-area').classList.remove('hidden');
      document.getElementById('admin-toggle').classList.add('hidden');
    }
    document.getElementById('updatelog-modal').classList.remove('hidden');
  });
}
document.getElementById('updatelog-modal').addEventListener('click', function(e) {
  if (e.target === this) this.classList.add('hidden');
});
// 管理密碼門（僅視覺遮擋：靜態公開站，密碼明文於原始碼，可被繞過，非真正安全防護）
function unlockAdmin() {
  if (sessionStorage.getItem('admin') === '1') {
    document.getElementById('admin-area').classList.remove('hidden');
    document.getElementById('admin-toggle').classList.add('hidden');
    return;
  }
  const pw = prompt('請輸入管理密碼：');
  if (pw === null) return;
  if (pw === '11111111') {
    sessionStorage.setItem('admin', '1');
    document.getElementById('admin-area').classList.remove('hidden');
    document.getElementById('admin-toggle').classList.add('hidden');
  } else {
    alert('密碼錯誤');
  }
}

// ── 全球指數距年高（P2-7）──────────────────────────────────────
// ⚠ Worker 部署後把網址填進 INDEX_PROXY（見 repo 內 worker/index-proxy.js 的部署指引）
const INDEX_PROXY = "https://stockweb-proxy.ch41083s.workers.dev";
// 小台即時專用第二代理（Deno Deploy，mis.taifex 在 CF 後面故不能用上面的 CF Worker）。
// ⚠ 部署 worker/taifex-proxy-deno.js 後把 *.deno.dev 網址填這裡；留空則小台自動退回後端日更值。
const TAIFEX_PROXY = "https://taifex-proxy.val.run"; // Val Town 微代理（小台即時，mis.taifex 在 CF 後面故不能用主 Worker）

// 顯示順序：櫃買 OTC 緊接台股加權之下（Ball 2026-07-12）
const IDX_TARGETS = [
  { name: "韓國 KOSPI", t: "y", sym: "^KS11" },
  { name: "日經 225",   t: "y", sym: "^N225" },
  { name: "台股加權",   t: "y", sym: "^TWII" },
  { name: "櫃買 OTC",   t: "otc" },
  { name: "那斯達克期", t: "y", sym: "NQ=F" },
  { name: "道瓊",       t: "y", sym: "^DJI" },
  { name: "S&P 500",    t: "y", sym: "^GSPC" },
  { name: "費城半導體", t: "y", sym: "^SOX" },
  { name: "台指期 小台", t: "mxf" },
  { name: "西德州原油", t: "y", sym: "CL=F" },
  { name: "日圓兌美元", t: "y", sym: "JPYUSD=X" },   // 1日圓=多少美元；貼近年高＝日圓真的變強，色階方向正確，不需中性灰
  { name: "黃金對美元", t: "y", sym: "GC=F" },
];

function idxColor(pct) {   // 台灣慣例紅多：貼近年高=紅、深回檔=綠
  if (pct == null) return "text-gray-500";
  if (pct >= -3) return "text-red-400";
  if (pct >= -10) return "text-yellow-400";
  return "text-green-400";
}
const SUP_DIGITS = { "-": "⁻", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };
function idxSci(n) {   // 極小數值（如日圓兌美元 ~0.006）改科學記號，避免 maximumFractionDigits:2 四捨五入到看不出差異
  const [mantissa, exp] = n.toExponential(3).split("e");
  const expStr = String(parseInt(exp, 10)).split("").map(c => SUP_DIGITS[c] || c).join("");
  return `${mantissa}×10${expStr}`;
}
function idxNum(n) {
  if (n == null || isNaN(n)) return "—";
  const v = Number(n);
  return (v !== 0 && Math.abs(v) < 0.01) ? idxSci(v) : v.toLocaleString(undefined, { maximumFractionDigits: 2 });
}
function idxTime(v) {
  // 統一台灣時間「上午/下午 HH:MM」12小時制（Yahoo=epoch、OTC/小台=HH:MM字串，全部一致）
  if (v == null) return "—";
  let hh, mm;
  if (typeof v === "number") {
    const tw = new Date(new Date(v * 1000).toLocaleString("en-US", { timeZone: "Asia/Taipei" }));
    hh = tw.getHours(); mm = tw.getMinutes();
  } else {
    const m = String(v).match(/(\d{1,2}):(\d{2})/);
    if (!m) return String(v).slice(0, 5);
    hh = +m[1]; mm = +m[2];
  }
  return `${hh < 12 ? '上午' : '下午'}${String(hh % 12 || 12).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
async function idxFetch(path, opts) {
  const signal = AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined;
  const r = await fetch(INDEX_PROXY + path, { ...(opts || {}), signal });
  if (!r.ok) throw new Error("http " + r.status);
  return r.json();
}
async function idxYahoo(t) {
  const j = await idxFetch(`/yahoo/${encodeURIComponent(t.sym)}?range=ytd&interval=1d`);
  const res = j.chart.result[0];
  const price = res.meta.regularMarketPrice;
  const highs = (res.indicators.quote[0].high || []).filter(x => x != null);
  return { name: t.name, price, yearHigh: Math.max(price, ...highs), time: res.meta.regularMarketTime };
}
async function idxOtc(iy) {
  const j = await idxFetch(`/twse?ex_ch=otc_o00.tw&json=1&delay=0`);
  const a = j.msgArray[0];
  const price = parseFloat(a.z), todayHigh = parseFloat(a.h);
  return { name: "櫃買 OTC", price, yearHigh: Math.max(iy?.otc?.high || 0, todayHigh || 0, price), time: a.t };
}
// 小台近月符號：MXF+月碼(A=1月…L=12月)+年尾碼+盤別(-F日盤/-M夜盤)；過結算日跳下月
function mxfSymbol(settlementStr) {
  const now = new Date();
  const tw = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Taipei" }));
  let y = tw.getFullYear(), m = tw.getMonth() + 1;
  if (settlementStr && now > new Date(settlementStr + "T13:30:00+08:00")) { m++; if (m > 12) { m = 1; y++; } }
  const hm = tw.getHours() * 100 + tw.getMinutes();
  const night = !(hm >= 845 && hm < 1345);   // 日盤 08:45–13:45 用 -F，否則夜盤 -M
  return { sym: `MXF${"ABCDEFGHIJKL"[m - 1]}${String(y).slice(-1)}${night ? "-M" : "-F"}`, night };
}
// 小台：先試 Deno 即時代理（mis.taifex 在 CF 後面、主 Worker 打不到）；失敗或未設定則退後端日更值
async function idxMxf(iy, settlementStr) {
  if (TAIFEX_PROXY) {
    try {
      const { sym, night } = mxfSymbol(settlementStr);
      const signal = AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined;
      const j = await fetch(TAIFEX_PROXY + "/taifex", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ SymbolID: [sym] }), signal }).then(r => r.json());
      let d = null;
      const scan = o => { if (!o || d) return; if (Array.isArray(o)) o.forEach(scan); else if (typeof o === "object") { if (o.CLastPrice != null) d = o; else Object.values(o).forEach(scan); } };
      scan(j);
      if (d && d.CLastPrice != null && parseFloat(d.CLastPrice) > 0) {
        const price = parseFloat(d.CLastPrice), todayHigh = parseFloat(d.CHighPrice);
        const ct = String(d.CTime || '').padStart(6, '0');   // HHMMSS → HH:MM
        return { name: "台指期 小台" + (night ? "（夜盤）" : ""), price, yearHigh: Math.max(iy?.mxf?.high || 0, todayHigh || 0, price), time: ct.slice(0, 2) + ':' + ct.slice(2, 4) };
      }
    } catch (e) { /* 退 fallback */ }
  }
  // fallback：後端 index_ytd.mxf 日更值（MTX 最新收盤）
  const m = iy && iy.mxf;
  if (!m || m.last == null || m.high == null) throw new Error("no mxf");
  return { name: "台指期 小台", price: m.last, yearHigh: m.high, time: (m.date || "").slice(5) + " 收", daily: true };
}
async function loadIndexYtd() {
  const body = document.getElementById("idx-body"), note = document.getElementById("idx-note");
  if (!body) return;
  if (!INDEX_PROXY) {
    body.innerHTML = `<tr><td colspan="5" class="text-gray-500 py-2 text-center text-xs">尚未設定 Worker 代理（見 worker/index-proxy.js 部署指引）</td></tr>`;
    return;
  }
  let iy = null, settlement = null;
  try { const t = await fetch("taifex_data.json?_=" + Date.now()).then(r => r.json()); iy = t.index_ytd; settlement = t.settlement_date; } catch (e) {}
  const tasks = IDX_TARGETS.map(t =>
    t.t === "y" ? idxYahoo(t) : t.t === "otc" ? idxOtc(iy) : idxMxf(iy, settlement));
  const results = await Promise.allSettled(tasks);
  body.innerHTML = results.map((r, i) => {
    const nm = IDX_TARGETS[i].name;
    if (r.status !== "fulfilled") return `<tr class="border-b border-gray-800"><td class="py-1 text-gray-300">${nm}</td><td colspan="4" class="text-right text-gray-600 text-xs">—</td></tr>`;
    const d = r.value, pct = d.yearHigh > 0 ? (d.price - d.yearHigh) / d.yearHigh * 100 : null;
    return `<tr class="border-b border-gray-800">
      <td class="py-1 text-gray-300">${nm}${d.daily ? '<span class="text-gray-600 text-[10px]">日</span>' : ''}</td>
      <td class="text-right text-gray-200">${idxNum(d.price)}</td>
      <td class="text-right font-bold ${idxColor(pct)}">${pct == null ? "—" : (pct >= 0 ? "+" : "") + pct.toFixed(1) + "%"}</td>
      <td class="text-right text-gray-500">${idxNum(d.yearHigh)}</td>
      <td class="text-right text-gray-600 text-xs">${d.daily ? d.time : idxTime(d.time)}</td></tr>`;
  }).join("");
  if (note) note.textContent = "距年高＝(現價−年高)/年高；紅=貼近年高、綠=深回檔。年高：Yahoo=YTD盤中高、OTC=後端維護；小台走 Val Town 代理即時，未設/失敗時退後端日更收盤(標「日」)。日圓兌美元＝1日圓可換多少美元，貼近年高即日圓走強。";
}
// ── P2-31：地緣壓力觀察面板（TACO 近似）─────────────────────────────
// 🔴 純顯示、不進 scoreEntry/選股——同距年高%/市況燈號的「觀察雷達」哲學。
// 本面板是 Signum Global Advisors「TACO 指數」的**非官方近似**：真實權重為商業機密未公開，
// 「預測川普退縮」的說法金融界有重大爭議（見 businessfocus/cnyes），本面板只呈現公開成分＋
// 自訂等權合成 z-score，非投資建議。
const GEO_STRESS_SYMS = { oil: "CL=F", yield: "^TNX", sp500: "^GSPC" };

function _zscoreLast(series) {
  // series 由舊到新；回傳最新值相對整段（含自身，252個交易日視窗）的 z-score
  const n = series.length;
  if (n < 20) return null;   // 樣本太少不計算（避免早期資料雜訊）
  const mean = series.reduce((a, b) => a + b, 0) / n;
  const variance = series.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  const std = Math.sqrt(variance);
  if (!std) return null;
  return (series[n - 1] - mean) / std;
}
async function _geoYahooSeries(sym) {
  const j = await idxFetch(`/yahoo/${encodeURIComponent(sym)}?range=1y&interval=1d`);
  const res = j.chart.result[0];
  const ts = res.timestamp || [];
  const rawCloses = res.indicators.quote[0].close || [];
  // P2-37：連 timestamp 一起帶出（dated），供跨symbol按日期對齊用；series/latest/time 既有欄位不變
  const dated = ts.map((t, i) => ({ t, c: rawCloses[i] })).filter(p => p.c != null);
  const closes = dated.map(p => p.c);
  return { series: closes, dated, latest: closes[closes.length - 1], time: res.meta.regularMarketTime };
}
// P2-32：荷莫茲改 straits.live /api/index（2026-08-02 Ball 裁示，取代 IMF 延遲船隻數）
// CORS 開放（Access-Control-Allow-Origin:*，2026-08-02實測），前端直打不需 CF Worker。
// 🔴 誠實限制：這是第三方 beta 模型（schema v0.2/methodology v0.6），「即時」主要來自賭盤情緒
// （Polymarket/Kalshi 等）＋GDELT/期權訊號，底層真實船隻計數（AIS）仍週級延遲（inputsAsOf 落後~10天）。
const GEO_STRAITS_URL = "https://straits.live/api/index";
async function _geoStraitsLive() {
  const signal = AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined;
  const r = await fetch(GEO_STRAITS_URL, { signal });
  if (!r.ok) throw new Error("http " + r.status);
  const j = await r.json();
  const cp = j?.indices?.crisisPressure;
  if (!cp || cp.value == null) throw new Error("no crisisPressure");
  return {
    value: cp.value, band: cp.band, delta24h: cp.delta24h, health: cp.indexHealth,
    inputsAsOf: cp.inputsAsOf, asOf: j.asOf,
    escalation: j?.indices?.escalationProbability?.value ?? null,
  };
}

let _geoStressData = null;   // 供 openGeoStressModal() 使用
async function loadGeoStress() {
  const line = document.getElementById("geo-stress-line");
  const summary = document.getElementById("geo-stress-summary");
  if (!line || !summary) return;

  const [oilR, yieldR, spR, hormuzR] = await Promise.allSettled([
    _geoYahooSeries(GEO_STRESS_SYMS.oil),
    _geoYahooSeries(GEO_STRESS_SYMS.yield),
    _geoYahooSeries(GEO_STRESS_SYMS.sp500),
    _geoStraitsLive(),
  ]);
  const comp = {};
  if (oilR.status === "fulfilled")    comp.oil    = { ...oilR.value,    z: _zscoreLast(oilR.value.series) };
  if (yieldR.status === "fulfilled")  comp.yield  = { ...yieldR.value,  z: _zscoreLast(yieldR.value.series) };
  if (spR.status === "fulfilled")     comp.sp500  = { ...spR.value,     z: _zscoreLast(spR.value.series) };
  // P2-32：crisisPressure 是 0~100 壓力值（非歷史序列），轉可比尺度用 (v-50)/25；本身已是壓力方向，不反轉
  if (hormuzR.status === "fulfilled") comp.hormuz = { ...hormuzR.value, z: (hormuzR.value.value - 50) / 25 };

  // 合成方向：油/殖利率/荷莫茲正向（高=壓力↑）；S&P反轉（低=壓力↑）；算不出的成分不計入平均（不擋整塊）
  const contribs = [];
  if (comp.oil?.z != null)    contribs.push(comp.oil.z);
  if (comp.yield?.z != null)  contribs.push(comp.yield.z);
  if (comp.sp500?.z != null)  contribs.push(-comp.sp500.z);
  if (comp.hormuz?.z != null) contribs.push(comp.hormuz.z);
  const composite = contribs.length ? contribs.reduce((a, b) => a + b, 0) / contribs.length : null;
  _geoStressData = { comp, composite };

  if (composite == null) { line.classList.add("hidden"); return; }
  const color = composite >= 1.5 ? "text-red-400" : composite >= 0 ? "text-yellow-400" : "text-green-400";
  summary.innerHTML = `地緣壓力（TACO）　綜合 <span class="font-bold ${color}">${composite >= 0 ? "+" : ""}${composite.toFixed(1)}σ</span>`;
  line.classList.remove("hidden");
}

// ── P2-35：3-2-1裂解價差先行指標（純顯示，不進scoreEntry/選股，也不進TACO合成壓力值）───
// 走既有INDEX_PROXY同P2-31油價路徑。公式=CME/EIA標準3-2-1 crack spread定義（已對公開歷史區間
// 驗證：歷史最高約71.7$/bbl，本面板實測60$/bbl屬偏高但非物理不可能，見CHANGELOG驗證記錄）：
// (2×RBOB汽油$/gal×42 + 1×取暖油ULSD$/gal×42)/3 − WTI原油$/bbl（42=gal/bbl換算）。
// 🔴 定位＝獨立先行指標，視覺與位置皆與TACO的4成分等權z-score合成分開，不混入composite。
const CRACK_SYMS = { crude: "CL=F", gasoline: "RB=F", heatingoil: "HO=F" };
let _crackSpreadData = null;
let _crackHistoryData = null;   // P2-37：近20交易日 crack 逐日（新→舊），跟 _crackSpreadData 同一次 fetch 算出
// P2-37：三symbol按「日期」對齊（不是按陣列索引），某日缺任一symbol該日跳過不硬算
function _crackAlignHistory(clDated, rbDated, hoDated, n = 20) {
  const dateKey = t => new Date(t * 1000).toISOString().slice(0, 10);
  const clMap = new Map(clDated.map(p => [dateKey(p.t), p.c]));
  const rbMap = new Map(rbDated.map(p => [dateKey(p.t), p.c]));
  const hoMap = new Map(hoDated.map(p => [dateKey(p.t), p.c]));
  const dates = [...new Set([...clMap.keys(), ...rbMap.keys(), ...hoMap.keys()])].sort();
  const rows = [];
  for (const d of dates) {
    const cl = clMap.get(d), rb = rbMap.get(d), ho = hoMap.get(d);
    if (cl == null || rb == null || ho == null) continue;
    rows.push({ date: d, cl, rb, ho, crack: (2 * rb * 42 + 1 * ho * 42) / 3 - cl });
  }
  return rows.slice(-n).reverse();   // 最近n個交易日，新→舊
}
async function loadCrackSpread() {
  const [clR, rbR, hoR] = await Promise.allSettled([
    _geoYahooSeries(CRACK_SYMS.crude),
    _geoYahooSeries(CRACK_SYMS.gasoline),
    _geoYahooSeries(CRACK_SYMS.heatingoil),
  ]);
  if (clR.status !== "fulfilled" || rbR.status !== "fulfilled" || hoR.status !== "fulfilled") {
    _crackSpreadData = null;
    _crackHistoryData = null;
    return;
  }
  const cl = clR.value.latest, rb = rbR.value.latest, ho = hoR.value.latest;
  const crack = (2 * rb * 42 + 1 * ho * 42) / 3 - cl;
  _crackSpreadData = { cl, rb, ho, crack, time: clR.value.time };
  _crackHistoryData = _crackAlignHistory(clR.value.dated, rbR.value.dated, hoR.value.dated);
}
function _crackSpreadHtml() {
  if (!_crackSpreadData) {
    return `<div class="text-xs text-gray-600">裂解價差資料暫時無法取得（—）</div>`;
  }
  const { cl, rb, ho, crack, time } = _crackSpreadData;
  const color = crack >= 0 ? "text-red-400" : "text-green-400";
  return `
    <div class="text-center cursor-pointer" onclick="openCrackHistoryModal()">
      <div class="text-xs text-gray-500">3-2-1 裂解價差（點看近20天）</div>
      <div class="text-xl font-bold ${color}">${crack >= 0 ? "+" : ""}${crack.toFixed(2)} $/bbl</div>
      <div class="text-[10px] text-gray-600 mt-1">油價領先指標｜裂解價差擴大＝成品油需求強/煉油利潤高、收窄＝需求轉弱</div>
      <div class="text-[10px] text-gray-600">CL=F ${cl.toFixed(2)}｜RB=F ${rb.toFixed(4)}｜HO=F ${ho.toFixed(4)}・${idxTime(time)}</div>
    </div>`;
}
// P2-37：裂解價差近20天歷史彈窗
function openCrackHistoryModal() {
  const body = document.getElementById("crack-history-modal-body");
  if (!body) return;
  if (!_crackHistoryData || !_crackHistoryData.length) {
    body.innerHTML = `<div class="text-xs text-gray-600 text-center py-4">歷史資料暫時無法取得（—）</div>`;
  } else {
    const rows = _crackHistoryData.map(r => {
      const color = r.crack >= 0 ? "text-red-400" : "text-green-400";
      return `<tr class="border-b border-gray-800">
        <td class="py-1 text-gray-400">${r.date}</td>
        <td class="text-right text-gray-300">${r.cl.toFixed(2)}</td>
        <td class="text-right text-gray-300">${r.rb.toFixed(4)}</td>
        <td class="text-right text-gray-300">${r.ho.toFixed(4)}</td>
        <td class="text-right font-bold ${color}">${r.crack >= 0 ? "+" : ""}${r.crack.toFixed(2)}</td>
      </tr>`;
    }).join("");
    body.innerHTML = `
      <div class="text-[10px] text-gray-600 mb-2">油價領先指標｜裂解價差擴大＝成品油需求強/煉油利潤高、收窄＝需求轉弱｜值偏高在歷史真實區間內（見主面板說明）</div>
      <table class="w-full text-xs">
        <thead><tr class="text-gray-500 border-b border-gray-600">
          <th class="text-left py-1">日期</th><th class="text-right py-1">CL=F</th>
          <th class="text-right py-1">RB=F</th><th class="text-right py-1">HO=F</th>
          <th class="text-right py-1">crack($/bbl)</th>
        </tr></thead><tbody>${rows}</tbody></table>`;
  }
  document.getElementById("crack-history-modal").classList.remove("hidden");
}
document.getElementById("crack-history-modal")?.addEventListener("click", function (e) {
  if (e.target === this) this.classList.add("hidden");
});
async function openGeoStressModal() {
  if (!_geoStressData) return;
  const { comp, composite } = _geoStressData;
  const defs = [
    { key: "oil",    name: "布倫特/WTI原油 (CL=F)", note: "高油價＝壓力↑",         flip: false, unit: "" },
    { key: "yield",  name: "美債10年殖利率 (^TNX)", note: "高殖利率＝壓力↑",       flip: false, unit: "" },
    { key: "sp500",  name: "標普500 (^GSPC)",       note: "低S&P＝壓力↑（反轉）",   flip: true,  unit: "" },
    { key: "hormuz", name: "荷莫茲地緣壓力 (straits.live)", note: "第三方即時指數，0~100本身即壓力值（不反轉）",  flip: false, unit: "" },
  ];
  const rows = defs.map(d => {
    const c = comp[d.key];
    if (!c || c.z == null) {
      return `<tr class="border-b border-gray-800">
        <td class="py-1 text-gray-300">${d.name}<div class="text-[10px] text-gray-600">${d.note}</div></td>
        <td class="text-right text-gray-600" colspan="3">—</td></tr>`;
    }
    const contrib = d.flip ? -c.z : c.z;
    const arrow = contrib >= 0 ? "▲壓力↑" : "▼壓力↓";
    const color = contrib >= 1 ? "text-red-400" : contrib <= -1 ? "text-green-400" : "text-gray-300";
    let valStr, timeStr;
    if (d.key === "hormuz") {
      valStr = `${c.value}/100（${c.band}）`;
      timeStr = `更新 ${idxTime(new Date(c.asOf).getTime() / 1000)}・底層船隻數截至 ${(c.inputsAsOf || "").slice(0, 10)}`;
    } else {
      valStr = Number(c.latest).toLocaleString(undefined, { maximumFractionDigits: 2 }) + d.unit;
      timeStr = idxTime(c.time);
    }
    return `<tr class="border-b border-gray-800">
      <td class="py-1 text-gray-300">${d.name}<div class="text-[10px] text-gray-600">${d.note}・${timeStr}</div></td>
      <td class="text-right text-gray-200">${valStr}</td>
      <td class="text-right ${color}">${c.z >= 0 ? "+" : ""}${c.z.toFixed(2)}σ</td>
      <td class="text-right ${color} text-xs">${arrow}</td>
    </tr>`;
  }).join("");

  const compColor = composite >= 1.5 ? "text-red-400" : composite >= 0 ? "text-yellow-400" : "text-green-400";
  document.getElementById("geo-stress-modal-body").innerHTML = `
    <div class="text-[11px] text-gray-500 mb-3 leading-relaxed bg-gray-800/60 rounded p-2">
      ⚠ 本面板是 Signum Global Advisors「TACO 指數」的<b>非官方近似</b>——真實權重為商業機密未公開；
      「預測川普退縮」的說法金融界有重大爭議；本面板僅呈現公開成分＋自訂等權合成 z-score，<b>非投資建議</b>。
      荷莫茲成分改用 <b>straits.live 第三方 beta 模型</b>（非官方船隻數，5分更新但主要來自
      GDELT事件/選擇權/<b>Polymarket・Kalshi 等混合預測市場</b>情緒，底層真實 AIS 船隻計數仍週級延遲）。
    </div>
    <div class="text-center mb-3 cursor-pointer" onclick="openGeoStressHistoryModal()">
      <div class="text-xs text-gray-500">綜合壓力（4成分等權平均 z-score，點看近20天歷史）</div>
      <div class="text-2xl font-bold ${compColor}">${composite >= 0 ? "+" : ""}${composite.toFixed(2)}σ</div>
      <div class="text-[10px] text-gray-600 mt-1">參考：Signum 稱其官方指數 ≥2.9σ 時川普傾向於貿易政策上退縮（本值為自訂近似，不做預測宣稱）</div>
    </div>
    <table class="w-full text-xs">
      <thead><tr class="text-gray-500 border-b border-gray-600">
        <th class="text-left py-1">成分</th><th class="text-right py-1">現值</th>
        <th class="text-right py-1">Z-score</th><th class="text-right py-1">方向</th>
      </tr></thead><tbody>${rows}</tbody></table>
    <div class="mt-4 pt-3 border-t border-gray-700">
      <div id="crack-spread-box">${_crackSpreadData ? _crackSpreadHtml() : `<div class="text-xs text-gray-600 text-center">裂解價差載入中…</div>`}</div>
    </div>`;
  document.getElementById("geo-stress-modal").classList.remove("hidden");

  if (!_crackSpreadData) {
    await loadCrackSpread();
    const box = document.getElementById("crack-spread-box");
    if (box) box.innerHTML = _crackSpreadHtml();
  }
}
document.getElementById("geo-stress-modal")?.addEventListener("click", function (e) {
  if (e.target === this) this.classList.add("hidden");
});
// P2-38：TACO 地緣壓力 20 天歷史彈窗（後端每天存的 composite，累積制同 market_breadth）
function openGeoStressHistoryModal() {
  loadTaifexJson().then(data => {
    const hist = data?.geo_stress_history;
    const body = document.getElementById("geo-stress-history-modal-body");
    if (!body) return;
    if (!hist?.length) {
      body.innerHTML = `<div class="text-xs text-gray-600 text-center py-4">歷史資料尚未累積（後端每日存一筆，需等下次排程）</div>`;
    } else {
      const zCell = z => z == null ? "—" : (z >= 0 ? "+" : "") + z.toFixed(2);
      const rows = [...hist].reverse().slice(0, 20).map(r => {
        const c = r.composite;
        const color = c == null ? "text-gray-500" : c >= 1.5 ? "text-red-400" : c >= 0 ? "text-yellow-400" : "text-green-400";
        return `<tr class="border-b border-gray-800">
          <td class="py-1 text-gray-400">${r.date}</td>
          <td class="text-right text-gray-300">${zCell(r.oil_z)}</td>
          <td class="text-right text-gray-300">${zCell(r.yield_z)}</td>
          <td class="text-right text-gray-300">${zCell(r.sp_z)}</td>
          <td class="text-right text-gray-300">${zCell(r.hormuz_z)}</td>
          <td class="text-right font-bold ${color}">${c == null ? "—" : (c >= 0 ? "+" : "") + c.toFixed(2) + "σ"}</td>
        </tr>`;
      }).join("");
      body.innerHTML = `
        <div class="text-[10px] text-gray-600 mb-2">4成分各自z-score（油/殖利率/S&P反轉/荷莫茲）＋等權合成，公式同上方即時面板；荷莫茲僅當天值、無歷史序列，靠每日累積長出來</div>
        <table class="w-full text-xs">
          <thead><tr class="text-gray-500 border-b border-gray-600">
            <th class="text-left py-1">日期</th><th class="text-right py-1">油</th>
            <th class="text-right py-1">殖利率</th><th class="text-right py-1">S&P</th>
            <th class="text-right py-1">荷莫茲</th><th class="text-right py-1">綜合</th>
          </tr></thead><tbody>${rows}</tbody></table>`;
    }
    document.getElementById("geo-stress-history-modal").classList.remove("hidden");
  });
}
document.getElementById("geo-stress-history-modal")?.addEventListener("click", function (e) {
  if (e.target === this) this.classList.add("hidden");
});

// ── P2-33：ETF 掛價速查面板（漲跌停價格階梯，純顯示不進評分/選股）─────────
// ⚠ Yahoo 只回英文基金公司名且截斷，中文名／漲跌幅上限皆硬編碼查證表（規格 §1，6個月實測反推）
const ETF_LIST = [
  { code: "0050",   name: "元大台灣50",       limit: 0.10 },
  { code: "00631L", name: "元大台灣50正2",     limit: 0.20 },
  { code: "00685L", name: "群益臺灣加權正2",   limit: 0.20 },
  { code: "009816", name: "凱基台灣TOP50",     limit: 0.10 },
  { code: "00981A", name: "主動統一台股增長",   limit: 0.10 },
  { code: "00991A", name: "主動復華未來50",     limit: 0.10 },
  { code: "00988A", name: "主動統一全球創新",   limit: null },   // 全球型＝無漲跌幅限制
];

function etfTickSize(p) {   // TWSE 升降單位對照表（獨立對 sinotrade/winvest 兩來源核對過）
  if (p < 10) return 0.01;
  if (p < 50) return 0.05;
  if (p < 100) return 0.10;
  if (p < 500) return 0.50;
  if (p < 1000) return 1.00;
  return 5.00;
}
function _etfRoundTick(raw, mode) {
  // mode: floor(無條件捨去,漲停) / ceil(無條件進位,跌停) / round(四捨五入,中間階)
  // tick 由「結果價」raw 本身的級距決定（非 ref 的級距）——跨級距時才會跟 ref 的 tick 不同
  const tick = etfTickSize(raw);
  const fn = mode === "floor" ? Math.floor : mode === "ceil" ? Math.ceil : Math.round;
  return Math.round(fn(raw / tick) * tick * 100) / 100;
}
function etfLadder(ref, limit) {
  const steps = Math.round(limit * 100);
  const rows = [];
  for (let i = steps; i >= -steps; i--) {
    const pct = i / 100;
    const raw = ref * (1 + pct);
    let price, label;
    if (i === steps)       { price = _etfRoundTick(raw, "floor"); label = "漲停"; }
    else if (i === -steps) { price = _etfRoundTick(raw, "ceil");  label = "跌停"; }
    else if (i === 0)      { price = ref; label = "平盤（昨收）"; }
    else                   { price = _etfRoundTick(raw, "round"); label = (i > 0 ? "+" : "") + i + "%"; }
    rows.push({ label, price, pct: i });
  }
  return rows;
}

let _etfQuoteCache = {};   // session 快取，lazy fetch（面板點開才抓，比照規格§2）
async function _etfQuote(code) {
  if (_etfQuoteCache[code]) return _etfQuoteCache[code];
  const j = await idxFetch(`/yahoo/${encodeURIComponent(code + ".TW")}?range=5d&interval=1d`);
  const res = j.chart.result[0];
  const ts = res.timestamp || [];
  const q = res.indicators.quote[0];
  if (!ts.length) throw new Error("no bars");
  // 🔴 不用 meta.chartPreviousClose（5d視窗的它是視窗前一日、非「昨收」）；用 bars 陣列 [-1]/[-2] 才對
  const dateStr = t => new Date(t * 1000).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
  const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
  const last = ts.length - 1;
  const lastIsToday = dateStr(ts[last]) === todayStr;
  const todayOpen = lastIsToday ? (q.open[last] ?? null) : null;   // 盤中/開盤後才有今開
  // 昨收(ref)＝最後一根「日期早於今天 且 close 有效」的收盤；🔴 必須跳過 null bar——
  // Yahoo 5d 視窗對部分新 ETF 會塞 null bar（如 08-03 收盤=null），死取 close[last-1] 會得 null
  // → 前端 numFmt(null) 同步 throw → 整個面板卡死在「載入中」（2026-08-04 盤中實測踩到）。
  let ref = null, refDate = null;
  for (let i = last; i >= 0; i--) {
    if (dateStr(ts[i]) < todayStr && q.close[i] != null) { ref = q.close[i]; refDate = dateStr(ts[i]); break; }
  }
  if (ref == null) {   // 極端退路（剛上市只有今天一根之類）：取最後一根有效 close
    for (let i = last; i >= 0; i--) { if (q.close[i] != null) { ref = q.close[i]; refDate = dateStr(ts[i]); break; } }
  }
  const result = { code, ref, refDate, todayOpen, price: res.meta.regularMarketPrice };
  _etfQuoteCache[code] = result;
  return result;
}

let _etfData = {};   // code -> quote，供 openEtfLadder() 讀取（openEtfPanel() 填入）
async function openEtfPanel() {
  const modal = document.getElementById("etf-panel-modal");
  const body = document.getElementById("etf-panel-body");
  modal.classList.remove("hidden");
  body.textContent = "載入中…";
  const results = await Promise.allSettled(ETF_LIST.map(e => _etfQuote(e.code)));
  const numFmt = v => v == null ? "—" : v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  const rows = ETF_LIST.map((e, i) => {
    const r = results[i];
    if (r.status !== "fulfilled") {
      return `<tr class="border-b border-gray-800">
        <td class="py-1 text-gray-300">${e.code}</td><td class="text-gray-400">${e.name}</td>
        <td colspan="2" class="text-right text-gray-600">—</td></tr>`;
    }
    _etfData[e.code] = r.value;
    const d = r.value;
    return `<tr class="border-b border-gray-800 hover:bg-gray-800 cursor-pointer" onclick="openEtfLadder('${e.code}')">
      <td class="py-1 text-blue-400 underline">${e.code}</td>
      <td class="text-gray-300">${e.name}</td>
      <td class="text-right text-gray-400">${numFmt(d.ref)}</td>
      <td class="text-right text-gray-400">${d.todayOpen == null ? "—" : numFmt(d.todayOpen)}</td>
    </tr>`;
  }).join("");
  body.innerHTML = `<table class="w-full text-xs">
    <thead><tr class="text-gray-500 border-b border-gray-600">
      <th class="text-left py-1">代碼</th><th class="text-left py-1">名稱</th>
      <th class="text-right py-1">昨收</th><th class="text-right py-1">今開</th>
    </tr></thead><tbody>${rows}</tbody></table>`;
}

function openEtfLadder(code) {
  const meta = ETF_LIST.find(e => e.code === code);
  const d = _etfData[code];
  if (!meta || !d) return;
  const numFmt = v => v == null ? "—" : v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  document.getElementById("etf-ladder-title").textContent = `${meta.code} ${meta.name}`;
  const body = document.getElementById("etf-ladder-body");

  if (meta.limit == null) {
    body.innerHTML = `
      <div class="text-orange-400 text-xs bg-orange-900/30 rounded p-2 mb-3">⚠ 國外成分證券・無漲跌幅限制（無漲停/跌停價）</div>
      <table class="w-full text-xs">
        <tr class="border-b border-gray-800"><td class="py-1 text-gray-400">昨收</td>
          <td class="text-right text-gray-200">${numFmt(d.ref)}</td></tr>
        <tr class="border-b border-gray-800"><td class="py-1 text-gray-400">今開</td>
          <td class="text-right text-gray-200">${d.todayOpen == null ? "—（未開盤）" : numFmt(d.todayOpen)}</td></tr>
        <tr><td class="py-1 text-gray-400">現價</td>
          <td class="text-right text-gray-200">${d.price == null ? "—" : numFmt(d.price)}</td></tr>
      </table>`;
  } else if (d.ref == null) {
    body.innerHTML = `<div class="text-orange-400 text-xs bg-orange-900/30 rounded p-2">昨收資料暫缺，無法計算漲跌停階梯</div>`;
  } else {
    const rows = etfLadder(d.ref, meta.limit);
    const rowsHtml = rows.map(r => {
      const isEdge = r.label === "漲停" || r.label === "跌停" || r.pct === 0;
      const color = r.pct > 0 ? "text-red-400" : r.pct < 0 ? "text-green-400" : "text-gray-300";
      const tick = etfTickSize(r.price);
      const nearOpen  = d.todayOpen != null && Math.abs(r.price - d.todayOpen) < tick / 2;
      const nearPrice = d.price != null && Math.abs(r.price - d.price) < tick / 2;
      const hl = (nearOpen || nearPrice) ? "bg-blue-900/40" : "";
      const tag = nearOpen ? "◂今開" : nearPrice ? "◂現價" : "";
      return `<tr class="border-b border-gray-800 ${hl}">
        <td class="py-1 text-gray-400">${r.label}</td>
        <td class="text-right ${color} ${isEdge ? "font-bold" : ""}">${numFmt(r.price)}</td>
        <td class="text-right text-gray-600 text-[10px]">${r.pct > 0 ? "+" : ""}${r.pct}%</td>
        <td class="text-left text-blue-400 text-[10px]">${tag}</td>
      </tr>`;
    }).join("");
    body.innerHTML = `
      <div class="text-[10px] text-gray-500 mb-2">昨收 ${numFmt(d.ref)}${d.refDate ? "（" + d.refDate.slice(5) + "）" : ""}
        ｜今開 ${d.todayOpen == null ? "—（未開盤）" : numFmt(d.todayOpen)}
        ｜漲跌幅上限 ±${(meta.limit * 100).toFixed(0)}%</div>
      <table class="w-full text-xs">
        <thead><tr class="text-gray-500 border-b border-gray-600">
          <th class="text-left py-1">階</th><th class="text-right py-1">價格</th><th class="text-right py-1">%</th><th></th>
        </tr></thead><tbody>${rowsHtml}</tbody></table>`;
  }
  document.getElementById("etf-panel-modal").classList.add("hidden");
  document.getElementById("etf-ladder-modal").classList.remove("hidden");
}
document.getElementById("etf-panel-modal")?.addEventListener("click", function (e) {
  if (e.target === this) this.classList.add("hidden");
});
document.getElementById("etf-ladder-modal")?.addEventListener("click", function (e) {
  if (e.target === this) this.classList.add("hidden");
});

let idxTimer = null;
function scheduleIndexRefresh() {
  if (idxTimer) clearInterval(idxTimer);
  // P2-32：荷莫茲改 straits.live 即時源（5分更新）後，地緣壓力面板比照距年高%表 60秒自動刷新
  idxTimer = setInterval(() => { if (!document.hidden) { loadIndexYtd(); loadGeoStress(); } }, 60000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) { loadIndexYtd(); loadGeoStress(); } });
document.getElementById("idx-refresh")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget, orig = btn.textContent;
  btn.textContent = "更新中…"; btn.disabled = true; btn.classList.add("opacity-60");
  try { await Promise.allSettled([loadIndexYtd(), loadGeoStress()]); } finally {
    btn.textContent = "↻ 已更新 " + new Date().toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" });
    btn.disabled = false; btn.classList.remove("opacity-60");
    setTimeout(() => { btn.textContent = orig; }, 2500);   // 2.5秒後還原按鈕字樣
  }
});

// ── P2-11 自選股（localStorage 每裝置一份、不上傳；只存清單本身）──────────
const WATCH_KEY = 'watchlist_v1', WATCH_NOTICE = 'watchlist_notice_v1', WATCH_MAX = 50;
function getWatch() {
  try { const a = JSON.parse(localStorage.getItem(WATCH_KEY) || '[]'); return Array.isArray(a) ? a.filter(x => x && x.id) : []; }
  catch (e) { return []; }   // 壞資料棄用重建
}
function setWatch(a) { localStorage.setItem(WATCH_KEY, JSON.stringify(a.slice(0, WATCH_MAX))); }
function renderWatchlist(order) {
  const box = document.getElementById('watch-list'); if (!box) return;
  window.STOCKS_BY_ID = window.STOCKS_BY_ID || {};   // 初始化時可能早於 loadStocks 的 await，先保證存在
  const a = order || getWatch();   // P2-39：排序鈕傳入自訂順序；其餘呼叫點(加/刪/匯入等)不傳＝原本localStorage順序
  a.forEach(s => { if (!STOCKS_BY_ID[s.id]) STOCKS_BY_ID[s.id] = s; });  // 讓彈窗 mkt/後綴 fallback 有值
  if (!a.length) { box.innerHTML = '<div class="text-gray-600 text-sm py-2">尚無自選股，輸入股號按＋新增</div>'; return; }
  box.innerHTML = a.map(s => `
    <div class="flex items-center bg-gray-800 hover:bg-gray-700 rounded-lg transition">
      ${_starHtml(s.id)}
      <button onclick="openModal('${s.id}','${s.name}')" class="flex-1 text-left px-2 py-3 flex items-center justify-between gap-2">
        <span><span class="font-bold text-gray-300">${s.id}</span><span class="ml-2 text-gray-300">${s.name}</span></span>
        <span data-chg="${s.id}" class="text-xs text-gray-500 whitespace-nowrap">${_chgCell(s.id)}</span></button>
      <button onclick="watchlistRemove('${s.id}')" class="px-3 py-3 text-gray-500 hover:text-red-400" title="移除">✕</button>
    </div>`).join('');
}
// 經 Worker 驗證股號存在＋取「中文」股名/市場別
// 用 mis.twse getStockInfo（回中文簡稱 n；Yahoo 的 shortName 台股常是英文）；先試上市 tse 再上櫃 otc
async function _resolveStock(id) {
  for (const [ch, mkt] of [['tse', 'twse'], ['otc', 'tpex']]) {
    try {
      const j = await idxFetch(`/twse?ex_ch=${ch}_${id}.tw&json=1&delay=0`);
      const a = j.msgArray && j.msgArray[0];
      if (a && a.n) return { id, name: a.n, mkt };
    } catch (e) { /* 試下一個市場 */ }
  }
  throw new Error('查無此股號');
}
async function watchlistAdd() {
  const inp = document.getElementById('watch-input'); const id = (inp.value || '').trim();
  if (!id) return;
  if (!localStorage.getItem(WATCH_NOTICE)) showWatchNotice();   // 首次提示一次
  const a = getWatch();
  if (a.some(x => x.id === id)) { alert('已在自選清單'); return; }
  if (a.length >= WATCH_MAX) { alert(`自選股已達 ${WATCH_MAX} 支上限，請先移除`); return; }
  if (typeof INDEX_PROXY === 'undefined' || !INDEX_PROXY) { alert('代理未設定，暫無法驗證股號'); return; }
  try { a.push(await _resolveStock(id)); setWatch(a); _resetListSort('watch'); renderWatchlist(); loadListChanges(); inp.value = ''; }
  catch (e) { alert('查無此股號'); }
}
function watchlistRemove(id) { setWatch(getWatch().filter(x => x.id !== id)); _resetListSort('watch'); renderWatchlist(); }
function watchlistClear() { if (confirm('確定清空自選股？')) { localStorage.removeItem(WATCH_KEY); _resetListSort('watch'); renderWatchlist(); } }
function watchlistExport() {
  const s = getWatch().map(x => x.id).join(',');
  if (!s) { alert('自選清單為空'); return; }
  (navigator.clipboard ? navigator.clipboard.writeText(s) : Promise.reject())
    .then(() => alert('已複製股號到剪貼簿：\n' + s)).catch(() => prompt('複製以下股號：', s));
}
async function watchlistImport() {
  const s = prompt('貼上股號（逗號分隔，如 2330,2483）：'); if (!s) return;
  const ids = s.split(/[,\s，]+/).map(x => x.trim()).filter(Boolean);
  let added = 0;
  for (const id of ids) {
    const a = getWatch();
    if (a.length >= WATCH_MAX) { alert(`已達 ${WATCH_MAX} 支上限，其餘略過`); break; }
    if (a.some(x => x.id === id)) continue;
    try { a.push(await _resolveStock(id)); setWatch(a); added++; } catch (e) { /* 略過查無 */ }
  }
  _resetListSort('watch'); renderWatchlist(); loadListChanges(); alert(`匯入完成，新增 ${added} 支`);
}
function showWatchNotice() {
  localStorage.setItem(WATCH_NOTICE, '1');
  alert('關於自選股的小說明\n\n你的自選清單只存在這台裝置的瀏覽器裡（就像網站記住深色模式偏好那樣）：\n'
    + '• 不會上傳到任何伺服器，沒有任何人看得到你的清單\n'
    + '• 佔用空間極小（幾 KB，不到一張照片的百分之一），不影響瀏覽器速度\n'
    + '• 隨時可刪：每支股票可單獨移除，也可以一鍵清空\n'
    + '• 提醒：換裝置或清除瀏覽器資料時，清單不會跟著走——需要的話用「匯出」把清單複製保存');
}
// 頁籤 ↔ 橫滑同步
function setStockTab(i) {
  document.querySelectorAll('#stock-tabs button').forEach((b, j) => {
    b.className = `flex-1 py-1 rounded text-sm ${j === i ? 'bg-gray-700 font-bold' : 'bg-gray-800'} ${['text-red-400', 'text-green-400', 'text-gray-300'][j]}`;
  });
}
function gotoStockPage(i) {
  const pages = document.getElementById('stock-pages'); if (!pages || !pages.children[i]) return;
  // 只捲水平容器（不用 scrollIntoView，避免連垂直位置一起捲＝頁面往下跑）；offsetLeft 差含 gap
  pages.scrollTo({ left: pages.children[i].offsetLeft - pages.children[0].offsetLeft, behavior: 'smooth' });
  setStockTab(i);
}
function initStockPages() {
  const pages = document.getElementById('stock-pages'); if (!pages) return;
  let raf = null;
  pages.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = null;
      const i = Math.round(pages.scrollLeft / pages.clientWidth);
      setStockTab(Math.max(0, Math.min(2, i)));
    });
  });
}

loadStocks().then(loadListChanges);   // 清單渲染後再漸進補漲跌幅（自選列同批掃入）
loadMarketInfo();
loadIndexYtd();
loadGeoStress();
renderWatchlist();
initStockPages();
scheduleAutoRefresh();
scheduleIndexRefresh();
