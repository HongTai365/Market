/**
 * 網頁版：名單搜尋、精準篩選、數據採集、匯出管理、使用教學。
 * 部署方式見 安裝說明.md「網頁版」一節。資料一樣存在這份 Google 試算表。
 */

var WEB_TITLE = '美業名單智慧搜集系統';
var EDITABLE_FIELDS = ['店名', '地址', '電話', 'mail', '資料來源', '行業', '縣市', '區域', '網站', '聯絡狀態', '備註'];
var MANUAL_SOURCES = ['Google地圖', '104人力銀行', '1111人力銀行', 'GOMAJI', 'Facebook', 'Instagram', 'Threads',
  '商工登記', '轉介紹', '陌生拜訪', '其他'];
var HOT_COUNTIES = ['臺北市', '新北市', '桃園市', '臺中市', '臺南市', '高雄市'];

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle(WEB_TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 試算表選單「開啟網頁版」：顯示網頁版網址。 */
function showWebLink() {
  ss_();  // 記住這份試算表，網頁版才找得到名單
  var url = ScriptApp.getService().getUrl();
  var html = url
    ? '<p style="font:14px sans-serif">網頁版網址（建議加入書籤）：</p>' +
      '<p><a href="' + url + '" target="_blank" style="font:14px sans-serif">開啟「' + WEB_TITLE + '」</a></p>'
    : '<p style="font:14px sans-serif">還沒部署網頁版。請照安裝說明「網頁版」一節操作：Apps Script 編輯器 →「部署」→「新增部署作業」→ 類型選「網頁應用程式」。</p>';
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(440).setHeight(150), '網頁版');
}

/* ───────────── 首頁資料 ───────────── */

function getDashboard() {
  var init = getInitData();
  var data = readList_();
  var inds = init.industries.map(function (x) { return x.name; });
  uniq_(data.recs.map(function (o) { return o['行業']; })).forEach(function (n) { if (inds.indexOf(n) < 0) inds.push(n); });
  init.industryNames = inds;
  init.hotCounties = HOT_COUNTIES;
  init.statuses = CONTACT_STATUS;
  init.sources = uniq_(MANUAL_SOURCES.concat(data.recs.map(function (o) { return o['資料來源']; })));
  init.headers = data.headers;
  init.stats = stats_(data.recs);
  init.today = today_();
  return init;
}

/* ───────────── 名單查詢 ───────────── */

/**
 * f：counties[], industries[], keyword, hasPhone, hasEmail, hasAddress, hasWebsite,
 *    statuses[], sources[], dateFrom, dateTo, sort, page, pageSize
 */
function queryList(f) {
  f = f || {};
  var data = readList_();
  var list = sortRecs_(data.recs.filter(function (o) { return matches_(o, f); }), f.sort);
  var size = Math.min(200, Math.max(10, Number(f.pageSize) || 20));
  var pages = Math.max(1, Math.ceil(list.length / size));
  var page = Math.min(pages, Math.max(1, Number(f.page) || 1));
  return {
    total: list.length,
    page: page,
    pages: pages,
    pageSize: size,
    rows: list.slice((page - 1) * size, page * size),
    allRows: f.withRowIds ? list.map(function (o) { return { row: o._row, name: o['店名'] }; }) : null,
    stats: stats_(data.recs)
  };
}

/** 匯出：rows 給「列號＋店名」清單就只匯出那些，否則匯出符合篩選條件的全部。 */
function exportList(f, rows) {
  var data = readList_();
  var list;
  if (rows && rows.length) {
    var want = {};
    rows.forEach(function (r) { want[r.row] = r.name; });
    list = data.recs.filter(function (o) { return o._row in want && want[o._row] === o['店名']; });
  } else {
    list = data.recs.filter(function (o) { return matches_(o, f || {}); });
  }
  list = sortRecs_(list, f && f.sort);
  return {
    headers: data.headers,
    rows: list.map(function (o) { return data.headers.map(function (h) { return o[h] || ''; }); })
  };
}

/* ───────────── 編輯 ───────────── */

/** 標記追蹤：把勾選的店家設成某個聯絡狀態。items = [{row, name}] */
function markStatus(items, status) {
  if (CONTACT_STATUS.indexOf(status) < 0) throw new Error('不認得的聯絡狀態：' + status);
  var sh = sheet_(SHEET_OUT);
  var cols = outCols_(sh);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var done = 0;
    (items || []).forEach(function (it) {
      if (rowMatches_(sh, cols, it.row, it.name)) {
        sh.getRange(it.row, cols['聯絡狀態']).setValue(status);
        done++;
      }
    });
    return { updated: done, skipped: (items || []).length - done };
  } finally {
    lock.releaseLock();
  }
}

/** 詳細資料視窗裡的「儲存」。 */
function saveRecord(row, name, fields) {
  var sh = sheet_(SHEET_OUT);
  var cols = outCols_(sh);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (!rowMatches_(sh, cols, row, name)) throw new Error('這筆資料的位置已變動（可能有人排序或刪除了列），請重新搜尋後再編輯。');
    Object.keys(fields || {}).forEach(function (k) {
      if (EDITABLE_FIELDS.indexOf(k) >= 0 && cols[k]) sh.getRange(row, cols[k]).setValue(String(fields[k] || '').trim());
    });
    return readList_().recs.filter(function (o) { return o._row === row; })[0] || null;
  } finally {
    lock.releaseLock();
  }
}

/**
 * 手動新增店家（例如從 104、GOMAJI、IG 找到的）。
 * 會先檢查重複；重複時回傳 { duplicate: 原因 }，使用者確認後帶 force: true 再送一次。
 */
function addRecord(rec) {
  rec = rec || {};
  var name = String(rec['店名'] || '').trim();
  if (!name) throw new Error('請填寫店名');
  if (!String(rec['電話'] || '').trim() && !String(rec['地址'] || '').trim()) throw new Error('電話和地址至少填一個，才能判斷是否重複');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var opts = JSON.parse(PropertiesService.getScriptProperties().getProperty('LAST_OPTIONS') || '{}');
    if (!rec.force) {
      var index = buildIndex_(opts.compareSheets || []);
      var dupPhone = extractPhones_(rec['電話']).filter(function (p) { return index.phones[p]; })[0];
      if (dupPhone) return { duplicate: '電話 ' + rec['電話'] + ' 已經在名單裡' };
      if (rec['地址'] && index.nameAddr[nameAddrKey_(name, rec['地址'])]) return { duplicate: '同店名、同地址的店家已經在名單裡' };
    }
    var region = parseRegion_(rec['地址']) || {};
    var sh = sheet_(SHEET_OUT);
    var cols = outCols_(sh);
    var record = {};
    EDITABLE_FIELDS.forEach(function (k) { record[k] = String(rec[k] || '').trim(); });
    record['店名'] = name;
    record['縣市'] = record['縣市'] || region.county || '';
    record['區域'] = record['區域'] || region.district || '';
    record['資料來源'] = record['資料來源'] || '其他';
    record['聯絡狀態'] = record['聯絡狀態'] || CONTACT_STATUS[0];
    record['蒐集日期'] = today_();
    sh.getRange(sh.getLastRow() + 1, 1, 1, sh.getLastColumn()).setValues([makeRow_(cols, sh.getLastColumn(), record)]);
    return { added: true, row: sh.getLastRow() };
  } finally {
    lock.releaseLock();
  }
}

/* ───────────── 內部工具 ───────────── */

function readList_() {
  var sh = sheet_(SHEET_OUT);
  var w = Math.max(1, sh.getLastColumn());
  var n = sh.getLastRow() - 1;
  var headers = sh.getRange(1, 1, 1, w).getValues()[0].map(String);
  var values = n > 0 ? sh.getRange(2, 1, n, w).getValues() : [];
  var recs = [];
  values.forEach(function (r, i) {
    var o = { _row: i + 2 };
    headers.forEach(function (h, j) { if (h) o[h] = cell_(r[j]); });
    if (o['店名'] || o['地址'] || o['電話']) recs.push(o);
  });
  return { headers: headers.filter(function (h) { return h; }), recs: recs };
}

function cell_(v) {
  if (v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return String(v);
}

function rowMatches_(sh, cols, row, name) {
  row = Number(row);
  if (!row || row < 2 || row > sh.getLastRow()) return false;
  return cell_(sh.getRange(row, cols['店名']).getValues()[0][0]) === String(name);
}

function hasPhone_(o) {
  return !!o['電話'] && o['電話'] !== NO_PHONE;
}

function normKw_(s) {
  return toHalfWidth_(s).replace(/台/g, '臺').toLowerCase();
}

function matches_(o, f) {
  var inList = function (arr, v) { return !arr || !arr.length || arr.indexOf(v) >= 0; };
  if (!inList(f.counties, o['縣市'])) return false;
  if (!inList(f.industries, o['行業'])) return false;
  if (!inList(f.statuses, o['聯絡狀態'] || CONTACT_STATUS[0])) return false;
  if (!inList(f.sources, o['資料來源'])) return false;
  if (f.hasPhone && !hasPhone_(o)) return false;
  if (f.hasEmail && !o['mail']) return false;
  if (f.hasAddress && !o['地址']) return false;
  if (f.hasWebsite && !o['網站']) return false;
  if (f.dateFrom && (o['蒐集日期'] || '') < f.dateFrom) return false;
  if (f.dateTo && (o['蒐集日期'] || '') > f.dateTo) return false;
  if (f.keyword) {
    var hay = normKw_([o['店名'], o['地址'], o['電話'], o['mail'], o['網站'], o['備註'], o['區域'], o['行業']].join(' '));
    var words = normKw_(f.keyword).split(/\s+/).filter(function (w) { return w; });
    if (!words.every(function (w) { return hay.indexOf(w) >= 0; })) return false;
  }
  return true;
}

function sortRecs_(list, sort) {
  var by = {
    date_asc: function (a, b) { return cmp_(a['蒐集日期'], b['蒐集日期']) || a._row - b._row; },
    name: function (a, b) { return String(a['店名']).localeCompare(String(b['店名']), 'zh-Hant'); },
    region: function (a, b) { return cmp_(a['縣市'] + a['區域'], b['縣市'] + b['區域']) || a._row - b._row; }
  }[sort] || function (a, b) { return cmp_(b['蒐集日期'], a['蒐集日期']) || b._row - a._row; };
  return list.slice().sort(by);
}

function cmp_(a, b) {
  a = a || ''; b = b || '';
  return a < b ? -1 : a > b ? 1 : 0;
}

function stats_(recs) {
  var today = today_();
  return {
    total: recs.length,
    today: recs.filter(function (o) { return o['蒐集日期'] === today; }).length,
    counties: uniq_(recs.map(function (o) { return o['縣市']; })).length,
    industries: uniq_(recs.map(function (o) { return o['行業']; })).length,
    withPhone: recs.filter(hasPhone_).length,
    withEmail: recs.filter(function (o) { return o['mail']; }).length
  };
}

function uniq_(arr) {
  var seen = {};
  return arr.filter(function (v) { if (!v || seen[v]) return false; seen[v] = true; return true; });
}
