/**
 * 店家蒐集：從 Google 地圖蒐集店家，寫進這份 Google 試算表。
 *
 * 用法：試算表上方選單「店家蒐集」→「開啟搜尋面板」。
 * 安裝步驟請看 repo 裡的 apps-script/安裝說明.md。
 *
 * 費用設計（Places API (New)）：
 *   1. 搜尋只取店家 ID（Text Search IDs Only）→ 不收費。
 *   2. 新店家才查店名／地址／類型（Place Details Pro）→ 每月免費 5,000 次。
 *   3. 確定要收錄的店家才查電話（Place Details Enterprise）→ 每月免費 1,000 次。
 *   程式會記錄每月用量，達到你設定的上限就停下，剩下的下次（或下個月）再補。
 */

var SHEET_OUT = '蒐集名單';
var SHEET_KW = '行業關鍵字';
var SHEET_SYS = '_系統';
var SHEET_JOB = '_任務';

// 欄位依標題名稱對應：可以自己調整順序或在中間插入欄位，程式會照標題找欄位寫入
var OUT_HEADERS = ['店名', '地址', '電話', 'mail', '資料來源', '行業', '縣市', '區域', '網站',
  'Google地圖連結', '聯絡狀態', '備註', '蒐集日期', 'place_id'];
var CONTACT_STATUS = ['未聯絡', '已聯絡', '有興趣', '已報價', '已成交', '不需要'];
var SOURCE_GOOGLE = 'Google地圖';
var SYS_HEADERS = ['place_id', '狀態', '行業', '縣市', '區域', '更新日期'];
var JOB_HEADERS = ['搜尋字串', '行業', '縣市', '區域'];

var EXCLUDE_LABEL = '【排除字詞】';
var DEFAULT_KEYWORDS = [
  ['美容美體', '美容美體, 美容工作室'],
  ['美甲', '美甲'],
  ['紋繡', '紋繡, 霧眉'],
  ['醫美', '醫美診所'],
  ['SPA', 'SPA'],
  ['健身房', '健身房'],
  ['美顏', '美顏, 美睫'],
  ['瘦身減肥', '瘦身, 體雕']
];
var DEFAULT_EXCLUDE = '美髮, 髮廊, 髮型, 剪髮, 理髮, 髮藝, 染髮, 燙髮, 洗髮, hair, barber';
var HAIR_TYPES = ['hair_salon', 'hair_care', 'barber_shop'];

var STATUS = {
  NEW: '新',
  ADDED: '已收錄',
  HAIR: '略過-美髮',
  CLOSED: '略過-歇業',
  EXISTS: '略過-已在名單',
  DUP_PHONE: '略過-電話重複',
  GONE: '略過-已不存在'
};
var NO_PHONE = '（無電話）';

var SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
var DETAILS_URL = 'https://places.googleapis.com/v1/places/';
var PRO_FIELDS = 'id,displayName,formattedAddress,types,primaryType,businessStatus,googleMapsUri';
var PHONE_FIELDS = 'nationalPhoneNumber,websiteUri';  // 同屬 Enterprise 等級，一起查不會多計費

var TZ = 'Asia/Taipei';
var CHUNK_MS = 4.5 * 60 * 1000;   // Apps Script 單次最多 6 分鐘，留一點緩衝
var BATCH = 20;                   // 一次平行送出的請求數
var MAX_PAGES = 3;                // Google 每組搜尋最多 3 頁（60 筆）
var DEFAULT_LIMITS = { pro: 4500, ent: 900 };  // 低於 Google 免費額度 5,000 / 1,000
var RETRY_CODES = [429, 500, 502, 503, 504];

var RUNNING_STATES = ['searching', 'details', 'phones'];
var STATE_LABEL = {
  idle: '尚未執行',
  searching: '搜尋店家中',
  details: '查詢店名與地址中',
  phones: '查詢電話中',
  done: '完成',
  stopped: '已停止',
  error: '發生錯誤'
};

/* ───────────── 選單與面板 ───────────── */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('店家蒐集')
    .addItem('開啟網頁版', 'showWebLink')
    .addItem('開啟搜尋面板（側邊欄）', 'showSidebar')
    .addSeparator()
    .addItem('初始化／修復工作表', 'setupSheets')
    .addToUi();
}

function showSidebar() {
  setupSheets();
  var html = HtmlService.createHtmlOutputFromFile('Sidebar').setTitle('店家蒐集');
  SpreadsheetApp.getUi().showSidebar(html);
}

function setupSheets() {
  var ss = ss_();
  var out = ss.getSheetByName(SHEET_OUT);
  if (!out) {
    out = ss.insertSheet(SHEET_OUT, 0);
    out.getRange(1, 1, 1, OUT_HEADERS.length).setValues([OUT_HEADERS]).setFontWeight('bold');
    out.setFrozenRows(1);
  } else {
    // 舊版名單或使用者刪掉某欄：把缺少的欄位補在最右邊
    var have = out.getRange(1, 1, 1, Math.max(1, out.getLastColumn())).getValues()[0].map(String);
    var missing = OUT_HEADERS.filter(function (h) { return have.indexOf(h) < 0; });
    if (missing.length) {
      out.getRange(1, have.filter(String).length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
    }
  }
  var cols = outCols_(out);
  out.getRange(2, cols['電話'], out.getMaxRows() - 1, 1).setNumberFormat('@');  // 電話當文字，開頭的 0 才不會被吃掉
  out.getRange(2, cols['聯絡狀態'], out.getMaxRows() - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(CONTACT_STATUS, true).setAllowInvalid(true).build());
  var kw = ss.getSheetByName(SHEET_KW);
  if (!kw) {
    kw = ss.insertSheet(SHEET_KW);
    var rows = [['行業', '搜尋關鍵字（用逗號分隔，可自行增減）']].concat(DEFAULT_KEYWORDS);
    rows.push(['', '']);
    rows.push([EXCLUDE_LABEL, DEFAULT_EXCLUDE]);
    kw.getRange(1, 1, rows.length, 2).setValues(rows);
    kw.getRange(1, 1, 1, 2).setFontWeight('bold');
    kw.getRange(rows.length, 1, 1, 2).setFontWeight('bold');
    kw.setColumnWidth(1, 120);
    kw.setColumnWidth(2, 420);
    kw.getRange(rows.length + 1, 1).setValue('↑ 店名含有這些字詞的店家不會收錄（用來排除美髮業）。新增行業：在上面插入一列即可。');
  }
  ensureHiddenSheet_(SHEET_SYS, SYS_HEADERS);
  ensureHiddenSheet_(SHEET_JOB, JOB_HEADERS);
}

function ensureHiddenSheet_(name, headers) {
  var ss = ss_();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.hideSheet();
  }
  return sh;
}

/* ───────────── 面板會呼叫的函式 ───────────── */

function getInitData() {
  setupSheets();
  var props = PropertiesService.getScriptProperties();
  var ss = ss_();
  var skip = [SHEET_OUT, SHEET_KW, SHEET_SYS, SHEET_JOB];
  return {
    industries: readKeywords_().industries,
    regions: REGIONS,
    sheets: ss.getSheets().map(function (s) { return s.getName(); })
      .filter(function (n) { return skip.indexOf(n) < 0; }),
    hasKey: !!props.getProperty('API_KEY'),
    lastOptions: JSON.parse(props.getProperty('LAST_OPTIONS') || 'null'),
    schedule: JSON.parse(props.getProperty('SCHEDULE') || 'null'),
    status: getStatus()
  };
}

function saveApiKey(key) {
  key = String(key || '').trim();
  if (!key) throw new Error('請輸入 API 金鑰');
  PropertiesService.getScriptProperties().setProperty('API_KEY', key);
  return true;
}

function saveLimits(pro, ent) {
  var props = PropertiesService.getScriptProperties();
  props.setProperty('LIMIT_PRO', String(Math.max(0, Math.floor(Number(pro) || 0))));
  props.setProperty('LIMIT_ENT', String(Math.max(0, Math.floor(Number(ent) || 0))));
  return getStatus();
}

function getStatus() {
  var job = loadJob_();
  var u = usage_();
  return {
    job: job,
    label: STATE_LABEL[job.state] || job.state,
    running: isRunning_(job),
    usage: u,
    outCount: Math.max(0, sheet_(SHEET_OUT).getLastRow() - 1),
    pendingDetails: countWhere_(SHEET_SYS, 2, function (v) { return v === STATUS.NEW; }),
    pendingPhones: countWhere_(SHEET_OUT, outCols_(sheet_(SHEET_OUT))['電話'], function (v) { return v === ''; })
  };
}

/**
 * 開始一次蒐集。opts：
 *   industries: ['美甲', ...]   counties: ['臺北市', ...]
 *   level: 'district'（鄉鎮市區，最完整）或 'county'（縣市，較快）
 *   compareSheets: ['我的名單', ...]  已有名單的工作表，用來排除重複
 *   phones: true/false  是否查電話
 *   skipSearch: true  只補資料、不重新搜尋
 */
function startJob(opts) {
  opts = normalizeOptions_(opts || {});
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('API_KEY')) throw new Error('請先設定 Google Maps API 金鑰');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('目前有另一個工作正在執行，請稍後再試');
  try {
    var job = loadJob_();
    if (isRunning_(job)) throw new Error('上一次的蒐集還在進行中，請等它完成或按「停止」');
    setupSheets();
    var total = 0;
    if (!opts.skipSearch) {
      var queries = buildQueries_(opts);
      if (!queries.length) throw new Error('請至少選一個行業和一個地區');
      var jobSheet = sheet_(SHEET_JOB);
      jobSheet.clearContents();
      jobSheet.getRange(1, 1, 1, JOB_HEADERS.length).setValues([JOB_HEADERS]);
      jobSheet.getRange(2, 1, queries.length, JOB_HEADERS.length).setValues(queries);
      total = queries.length;
    }
    props.setProperty('LAST_OPTIONS', JSON.stringify(opts));
    job = {
      state: opts.skipSearch ? 'details' : 'searching',
      opts: opts,
      pos: 0,
      total: total,
      found: 0,
      added: 0,
      phones: 0,
      skipped: { hair: 0, closed: 0, exists: 0, dup: 0, gone: 0 },
      message: '',
      startedAt: Date.now(),
      updatedAt: Date.now()
    };
    saveJob_(job);
    return getStatus();
  } finally {
    lock.releaseLock();
  }
}

function stopJob() {
  var job = loadJob_();
  if (RUNNING_STATES.indexOf(job.state) >= 0) {
    job.lastState = job.state;
    job.state = 'stopped';
    job.message = '已手動停止。已蒐集到的資料都保留在試算表裡。';
    saveJob_(job);
  }
  deleteTriggers_('runChunk');
  return getStatus();
}

/** 停止、出錯或中斷後，從上次的進度繼續。 */
function resumeJob() {
  var job = loadJob_();
  var stale = RUNNING_STATES.indexOf(job.state) >= 0 && !isRunning_(job);
  if (!stale && job.state !== 'stopped' && job.state !== 'error') throw new Error('沒有可以繼續的工作');
  if (!stale) job.state = job.lastState || 'details';
  job.message = '';
  job.updatedAt = Date.now();
  saveJob_(job);
  return getStatus();
}

/** 面板「開始」之後呼叫；也由自動接續的觸發條件呼叫。 */
function runChunk() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return getStatus();  // 已有另一段在跑
  try {
    deleteTriggers_('runChunk');
    var job = loadJob_();
    if (!isRunning_(job)) return getStatus();
    var deadline = Date.now() + CHUNK_MS;
    var key = PropertiesService.getScriptProperties().getProperty('API_KEY');
    try {
      while (isRunning_(job) && Date.now() < deadline) {
        if (job.state === 'searching') searchPhase_(job, key, deadline);
        else if (job.state === 'details') detailsPhase_(job, key, deadline);
        else if (job.state === 'phones') phonesPhase_(job, key, deadline);
        checkpoint_(job);
      }
    } catch (e) {
      if (e === STOP_SIGNAL) return getStatus();  // 使用者按了停止
      job.lastState = job.state;
      job.state = 'error';
      job.message = String(e && e.message || e);
      saveJob_(job);
      return getStatus();
    }
    if (isRunning_(job)) {
      job.message = '這一段已到時間上限，約 1 分鐘後會自動接續（可以關掉面板）。';
      saveJob_(job);
      ScriptApp.newTrigger('runChunk').timeBased().after(60 * 1000).create();
    }
    return getStatus();
  } finally {
    lock.releaseLock();
  }
}

/* ───────────── 自動排程 ───────────── */

function setSchedule(weeks, opts) {
  weeks = Number(weeks) || 0;
  var props = PropertiesService.getScriptProperties();
  deleteTriggers_('scheduledRun');
  if (!weeks) {
    props.deleteProperty('SCHEDULE');
    return null;
  }
  opts = normalizeOptions_(opts || {});
  if (!buildQueries_(opts).length) throw new Error('請至少選一個行業和一個地區');
  ScriptApp.newTrigger('scheduledRun').timeBased()
    .everyWeeks(weeks).onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(9)
    .inTimezone(TZ).create();
  var schedule = { weeks: weeks, opts: opts, savedAt: Date.now() };
  props.setProperty('SCHEDULE', JSON.stringify(schedule));
  return schedule;
}

function scheduledRun() {
  var schedule = JSON.parse(PropertiesService.getScriptProperties().getProperty('SCHEDULE') || 'null');
  if (!schedule) return;
  if (isRunning_(loadJob_())) return;
  startJob(schedule.opts);
  runChunk();
}

/* ───────────── 三個階段 ───────────── */

// 階段 1：搜尋（只取 ID，不收費），把沒看過的店家 ID 記到 _系統
function searchPhase_(job, key, deadline) {
  var jobSheet = sheet_(SHEET_JOB);
  var sysSheet = sheet_(SHEET_SYS);
  var known = {};
  readBody_(sysSheet, 1).forEach(function (r) { known[r[0]] = true; });

  while (job.pos < job.total && Date.now() < deadline) {
    var n = Math.min(BATCH, job.total - job.pos);
    var queries = jobSheet.getRange(job.pos + 2, 1, n, JOB_HEADERS.length).getValues();
    var newRows = [];
    var tokens = queries.map(function () { return null; });
    var active = queries.map(function (q, i) { return i; });
    for (var page = 0; page < MAX_PAGES && active.length; page++) {
      if (page > 0) Utilities.sleep(500);
      var reqs = active.map(function (i) { return searchRequest_(key, queries[i][0], tokens[i]); });
      var res = fetchAll_(reqs);
      var next = [];
      res.forEach(function (data, j) {
        var i = active[j];
        ((data && data.places) || []).forEach(function (p) {
          if (p.id && !known[p.id]) {
            known[p.id] = true;
            newRows.push([p.id, STATUS.NEW, queries[i][1], queries[i][2], queries[i][3], today_()]);
          }
        });
        if (data && data.nextPageToken) { tokens[i] = data.nextPageToken; next.push(i); }
      });
      active = next;
    }
    if (newRows.length) {
      sysSheet.getRange(sysSheet.getLastRow() + 1, 1, newRows.length, SYS_HEADERS.length).setValues(newRows);
      job.found += newRows.length;
    }
    job.pos += n;
    checkpoint_(job);
  }
  if (job.pos >= job.total) job.state = 'details';
}

// 階段 2：新店家查店名／地址／類型（Pro），排除美髮、歇業、已在名單的店
function detailsPhase_(job, key, deadline) {
  var sysSheet = sheet_(SHEET_SYS);
  var outSheet = sheet_(SHEET_OUT);
  var sys = readBody_(sysSheet, SYS_HEADERS.length);
  var pending = [];
  sys.forEach(function (r, i) { if (r[1] === STATUS.NEW) pending.push(i); });
  if (!pending.length) { job.state = job.opts.phones ? 'phones' : 'done'; return; }

  var index = buildIndex_(job.opts.compareSheets);
  var exclude = readKeywords_().exclude;
  var cols = outCols_(outSheet);
  var width = outSheet.getLastColumn();
  var cursor = 0;
  while (cursor < pending.length && Date.now() < deadline) {
    var left = remaining_('pro');
    if (left <= 0) {
      job.message = '本月「店名／地址」免費額度已用完，還有 ' + (pending.length - cursor) +
        ' 家新店家等下個月（或提高上限後按「只補資料」）再處理。';
      job.state = job.opts.phones ? 'phones' : 'done';
      return;
    }
    var batch = pending.slice(cursor, cursor + Math.min(BATCH, left));
    var res = fetchAll_(batch.map(function (i) { return detailsRequest_(key, sys[i][0], PRO_FIELDS); }), true);
    addUsage_('pro', res.filter(function (d) { return d !== undefined; }).length);
    var outRows = [];
    res.forEach(function (p, j) {
      var r = sys[batch[j]];
      var status = classify_(p, exclude, index);
      if (status === STATUS.ADDED) {
        var region = parseRegion_(p.formattedAddress) || { county: r[3], district: r[4] };
        outRows.push(makeRow_(cols, width, {
          '店名': '' + ((p.displayName && p.displayName.text) || ''),
          '地址': cleanAddress_(p.formattedAddress),
          '資料來源': SOURCE_GOOGLE,
          '行業': r[2],
          '縣市': region.county,
          '區域': region.district,
          'Google地圖連結': p.googleMapsUri || '',
          '聯絡狀態': CONTACT_STATUS[0],
          '蒐集日期': today_(),
          'place_id': p.id
        }));
        index.ids[p.id] = true;
        index.nameAddr[nameAddrKey_(p.displayName && p.displayName.text, p.formattedAddress)] = true;
      }
      r[1] = status;
      r[5] = today_();
      countStatus_(job, status);
    });
    if (outRows.length) {
      outSheet.getRange(outSheet.getLastRow() + 1, 1, outRows.length, width).setValues(outRows);
      job.added += outRows.length;
    }
    // 每批都寫回狀態，中途中斷也不會重複收錄
    sysSheet.getRange(2, 2, sys.length, 1).setValues(sys.map(function (r) { return [r[1]]; }));
    sysSheet.getRange(2, 6, sys.length, 1).setValues(sys.map(function (r) { return [r[5]]; }));
    cursor += batch.length;
    checkpoint_(job);
  }
  if (cursor >= pending.length) job.state = job.opts.phones ? 'phones' : 'done';
}

// 階段 3：查電話（Enterprise），電話跟既有名單重複的就移除
function phonesPhase_(job, key, deadline) {
  var outSheet = sheet_(SHEET_OUT);
  var cols = outCols_(outSheet);
  var cPhone = cols['電話'] - 1, cId = cols['place_id'] - 1, cWeb = cols['網站'] - 1;
  var rows = readBody_(outSheet, outSheet.getLastColumn());
  var pending = [];
  rows.forEach(function (r, i) { if (r[cId] && String(r[cPhone]) === '') pending.push(i); });
  if (!pending.length) { finish_(job); return; }

  var index = buildIndex_(job.opts.compareSheets, true);
  var sysSheet = sheet_(SHEET_SYS);
  var sysIds = readBody_(sysSheet, 1).map(function (r) { return r[0]; });
  var toDelete = [];
  var cursor = 0;
  while (cursor < pending.length && Date.now() < deadline) {
    var left = remaining_('ent');
    if (left <= 0) {
      job.message = '本月「電話」免費額度已用完，還有 ' + (pending.length - cursor) +
        ' 家的電話等下個月（或提高上限後按「只補資料」）再補。';
      break;
    }
    var batch = pending.slice(cursor, cursor + Math.min(BATCH, left));
    var res = fetchAll_(batch.map(function (i) { return detailsRequest_(key, rows[i][cId], PHONE_FIELDS); }), true);
    addUsage_('ent', res.filter(function (d) { return d !== undefined; }).length);
    res.forEach(function (p, j) {
      var i = batch[j];
      var phone = (p && p.nationalPhoneNumber) || '';
      var norm = normPhone_(phone);
      if (norm && index.phones[norm]) {
        toDelete.push(i);
        setSysStatus_(sysSheet, sysIds, rows[i][cId], STATUS.DUP_PHONE);
        job.skipped.dup++;
        return;
      }
      if (norm) index.phones[norm] = true;
      rows[i][cPhone] = phone || NO_PHONE;
      outSheet.getRange(i + 2, cPhone + 1).setValue(rows[i][cPhone]);
      if (p && p.websiteUri && String(rows[i][cWeb]) === '') {
        rows[i][cWeb] = p.websiteUri;
        outSheet.getRange(i + 2, cWeb + 1).setValue(p.websiteUri);
      }
      if (phone) job.phones++;
    });
    cursor += batch.length;
    checkpoint_(job, function () { deleteRows_(outSheet, toDelete); });
  }
  // 由下往上刪，列號才不會跑掉
  deleteRows_(outSheet, toDelete);
  if (cursor >= pending.length || remaining_('ent') <= 0) finish_(job);
}

function finish_(job) {
  job.state = 'done';
  var s = job.skipped;
  var summary = '本次新增 ' + job.added + ' 家、補上電話 ' + job.phones + ' 家。略過：美髮 ' + s.hair +
    '、歇業 ' + s.closed + '、已在名單 ' + s.exists + '、電話重複（已移除）' + s.dup + '。';
  job.message = job.message ? summary + job.message : summary;
}

/* ───────────── 判斷與比對 ───────────── */

function classify_(p, exclude, index) {
  if (p === null) return STATUS.GONE;
  if (isHair_(p, exclude)) return STATUS.HAIR;
  if (p.businessStatus === 'CLOSED_PERMANENTLY') return STATUS.CLOSED;
  if (index.ids[p.id]) return STATUS.EXISTS;
  if (index.nameAddr[nameAddrKey_(p.displayName && p.displayName.text, p.formattedAddress)]) return STATUS.EXISTS;
  return STATUS.ADDED;
}

function countStatus_(job, status) {
  var map = {};
  map[STATUS.HAIR] = 'hair'; map[STATUS.CLOSED] = 'closed';
  map[STATUS.EXISTS] = 'exists'; map[STATUS.GONE] = 'gone';
  if (map[status]) job.skipped[map[status]]++;
}

function isHair_(p, exclude) {
  if (HAIR_TYPES.indexOf(p.primaryType) >= 0) return true;
  var name = String((p.displayName && p.displayName.text) || '').toLowerCase();
  return exclude.some(function (w) { return w && name.indexOf(w.toLowerCase()) >= 0; });
}

/** 從「蒐集名單」和使用者勾選的既有名單建立比對索引（place_id、店名+地址、電話）。 */
function buildIndex_(compareSheets, phonesOnly) {
  var index = { ids: {}, nameAddr: {}, phones: {} };
  var ss = ss_();
  var names = [SHEET_OUT].concat(compareSheets || []);
  names.forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return;
    var values = sh.getDataRange().getDisplayValues();
    var cols = detectColumns_(values[0]);
    for (var i = 1; i < values.length; i++) {
      var r = values[i];
      if (cols.id >= 0 && r[cols.id]) index.ids[r[cols.id]] = true;
      if (cols.phone >= 0) extractPhones_(r[cols.phone]).forEach(function (p) { index.phones[p] = true; });
      if (!phonesOnly && cols.name >= 0 && cols.addr >= 0 && r[cols.name] && r[cols.addr]) {
        index.nameAddr[nameAddrKey_(r[cols.name], r[cols.addr])] = true;
      }
    }
  });
  return index;
}

/** 依標題文字找出店名、地址、電話欄（找不到就是 -1）。 */
function detectColumns_(header) {
  var cells = header.map(function (h) { return String(h).trim().toLowerCase(); });
  var find = function (words) {  // 依字詞優先順序找，避免「聯絡人」被當成電話欄
    for (var w = 0; w < words.length; w++) {
      for (var c = 0; c < cells.length; c++) if (cells[c].indexOf(words[w]) >= 0) return c;
    }
    return -1;
  };
  return {
    name: find(['店名', '店家名稱', '名稱', '店家', '公司', 'name']),
    addr: find(['地址', 'address']),
    phone: find(['電話', '手機', 'phone', 'tel']),
    id: find(['place_id'])
  };
}

function toHalfWidth_(s) {
  return String(s || '').replace(/[\uFF01-\uFF5E]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
  }).replace(/\u3000/g, ' ');
}

function normPhone_(s) {
  var d = toHalfWidth_(s).replace(/\D/g, '');
  if (d.indexOf('886') === 0) d = '0' + d.slice(3);
  return d.length >= 8 ? d : '';
}

/** 一格裡可能有好幾支電話（用 / 、 , 換行 隔開）。 */
function extractPhones_(cell) {
  return toHalfWidth_(cell).split(/[\/、,，;；\n]|\s{2,}/)
    .map(normPhone_).filter(function (p) { return p; });
}

function cleanAddress_(addr) {
  return toHalfWidth_(addr).replace(/^\d{3,6}\s*/, '').replace(/^(台灣|臺灣)/, '').trim();
}

function normAddr_(addr) {
  return cleanAddress_(addr).replace(/台/g, '臺').replace(/[\s,，\-－]/g, '').toLowerCase();
}

function normName_(name) {
  return toHalfWidth_(name).replace(/台/g, '臺').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

function nameAddrKey_(name, addr) {
  return normName_(name) + '|' + normAddr_(addr);
}

/** 從地址判斷縣市與鄉鎮市區。 */
function parseRegion_(addr) {
  var a = normAddr_(addr);
  for (var i = 0; i < REGIONS.length; i++) {
    var pos = a.indexOf(REGIONS[i].county);
    if (pos < 0) continue;
    var rest = a.slice(pos + REGIONS[i].county.length);
    for (var j = 0; j < REGIONS[i].districts.length; j++) {
      if (rest.indexOf(REGIONS[i].districts[j]) === 0) {
        return { county: REGIONS[i].county, district: REGIONS[i].districts[j] };
      }
    }
    return { county: REGIONS[i].county, district: '' };
  }
  return null;
}

/* ───────────── 設定讀取 ───────────── */

function readKeywords_() {
  var values = sheet_(SHEET_KW).getDataRange().getValues();
  var split = function (s) {
    return String(s || '').split(/[,，、\n]/).map(function (w) { return w.trim(); })
      .filter(function (w) { return w; });
  };
  var industries = [];
  var exclude = [];
  for (var i = 1; i < values.length; i++) {
    var name = String(values[i][0] || '').trim();
    if (!name) continue;
    if (name === EXCLUDE_LABEL) { exclude = split(values[i][1]); continue; }
    var kws = split(values[i][1]);
    if (kws.length) industries.push({ name: name, keywords: kws });
  }
  return { industries: industries, exclude: exclude };
}

function normalizeOptions_(o) {
  return {
    industries: o.industries || [],
    counties: o.counties || [],
    level: o.level === 'county' ? 'county' : 'district',
    compareSheets: o.compareSheets || [],
    phones: o.phones !== false,
    skipSearch: !!o.skipSearch
  };
}

function buildQueries_(opts) {
  var industries = readKeywords_().industries.filter(function (x) {
    return opts.industries.indexOf(x.name) >= 0;
  });
  var regions = REGIONS.filter(function (r) { return opts.counties.indexOf(r.county) >= 0; });
  var rows = [];
  industries.forEach(function (ind) {
    ind.keywords.forEach(function (kw) {
      regions.forEach(function (r) {
        if (opts.level === 'county') rows.push([kw + ' ' + r.county, ind.name, r.county, '']);
        else r.districts.forEach(function (d) { rows.push([kw + ' ' + r.county + d, ind.name, r.county, d]); });
      });
    });
  });
  return rows;
}

/* ───────────── API 呼叫 ───────────── */

function searchRequest_(key, query, pageToken) {
  var body = { textQuery: query, languageCode: 'zh-TW', regionCode: 'TW', pageSize: 20 };
  if (pageToken) body.pageToken = pageToken;
  return {
    url: SEARCH_URL,
    method: 'post',
    contentType: 'application/json',
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'places.id,nextPageToken' },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  };
}

function detailsRequest_(key, placeId, fields) {
  return {
    url: DETAILS_URL + encodeURIComponent(placeId) + '?languageCode=zh-TW&regionCode=TW',
    method: 'get',
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fields },
    muteHttpExceptions: true
  };
}

/**
 * 平行送出請求，暫時性錯誤自動重試。
 * allowNotFound：店家已從 Google 地圖移除（404）時回傳 null，不當成錯誤。
 */
function fetchAll_(requests, allowNotFound) {
  var results = new Array(requests.length);
  var pending = requests.map(function (r, i) { return i; });
  for (var attempt = 0; pending.length; attempt++) {
    var resps = UrlFetchApp.fetchAll(pending.map(function (i) { return requests[i]; }));
    var retry = [];
    for (var j = 0; j < resps.length; j++) {
      var i = pending[j];
      var code = resps[j].getResponseCode();
      if (code === 200) {
        results[i] = JSON.parse(resps[j].getContentText());
      } else if (code === 404 && allowNotFound) {
        results[i] = null;
      } else if (RETRY_CODES.indexOf(code) >= 0 && attempt < 4) {
        retry.push(i);
      } else {
        throw new Error(apiErrorMessage_(code, resps[j].getContentText()));
      }
    }
    if (retry.length) Utilities.sleep(2000 * Math.pow(2, attempt));
    pending = retry;
  }
  return results;
}

function apiErrorMessage_(code, text) {
  var msg = text;
  try { msg = JSON.parse(text).error.message; } catch (e) { /* 保留原文 */ }
  var hint = '';
  if (code === 400 || code === 403) hint = '請確認 API 金鑰正確，並已在 Google Cloud 啟用「Places API (New)」、綁定帳單帳戶。';
  if (code === 429) hint = '請求太頻繁或超過 Google Cloud 設定的配額，請稍後再試。';
  return 'Google API 錯誤（HTTP ' + code + '）：' + msg + (hint ? '\n' + hint : '');
}

/* ───────────── 用量（每月免費額度） ───────────── */

function monthKey_() {
  // Google 依美國太平洋時間的月份計費
  return Utilities.formatDate(new Date(), 'America/Los_Angeles', 'yyyy-MM');
}

function usage_() {
  var props = PropertiesService.getScriptProperties();
  var m = monthKey_();
  return {
    month: m,
    pro: Number(props.getProperty('USAGE_PRO_' + m) || 0),
    ent: Number(props.getProperty('USAGE_ENT_' + m) || 0),
    limitPro: Number(props.getProperty('LIMIT_PRO') || DEFAULT_LIMITS.pro),
    limitEnt: Number(props.getProperty('LIMIT_ENT') || DEFAULT_LIMITS.ent)
  };
}

function remaining_(kind) {
  var u = usage_();
  return kind === 'pro' ? u.limitPro - u.pro : u.limitEnt - u.ent;
}

function addUsage_(kind, n) {
  if (!n) return;
  var props = PropertiesService.getScriptProperties();
  var k = (kind === 'pro' ? 'USAGE_PRO_' : 'USAGE_ENT_') + monthKey_();
  props.setProperty(k, String(Number(props.getProperty(k) || 0) + n));
}

/* ───────────── 小工具 ───────────── */

/**
 * 名單所在的試算表。從試算表開啟時會記住它的 ID，
 * 網頁版和排程（沒有「目前開啟的試算表」）就用這個 ID 找到名單。
 */
function ss_() {
  var props = PropertiesService.getScriptProperties();
  var ss = SpreadsheetApp.getActive();
  if (ss) {
    if (props.getProperty('SS_ID') !== ss.getId()) props.setProperty('SS_ID', ss.getId());
    return ss;
  }
  var id = props.getProperty('SS_ID');
  if (!id) throw new Error('請先打開名單所在的 Google 試算表，從上方選單「店家蒐集 → 開啟網頁版」開一次，系統才會記住名單位置。');
  return SpreadsheetApp.openById(id);
}

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) { setupSheets(); sh = ss_().getSheetByName(name); }
  return sh;
}

function readBody_(sh, cols) {
  var n = sh.getLastRow() - 1;
  return n > 0 ? sh.getRange(2, 1, n, cols).getValues() : [];
}

/** 讀標題列，回傳 { 標題: 欄號(從 1 開始) }。 */
function outCols_(sh) {
  var header = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0];
  var cols = {};
  header.forEach(function (h, i) { if (h !== '' && !(h in cols)) cols[String(h)] = i + 1; });
  return cols;
}

function makeRow_(cols, width, record) {
  var row = [];
  for (var i = 0; i < width; i++) row.push('');
  Object.keys(record).forEach(function (k) { if (cols[k]) row[cols[k] - 1] = record[k]; });
  return row;
}

function countWhere_(name, col, test) {
  var sh = sheet_(name);
  var n = sh.getLastRow() - 1;
  if (n <= 0) return 0;
  return sh.getRange(2, col, n, 1).getValues().filter(function (r) { return test(String(r[0])); }).length;
}

function setSysStatus_(sysSheet, sysIds, id, status) {
  var i = sysIds.indexOf(id);
  if (i >= 0) sysSheet.getRange(i + 2, 2, 1, 1).setValues([[status]]);
}

function loadJob_() {
  return JSON.parse(PropertiesService.getScriptProperties().getProperty('JOB') || '{"state":"idle"}');
}

function saveJob_(job) {
  PropertiesService.getScriptProperties().setProperty('JOB', JSON.stringify(job));
}

var STOP_SIGNAL = { stop: true };

/** 儲存進度；如果使用者已按停止，就中止這一段。 */
function checkpoint_(job, beforeStop) {
  if (loadJob_().state === 'stopped') {
    if (beforeStop) beforeStop();
    throw STOP_SIGNAL;
  }
  job.updatedAt = Date.now();
  saveJob_(job);
}

function deleteRows_(sh, rowIndexes) {
  // 由下往上刪，列號才不會跑掉
  rowIndexes.sort(function (a, b) { return b - a; }).forEach(function (i) { sh.deleteRow(i + 2); });
  rowIndexes.length = 0;
}

function isRunning_(job) {
  if (RUNNING_STATES.indexOf(job.state) < 0) return false;
  // 超過 15 分鐘沒有進度，視為已中斷（例如觸發條件被刪掉），允許重新開始
  return Date.now() - (job.updatedAt || 0) < 15 * 60 * 1000;
}

function deleteTriggers_(fn) {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === fn) ScriptApp.deleteTrigger(t);
  });
}

function today_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}
