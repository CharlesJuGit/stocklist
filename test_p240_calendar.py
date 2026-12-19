"""P2-40 第一階段驗收：per-year 日曆／未涵蓋＝None／失敗不快取／結算日回歸（A1、A5、A7）。
A1、A7 打真實 TWSE holidaySchedule（讀取、不寫任何檔）；A5 以注入替身模擬失敗。
"""
from datetime import date, datetime, timedelta

import fetch_taifex as ft

real_fetch = ft._fetch_holiday_json


def reset():
    ft._holidays_by_year.clear()
    ft._holidays_fail_at.clear()


print("=== A1 真實日曆：2026 年休市日載入（date=2026-01-01 參數）===")
reset()
h26 = ft.fetch_tw_holidays_year(2026)
assert h26 is not None and len(h26) > 20
for d in ("2026-09-25", "2026-09-28", "2026-10-09", "2026-10-26", "2026-12-25"):
    assert d in h26, f"🔴 A1：{d} 應在 2026 休市清單"
assert "2026-09-24" not in h26 and "2026-12-04" not in h26
assert all(x.startswith("2026-") for x in h26), "🔴 載入含非 2026 年日期"
print(f"  ✅ 2026 休市日 {len(h26)} 天；09-25/09-28/10-09/10-26/12-25 皆在、09-24/12-04 不在、無他年日期")
print(f"     is_trading_day：12-24={ft.is_trading_day(date(2026,12,24))}、12-25={ft.is_trading_day(date(2026,12,25))}、"
      f"09-25={ft.is_trading_day(date(2026,9,25))}、週六12-19={ft.is_trading_day(date(2026,12,19))}")
assert ft.is_trading_day(date(2026, 12, 25)) is False and ft.is_trading_day(date(2026, 12, 24)) is True
assert ft.is_trading_day(date(2026, 9, 25)) is False and ft.is_trading_day(date(2026, 12, 19)) is False

print("\n=== A5-1 失敗不靜默：該年載入失敗 → None（不是 True、也不是 False）；其他年不受影響 ===")
reset()
def fail_2026(year):
    if year == 2026:
        raise OSError("模擬 2026 請求失敗")
    return real_fetch(year)
ft._fetch_holiday_json = fail_2026
r = ft.is_trading_day(date(2026, 9, 25))
print(f"  2026 失敗時 is_trading_day(2026-09-25)={r}（應為 None）；2027-01-04={ft.is_trading_day(date(2027,1,4))}（應為 True，2027 照常）")
assert r is None and ft.is_trading_day(date(2027, 1, 4)) is True
assert ft.is_trading_day(date(2026, 9, 26)) is False   # 週末不需日曆，照樣 False
now = datetime(2026, 12, 25, 20, 0)
assert ft.compute_stale(now, "2026-12-24") is False    # 日曆未知 → 不報（寧漏報不誤報）
print("  ✅ 未知＝None；compute_stale 在日曆未知時不報；週末仍 False")

print("\n=== A5-2 失敗不快取：節流期過後下次呼叫會重試並成功 ===")
assert 2026 not in ft._holidays_by_year, "🔴 失敗被快取成資料"
ft._fetch_holiday_json = real_fetch
assert ft.fetch_tw_holidays_year(2026) is None, "節流期內不重打（避免迴圈每日期都等逾時）"
ft._holidays_fail_at[2026] -= ft._HOLIDAY_RETRY_SEC + 1   # 模擬節流期已過
assert ft.is_trading_day(date(2026, 9, 25)) is False
print("  ✅ 失敗期間 _holidays_by_year 無該年；節流後重試成功、09-25 轉為 False")

print("\n=== A5-3 端點忽略年份參數（回別年資料）→ 視為失敗，不得拿去用 ===")
reset()
ft._fetch_holiday_json = lambda year: real_fetch(2027)   # 無論要哪年都回 2027（＝修前 bug 的形狀）
assert ft.fetch_tw_holidays_year(2026) is None
assert ft.is_trading_day(date(2026, 9, 25)) is None
print("  ✅ 回應含非請求年度日期 → None，不再把 2027 當成 2026")
ft._fetch_holiday_json = real_fetch
reset()

print("\n=== A7 結算日回歸：2025-01 ~ 2027-12 逐月，修前（無參數端點＝只有 2027 清單套用全部年份）vs 修後 ===")
h27 = ft.fetch_tw_holidays_year(2027)
def old_td(d):
    return d.weekday() < 5 and d.strftime("%Y-%m-%d") not in h27
def old_settle(y, m):
    wed = [d for d in (date(y, m, 1) + timedelta(days=k) for k in range(31)) if d.month == m and d.weekday() == 2]
    s = wed[2]
    while not old_td(s):
        s += timedelta(days=1)
    return s
diffs = 0
for y in (2025, 2026, 2027):
    for m in range(1, 13):
        new = ft.get_settlement_date(date(y, m, 1))
        old = old_settle(y, m)
        mark = "" if new == old else "   ← 差異"
        if new != old:
            diffs += 1
        third = [d for d in (date(y, m, 1) + timedelta(days=k) for k in range(31)) if d.month == m and d.weekday() == 2][2]
        print(f"  {y}-{m:02d}  第三個週三 {third}  修前 {old}  修後 {new}{mark}")
print(f"  → 差異 {diffs} 個月")
c27 = ft.get_settlement_date(date(2027, 1, 1))
print(f"\n  🔸 2027-01 合約（跨年）：結算日 {c27}")
c_new = ft.count_trading_days(date(2026, 12, 19), c27)
c_old = sum(1 for k in range((c27 - date(2026, 12, 19)).days + 1) if old_td(date(2026, 12, 19) + timedelta(days=k)))
print(f"     自 2026-12-19 起算到結算日（含兩端）剩餘交易日：修前 {c_old} → 修後 {c_new}"
      f"（差 {c_old - c_new}＝經過 2026-12-25 行憲紀念日；2027-01-01 兩版皆為休市）")
assert ft.is_trading_day(date(2026, 12, 25)) is False and ft.is_trading_day(date(2027, 1, 1)) is False
print("\n全部通過（A1／A5／A7；A7 差異逐月如上，須 reviewer 逐筆判讀）")
