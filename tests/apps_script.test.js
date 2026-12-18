// 用模擬的 Google 試算表與 Places API 測試 apps-script/Code.gs
// 執行：node --test tests/
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIR = path.join(__dirname, '..', 'apps-script');

/* ───── 試算表模擬 ───── */
class Sheet {
  constructor(name) { this.name = name; this.data = []; this.hidden = false; }
  getName() { return this.name; }
  getLastRow() {
    for (let r = this.data.length - 1; r >= 0; r--) {
      if ((this.data[r] || []).some((v) => v !== '' && v !== undefined)) return r + 1;
    }
    return 0;
  }
  getLastColumn() {
    let m = 0;
    this.data.forEach((r) => { for (let j = r.length - 1; j >= 0; j--) if (r[j] !== '' && r[j] !== undefined) { m = Math.max(m, j + 1); break; } });
    return m;
  }
  getMaxRows() { return Math.max(1000, this.data.length); }
  getRange(a, b, c, d) {
    if (typeof a === 'string') {  // 'C:C' 之類
      return new Range(this, 1, 1, 1, 1);
    }
    return new Range(this, a, b, c || 1, d || 1);
  }
  getDataRange() { return new Range(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
  deleteRow(r) { this.data.splice(r - 1, 1); }
  clearContents() { this.data = []; }
  hideSheet() { this.hidden = true; }
  setFrozenRows() {}
  setColumnWidth() {}
}
class Range {
  constructor(sh, row, col, rows, cols) { Object.assign(this, { sh, row, col, rows, cols }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.rows; i++) {
      const r = this.sh.data[this.row - 1 + i] || [];
      const line = [];
      for (let j = 0; j < this.cols; j++) { const v = r[this.col - 1 + j]; line.push(v === undefined ? '' : v); }
      out.push(line);
    }
    return out;
  }
  getDisplayValues() { return this.getValues().map((r) => r.map(String)); }
  setValues(values) {
    assert.strictEqual(values.length, this.rows, 'setValues 列數不符');
    values.forEach((line, i) => {
      assert.strictEqual(line.length, this.cols, 'setValues 欄數不符');
      const idx = this.row - 1 + i;
      while (this.sh.data.length <= idx) this.sh.data.push([]);
      line.forEach((v, j) => { this.sh.data[idx][this.col - 1 + j] = v; });
    });
    return this;
  }
  setValue(v) { return this.setValues([[v]]); }
  setFontWeight() { return this; }
  setNumberFormat() { return this; }
  setDataValidation(v) { this.sh.validation = v; return this; }
}
class Spreadsheet {
  constructor() { this.sheets = []; }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  insertSheet(n, idx) { const s = new Sheet(n); if (idx === 0) this.sheets.unshift(s); else this.sheets.push(s); return s; }
  getSheets() { return this.sheets; }
}

/* ───── 假的 Places API ───── */
function makeApi() {
  const calls = { search: 0, pro: 0, ent: 0 };
  // 每組搜尋回傳的店家：依關鍵字決定
  const searchResults = {
    '美甲': [['n1', 'n2'], ['n3']],      // 兩頁
    '紋繡': [['t1', 'n1']],              // n1 跟美甲重複
    '美容美體': [['h1', 'c1', 'g1', 'e1', 'd1', 'b1']]
  };
  const places = {
    n1: { displayName: { text: '小花美甲' }, formattedAddress: '106台灣臺北市大安區復興南路一段1號', primaryType: 'nail_salon', phone: '02 2700 0001', web: 'https://n1.example.com' },
    n2: { displayName: { text: 'Nail House' }, formattedAddress: '106台灣臺北市大安區忠孝東路四段2號', primaryType: 'nail_salon', phone: '' },
    n3: { displayName: { text: '晶亮美甲' }, formattedAddress: '110台灣台北市信義區松仁路3號', primaryType: 'nail_salon', phone: '0912 345 678' },
    t1: { displayName: { text: '韓式霧眉工作室' }, formattedAddress: '106台灣臺北市大安區和平東路4號', primaryType: 'beauty_salon', phone: '02 2700 0004' },
    h1: { displayName: { text: '時尚美髮沙龍' }, formattedAddress: '106台灣臺北市大安區5號', primaryType: 'beauty_salon', phone: '02 2700 0005' },
    c1: { displayName: { text: '已歇業美容' }, formattedAddress: '106台灣臺北市大安區6號', primaryType: 'beauty_salon', businessStatus: 'CLOSED_PERMANENTLY', phone: '' },
    e1: { displayName: { text: '老客戶美容坊' }, formattedAddress: '106台灣臺北市大安區仁愛路7號', primaryType: 'beauty_salon', phone: '02 2700 0007' },
    d1: { displayName: { text: '新開美容' }, formattedAddress: '106台灣臺北市大安區信義路8號', primaryType: 'beauty_salon', phone: '(02)2700-0008' },
    b1: { displayName: { text: 'Barber Club' }, formattedAddress: '106台灣臺北市大安區9號', primaryType: 'barber_shop', phone: '' }
    // g1：已從 Google 地圖移除 → 404
  };
  let fail = null;  // 設定後，下一次請求回傳這個錯誤碼
  const resp = (code, obj) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(obj) });
  const UrlFetchApp = {
    fetchAll(reqs) {
      return reqs.map((r) => {
        if (fail) { const c = fail; fail = null; return resp(c, { error: { message: 'API key not valid' } }); }
        if (r.url.includes(':searchText')) {
          calls.search++;
          assert.strictEqual(r.headers['X-Goog-FieldMask'], 'places.id,nextPageToken', '搜尋只能取 ID（免費）');
          const body = JSON.parse(r.payload);
          const kw = body.textQuery.split(' ')[0];
          const pages = searchResults[kw] || [[]];
          const page = body.pageToken ? Number(body.pageToken) : 0;
          const out = { places: (pages[page] || []).map((id) => ({ id })) };
          if (page + 1 < pages.length) out.nextPageToken = String(page + 1);
          return resp(200, out);
        }
        const id = decodeURIComponent(r.url.split('/places/')[1].split('?')[0]);
        const mask = r.headers['X-Goog-FieldMask'];
        if (mask === 'nationalPhoneNumber,websiteUri') calls.ent++; else calls.pro++;
        const p = places[id];
        if (!p) return resp(404, { error: { message: 'not found' } });
        if (mask === 'nationalPhoneNumber,websiteUri') return resp(200, Object.assign({}, p.phone ? { nationalPhoneNumber: p.phone } : {}, p.web ? { websiteUri: p.web } : {}));
        assert.ok(!/Phone|website/.test(mask), '店名階段不可要求電話、網站欄位（會變成較貴的等級）');
        return resp(200, Object.assign({ id, googleMapsUri: 'https://maps.google.com/?cid=' + id, businessStatus: 'OPERATIONAL' },
          { displayName: p.displayName, formattedAddress: p.formattedAddress, primaryType: p.primaryType },
          p.businessStatus ? { businessStatus: p.businessStatus } : {}));
      });
    }
  };
  return { UrlFetchApp, calls, failNext: (c) => { fail = c; } };
}

/* ───── 載入 Code.gs ───── */
function load() {
  const ss = new Spreadsheet();
  const props = {};
  const triggers = [];
  const api = makeApi();
  const ctx = {
    console,
    SpreadsheetApp: {
      getActive: () => ss,
      getUi: () => ({}),
      newDataValidation: () => {
        const v = { list: null, requireValueInList: (l) => { v.list = l; return v; }, setAllowInvalid: () => v, build: () => v };
        return v;
      }
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = String(v); },
        deleteProperty: (k) => { delete props[k]; }
      })
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: {
      WeekDay: { MONDAY: 'MONDAY' },
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: (fn) => {
        const b = { timeBased: () => b, after: () => b, everyWeeks: () => b, onWeekDay: () => b, atHour: () => b,
          inTimezone: () => b, create: () => { const t = { getHandlerFunction: () => fn }; triggers.push(t); return t; } };
        return b;
      }
    },
    Utilities: {
      sleep: () => {},
      formatDate: (d, tz, fmt) => (fmt === 'yyyy-MM' ? '2026-12' : '2026-12-18')
    },
    UrlFetchApp: api.UrlFetchApp
  };
  vm.createContext(ctx);
  for (const f of ['Regions.gs', 'Code.gs']) vm.runInContext(fs.readFileSync(path.join(DIR, f), 'utf8'), ctx, { filename: f });
  return { ctx, ss, props, triggers, api };
}

function runToEnd(ctx) {
  let s;
  for (let i = 0; i < 20; i++) { s = ctx.runChunk(); if (!s.running) return s; }
  throw new Error('沒有結束');
}

// 把「蒐集名單」轉成 [{標題: 值}]，不依賴欄位順序
const out = (ss) => {
  const [h, ...rows] = ss.getSheetByName('蒐集名單').data;
  return rows.filter((r) => r.length).map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] === undefined ? '' : r[i]])));
};
const OPTS = { industries: ['美甲', '紋繡', '美容美體'], counties: ['臺北市'], level: 'county', compareSheets: ['我的名單'], phones: true };

/* ───── 測試 ───── */

test('純函式：電話、地址、地區判斷', () => {
  const { ctx } = load();
  assert.strictEqual(ctx.normPhone_('(02)2700-0008'), '0227000008');
  assert.strictEqual(ctx.normPhone_('+886 912 345 678'), '0912345678');
  assert.strictEqual(ctx.normPhone_('１２３'), '');
  assert.deepStrictEqual(Array.from(ctx.extractPhones_('02-2700-0001 / 0912 345 678')), ['0227000001', '0912345678']);
  assert.strictEqual(ctx.cleanAddress_('106台灣臺北市大安區復興南路1號'), '臺北市大安區復興南路1號');
  assert.strictEqual(ctx.nameAddrKey_('小花 美甲', '台北市大安區復興南路一段1號'), ctx.nameAddrKey_('小花美甲', '106台灣臺北市大安區復興南路一段1號'));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.parseRegion_('110台灣台北市信義區松仁路3號'))), { county: '臺北市', district: '信義區' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.parseRegion_('基隆市信義區xx路'))), { county: '基隆市', district: '信義區' });
  assert.strictEqual(ctx.parseRegion_('東京都'), null);
});

test('欄位偵測不會把「聯絡人」當成電話欄', () => {
  const { ctx } = load();
  const c = ctx.detectColumns_(['聯絡人', '店家名稱', '連絡電話', '地址']);
  assert.strictEqual(c.phone, 2);
  assert.strictEqual(c.name, 1);
  assert.strictEqual(c.addr, 3);
});

test('完整流程：去重、排除美髮/歇業/已在名單/電話重複，第二次不再下載', () => {
  const { ctx, ss, props, api } = load();
  ctx.setupSheets();
  // 使用者既有名單：e1 店名＋地址相同、d1 電話相同
  const mine = ss.insertSheet('我的名單');
  mine.data = [['聯絡人', '店名', '電話', '地址'],
    ['王小姐', '老客戶 美容坊', '02-1111-1111', '台北市大安區仁愛路7號'],
    ['李先生', '別的名字', '02 2700 0008', '別的地址']];
  assert.throws(() => ctx.startJob(OPTS), /API 金鑰/);
  ctx.saveApiKey('KEY');

  const init = ctx.getInitData();
  assert.deepStrictEqual(Array.from(init.sheets), ['我的名單']);
  assert.strictEqual(init.industries.length, 8);
  assert.ok(!init.industries.some((x) => x.name.includes('髮')));

  ctx.startJob(OPTS);
  const s = runToEnd(ctx);
  assert.strictEqual(s.job.state, 'done', s.job.message);

  const rows = out(ss);
  const names = rows.map((r) => r['店名']).sort();
  assert.deepStrictEqual(names, ['Nail House', '小花美甲', '晶亮美甲', '韓式霧眉工作室'].sort());
  const byName = Object.fromEntries(rows.map((r) => [r['店名'], r]));
  assert.strictEqual(byName['小花美甲']['電話'], '02 2700 0001');
  assert.strictEqual(byName['小花美甲']['網站'], 'https://n1.example.com');
  assert.strictEqual(byName['小花美甲']['資料來源'], 'Google地圖');
  assert.strictEqual(byName['小花美甲']['聯絡狀態'], '未聯絡');
  assert.strictEqual(byName['小花美甲']['mail'], '');
  assert.strictEqual(byName['Nail House']['電話'], '（無電話）');
  assert.strictEqual(byName['晶亮美甲']['區域'], '信義區', '地區從地址判斷');
  assert.strictEqual(byName['韓式霧眉工作室']['行業'], '紋繡');
  assert.strictEqual(byName['小花美甲']['行業'], '美甲', '先搜到的行業');
  const header = ss.getSheetByName('蒐集名單').data[0];
  assert.deepStrictEqual(header.slice(0, 5), ['店名', '地址', '電話', 'mail', '資料來源']);
  assert.deepStrictEqual(Array.from(ss.getSheetByName('蒐集名單').validation.list), ['未聯絡', '已聯絡', '有興趣', '已報價', '已成交', '不需要']);

  const sys = Object.fromEntries(ss.getSheetByName('_系統').data.slice(1).map((r) => [r[0], r[1]]));
  assert.strictEqual(sys.h1, '略過-美髮');
  assert.strictEqual(sys.b1, '略過-美髮');
  assert.strictEqual(sys.c1, '略過-歇業');
  assert.strictEqual(sys.e1, '略過-已在名單');
  assert.strictEqual(sys.d1, '略過-電話重複');
  assert.strictEqual(sys.g1, '略過-已不存在');
  assert.strictEqual(s.job.skipped.dup, 1);

  // 只有要收錄的店家才查電話（Enterprise）
  assert.strictEqual(api.calls.ent, 5);  // 4 家 + d1（查到電話才知道重複）
  assert.strictEqual(api.calls.pro, 10);
  assert.strictEqual(props['USAGE_ENT_2026-12'], '5');
  assert.strictEqual(props['USAGE_PRO_2026-12'], '10');

  // 第二次執行：已看過的店家不再查詢、不再收費
  ctx.startJob(OPTS);
  const s2 = runToEnd(ctx);
  assert.strictEqual(s2.job.state, 'done');
  assert.strictEqual(s2.job.found, 0);
  assert.strictEqual(api.calls.pro, 10);
  assert.strictEqual(api.calls.ent, 5);
  assert.strictEqual(out(ss).length, 4);
});

test('每月額度用完就停下，之後「只補資料」可以接著補', () => {
  const { ctx, ss, props } = load();
  ctx.setupSheets();
  ctx.saveApiKey('KEY');
  ctx.saveLimits(6, 1);
  ctx.startJob(Object.assign({}, OPTS, { compareSheets: [] }));
  const s = runToEnd(ctx);
  assert.strictEqual(s.job.state, 'done');
  assert.match(s.job.message, /額度已用完/);
  assert.strictEqual(props['USAGE_PRO_2026-12'], '6');
  assert.strictEqual(props['USAGE_ENT_2026-12'], '1');
  assert.ok(s.pendingDetails > 0);

  ctx.saveLimits(100, 100);
  ctx.startJob({ skipSearch: true, phones: true, compareSheets: [] });
  const s2 = runToEnd(ctx);
  assert.strictEqual(s2.pendingDetails, 0);
  assert.strictEqual(s2.pendingPhones, 0);
  assert.strictEqual(out(ss).length, 6);  // 沒比對既有名單：4 + e1 + d1
});

test('金鑰錯誤會顯示錯誤，修正後可以「繼續」', () => {
  const { ctx, api } = load();
  ctx.setupSheets();
  ctx.saveApiKey('BAD');
  ctx.startJob(OPTS);
  api.failNext(403);
  const s = ctx.runChunk();
  assert.strictEqual(s.job.state, 'error');
  assert.match(s.job.message, /HTTP 403/);
  assert.match(s.job.message, /Places API \(New\)/);
  ctx.resumeJob();
  const s2 = runToEnd(ctx);
  assert.strictEqual(s2.job.state, 'done');
});

test('停止後不會被進度覆蓋', () => {
  const { ctx, props } = load();
  ctx.setupSheets();
  ctx.saveApiKey('KEY');
  ctx.startJob(OPTS);
  ctx.stopJob();
  const s = ctx.runChunk();
  assert.strictEqual(s.job.state, 'stopped');
  assert.strictEqual(JSON.parse(props.JOB).state, 'stopped');
});

test('依鄉鎮市區產生搜尋組合；排程需要條件', () => {
  const { ctx, triggers } = load();
  ctx.setupSheets();
  const q = ctx.buildQueries_(ctx.normalizeOptions_({ industries: ['美甲'], counties: ['臺北市', '新竹市'] }));
  assert.strictEqual(q.length, 12 + 3);
  assert.strictEqual(q[0][0], '美甲 臺北市中正區');
  assert.throws(() => ctx.setSchedule(2, { industries: [], counties: [] }), /至少選一個/);
  ctx.setSchedule(2, OPTS);
  assert.strictEqual(triggers.filter((t) => t.getHandlerFunction() === 'scheduledRun').length, 1);
  ctx.setSchedule(0);
  assert.strictEqual(triggers.length, 0);
  // 全台灣
  const all = ctx.normalizeOptions_({ industries: ['美甲'], counties: ctx.REGIONS.map((r) => r.county) });
  assert.strictEqual(ctx.buildQueries_(all).length, 367);
});

test('舊版名單會自動補欄位；使用者調整欄位順序也能寫對', () => {
  const { ctx, ss } = load();
  const old = ss.insertSheet('蒐集名單', 0);
  // 舊版欄位，而且使用者把電話移到最前面、自己加了「負責業務」欄
  old.data = [['電話', '店名', '地址', '負責業務', '行業', '縣市', '區域', 'Google地圖連結', '蒐集日期', 'place_id'],
    ['02 9999 9999', '舊店', '臺北市中山區1號', '小明', '美甲', '臺北市', '中山區', '', '2026-12-01', 'old1']];
  ctx.setupSheets();
  const header = old.data[0];
  for (const h of ['mail', '資料來源', '網站', '聯絡狀態', '備註']) assert.ok(header.includes(h), '缺少 ' + h);
  assert.strictEqual(header[3], '負責業務', '使用者自己的欄位保留不動');
  ctx.saveApiKey('KEY');
  ctx.startJob(Object.assign({}, OPTS, { compareSheets: [] }));
  const s = runToEnd(ctx);
  assert.strictEqual(s.job.state, 'done', s.job.message);
  const rows = out(ss);
  assert.strictEqual(rows[0]['店名'], '舊店');
  assert.strictEqual(rows[0]['負責業務'], '小明');
  const n1 = rows.find((r) => r['店名'] === '小花美甲');
  assert.strictEqual(n1['電話'], '02 2700 0001');
  assert.strictEqual(n1['地址'], '臺北市大安區復興南路一段1號');
  assert.strictEqual(n1['負責業務'], '');
  assert.strictEqual(n1['網站'], 'https://n1.example.com');
});
