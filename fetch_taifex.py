"""
從 TAIFEX openapi 抓期貨/選擇權未平倉，
從 Yahoo Finance 抓台加權指數(^TWII)和 Nasdaq 期貨(NQ=F) 波動資料。
由 GitHub Actions 每日自動執行，網頁直接讀取（無 CORS 問題）。
"""
import json
import urllib.request
from datetime import datetime, timezone, timedelta, date


# ── TAIFEX CSV 公用 ───────────────────────────────────────────

# 歷史序列保存筆數（畫面顯示天數另由前端截取）
SERIES_KEEP = 60
SETTLEMENT_KEEP = 100

def fetch_csv(url):
    import time
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = resp.read()
            try:
                text = raw.decode("utf-8")
                if "\ufffd" in text:
                    raise ValueError
            except (ValueError, UnicodeDecodeError):
                text = raw.decode("big5", errors="replace")
            return text
        except Exception as e:
            if attempt < 2:
                print(f"fetch_csv attempt {attempt+1} failed: {e}, retrying...")
                time.sleep(3)
            else:
                raise


def parse_rows(text):
    rows = []
    for line in text.strip().split("\n"):
        parts = [p.strip().strip('"') for p in line.split(",")]
        if len(parts) > 3 and len(parts[0]) == 8 and parts[0].isdigit():
            rows.append(parts)
    return rows


# ── TAIFEX 網頁爬蟲（比 openapi 更快更新）────────────────────

def scrape_taifex_web():
    """
    從 TAIFEX 網頁爬期貨/選擇權未平倉，比 openapi 更新更及時。
    回傳 (date_str, futures_dict, options_dict)，失敗回傳 (None, {}, {})
    """
    import re, urllib.parse as _up

    def _post(path, params):
        url = f"https://www.taifex.com.tw{path}"
        data = _up.urlencode(params).encode()
        req = urllib.request.Request(url, data=data, headers={
            "User-Agent": "Mozilla/5.0",
            "Content-Type": "application/x-www-form-urlencoded",
        })
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.read().decode("utf-8", errors="replace")

    def _nums_all(html):
        """選擇權頁：取全部數字，不做截半。"""
        raw = re.findall(r'class="(?:blue|red)">\s*([-\d,]+)\s*</span>', html)
        return [int(n.replace(",", "")) for n in raw]

    def _nums_with_amt(html):
        """選擇權頁：口數(blue/red span)＋緊接其後的契約金額(該頁「契約金額」欄非 span，
        是純數字 <TD>，緊跟在口數 <TD> 之後；首列偶見多包一層空 <div> 的排版差異，容許之）。
        （P2-26 Part A，2026-07-22 實測驗證：回傳序列與 _nums_all 的口數逐位相同，
        且對應金額與 TAIFEX callsAndPutsDateDown 下載端點同日同列逐位相同。）
        回傳 [(口數, 契約金額), ...]，與 _nums_all() 同順序、同索引意義（如 idx34＝PUT外資賣方）。"""
        pairs = re.findall(
            r'class="(?:blue|red)">\s*([-\d,]+)\s*</span>\s*</TD>\s*'
            r'<TD[^>]*>\s*(?:<div[^>]*>\s*</div>\s*)*(?:<div[^>]*>\s*)?([-\d,]+)\s*(?:</div>)?\s*</TD>',
            html, re.IGNORECASE)
        return [(int(a.replace(",", "")), int(b.replace(",", ""))) for a, b in pairs]

    def _find_sp_amt(opt_pairs, sp, expected_idx=34):
        """依 sp 口數值反查對應契約金額，不死板信任固定 index（P2-26殘2，2026-07-27 實測踩到：
        _nums_with_amt() 的配對正規表達式要求「口數 span 緊接著金額 TD」，若某一列的金額格式
        跟預期結構有出入（該列就配不出 pair），後面所有列的 index 就整批往前位移一格，
        原本「opt_pairs[34][0] == sp」的固定索引比對會直接判失敗、把整天的 sp_amt 標 null——
        即使 sp 本身的金額其實有正確抓到，只是位置不在 34 而已。
        改法：先查 expected_idx 本身（多數情況零額外開銷、行為不變），沒中則由近到遠往外找
        第一個「口數＝sp」的 pair——愈靠近 expected_idx 愈可能是真正配對，避免撞到其他機構
        巧合同值的口數（同一頁 36 個數字中，越接近 sp 位置的相鄰列越不容易剛好同值）。"""
        n = len(opt_pairs)
        if expected_idx < n and opt_pairs[expected_idx][0] == sp:
            return opt_pairs[expected_idx][1]
        for offset in range(1, n):
            for idx in (expected_idx - offset, expected_idx + offset):
                if 0 <= idx < n and opt_pairs[idx][0] == sp:
                    return opt_pairs[idx][1]
        return None

    def _date(html):
        m = re.search(r"(\d{4}/\d{2}/\d{2})", html)
        return m.group(1).replace("/", "") if m else None

    def _fut_nets(cid):
        """
        抓單一商品頁，回傳 (html, 自營淨OI, 投信淨OI, 外資淨OI)。
        頁面結構（2026-06-11 實證）：每機構 6 個數字
          [交易買口, 交易賣口, 交易淨口, 未平倉買口, 未平倉賣口, 未平倉淨口]
        淨OI索引：自營=5、投信=11、外資=17；全部數字的 index 40 為三大法人淨OI合計（驗算用）
        """
        html = _post("/cht/3/futContractsDate", {
            "queryStartDate": "", "queryEndDate": "", "commodityId": cid})
        nums = _nums_all(html)
        if len(nums) < 18:
            raise ValueError(f"{cid} 頁面數字不足（{len(nums)} 個）")
        d, t, f = nums[5], nums[11], nums[17]
        # 驗算：三者和應等於頁面的三大法人合計
        if len(nums) > 40 and d + t + f != nums[40]:
            print(f"scrape {cid} 驗算警告: 自營{d}+投信{t}+外資{f} != 合計{nums[40]}")
        return html, d, t, f

    # 期貨 TXF（大台）
    try:
        html_txf, txD, txT, txF = _fut_nets("TXF")
        date = _date(html_txf)
    except Exception as e:
        print(f"scrape TXF fail: {e}")
        return None, {}, {}

    # 期貨 MXF（小台）
    try:
        _, mtxD, mtxT, mtxF = _fut_nets("MXF")
    except Exception as e:
        print(f"scrape MXF fail: {e}")
        mtxD = mtxT = mtxF = 0

    # 期貨 TMF（微台）
    try:
        _, tmxD, tmxT, tmxF = _fut_nets("TMF")
    except Exception as e:
        print(f"scrape TMF fail: {e}")
        tmxD = tmxT = tmxF = 0

    # 選擇權 TXO（只取外資未平倉，與 institute/結算比一致）
    # 網頁數字序：CALL 表 3 機構各 6 欄(共18) + PUT 表 3 機構各 6 欄(共18)。
    # 外資為各表第 3 機構。實證對應索引：
    #   CALL 外資未平倉買=BC=nums[15]、賣=SC=nums[16]
    #   PUT  外資未平倉買=BP=nums[33]、賣=SP=nums[34]
    try:
        html_opt = _post("/cht/3/callsAndPutsDate", {
            "queryStartDate": "", "queryEndDate": "", "commodityId": "TXO"})
        opt_nums = _nums_all(html_opt)
        print(f"scrape TXO raw count={len(opt_nums)}: {opt_nums}")
        # CALL 外資（row 2）：6欄從 index 12 開始，未平倉買=idx 15, 未平倉賣=idx 16
        bc = opt_nums[15] if len(opt_nums) > 15 else 0
        sc = opt_nums[16] if len(opt_nums) > 16 else 0
        # PUT 外資（row 2）：6欄從 index 30 開始，未平倉買=idx 33, 未平倉賣=idx 34
        bp = opt_nums[33] if len(opt_nums) > 33 else 0
        sp = opt_nums[34] if len(opt_nums) > 34 else 0
        # P2-26 Part A：SP（賣Put）契約金額，供 SP 訊號（P1-25）判斷用。單位千元（同 TAIFEX 慣例）。
        # 缺值防呆：解析失敗或索引不足 → None（settlement_history 該日 sp_amt: null，不強湊）。
        try:
            opt_pairs = _nums_with_amt(html_opt)
            sp_amt = _find_sp_amt(opt_pairs, sp)
            if sp_amt is None:
                print(f"scrape TXO sp_amt 解析失敗（opt_pairs 長度={len(opt_pairs)} 中找不到口數={sp} 的配對），標 null")
        except Exception as e_amt:
            print(f"scrape TXO sp_amt fail: {e_amt}")
            sp_amt = None
    except Exception as e:
        print(f"scrape TXO fail: {e}")
        bc = sc = bp = sp = 0
        sp_amt = None

    futures = {
        "txF": txF, "txT": txT, "txD": txD,
        "mtxF": mtxF, "mtxT": mtxT, "mtxD": mtxD,
        "tmxF": tmxF, "tmxT": tmxT, "tmxD": tmxD,
    }
    options = {"bc": bc, "sc": sc, "bp": bp, "sp": sp, "sp_amt": sp_amt}
    print(f"scrape_taifex_web OK: date={date} txF={txF} "
          f"mtx(D/T/F)={mtxD}/{mtxT}/{mtxF} tmx(D/T/F)={tmxD}/{tmxT}/{tmxF} bc={bc} bp={bp} sp_amt={sp_amt}")
    return date, futures, options


# ── 期貨未平倉 ────────────────────────────────────────────────

def parse_futures(text):
    # API 回傳 JSON，ContractCode/Item 為乾淨中文（2026-06-14 實證）。
    # 依「商品名＋身份別」比對 OpenInterest(Net)，取代原本的固定位置索引，
    # 避免 TAIFEX 調整列順序或新增商品時整批錯位（沉默抓錯）。
    try:
        data = json.loads(text)
    except Exception:
        data = None

    if data and isinstance(data, list) and len(data) > 2:
        def net(product, investor):
            for row in data:
                if row.get("ContractCode") == product and investor in str(row.get("Item", "")):
                    val = row.get("OpenInterest(Net)", "0") or "0"
                    return int(str(val).replace(",", ""))
            return 0
        date = data[0].get("Date", "")
        return date, {
            "txF":  net("臺股期貨", "外資"),   "txT":  net("臺股期貨", "投信"),   "txD":  net("臺股期貨", "自營商"),
            "mtxF": net("小型臺指期貨", "外資"), "mtxT": net("小型臺指期貨", "投信"), "mtxD": net("小型臺指期貨", "自營商"),
            "tmxF": net("微型臺指期貨", "外資"), "tmxT": net("微型臺指期貨", "投信"), "tmxD": net("微型臺指期貨", "自營商"),
        }

    # fallback: 舊版 CSV 格式
    rows = parse_rows(text)
    if not rows:
        return None, {}
    def find_net(prod_kw, ident_kw):
        for row in rows:
            if prod_kw in row[1] and ident_kw in row[2]:
                lo = int(row[9].replace(",", "") or "0") if len(row) > 9 and row[9] else 0
                so = int(row[11].replace(",", "") or "0") if len(row) > 11 and row[11] else 0
                return lo - so
        return 0
    date = rows[0][0]
    return date, {
        "txF": find_net("臺股期貨", "外資"), "txT": find_net("臺股期貨", "投信"),
        "txD": find_net("臺股期貨", "自營"),
        "mtxF": find_net("小型臺指期貨", "外資"), "mtxT": find_net("小型臺指期貨", "投信"),
        "mtxD": find_net("小型臺指期貨", "自營"),
        "tmxF": find_net("微型臺指期貨", "外資"), "tmxT": find_net("微型臺指期貨", "投信"),
        "tmxD": find_net("微型臺指期貨", "自營"),
    }


# ── 選擇權未平倉 ──────────────────────────────────────────────

def parse_options(text):
    # 優先嘗試 JSON 格式（API 目前回傳 JSON，ContractCode 亂碼但位置固定）
    try:
        data = json.loads(text)
    except Exception:
        data = None

    if data and isinstance(data, list) and len(data) >= 6:
        # 只取「外資」身份別，與網頁爬蟲（主來源）一致；
        # 原本加總自營+投信+外資是三大法人合計，與外資策略/PC 標籤不符（量級約 3 倍）
        first_code = data[0].get("ContractCode", "")
        bc = sc = bp = sp = 0
        for row in data:
            if row.get("ContractCode", "") != first_code:
                break
            if "外資" not in str(row.get("Item", "")):
                continue
            cp = row.get("CallPut", "")
            lo = int(str(row.get("OpenInterest(Long)",  0) or 0).replace(",", ""))
            so = int(str(row.get("OpenInterest(Short)", 0) or 0).replace(",", ""))
            if cp == "CALL":
                bc += lo;  sc += so
            elif cp == "PUT":
                bp += lo;  sp += so
        return {"bc": bc, "sc": sc, "bp": bp, "sp": sp}

    # fallback: 舊版 CSV 格式（openapi 已改回 JSON，此路目前不會觸發；
    # 為 legacy 保留，未做外資過濾，若 API 退回 CSV 需重新確認身份別欄位）
    rows = parse_rows(text)
    if not rows:
        return {}
    first_prod = rows[0][1]
    bc = sc = bp = sp = 0
    for row in rows:
        if row[1] != first_prod:
            break
        t = row[2]
        buy_oi  = int(row[10].replace(",", "") or "0") if len(row) > 10 else 0
        sell_oi = int(row[12].replace(",", "") or "0") if len(row) > 12 else 0
        if t == "CALL":
            bc += buy_oi;  sc += sell_oi
        elif t == "PUT":
            bp += buy_oi;  sp += sell_oi
    return {"bc": bc, "sc": sc, "bp": bp, "sp": sp}


# ── 外資選擇權策略分類（改動須同步前端 app.js classifyStrategy）──

def classify_opt_strategy(bc, sc, bp, sp):
    """方向成立需同時：|淨部位| ≥ 1000 口 且 ≥ 該邊總 OI 的 10%（2026-07-18 改相對門檻，
    取代固定 1000 口——OI 大時 1000 口是雜訊、OI 小時明確方向會被漏判）。
    單邊明確、另一邊中性 → 偏多/偏空（買Call或賣Put=偏多；賣Call或買Put=偏空），不再併入中性。"""
    def bias(net, total):
        thr = max(1000, total * 0.10)
        return "long" if net >= thr else ("short" if net <= -thr else "neutral")
    c = bias(bc - sc, bc + sc)
    p = bias(bp - sp, bp + sp)
    if c == "long" and p == "long":   return "雙買"
    if c == "short" and p == "short": return "雙賣"
    if c == "long" and p == "short":  return "看多"
    if c == "short" and p == "long":  return "看空"
    if c == "long" or p == "short":   return "偏多"
    if c == "short" or p == "long":   return "偏空"
    return "中性"


# ── 三大法人買賣超單日（TWSE BFI82U）───────────────────────────

def fetch_bfi82u_day(dt_str, retries=3):
    """抓單日三大法人買賣超（億元）。dt_str=YYYYMMDD。
    標準口徑：自營=自行買賣+避險、外資=外資及陸資+外資自營商（對齊 TWSE 合計）。
    非交易日/尚無資料回 None。"""
    import ssl as _ssl, time as _time
    ctx = _ssl._create_unverified_context()   # 與 market_volume 一致，避免部分環境 TWSE 憑證問題
    url = (f"https://www.twse.com.tw/rwd/zh/fund/BFI82U"
           f"?dayDate={dt_str}&weekDate=&monthDate=&type=day&response=json")
    j = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=10, context=ctx) as r:
                j = json.loads(r.read())
            break
        except Exception as e:
            print(f"BFI82U {dt_str} 第{attempt+1}次失敗: {e}")
            _time.sleep(3)
    if j is None:
        return None
    rows = j.get("data", [])
    if not rows:
        return None   # 非交易日/尚無資料（非錯誤）

    # 依列首精準取值（startswith 避免「外資及陸資(不含外資自營商)」被子字串誤配）
    def comp(prefix):
        for row in rows:
            if row[0].strip().startswith(prefix):
                try:
                    return float(row[3].replace(",", "")) / 1e8
                except (ValueError, IndexError):
                    return None
        return None

    def total_of(*prefixes):
        vals = [comp(p) for p in prefixes]
        if all(v is None for v in vals):
            return None
        return round(sum(v or 0 for v in vals), 1)

    dealer  = total_of("自營商(自行買賣)", "自營商(避險)")
    trust   = total_of("投信")
    foreign = total_of("外資及陸資", "外資自營商")
    if foreign is None and trust is None:
        return None
    total = round((foreign or 0) + (trust or 0) + (dealer or 0), 1)
    return {"date": dt_str, "foreign": foreign, "trust": trust,
            "dealer": dealer, "total": total}


def _recent_months(today, n: int) -> list:
    """回傳含本月在內的最近 n 個月（各取一天），舊→新。"""
    out = [today]
    for _ in range(n - 1):
        out.append(out[-1].replace(day=1) - timedelta(days=1))
    return out[::-1]


def merge_by_date(existing: list, fetched: list, keep: int = SERIES_KEEP) -> list:
    """同日以新值覆蓋，只留最新 keep 筆。"""
    by_date = {r["date"]: r for r in (existing or []) if r.get("date")}
    by_date.update({r["date"]: r for r in (fetched or []) if r.get("date")})
    return [by_date[d] for d in sorted(by_date)][-keep:]


def backfill_inst_history(history, max_days=20):
    """settlement_history 近 max_days 筆補上三大法人現貨買賣超（億元），供近20天綜合評分回算
    與前端「三大法人 近20天」彈窗（P2-18）。
    三欄（foreign/trust/dealer）皆已有者跳過 → 首次執行一次性補齊，之後每日近乎 no-op。
    dealer 為 P2-18 新增，既有列只有 foreign/trust → 上線後首次執行會為那些列各打一次 BFI82U 補上。"""
    import time as _time
    filled = 0
    for rec in history[-max_days:]:
        if all(rec.get(k) is not None for k in ("foreign", "trust", "dealer")):
            continue
        inst = fetch_bfi82u_day(rec["date"].replace("-", ""), retries=2)
        if inst:
            rec["foreign"] = inst["foreign"]
            rec["trust"]   = inst["trust"]
            rec["dealer"]  = inst["dealer"]
            filled += 1
        _time.sleep(2)
    return filled


# ── 上市+上櫃 成交量（億元） ─────────────────────────────────

def fetch_market_volume(n_days=45, months=2):
    """
    抓取上市（TWSE）＋上櫃（TPEx）每日成交金額，單位：億元。
    兩來源都是月表，抓「上月＋本月」避免月初只剩少數天數。
    來源偶發回空資料（無例外的沉默失敗），各月最多重試 3 次並印警告。
    TWSE: www.twse.com.tw/rwd FMTQIK
    TPEx: www.tpex.org.tw tradingIndex
    """
    import time as _time
    import ssl as _ssl
    from datetime import date as _date, timedelta as _td

    ctx = _ssl._create_unverified_context()
    today = _date.today()
    month_list = _recent_months(today, months)   # 預設上月＋本月；一次性回補才加大

    twse_by_date = {}
    for ym in month_list:
        url = (f"https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK"
               f"?date={ym.strftime('%Y%m01')}&response=json")
        for attempt in range(3):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req, timeout=15, context=ctx) as resp:
                    d = json.loads(resp.read().decode("utf-8", errors="replace"))
                rows = d.get("data", [])
                if not rows:
                    raise ValueError(f"回應無資料（stat={d.get('stat')}）")
                for r in rows:
                    # r[0]='115/05/27', r[2]=成交金額（元）
                    parts = r[0].split("/")
                    date_str = f"{int(parts[0])+1911}-{parts[1]}-{parts[2]}"
                    twse_by_date[date_str] = int(r[2].replace(",", "")) // 100_000_000
                break
            except Exception as e:
                print(f"TWSE volume {ym.strftime('%Y-%m')} 第{attempt+1}次失敗: {e}")
                _time.sleep(3)
    if not twse_by_date:
        print("TWSE volume 完全失敗（merge 後沿用既有資料）")

    tpex_by_date = {}
    for ym in month_list:
        roc = f"{ym.year - 1911}/{ym.month:02d}/01"
        url = f"https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingIndex?date={roc}&response=json"
        for attempt in range(3):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req, timeout=15, context=ctx) as resp:
                    d = json.loads(resp.read())
                rows = d["tables"][0]["data"]
                if not rows:
                    raise ValueError("回應無資料")
                for r in rows:
                    parts = r[0].split("/")          # '115/05/27'
                    date_str = f"{int(parts[0])+1911}-{parts[1]}-{parts[2]}"
                    tpex_by_date[date_str] = int(r[2].replace(",", "")) * 1000 // 100_000_000
                break
            except Exception as e:
                print(f"TPEx volume {ym.strftime('%Y-%m')} 第{attempt+1}次失敗: {e}")
                _time.sleep(3)
    if not tpex_by_date:
        print("TPEx volume 完全失敗（merge 後沿用既有資料）")

    all_dates = sorted(set(twse_by_date) | set(tpex_by_date))
    records = []
    for dt in all_dates:
        if datetime.strptime(dt, "%Y-%m-%d").weekday() >= 5:
            continue
        twse = twse_by_date.get(dt, 0)
        tpex = tpex_by_date.get(dt, 0)
        if twse == 0 and tpex == 0:
            continue
        records.append({"date": dt, "twse": twse, "tpex": tpex, "total": twse + tpex})

    return records[-n_days:] if len(records) >= n_days else records


def merge_market_volume(existing: list, fetched: list, keep: int = SERIES_KEEP) -> list:
    """
    以日期合併新舊成交量記錄：新值非零才覆蓋，零或缺漏沿用舊值。
    單次抓取失敗（沉默回空/回零）不會再清掉整串歷史。
    """
    by_date = {r["date"]: dict(r) for r in existing if r.get("date")}
    for r in fetched:
        old = by_date.get(r["date"], {})
        twse = r["twse"] or old.get("twse", 0)
        tpex = r["tpex"] or old.get("tpex", 0)
        by_date[r["date"]] = {"date": r["date"], "twse": twse, "tpex": tpex, "total": twse + tpex}
    return [by_date[d] for d in sorted(by_date)][-keep:]


# ── P2-34：漲跌家數比 ＋ 融資維持率（A 自算）─────────────────────
def fetch_market_breadth_margin():
    """
    抓當日快照：TWSE/TPEx 漲跌家數 ＋ 融資維持率（A 自算：Σ個股融資張×收盤／官方融資金額餘額）。
    四個來源皆單次請求取得全市場（前置驗證見 MARKET_BREADTH_MARGIN_SPEC.md §0，無逐檔查詢）：
      TWSE 漲跌家數/收盤 → MI_INDEX type=ALLBUT0999（同一次回應含兩張表）
      TWSE 融資（個股+彙總）→ MI_MARGN selectType=ALL（同一次回應含彙總與個股兩張表）
      TPEx 漲跌家數/收盤 → openapi tpex_mainboard_daily_close_quotes（全市場，用4位數股號過濾掉ETF/債券/權證）
      TPEx 融資（個股+彙總）→ web/stock margin_bal_result.php（summary 欄含官方彙總，同 TWSE 那道題目）
    單日快照無官方月表可回補，累積邏輯見 merge_market_breadth_margin（上線起累積、不回填）。
    回傳 (breadth_record|None, margin_record|None)；任一邊來源失敗只影響該邊欄位（None），不擋另一邊。
    """
    import ssl as _ssl

    ctx = _ssl._create_unverified_context()
    now = datetime.now()
    date_str = now.strftime("%Y-%m-%d")
    ymd = now.strftime("%Y%m%d")

    def _get(url):
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=20, context=ctx) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))

    def _parse_twse_close(resp):
        """從 MI_INDEX 回應解析收盤價 map，回傳 (date|None, {sid: close})。date 取回應自帶的 date 欄(YYYYMMDD)。"""
        close = {}
        for t in resp.get("tables", []):
            if (t.get("fields") or [None])[0] == "證券代號":
                for row in t["data"]:
                    sid = row[0].strip()
                    try:
                        c = float(row[8].replace(",", ""))   # 收盤價
                    except (ValueError, IndexError):
                        continue
                    if c > 0:
                        close[sid] = c
        raw_date = resp.get("date")   # "20260811"
        d = datetime.strptime(raw_date, "%Y%m%d").date() if raw_date else None
        return d, close

    def _fetch_twse_close(d):
        """回傳 (date|None, {sid: close})；供融資維持率用（收盤須對到 margin_date，不死用今天）。"""
        ymd_d = d.strftime("%Y%m%d")
        try:
            resp = _get(f"https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date={ymd_d}&type=ALLBUT0999&response=json")
        except Exception as e:
            print(f"market_breadth TWSE收盤(margin用) FAIL({ymd_d}): {e}")
            return None, {}
        return _parse_twse_close(resp)

    twse_up = twse_down = None
    twse_close = {}
    twse_close_date = None
    try:
        d = _get(f"https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date={ymd}&type=ALLBUT0999&response=json")
        for t in d.get("tables", []):
            if t.get("title") == "漲跌證券數合計":
                fields = t["fields"]
                idx = fields.index("股票")   # 只取「股票」欄，非「整體市場」（含ETF/權證等）
                for row in t["data"]:
                    label = row[0]
                    val = row[idx].split("(")[0].replace(",", "").strip()
                    if not val:
                        continue
                    if label.startswith("上漲"):
                        twse_up = int(val)
                    elif label.startswith("下跌"):
                        twse_down = int(val)
        twse_close_date, twse_close = _parse_twse_close(d)
    except Exception as e:
        print(f"market_breadth TWSE漲跌家數/收盤 FAIL: {e}")

    def _fetch_twse_margin(d):
        """回傳 (total_仟元, lots_map) 或 None（該日無資料，如假日）。"""
        ymd_d = d.strftime("%Y%m%d")
        try:
            resp = _get(f"https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date={ymd_d}&selectType=ALL&response=json")
        except Exception as e:
            print(f"market_breadth TWSE融資 FAIL({ymd_d}): {e}")
            return None
        if resp.get("stat") != "OK":
            return None
        total, lots = None, {}
        for t in resp.get("tables", []):
            title = t.get("title", "")
            if "信用交易統計" in title:
                for row in t["data"]:
                    if row[0].startswith("融資金額"):
                        total = float(row[-1].replace(",", ""))   # 仟元，餘額
            elif "融資融券彙總" in title:
                for row in t["data"]:
                    sid = row[0].strip()
                    try:
                        lots[sid] = float(row[6].replace(",", ""))   # 融資餘額(張)
                    except (ValueError, IndexError):
                        continue
        return (total, lots) if lots else None

    tpex_up = tpex_down = None
    tpex_close = {}
    tpex_close_date = None   # TPEx 收盤 openapi 不支援回溯查詢，只能拿它「自己回應的日期」核對是否對得上 margin_date
    try:
        rows = _get("https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes")
        u = dn = 0
        for r in rows:
            sid = (r.get("SecuritiesCompanyCode") or "").strip()
            if not (len(sid) == 4 and sid.isdigit()):   # 只算4位數股票代碼，排除ETF/債券/權證
                continue
            try:
                c = float((r.get("Close") or "").strip())
                chg = float((r.get("Change") or "").strip())
            except ValueError:
                continue
            if c > 0:
                tpex_close[sid] = c
            if chg > 0:
                u += 1
            elif chg < 0:
                dn += 1
            if tpex_close_date is None:
                rd = (r.get("Date") or "").strip()   # ROC格式 "1150811"（民國年3碼+月2碼+日2碼）
                if len(rd) == 7:
                    tpex_close_date = date(int(rd[:3]) + 1911, int(rd[3:5]), int(rd[5:7]))
        if rows:
            tpex_up, tpex_down = u, dn
    except Exception as e:
        print(f"market_breadth TPEx漲跌家數/收盤 FAIL: {e}")

    def _fetch_tpex_margin(d):
        """回傳 (total_仟元, lots_map) 或 None（該日無資料，如假日或當天未公布）。"""
        roc_d = f"{d.year - 1911}/{d.month:02d}/{d.day:02d}"
        try:
            resp = _get(f"https://www.tpex.org.tw/web/stock/margin_trading/margin_balance/margin_bal_result.php"
                        f"?l=zh-tw&d={roc_d}&o=json")
        except Exception as e:
            print(f"market_breadth TPEx融資 FAIL({roc_d}): {e}")
            return None
        tables = resp.get("tables") or []
        if not tables or not tables[0].get("data"):
            return None
        t = tables[0]
        idx = t["fields"].index("資餘額")   # 融資餘額欄（個股列與summary列欄位對齊）
        total, lots = None, {}
        for row in t.get("summary", []):
            if row[1] == "融資金(仟元)":
                total = float(row[idx].replace(",", ""))
        for row in t["data"]:
            sid = row[0].strip()
            try:
                lots[sid] = float(row[idx].replace(",", ""))
            except (ValueError, IndexError):
                continue
        return (total, lots) if lots else None

    # 🔴 P2-36：TPEx 融資餘額當天恐未公布、TWSE 對非交易日查詢直接回無資料——
    # 兩者皆「往前找最近一個有個股資料的交易日」而非死用 now()，date_str 標實際資料日
    def _find_latest_margin(fetch_fn, max_lookback=10):
        d = now.date()
        for _ in range(max_lookback):
            result = fetch_fn(d)
            if result is not None:
                return d, result
            d -= timedelta(days=1)
        return None, None

    twse_margin_date, twse_margin_result = _find_latest_margin(_fetch_twse_margin)
    tpex_margin_date, tpex_margin_result = _find_latest_margin(_fetch_tpex_margin)

    margin_date = None
    if twse_margin_date and tpex_margin_date:
        margin_date = min(twse_margin_date, tpex_margin_date)
        if twse_margin_date != margin_date:
            twse_margin_result = _fetch_twse_margin(margin_date)
        if tpex_margin_date != margin_date:
            tpex_margin_result = _fetch_tpex_margin(margin_date)
    elif twse_margin_date:
        margin_date = twse_margin_date
    elif tpex_margin_date:
        margin_date = tpex_margin_date

    twse_margin_total, twse_margin_lots = twse_margin_result if twse_margin_result else (None, {})
    tpex_margin_total, tpex_margin_lots = tpex_margin_result if tpex_margin_result else (None, {})

    # 🔴 P2-36 補修：融資維持率＝Σ(融資張×收盤)/融資金額，收盤必須跟融資「同一天」，
    # 不能死用「今天」的收盤配 margin_date 的融資（08-12 cron 曾出現 twse_close 今天未出→誤判null的回歸）。
    if margin_date and margin_date != twse_close_date:
        # TWSE MI_INDEX 真支援回溯查詢，直接對 margin_date 重查收盤
        twse_close_date, twse_close = _fetch_twse_close(margin_date)
    if margin_date and margin_date != tpex_close_date:
        # TPEx 收盤 openapi 不支援回溯查詢（實測 d= 參數被忽略），沒有歷史收盤可查——
        # 寧可對不上就不算（None），不拿錯一天的收盤硬湊出看似正常的數字
        print(f"market_breadth TPEx收盤日({tpex_close_date})≠margin_date({margin_date})，TPEx維持率本次不計算")
        tpex_close = {}

    breadth = None
    if twse_up is not None or tpex_up is not None:
        breadth = {"date": date_str, "twse_up": twse_up, "twse_down": twse_down,
                   "tpex_up": tpex_up, "tpex_down": tpex_down}

    def _ratio(lots_map, close_map, total_qianyuan):
        # Σ(張×收盤) 單位=張×元；total是仟元。張→股要×1000、仟元→元要×1000，兩者相消，
        # 故 Σ(張×收盤)/total×100 即為正確百分比，不需額外換算（見 CHANGELOG 驗證）。
        if not lots_map or not close_map or not total_qianyuan:
            return None
        numer = sum(lots_map[s] * close_map[s] for s in lots_map if s in close_map)
        if numer <= 0:
            return None
        return round(numer / total_qianyuan * 100, 2)

    twse_ratio = _ratio(twse_margin_lots, twse_close, twse_margin_total)
    tpex_ratio = _ratio(tpex_margin_lots, tpex_close, tpex_margin_total)
    margin = None
    if margin_date and (twse_ratio is not None or tpex_ratio is not None):
        margin = {"date": margin_date.strftime("%Y-%m-%d"), "twse": twse_ratio, "tpex": tpex_ratio}

    return breadth, margin


def merge_market_breadth_margin(existing: list, today_record: dict | None, keep: int = SERIES_KEEP) -> list:
    """
    累積制（不回填）：今天已有記錄則覆蓋同日那筆（重跑同一天不重複），
    否則附加新一筆；只留最新 keep 天。today_record=None（抓取失敗）時原樣返回，不假造。
    上線初期天數不足 keep 天時，原樣回傳目前累積的天數，不補假資料。
    🔴 P2-36補修：同日重算時逐欄 OR-fallback（新值 None 就沿用舊值），不整列覆蓋——
    融資 margin_date 可能連續數天backward-search落到同一天，但 TPEx 收盤 openapi 無歷史查詢、
    每天只能看到「當下」，晚一天重算同一舊日期時 TPEx 收盤對不上只能回 None，若整列覆蓋
    會把當初同日算對的舊值洗掉（即P2-36退回補修抓到的回歸根源之一）。
    """
    if today_record is None:
        return existing[-keep:]
    by_date = {r["date"]: dict(r) for r in existing if r.get("date")}
    old = by_date.get(today_record["date"], {})
    merged = {k: (v if v is not None else old.get(k)) for k, v in today_record.items()}
    by_date[today_record["date"]] = merged
    return [by_date[d] for d in sorted(by_date)][-keep:]


# ── P2-38：TACO 地緣壓力合成值 每日存檔（累積制，供20天彈窗）──────────────
# 🔴 這裡的公式必須跟前端 app.js `loadGeoStress()`/`_zscoreLast()`（約L2114-2181）逐字對齊，
# 否則後端存的歷史 composite 會跟前端即時算的分岔（規格§0核心挑戰）。
def _zscore_last(series):
    """對齊前端 _zscoreLast：整段序列(非嚴格252天rolling window，range=1y約252個交易日)、
    母體變異數(除n非n-1)、取最後一筆相對序列的z。"""
    n = len(series)
    if n < 20:
        return None
    mean = sum(series) / n
    variance = sum((x - mean) ** 2 for x in series) / n
    std = variance ** 0.5
    if not std:
        return None
    return (series[-1] - mean) / std


def _fetch_yahoo_close_series(symbol):
    """對齊前端 _geoYahooSeries：range=1y interval=1d，濾null，回收盤序列(舊→新)。"""
    import ssl as _ssl
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?range=1y&interval=1d"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=20, context=_ssl._create_unverified_context()) as resp:
        d = json.loads(resp.read().decode())
    res = d["chart"]["result"][0]
    closes = res["indicators"]["quote"][0].get("close") or []
    return [c for c in closes if c is not None]


def _fetch_straits_crisis_pressure():
    """對齊前端 _geoStraitsLive：只取 crisisPressure.value（0~100壓力值，(v-50)/25轉可比尺度）。"""
    req = urllib.request.Request("https://straits.live/api/index", headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        j = json.loads(resp.read().decode())
    v = (j.get("indices") or {}).get("crisisPressure", {}).get("value")
    if v is None:
        raise ValueError("no crisisPressure")
    return float(v)


def fetch_geo_stress_today():
    """
    每日算一次 TACO 4成分z+composite（公式對齊app.js contribs，規格§0/§1）。
    任一成分抓失敗就跳過該成分（同前端 contribs.push 只push非null），composite仍可算（其餘成分等權平均）；
    全部失敗才回 None（不假造這天）。
    """
    date_str = datetime.now().strftime("%Y-%m-%d")
    oil_z = yield_z = sp_z = hormuz_z = None
    try:
        oil_z = _zscore_last(_fetch_yahoo_close_series("CL=F"))
    except Exception as e:
        print(f"geo_stress 油(CL=F) FAIL: {e}")
    try:
        yield_z = _zscore_last(_fetch_yahoo_close_series("%5ETNX"))
    except Exception as e:
        print(f"geo_stress 殖利率(^TNX) FAIL: {e}")
    try:
        sp_z = _zscore_last(_fetch_yahoo_close_series("%5EGSPC"))
    except Exception as e:
        print(f"geo_stress S&P(^GSPC) FAIL: {e}")
    try:
        hormuz_v = _fetch_straits_crisis_pressure()
        hormuz_z = (hormuz_v - 50) / 25
    except Exception as e:
        print(f"geo_stress 荷莫茲(straits.live) FAIL: {e}")

    contribs = []
    if oil_z is not None:
        contribs.append(oil_z)
    if yield_z is not None:
        contribs.append(yield_z)
    if sp_z is not None:
        contribs.append(-sp_z)   # S&P 反轉：低=壓力↑
    if hormuz_z is not None:
        contribs.append(hormuz_z)
    composite = round(sum(contribs) / len(contribs), 4) if contribs else None

    if oil_z is None and yield_z is None and sp_z is None and hormuz_z is None:
        return None
    return {
        "date": date_str,
        "oil_z": round(oil_z, 4) if oil_z is not None else None,
        "yield_z": round(yield_z, 4) if yield_z is not None else None,
        "sp_z": round(sp_z, 4) if sp_z is not None else None,
        "hormuz_z": round(hormuz_z, 4) if hormuz_z is not None else None,
        "composite": composite,
    }


# ── FinMind 台指期 OHLC ──────────────────────────────────────

def fetch_tx_ohlc(n_days=25):
    """
    從 TAIFEX 官方期貨每日行情（www.taifex.com.tw/cht/3/futDataDown）抓台指期（TX）每日高低點。
    改用 TAIFEX 取代 FinMind：GitHub Actions 連 FinMind 硬失敗（2026-06 TX 波動無聲凍結即此因），
    而 www.taifex.com.tw 在 Actions 一直可連（同 scrape_taifex_web）。
    CSV「交易時段」：一般=日盤、盤後=夜盤；XQ date D = combine(日盤[D], 夜盤[D]) 取 max高/min低。
    口徑與原 FinMind 版逐日實證一致（2026-06-23，近25日 8/8 吻合）。
    沿用兩項修正：每日取「當天總量最大的單一近月合約」（6-15 跨合約污染）、
    需日盤+夜盤皆到齊才算完整日（6-21 跨 session 不完整）。
    """
    import time as _time, ssl as _ssl, collections
    import urllib.parse as _up
    from datetime import date as _date, timedelta as _td
    ctx = _ssl._create_unverified_context()

    def _fetch_batch(s, e):
        body = _up.urlencode({"down_type": "1", "commodity_id": "TX",
                              "queryStartDate": s, "queryEndDate": e}).encode()
        for attempt in range(3):
            try:
                req = urllib.request.Request(
                    "https://www.taifex.com.tw/cht/3/futDataDown", data=body,
                    headers={"User-Agent": "Mozilla/5.0",
                             "Content-Type": "application/x-www-form-urlencoded"})
                with urllib.request.urlopen(req, timeout=30, context=ctx) as r:
                    return r.read().decode("big5", errors="replace")
            except Exception as ex:
                print(f"fetch_tx_ohlc TAIFEX {s}~{e} 第{attempt+1}次失敗: {ex}")
                _time.sleep(3)
        return ""

    # futDataDown 單次查詢上限約 22 天，分批往前抓再拼接（每批 20 天、往前數批覆蓋足夠交易日）
    vol_by = collections.defaultdict(int)   # (date, contract) -> 總量
    row_by = {}                             # (date, contract, session) -> (high, low)
    cur = _date.today()
    for _ in range(max(4, n_days // 6)):
        s = (cur - _td(days=20)).strftime("%Y/%m/%d")
        e = cur.strftime("%Y/%m/%d")
        for line in _fetch_batch(s, e).splitlines():
            p = [c.strip() for c in line.split(",")]
            if len(p) < 18 or p[1] != "TX":
                continue
            try:
                hi, lo, v = float(p[4]), float(p[5]), int(p[9])
            except ValueError:
                continue
            dt = p[0].replace("/", "-"); cd = p[2]; sess = p[17]
            vol_by[(dt, cd)] += v
            row_by[(dt, cd, sess)] = (hi, lo)
        cur = cur - _td(days=21)
        _time.sleep(0.3)

    best_contract = {}   # date -> 當天主力合約（總量最大，避免結算日跨月污染）
    for (dt, cd), v in vol_by.items():
        if dt not in best_contract or v > vol_by[(dt, best_contract[dt])]:
            best_contract[dt] = cd

    records = []
    skipped = []
    for dt in sorted(best_contract):
        cd = best_contract[dt]
        day   = row_by.get((dt, cd, "一般"))   # 日盤
        night = row_by.get((dt, cd, "盤後"))   # 夜盤
        # 完整交易日需日盤+夜盤皆到齊；只有單一 session（盤中/夜盤進行中）視為不完整，不輸出
        if day is None or night is None:
            skipped.append(dt)
            continue
        h, l = round(max(day[0], night[0])), round(min(day[1], night[1]))
        if h == 0 and l == 0:
            continue
        records.append({"date": dt, "high": h, "low": l, "range": h - l})

    if skipped:
        print(f"TX OHLC 略過不完整日（缺日盤或夜盤）：{', '.join(skipped[-3:])}")

    return records[-n_days:] if len(records) >= n_days else records


# ── 台指期正價差（近月/次月/季月 vs 加權指數現貨）──────────────
BASIS_MIN_VOL = 100  # 量 < 此值視為流動性薄，不顯示（避免舊掛單失真）

def fetch_basis(n_days=20, batches=2, months=2):
    """近 n 交易日的台指期正價差：期貨各合約收盤 − 現貨加權指數。
    現貨＝TWSE FMTQIK 的發行量加權股價指數收盤（可靠，market_volume 同源）；
    期貨＝TAIFEX futDataDown 各到期月合約收盤（一般時段）。量薄合約不顯示。
    回傳 {date, spot, curve:[{label,basis}], history:[{date,spot,near,next,quarter}]}。"""
    import urllib.request as _u, urllib.parse as _up, collections, time as _time, ssl as _ssl
    ctx = _ssl._create_unverified_context()
    today = datetime.now()

    # 1) 現貨收盤（發行量加權股價指數 = r[4]）
    spot = {}
    for ym in _recent_months(today, months):
        url = (f"https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK"
               f"?date={ym.strftime('%Y%m01')}&response=json")
        for attempt in range(3):
            try:
                req = _u.Request(url, headers={"User-Agent": "Mozilla/5.0"})
                with _u.urlopen(req, timeout=15, context=ctx) as r:
                    j = json.loads(r.read().decode("utf-8", "replace"))
                for row in j.get("data", []):
                    p = row[0].split("/")
                    dt = f"{int(p[0])+1911}/{p[1]}/{p[2]}"
                    spot[dt] = float(row[4].replace(",", ""))
                break
            except Exception as e:
                print(f"basis 現貨 {ym.strftime('%Y-%m')} 第{attempt+1}次失敗: {e}")
                _time.sleep(2)

    # 2) 期貨各合約收盤＋量（一般時段、純月份合約）
    fut = collections.defaultdict(dict)   # date -> {month: (close, vol)}
    for b in range(batches):   # 每批 20 天；預設 2 批，一次性回補才加大
        e_b = today - timedelta(days=b * 20)
        s_b = e_b - timedelta(days=20)
        body = _up.urlencode({"down_type": "1", "commodity_id": "TX",
                              "queryStartDate": s_b.strftime("%Y/%m/%d"),
                              "queryEndDate": e_b.strftime("%Y/%m/%d")})
        raw = ""
        for attempt in range(3):
            try:
                req = _u.Request("https://www.taifex.com.tw/cht/3/futDataDown",
                                 data=body.encode(), headers={"User-Agent": "Mozilla/5.0"})
                with _u.urlopen(req, timeout=30, context=ctx) as r:
                    raw = r.read().decode("big5", "replace")
                break
            except Exception as e:
                print(f"basis 期貨批{b} 第{attempt+1}次失敗: {e}")
                _time.sleep(2)
        for ln in raw.strip().split("\n")[1:]:
            p = [c.strip() for c in ln.split(",")]
            if len(p) < 18 or p[1] != "TX" or p[17] != "一般" or "/" in p[2]:
                continue
            try:
                fut[p[0]][p[2]] = (float(p[6]), int(p[9]))
            except ValueError:
                continue
        _time.sleep(0.3)

    # 3) 每日 near/next/quarter 正價差（量薄→None）
    def basis_or_none(day, month):
        if month not in day:
            return None
        close, vol = day[month]
        return round(close - s) if vol >= BASIS_MIN_VOL else None

    history = []
    latest_curve, latest_dt, latest_spot = [], None, None
    for dt in sorted(fut):
        if dt not in spot:
            continue
        s = spot[dt]
        day = fut[dt]
        near_m = max(day, key=lambda m: day[m][1])          # 量最大＝近月主力
        months = sorted(m for m in day if m >= near_m)      # 近月及之後
        next_m = months[1] if len(months) > 1 else None
        quarter_m = next((m for m in months if m[4:6] in ("03", "06", "09", "12") and m > (next_m or near_m)), None)
        rec = {"date": dt, "spot": round(s),
               "near": basis_or_none(day, near_m),
               "next": basis_or_none(day, next_m) if next_m else None,
               "quarter": basis_or_none(day, quarter_m) if quarter_m else None}
        history.append(rec)
        # 最新一日的期限結構曲線（量足的合約）
        latest_dt, latest_spot = dt, round(s)
        latest_curve = [{"label": f"{m[4:6]}月" if m[:4] == str(today.year) else f"{m[2:4]}/{m[4:6]}",
                         "basis": round(day[m][0] - s)}
                        for m in sorted(day) if day[m][1] >= BASIS_MIN_VOL]

    history = history[-n_days:]
    if latest_dt is None:
        print("basis：無可用資料")
        return {}
    print(f"basis OK  {latest_dt}  spot={latest_spot}  近月價差={history[-1]['near']}  次月={history[-1]['next']}  曲線{len(latest_curve)}點")
    return {"date": latest_dt, "spot": latest_spot, "curve": latest_curve, "history": history}


# ── Yahoo Finance OHLC（NQ 期貨）────────────────────────────

def nq_front_contract(ref_date=None):
    """回傳 NQ 近月合約的 Yahoo 符號（如 NQU26.CME）。
    季月 H/M/U/Z = 3/6/9/12，到期=當月第三個週五；到期前 4 天起轉倉至次季月。
    用明確合約取代 NQ=F：每格交易日只含單一合約，避免 Yahoo 連續合約盤中換月把
    「前月低＋次月高」拼在同一天、灌大 range（2026-06-15 四巫日轉倉實證的污染）。
    """
    from datetime import date as _date, timedelta as _td
    d = ref_date or _date.today()
    code = {3: "H", 6: "M", 9: "U", 12: "Z"}

    def third_friday(y, m):
        first = _date(y, m, 1)
        return first + _td(days=(4 - first.weekday()) % 7) + _td(days=14)

    for yr in (d.year, d.year + 1):
        for m in (3, 6, 9, 12):
            if third_friday(yr, m) - _td(days=4) > d:
                return f"NQ{code[m]}{yr % 100:02d}.CME"
    return "NQ=F"   # 理論上不會到這


def fetch_yahoo_ohlc(symbol, n_days=25):
    """
    抓 NQ 期貨 1h K 棒，以台灣時間（UTC+8）每天凌晨 6:00 為分界分組
    （夏令 5PM EDT＝5AM TWN、冬令 5PM EST＝6AM TWN，6AM 兩種時制均涵蓋收盤）。
    週五的 K 棒跨越週末，包含到週一早上 6:00 前；週六/週日的 bar 一律歸入上週五。
    """
    from datetime import date as _date, timedelta as _td
    TW = timezone(timedelta(hours=8))

    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
           f"?interval=1h&range=60d")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read())

    result = data["chart"]["result"][0]
    timestamps = result["timestamp"]
    q = result["indicators"]["quote"][0]

    day_high = {}
    day_low  = {}

    for i, ts in enumerate(timestamps):
        h = q["high"][i]
        l = q["low"][i]
        if h is None or l is None:
            continue

        tw_dt   = datetime.fromtimestamp(ts, tz=TW)
        tw_date = tw_dt.date()

        # 凌晨 6:00 前歸屬到前一天
        # NQ 每日收盤 5PM EDT（夏令=5AM TWN）/ 5PM EST（冬令=6AM TWN）
        # 用 6AM 作分界，確保兩種時制都能包含最後一根 bar
        if tw_dt.hour < 6:
            tw_date = tw_date - _td(days=1)

        # 週六 → 上週五，週日 → 上週五
        wd = tw_date.weekday()  # 0=Mon…6=Sun
        if wd == 5:
            tw_date = tw_date - _td(days=1)
        elif wd == 6:
            tw_date = tw_date - _td(days=2)

        d = tw_date.strftime("%Y-%m-%d")
        day_high[d] = max(day_high.get(d, 0), h)
        day_low[d]  = min(day_low.get(d, float('inf')), l)

    records = []
    for d in sorted(day_high):
        if datetime.strptime(d, "%Y-%m-%d").weekday() >= 5:
            continue
        h = round(day_high[d])
        l = round(day_low[d])
        records.append({"date": d, "high": h, "low": l, "range": h - l})

    return records[-n_days:] if len(records) >= n_days else records


def classify(rng, avg):
    """依據與均值的比例分類：低/小/中/大/高"""
    if avg <= 0:
        return "—"
    ratio = rng / avg
    if ratio < 0.4:
        return "低"
    elif ratio < 0.7:
        return "小"
    elif ratio < 1.0:
        return "中"
    elif ratio <= 1.4:
        return "大"
    else:
        return "高"


def build_vol_data(records, label, prev_history=None):
    if not records:
        return {}
    # 取前 20 天作為均值基礎（若不足 20 天就全用）
    # 排除最後一筆（昨日）以免影響到「昨天 vs 平均」的比較
    avg_days = records[:-1] if len(records) > 1 else records
    avg_days = avg_days[-20:]  # 最多 20 天
    avg = round(sum(r["range"] for r in avg_days) / len(avg_days)) if avg_days else 0

    yesterday = records[-1]
    cat = classify(yesterday["range"], avg)

    return {
        "yesterday": yesterday,
        "avg20":     avg,
        "category":  cat,
        "history":   merge_by_date(prev_history, records),  # 含昨日，累積保存；avg20 仍只取 20 天
    }


# ── 結算日與交易日計算 ─────────────────────────────────────────

_holidays_by_year = {}      # {年: set('YYYY-MM-DD')}——只存「成功且驗證過」的年度（P2-40：失敗不快取）
_holidays_fail_at = {}      # {年: 失敗時間(monotonic)}——僅供節流，**不是**資料快取（見 _HOLIDAY_RETRY_SEC）
_HOLIDAY_RETRY_SEC = 30     # 失敗後 N 秒內不重打（避免迴圈內每個日期都等 15 秒逾時）；逾時後下次呼叫會重試


def _fetch_holiday_json(year):
    """打 TWSE holidaySchedule 取指定年度（參數 date=YYYY0101；不帶參數會回『下一個年度』，
    2026-11-22 實測只有 2027 年、查不到 2026——P2-40 根因）。獨立成函式供測試注入。"""
    import ssl as _ssl
    ctx = _ssl._create_unverified_context()
    url = ("https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule"
           f"?response=json&date={year}0101")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=15, context=ctx) as r:
        return json.loads(r.read().decode("utf-8", errors="replace"))


def fetch_tw_holidays_year(year):
    """回傳該年度休市日 set('YYYY-MM-DD')；**失敗回 None（不是空集合）**，且不快取失敗。
    清單中「開始交易日／最後交易日」為說明性條目（當天有開市），須排除。
    🔴 驗證：回應必須非空、且每一筆日期都屬於請求的年度，否則視為失敗
       （防端點忽略參數而回別年資料——正是現行 bug 的形狀）。"""
    import time as _time
    if year in _holidays_by_year:
        return _holidays_by_year[year]
    t = _holidays_fail_at.get(year)
    if t is not None and _time.monotonic() - t < _HOLIDAY_RETRY_SEC:
        return None
    try:
        d = _fetch_holiday_json(year)
        rows = d.get("data", [])
        if not rows:
            raise ValueError("回應無 data")
        days = set()
        for row in rows:
            date_str, name = row[0], row[1]
            if not str(date_str).startswith(f"{year}-"):
                raise ValueError(f"回應含非 {year} 年日期 {date_str}（端點可能忽略年份參數）")
            if "開始交易" in name or "最後交易" in name:
                continue
            days.add(date_str)
        _holidays_by_year[year] = days
        _holidays_fail_at.pop(year, None)
        print(f"TW holidays {year} loaded: {len(days)} days")
        return days
    except Exception as e:
        _holidays_fail_at[year] = _time.monotonic()
        print(f"TW holidays {year} fetch fail: {e}（該年視為『日曆未知』，不當作無休市日）")
        return None


def is_trading_day(d):
    """三態（P2-40）：
      False＝週末，或該年休市日清單內（事先公告的休市）
      True ＝週一～五、該年日曆已載入、且不在休市清單內（⚠ 只代表「公告為開市日」，不保證實際開盤；
              颱風等臨時停市不在日曆內，見 fut 同步落後守門／P2-40 第二階段回填）
      None ＝該年日曆載入失敗／不涵蓋（未知，**不得當成交易日也不得當成休市日**）
    呼叫端須自行決定 None 的處置：`compute_stale` 視為不報；結算日／交易日計數退回僅週末判斷（見 _td_or_weekday）。"""
    if d.weekday() >= 5:
        return False
    days = fetch_tw_holidays_year(d.year)
    if days is None:
        return None
    return d.strftime("%Y-%m-%d") not in days


def _td_or_weekday(d):
    """結算日／交易日計數用：日曆未知（None）時退回僅週末判斷（與修前「失敗＝空集合」行為一致，
    但**不快取**這個失敗，下次會重試）。"""
    r = is_trading_day(d)
    return (d.weekday() < 5) if r is None else r


# ── P2-16：每日更新延遲摘要 ＋ stale 旗標（純函式，供 main() 呼叫與獨立測試）──

INST_BASELINE_HOUR, INST_BASELINE_MIN = 15, 30   # TWSE 三大法人（BFI82U）發布基準時刻
STALE_HOUR = 18                                  # 過此時刻仍未同步 → 視為落後


def compute_stale(now_tw, inst_date_iso: str, fut_date_iso: str = None) -> bool:
    """P2-16②：資料是否落後（本地端旗標，供前端 ⚠ 橫幅）。
    now_tw＝台灣時間 now（datetime，含 tzinfo 與否皆可，只用其 date/hour）；
    inst_date_iso＝三大法人資料日期（YYYY-MM-DD，可空字串）；
    fut_date_iso＝期貨資料日期（YYYY-MM-DD，可空字串或省略）。
    🔴 避免週末／假日誤報：重用既有 `is_trading_day()`（TWSE holidaySchedule，同結算日計算的
    權威來源，不另寫第二份假日判斷）——非交易日一律 False，不管時間或 inst 狀態。

    🔴 P2-16 Opus R 覆審（2026-09-17）補：`holidaySchedule` 是**事先公告**的行事曆，
    **不含颱風等臨時停市**——那種日子 `is_trading_day` 誤判為交易日、inst 又確實落後（因為
    當天根本沒開盤），會誤報「三大法人資料落後」（實際是整個市場沒開，按手動鈕也抓不到東西）。
    修法：若**期貨（fut）也同步落後**，代表當天市場很可能根本沒開盤，不是「三大法人特別慢」，
    此時不算 stale（`fut_date_iso` 省略/None 時維持舊行為，向後相容既有呼叫端）。"""
    today = now_tw.date()
    if is_trading_day(today) is not True:   # False（休市）或 None（日曆未知）一律不報——寧漏報不誤報（P2-40）
        return False
    if now_tw.hour < STALE_HOUR:
        return False
    today_iso = today.strftime("%Y-%m-%d")
    inst_behind = (not inst_date_iso) or (inst_date_iso < today_iso)
    if not inst_behind:
        return False
    if fut_date_iso is not None:
        fut_behind = (not fut_date_iso) or (fut_date_iso < today_iso)
        if fut_behind:
            return False   # 期貨也落後 ⟹ 疑似臨時停市，不誤報「三大法人落後」
    return True


def update_daily_summary(daily_summary: list, now_tw, inst_date_iso: str, stale: bool) -> list:
    """P2-16①：一天一列的更新延遲摘要，解耦於 `update_log`（保留期不再卡驗收條件）。
    欄位：{date, first_same_day_inst_at, n_runs, latency_min, stale}。
    - `first_same_day_inst_at` 首次見到 inst==當日 才記錄，**之後不覆寫**（append-only 精神，
      比照 `LEDGER_PATH` 慣例）。
    - `latency_min` = `first_same_day_inst_at − 15:30`（TWSE 三大法人發布基準），分鐘。
    - `n_runs`／`stale` 每次呼叫皆更新（反映「本日截至最近一次執行」的狀態）。
    - 保留**不設上限**（一列僅百餘 bytes）；就地修改並回傳同一個 list。
    - 🔴 `is_trading_day`（P2-16 盲點②，2026-09-19 Opus）：每列存「當日是否交易日」，
      讓判準能把「休市日 latency=None（正常）」與「交易日整天沒同步（最嚴重失敗）」分開。
      新列由 `is_trading_day()` 判定（與 compute_stale 同一權威來源）；
      **舊列缺此欄者一次性補齊**（依該列日期重算，已有值者不覆寫）。"""
    today_iso = now_tw.strftime("%Y-%m-%d")
    for r in daily_summary:   # 回填舊列（部署前產生、沒有 is_trading_day 欄）
        if "is_trading_day" not in r:
            # 🔴 只有「週末＝非交易日」是確定的；平日是否休市須靠 holidaySchedule，而該端點目前
            # 回傳的是下一年度（2027）清單、查不到 2026 的休市日（2026-11-22 實測）→ 平日舊列
            # 若硬補會把 09-25／09-28 這類休市日誤補成 True。寧可留 None（未知），不猜。
            try:
                wd = datetime.strptime(r["date"], "%Y-%m-%d").date().weekday()
                r["is_trading_day"] = False if wd >= 5 else None
            except Exception:
                r["is_trading_day"] = None
    row = next((r for r in daily_summary if r.get("date") == today_iso), None)
    if row is None:
        row = {"date": today_iso, "first_same_day_inst_at": None, "n_runs": 0,
               "latency_min": None, "stale": False,
               "is_trading_day": is_trading_day(now_tw.date())}   # 三態：True／False／None（日曆未知，隔天回填）
        daily_summary.append(row)
    row["n_runs"] = row.get("n_runs", 0) + 1
    if row.get("first_same_day_inst_at") is None and inst_date_iso == today_iso:
        row["first_same_day_inst_at"] = now_tw.strftime("%H:%M")
        base = now_tw.replace(hour=INST_BASELINE_HOUR, minute=INST_BASELINE_MIN, second=0, microsecond=0)
        row["latency_min"] = round((now_tw - base).total_seconds() / 60)
    row["stale"] = stale
    daily_summary.sort(key=lambda r: r["date"])
    return daily_summary


def get_settlement_date(ref_date=None):
    """
    取得台指期當月結算日（第三個週三；遇休市日順延至次一營業日）。
    若已過結算日則取下月。
    """
    from datetime import date as _date
    d = ref_date or _date.today()
    # 找當月第三個週三
    first = d.replace(day=1)
    wednesdays = []
    for i in range(31):
        candidate = first.replace(day=1)
        try:
            candidate = _date(first.year, first.month, 1 + i)
        except ValueError:
            break
        if candidate.month != first.month:
            break
        if candidate.weekday() == 2:  # 週三
            wednesdays.append(candidate)
    settlement = wednesdays[2] if len(wednesdays) >= 3 else wednesdays[-1]
    # 結算日遇休市（國定假日）順延至次一營業日
    while not _td_or_weekday(settlement):
        settlement += timedelta(days=1)
    # 若今天已過結算日，取下月
    if d > settlement:
        if first.month == 12:
            next_month = first.replace(year=first.year + 1, month=1)
        else:
            next_month = first.replace(month=first.month + 1)
        return get_settlement_date(next_month)
    return settlement


def recent_settlement_dates(n_months=4):
    """近 n_months 個月的結算日清單（含本月），供前端 SP 訊號判斷用（P2-26 Part B）。
    重用既有 get_settlement_date（單一真相來源，不另寫一份）——傳入「該月第一天」當 ref_date，
    因結算日必在該月中旬後，day=1 必然 <= 結算日，不會觸發其「已過結算日則取下月」的位移邏輯。"""
    from datetime import date as _date
    today = _date.today()
    out = []
    y, m = today.year, today.month
    for _ in range(n_months):
        out.append(get_settlement_date(_date(y, m, 1)).strftime("%Y-%m-%d"))
        m -= 1
        if m == 0:
            m, y = 12, y - 1
    return sorted(out)


def count_trading_days(from_date, to_date):
    """計算 from_date 到 to_date（含兩端）之間的交易日數（排除週末與國定假日）。"""
    from datetime import timedelta as _td
    count = 0
    d = from_date
    while d <= to_date:
        if _td_or_weekday(d):
            count += 1
        d += _td(days=1)
    return count


def calc_settlement_ratio(txF, mtxF, bp, sp, settlement, from_date=None):
    """
    結算比計算。
    公式：
      fut_net  = txF + mtxF/4
      opt_net  = bp - sp
      opt_net >= 10000：pressure = abs(fut_net) + bp
      opt_net >  5000：pressure = abs(fut_net) + bp * 0.8
      否則：           pressure = abs(fut_net)
      ratio = pressure / 結算前剩餘交易日數（不含 from_date 當天，含結算日）
    settlement: datetime.date 結算日
    from_date:  計算起點（預設今天，回填歷史時傳入資料日期）
    回傳 dict {fut_net, opt_net, pressure, tdays, ratio}
    """
    from datetime import date as _date, timedelta as _td
    base = from_date or _date.today()
    fut_net = txF + mtxF / 4
    opt_net = bp - sp
    if opt_net >= 10000:
        bp_add = bp
    elif opt_net > 5000:
        bp_add = bp * 0.8
    else:
        bp_add = 0
    pressure = abs(fut_net) + bp_add
    tdays = count_trading_days(base + _td(days=1), settlement)
    ratio = round(pressure / tdays) if tdays > 0 else 0
    return {
        "fut_net":  round(fut_net),
        "opt_net":  opt_net,
        "pressure": round(pressure),
        "tdays":    tdays,
        "ratio":    ratio,
    }


# ── 結算比歷史資料（每日 append）────────────────────────────────

def fetch_settlement_history_backfill(n_days=30):
    """
    用 FinMind 一次性回填結算比歷史。
    TX/MTX 外資未平倉 + TXO 全機構 PUT BP/SP。
    """
    from datetime import date as _date, timedelta as _td, datetime as _dt
    start = (_date.today() - _td(days=n_days + 15)).strftime("%Y-%m-%d")

    def _get(url):
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read()).get("data", [])

    token = _os.getenv("FINMIND_TOKEN", "").strip()
    tok_param = f"&token={token}" if token else ""

    # 外資期貨
    def get_fut(ticker):
        rows = _get(f"https://api.finmindtrade.com/api/v4/data"
                    f"?dataset=TaiwanFuturesInstitutionalInvestors&data_id={ticker}&start_date={start}{tok_param}")
        by_date = {}
        for row in rows:
            by_date.setdefault(row["date"], []).append(row)
        result = {}
        for dt, day_rows in by_date.items():
            if len(day_rows) >= 3:
                r = day_rows[2]  # 外資
                result[dt] = r["long_open_interest_balance_volume"] - r["short_open_interest_balance_volume"]
        return result

    # 外資 PUT（與網頁爬蟲/今日 entry 一致；列序實證：0-2=買權自營/投信/外資，3-5=賣權自營/投信/外資）
    def get_put():
        rows = _get(f"https://api.finmindtrade.com/api/v4/data"
                    f"?dataset=TaiwanOptionInstitutionalInvestors&data_id=TXO&start_date={start}{tok_param}")
        by_date = {}
        for row in rows:
            by_date.setdefault(row["date"], []).append(row)
        result = {}
        for dt, day_rows in by_date.items():
            if len(day_rows) >= 6:
                foreign_put = day_rows[5]   # 賣權外資
                result[dt] = {"bp": foreign_put["long_open_interest_balance_volume"],
                              "sp": foreign_put["short_open_interest_balance_volume"]}
        return result

    tx  = get_fut("TX")
    mtx = get_fut("MTX")
    put = get_put()

    # 去除週末重複（FinMind 節假日沿用前一天數值）
    all_days = sorted(set(tx) & set(mtx))
    prev = None
    records = []
    for d in all_days:
        cur = (tx[d], mtx[d])
        if cur == prev:
            continue
        prev = cur
        dt_obj = _dt.strptime(d, "%Y-%m-%d")
        if dt_obj.weekday() >= 5:  # 六日跳過
            continue
        o = put.get(d, {})
        txF  = tx[d]
        mtxF = mtx.get(d, 0)
        bp   = o.get("bp", 0)
        sp   = o.get("sp", 0)
        d_date     = _dt.strptime(d, "%Y-%m-%d").date()
        row_settle = get_settlement_date(d_date)
        sr   = calc_settlement_ratio(txF, mtxF, bp, sp, row_settle, from_date=d_date)
        records.append({
            "date":     d,
            "txF":      txF,
            "mtxF":     mtxF,
            "bp":       bp,
            "sp":       sp,
            "fut_net":  sr["fut_net"],
            "opt_net":  sr["opt_net"],
            "pressure": sr["pressure"],
            "tdays":    sr["tdays"],
            "ratio":    sr["ratio"],
        })

    return records[-n_days:]


def build_settlement_history(existing: list, today_entry: dict) -> list:
    """
    將今日 TAIFEX openapi 的資料 append 到歷史陣列。
    若今日已存在則覆蓋（重跑時更新），最多保留 SETTLEMENT_KEEP 筆。
    """
    today = today_entry["date"]
    history = [r for r in existing if r["date"] != today]
    history.append(today_entry)
    history.sort(key=lambda r: r["date"])
    return history[-SETTLEMENT_KEEP:]


# ── 主程式 ────────────────────────────────────────────────────
import os as _os

FUT_URL = ("https://openapi.taifex.com.tw/v1/"
           "MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate")
OPT_URL = ("https://openapi.taifex.com.tw/v1/"
           "MarketDataOfMajorInstitutionalTradersDetailsOfCallsAndPutsBytheDate")

# ── 全球指數距年高：OTC／小台 年高維護（P2-7，規格 INDEX_YTD_SPEC §5）────────
# Yahoo 7 標的年高由前端同呼叫取得，不需後端。OTC/小台 Yahoo 無可靠日史 → 後端維護當年最高。
# OTC＝FinMind TaiwanStockPrice/TPEx 當年 max（自癒）∪ mis 今高 ∪ 前值；小台＝MTX futDataDown 當年 max（tokenless）。跨年自動重置。
def _finmind_token():
    import os
    t = os.environ.get("FINMIND_TOKEN", "")
    if not t:
        for p in ("../stockematool/.env", ".env"):
            try:
                for ln in open(p, encoding="utf-8"):
                    if ln.startswith("FINMIND_TOKEN"):
                        t = ln.split("=", 1)[1].strip()
            except Exception:
                pass
    return t


def _otc_year_high_finmind(year):
    """FinMind TaiwanStockPrice data_id=TPEx（櫃買指數）當年每日最高的 max。token 有則用、無則嘗試免token。"""
    import ssl as _ssl, urllib.parse as _up
    q = {"dataset": "TaiwanStockPrice", "data_id": "TPEx", "start_date": f"{year}-01-01"}
    tok = _finmind_token()
    # 只印來源不印內容（比照 [earnings]）：Actions 上匿名請求常被 FinMind 以 IP 額度擋成 400，
    # 有 token 可降低 fallback 觸發頻率；未設時明講，免得日後又要靠猜。
    print(f"index_ytd OTC FinMind: {'使用 FINMIND_TOKEN' if tok else '⚠ 無 token（Actions 上易被擋 400，建議設 GitHub secret FINMIND_TOKEN）'}")
    if tok:
        q["token"] = tok
    try:
        u = "https://api.finmindtrade.com/api/v4/data?" + _up.urlencode(q)
        data = json.loads(urllib.request.urlopen(u, timeout=30, context=_ssl._create_unverified_context()).read().decode())["data"]
        highs = [r["max"] for r in data if r.get("max")]
        return max(highs) if highs else None
    except Exception as e:
        print(f"index_ytd OTC FinMind 失敗: {e}")
        return None


def _otc_year_high_yahoo(year):
    """第二層 fallback（P2-23，Fable 2026-07-19 裁決）：Yahoo `^TWOII` 當年日 K 的 max(high)。

    為何需要：FinMind 在 **GitHub Actions 環境**會回 400（匿名額度按 IP 計、Actions 共享 IP 被打爆），
    導致「每日重算當年最高」的自癒能力失效，退化成只靠 mis 今高∪前值累積——一旦存進錯的高點會一直錯下去。

    🔴 **兩條實作紅線（Fable 實測、Opus 獨立複驗）**：
      ① **嚴禁讀 `meta.regularMarketPrice`**——該欄對 ^TWOII 是壞的（實測 269.45，真值 378.44）；
         只能用 `indicators.quote[0].high` 日 K 序列。
      ② 日 K 會有 **None bar**（實測 2026-07-10 一筆）→ 必須濾掉再取 max。
    口徑與其他 7 個 Yahoo 標的一致（盤中高），與 FinMind 同源可比：實測當年最高 459.56（2026-06-22），
    與 FinMind 分毫不差。
    """
    import ssl as _ssl
    from datetime import datetime as _dt, timedelta as _td, timezone as _tz
    try:
        u = "https://query1.finance.yahoo.com/v8/finance/chart/%5ETWOII?range=1y&interval=1d"
        req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
        d = json.loads(urllib.request.urlopen(req, timeout=25, context=_ssl._create_unverified_context()).read().decode())
        r = d["chart"]["result"][0]
        ts = r["timestamp"]
        highs = r["indicators"]["quote"][0]["high"]          # ⚠ 只用日 K，不碰 meta（紅線①）
        vals = []
        for t, h in zip(ts, highs):
            if h is None:                                     # 紅線②：濾 None bar
                continue
            tw_date = _dt.fromtimestamp(t, _tz.utc) + _td(hours=8)
            if tw_date.year == year:
                vals.append(float(h))
        if vals:
            print(f"index_ytd OTC Yahoo ^TWOII fallback: 當年最高 {max(vals):.2f}（{len(vals)} 個交易日）")
            return max(vals)
    except Exception as e:
        print(f"index_ytd OTC Yahoo 失敗: {e}")
    return None


def _mis_otc_today_high():
    """mis.twse 櫃買指數今日高 h（server-side 可連，補 cron 未跑到的盤中新高）。"""
    import ssl as _ssl
    try:
        u = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=otc_o00.tw&json=1&delay=0"
        req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
        d = json.loads(urllib.request.urlopen(req, timeout=20, context=_ssl._create_unverified_context()).read().decode())
        h = d.get("msgArray", [{}])[0].get("h")
        return float(h) if h not in (None, "", "-") else None
    except Exception as e:
        print(f"index_ytd OTC mis 失敗: {e}")
        return None


def _mtx_ytd(year):
    """小型臺指 MTX（futDataDown，commodity_id=MTX）當年資料。tokenless。
    取每日「總量最大主力合約」的高/收（避免薄量週/遠月異常價）。
    回傳 {high: 當年最高, last: 最新交易日主力收盤, date: 最新日}——mis.taifex 被 Cloudflare 擋，小台改走後端。"""
    import ssl as _ssl, time as _t, urllib.parse as _up, collections
    from datetime import date as _d, timedelta as _td
    ctx = _ssl._create_unverified_context()
    vol_by = collections.defaultdict(int)   # (day, contract) -> 總量
    hi_by, cl_by = {}, {}                    # (day, contract) -> 最高價 / 收盤價
    cur, start = _d.today(), _d(year, 1, 1)
    while cur >= start:
        s = max(start, cur - _td(days=20)).strftime("%Y/%m/%d")
        e = cur.strftime("%Y/%m/%d")
        body = _up.urlencode({"down_type": "1", "commodity_id": "MTX",
                              "queryStartDate": s, "queryEndDate": e}).encode()
        try:
            req = urllib.request.Request("https://www.taifex.com.tw/cht/3/futDataDown", data=body,
                                         headers={"User-Agent": "Mozilla/5.0",
                                                  "Content-Type": "application/x-www-form-urlencoded"})
            txt = urllib.request.urlopen(req, timeout=30, context=ctx).read().decode("big5", "replace")
            for line in txt.splitlines():
                p = [c.strip() for c in line.split(",")]
                if len(p) < 10 or p[1] != "MTX":
                    continue
                try:
                    h, c, v = float(p[4]), float(p[6]), int(p[9])
                except ValueError:
                    continue
                dt, cd = p[0].replace("/", "-"), p[2]
                vol_by[(dt, cd)] += v
                hi_by[(dt, cd)] = max(hi_by.get((dt, cd), 0), h)
                cl_by[(dt, cd)] = c   # 最後一筆(夜盤)覆蓋＝該合約當日收盤
        except Exception as ex:
            print(f"index_ytd MTX {s}~{e} 失敗: {ex}")
        cur -= _td(days=21)
        _t.sleep(0.3)
    best = {}   # day -> 主力合約（總量最大）
    for (dt, cd), v in vol_by.items():
        if dt not in best or v > vol_by[(dt, best[dt])]:
            best[dt] = cd
    if not best:
        return None
    high = max(hi_by[(dt, best[dt])] for dt in best)
    last_day = max(best)
    return {"high": round(high), "last": round(cl_by[(last_day, best[last_day])]), "date": last_day}


def update_index_ytd(existing):
    """OTC／小台 年高維護。回傳 index_ytd 區塊；抓失敗沿用前值、避免空資料覆蓋。整段包 try 不拖垮 cron。"""
    from datetime import date as _d
    try:
        return _update_index_ytd_inner(existing)
    except Exception as e:
        print(f"index_ytd 整段失敗，沿用既有: {e}")
        return (existing or {}).get("index_ytd", {})


def _update_index_ytd_inner(existing):
    from datetime import date as _d
    y = _d.today().year
    iy = (existing or {}).get("index_ytd") or {}
    otc_prev = iy.get("otc", {}).get("high") if iy.get("otc", {}).get("year") == y else None
    mxf_prev = iy.get("mxf", {}).get("high") if iy.get("mxf", {}).get("year") == y else None
    # OTC 年高三層（P2-23，Ball 裁示＋Fable 定案）：
    #   ①FinMind 主源（有自癒：每日由全年日 K 重算）
    #   ②失敗 → Yahoo ^TWOII 當年日 K max(high)（同口徑、同樣有自癒；Actions 上 FinMind 常 400）
    #   ③再失敗 → 既有 mis 今高 ∪ 前值累積（無自癒，只保底）
    _auth = _otc_year_high_finmind(y)
    if _auth is None:
        _auth = _otc_year_high_yahoo(y)          # 第二層：仍具自癒能力
    otc_cands = [v for v in (_auth, _mis_otc_today_high(), otc_prev) if v is not None]
    out = {"year": y, "updated": _d.today().strftime("%Y-%m-%d")}
    out["otc"] = {"high": round(max(otc_cands), 2), "year": y} if otc_cands else iy.get("otc", {})
    # 小台：mis.taifex 被 Cloudflare 擋 → 走後端 MTX 日資料（high 年高＋last 最新收盤＋date）
    mtx = _mtx_ytd(y)
    if mtx:
        high = max([mtx["high"]] + ([mxf_prev] if mxf_prev else []))   # 年高 running max
        out["mxf"] = {"high": high, "last": mtx["last"], "date": mtx["date"], "year": y}
    else:
        out["mxf"] = iy.get("mxf", {})
    print(f"index_ytd OK  OTC 年高={out['otc'].get('high')}  小台 年高={out['mxf'].get('high')} 最新={out['mxf'].get('last')}")
    return out


def main():
    # ── 讀取既有 JSON（後面若抓失敗可 fallback）────────────────────
    existing_json = {}
    try:
        with open("taifex_data.json", "r", encoding="utf-8") as f:
            existing_json = json.load(f)
    except Exception:
        pass

    # TAIFEX 未平倉：優先用網頁爬蟲（更新更及時），失敗再用 openapi
    date, futures, options = None, {}, {}
    try:
        date, futures, options = scrape_taifex_web()
    except Exception as e:
        print(f"scrape_taifex_web FAIL: {e}")

    # 網頁爬蟲失敗，fallback 到 openapi
    if not futures or not date:
        print("網頁爬蟲失敗，改用 openapi...")
        try:
            fut_text = fetch_csv(FUT_URL)
            date, futures = parse_futures(fut_text)
            print(f"openapi futures OK  date={date}  txF={futures.get('txF')}")
        except Exception as e:
            print(f"openapi futures FAIL: {e}")
        try:
            opt_text = fetch_csv(OPT_URL)
            options = parse_options(opt_text)
            print(f"openapi options OK  bc={options.get('bc')}")
        except Exception as e:
            print(f"openapi options FAIL: {e}")

    # 若全部抓失敗，沿用既有資料（防止空資料覆蓋）
    if not futures or not date:
        print("全部抓失敗，沿用既有資料")
        futures = existing_json.get("futures", {})
        date    = existing_json.get("date")
    if not options or options.get("bc", 0) + options.get("sp", 0) == 0:
        print("options 抓失敗或為零，沿用既有資料")
        options = existing_json.get("options", {})

    # ── 三大法人（TWSE，存入 JSON 供前端讀取，繞過 CORS）──────────
    def fetch_institute():
        # 單日抓取/解析已抽出為 fetch_bfi82u_day（含單日重試 3 次，三次皆敗才退往前一天，
        # 避免一次網路抖動就沉默退回昨日資料）；此處只負責往前找最近交易日
        from datetime import date as _d, timedelta as _td
        today = _d.today()
        for i in range(10):
            d = today - _td(days=i)
            if d.weekday() >= 5:
                continue
            inst = fetch_bfi82u_day(d.strftime("%Y%m%d"))
            if inst:
                print(f"institute OK  date={inst['date']}  foreign={inst['foreign']}  "
                      f"trust={inst['trust']}  dealer={inst['dealer']}  total={inst['total']}")
                return inst
        return {}

    institute = {}
    try:
        institute = fetch_institute()
    except Exception as e:
        print(f"institute FAIL: {e}")

    if not institute:
        print("institute 抓失敗，沿用既有資料")
        institute = existing_json.get("institute", {})

    # 波動資料：TX 用 FinMind position session（日盤+夜盤完整），NQ 用 Yahoo Finance
    tx_records = []
    try:
        tx_records = fetch_tx_ohlc(25)
        print(f"TX OHLC OK  {len(tx_records)} days  latest={tx_records[-1] if tx_records else None}")
    except Exception as e:
        print(f"TX OHLC FAIL: {e}")

    if not tx_records:
        print("TX OHLC 抓失敗，沿用既有資料")
        tx_records = existing_json.get("volatility", {}).get("tx", {}).get("history", [])

    nq_records = []
    try:
        nq_sym = nq_front_contract()
        nq_records = fetch_yahoo_ohlc(nq_sym, 25)
        print(f"NQ OHLC OK  {nq_sym}  {len(nq_records)} days")
    except Exception as e:
        print(f"NQ OHLC FAIL: {e}")

    if not nq_records:
        print("NQ OHLC 抓失敗，沿用既有資料")
        nq_records = existing_json.get("volatility", {}).get("nq", {}).get("history", [])

    fetched_volume = []
    try:
        fetched_volume = fetch_market_volume(45)
        print(f"Market volume fetched {len(fetched_volume)} days  latest={fetched_volume[-1] if fetched_volume else None}")
    except Exception as e:
        print(f"Market volume FAIL: {e}")
    # 按日期合併既有資料，單次失敗不會清掉歷史
    market_volume = merge_market_volume(existing_json.get("market_volume", []), fetched_volume)
    print(f"Market volume merged → {len(market_volume)} days")

    # ── P2-34：漲跌家數比＋融資維持率 ──────────────────────────
    breadth_today = margin_today = None
    try:
        breadth_today, margin_today = fetch_market_breadth_margin()
        print(f"market_breadth/margin_ratio fetched: breadth={breadth_today} margin={margin_today}")
    except Exception as e:
        print(f"market_breadth/margin_ratio FAIL: {e}")
    market_breadth = merge_market_breadth_margin(existing_json.get("market_breadth", []), breadth_today)
    margin_ratio = merge_market_breadth_margin(existing_json.get("margin_ratio", []), margin_today)
    print(f"market_breadth 累積 → {len(market_breadth)} 天｜margin_ratio 累積 → {len(margin_ratio)} 天")

    # ── P2-38：TACO 地緣壓力合成值 每日存檔（20天彈窗用，複用 merge_market_breadth_margin 累積模式）──
    geo_stress_today = None
    try:
        geo_stress_today = fetch_geo_stress_today()
        print(f"geo_stress fetched: {geo_stress_today}")
    except Exception as e:
        print(f"geo_stress FAIL: {e}")
    geo_stress_history = merge_market_breadth_margin(existing_json.get("geo_stress_history", []), geo_stress_today)
    print(f"geo_stress_history 累積 → {len(geo_stress_history)} 天")

    prev_vol = existing_json.get("volatility", {})
    tx_vol = build_vol_data(tx_records, "TX", prev_vol.get("tx", {}).get("history"))
    nq_vol = build_vol_data(nq_records, "NQ", prev_vol.get("nq", {}).get("history"))

    # ── 結算比歷史 ───────────────────────────────────────────────
    existing_history = existing_json.get("settlement_history", [])

    # 若歷史完全空白，用 FinMind 回填
    if len(existing_history) == 0:
        print("settlement_history 不足，執行 FinMind 回填...")
        try:
            existing_history = fetch_settlement_history_backfill(30)
            print(f"FinMind 回填完成：{len(existing_history)} 筆")
        except Exception as e:
            print(f"FinMind 回填失敗：{e}")

    # 今日 TAIFEX openapi 資料（只在有期貨資料時 append）
    settlement_date = get_settlement_date()
    print(f"settlement date: {settlement_date}")

    if futures and date:
        today_iso = f"{date[:4]}-{date[4:6]}-{date[6:]}"
        from datetime import date as _date2
        taifex_date = _date2(int(date[:4]), int(date[4:6]), int(date[6:]))
        txF  = futures.get("txF", 0)
        mtxF = futures.get("mtxF", 0)
        mtxT = futures.get("mtxT", 0); mtxD = futures.get("mtxD", 0)
        tmxF = futures.get("tmxF", 0); tmxT = futures.get("tmxT", 0); tmxD = futures.get("tmxD", 0)
        bp   = options.get("bp", 0)
        sp   = options.get("sp", 0)
        bc   = options.get("bc", 0)
        sc   = options.get("sc", 0)
        sp_amt = options.get("sp_amt")   # P2-26 Part A：可能為 None（解析失敗/非 scrape_taifex_web 路徑），不強湊
        sr   = calc_settlement_ratio(txF, mtxF, bp, sp, settlement_date, from_date=taifex_date)

        # 散戶淨部位
        mtx_retail = -(mtxF + mtxT + mtxD)
        tmx_retail = -(tmxF + tmxT + tmxD) / 5
        retail_total = round(mtx_retail + tmx_retail)

        # 外資選擇權策略（2026-07-18 改相對門檻＋單邊分類，見 classify_opt_strategy）
        opt_strategy = classify_opt_strategy(bc, sc, bp, sp)

        today_entry = {
            "date":         today_iso,
            "txF":          txF,
            "mtxF":         mtxF,
            "bp":           bp,
            "sp":           sp,
            "sp_amt":       sp_amt,   # P2-26 Part A：SP契約金額（千元），供 SP 訊號判斷；缺值為 None
            "bc":           bc,
            "sc":           sc,
            "fut_net":      sr["fut_net"],
            "opt_net":      sr["opt_net"],
            "pressure":     sr["pressure"],
            "tdays":        sr["tdays"],
            "ratio":        sr["ratio"],
            "retail_total": retail_total,
            "opt_strategy": opt_strategy,
        }
        # 三大法人現貨買賣超（億元）：只在三大法人日期跟上期貨日期時寫入
        # （P2-16：BFI82U 發布較晚，inst 可能落後一天；落後就留空，之後由 backfill 補）
        if institute and institute.get("date") == date:
            today_entry["foreign"] = institute.get("foreign")
            today_entry["trust"]   = institute.get("trust")
            today_entry["dealer"]  = institute.get("dealer")   # P2-18：近20天彈窗需要自營商
        existing_history = build_settlement_history(existing_history, today_entry)
        print(f"settlement_history updated: {len(existing_history)} 筆, latest={today_iso}, ratio={sr['ratio']}")

    # 近20天缺外資現貨/投信者補齊（首次一次性回補，之後每日近乎 no-op）
    try:
        n_filled = backfill_inst_history(existing_history)
        if n_filled:
            print(f"inst backfill: 補 {n_filled} 天")
    except Exception as e:
        print(f"inst backfill FAIL: {e}")

    # 更新紀錄：每次執行 append 一筆（含觸發方式與各資料抓到的日期），供前端「更新紀錄」顯示
    # 用於觀察定期/手動觸發後是否正確更新到當日，保留最近 40 筆
    # 🔴 2026-08-28（P2-34/P2-16）12 → 40：一天約 6 班，12 筆僅約 2 天，
    # 而 P2-16 的殘驗收要看「週五 16:47 班的落點」——保留期跨不過一週，
    # 導致驗收條件在機制上永遠驗不到。40 筆約一週，足以涵蓋跨週驗收。
    tw_now = datetime.now(timezone.utc) + timedelta(hours=8)
    # institute.date / date 為 YYYYMMDD、tx/nq 為 YYYY-MM-DD，統一成 YYYY-MM-DD 供前端比較/顯示
    def _ymd(d):
        return f"{d[:4]}-{d[4:6]}-{d[6:]}" if d and len(d) == 8 else (d or "")
    inst_date_iso = _ymd(institute.get("date", "") if institute else "")
    fut_date_iso = _ymd(date or "")
    update_log = existing_json.get("update_log", [])
    update_log.append({
        "at":      tw_now.strftime("%Y-%m-%d %H:%M"),
        "trigger": _os.getenv("TRIGGER_TYPE", "manual"),
        "inst":    inst_date_iso,
        "fut":     fut_date_iso,
        "tx":      (tx_vol.get("yesterday") or {}).get("date", ""),
        "nq":      (nq_vol.get("yesterday") or {}).get("date", ""),
    })
    # 🔴 2026-09-17（P2-16 Fable 修正版）40 → 400：40 筆（~1週）驗過一次就撞到同一種保留期
    # 卡驗收條件的問題（4 週驗收窗需要 ≥168 筆才有餘裕）。真正解法是①的 daily_summary
    # 解耦——判準改吃 daily_summary（無限保留），update_log 只留除錯用，此處 400 筆是保險。
    update_log = update_log[-400:]

    # P2-16①②（2026-09-17，Fable 修正版裁示；fut_date_iso 條件為 Opus R 覆審補：颱風臨時停市
    # 不誤報，見 compute_stale docstring）：每日更新延遲摘要 ＋ stale 旗標。
    # daily_summary 解耦於 update_log 的保留期限制（無限保留，判準吃它、不吃 update_log）。
    stale = compute_stale(tw_now, inst_date_iso, fut_date_iso)
    daily_summary = update_daily_summary(
        existing_json.get("daily_summary", []), tw_now, inst_date_iso, stale)

    # 台指期正價差（近月/次月/季月 vs 加權指數現貨）；抓失敗沿用既有，避免空資料覆蓋
    basis = {}
    try:
        basis = fetch_basis()
    except Exception as e:
        print(f"basis FAIL: {e}")
    if not basis or not basis.get("history"):
        print("basis 抓失敗，沿用既有資料")
        basis = existing_json.get("basis", {})
    else:
        basis["history"] = merge_by_date(existing_json.get("basis", {}).get("history"), basis["history"])

    # 財報行事曆（AlphaVantage EARNINGS_CALENDAR，只取下次財報「日期」；每天抓一次，1 請求）
    # 無自設 key 時用 demo（CALENDAR 端點 demo 即可抓全市場），確保時間一定抓得到
    av_key = _os.getenv("ALPHAVANTAGE_KEY", "").strip()
    if av_key:
        print("[earnings] 使用自有 ALPHAVANTAGE_KEY")
    else:
        av_key = "demo"
        print("[earnings] ⚠ 未設 ALPHAVANTAGE_KEY，改用共享 demo key（可用性無保證，建議設 GitHub secret）")
    earnings = existing_json.get("earnings", {})
    if earnings.get("fetched") != tw_now.strftime("%Y-%m-%d"):
        try:
            WANT = ["NVDA", "AAPL", "MSFT", "GOOGL", "AMZN", "META", "TSLA", "TSM"]
            cal = urllib.request.urlopen(urllib.request.Request(
                f"https://www.alphavantage.co/query?function=EARNINGS_CALENDAR&horizon=3month&apikey={av_key}",
                headers={"User-Agent": "Mozilla/5.0"}), timeout=25).read().decode("utf-8", "replace")
            elist = []
            for line in cal.strip().split("\n")[1:]:
                p = line.split(",")
                if len(p) >= 3 and p[0] in WANT:
                    elist.append({"sym": p[0], "next": p[2]})
            elist.sort(key=lambda x: x["next"])
            if elist:
                earnings = {"fetched": tw_now.strftime("%Y-%m-%d"), "list": elist}
                print(f"earnings fetched: {len(elist)} 家")
        except Exception as e:
            print(f"earnings FAIL: {e}")

    result = {
        "date":               date,
        "futures":            futures,
        "options":            options,
        "institute":          institute,
        "settlement_date":    settlement_date.strftime("%Y-%m-%d"),
        "recent_settlement_dates": recent_settlement_dates(),   # P2-26 Part B：SP訊號結算日防呆用
        "settlement_history": existing_history,
        "volatility":         {"tx": tx_vol, "nq": nq_vol},
        "market_volume":      market_volume,
        "market_breadth":     market_breadth,
        "margin_ratio":       margin_ratio,
        "geo_stress_history": geo_stress_history,
        "basis":              basis,
        "update_log":         update_log,
        "daily_summary":      daily_summary,   # P2-16①：一天一列更新延遲摘要（無限保留）
        "stale":              stale,           # P2-16②：資料是否落後（前端 ⚠ 橫幅用）
        "earnings":           earnings,
        "index_ytd":          update_index_ytd(existing_json),
        "updated_at":         datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }

    with open("taifex_data.json", "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    print("taifex_data.json written OK")


if __name__ == "__main__":
    main()
