// 模擬 Google 試算表、Apps Script 服務與 Places API，給測試與截圖使用
'use strict';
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
  getId() { return 'SS1'; }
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
      getActive: () => (ctx.__noActive ? null : ss),
      openById: (id) => { assert.strictEqual(id, 'SS1'); return ss; },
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
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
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
  for (const f of ['Regions.gs', 'Code.gs', 'WebApp.gs']) vm.runInContext(fs.readFileSync(path.join(DIR, f), 'utf8'), ctx, { filename: f });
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

module.exports = { load, runToEnd, out, OPTS, Sheet };
