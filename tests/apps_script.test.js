// 用模擬的 Google 試算表與 Places API 測試 apps-script/*.gs
// 執行：node --test tests/apps_script.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { load, runToEnd, out, OPTS } = require('./gas_mock.js');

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

test('網頁版：篩選、標記追蹤、編輯、手動新增（查重複）、匯出', () => {
  const { ctx, ss } = load();
  ctx.setupSheets();
  ctx.saveApiKey('KEY');
  ctx.startJob(Object.assign({}, OPTS, { compareSheets: [] }));
  runToEnd(ctx);
  const J = (x) => JSON.parse(JSON.stringify(x));

  const d = J(ctx.getDashboard());
  assert.strictEqual(d.stats.total, 6);
  assert.strictEqual(d.stats.today, 6);
  assert.strictEqual(d.stats.counties, 1);
  assert.ok(d.sources.includes('104人力銀行'));
  assert.ok(d.industryNames.includes('美甲'));

  let r = J(ctx.queryList({ industries: ['美甲'] }));
  assert.strictEqual(r.total, 3);
  r = J(ctx.queryList({ hasPhone: true }));
  assert.ok(r.rows.every((o) => o['電話'] && o['電話'] !== '（無電話）'));
  assert.strictEqual(r.total, 5);  // Nail House 無電話
  r = J(ctx.queryList({ keyword: '台北 松仁' }));  // 台/臺 都能搜
  assert.deepStrictEqual(r.rows.map((o) => o['店名']), ['晶亮美甲']);
  r = J(ctx.queryList({ hasWebsite: true }));
  assert.deepStrictEqual(r.rows.map((o) => o['店名']), ['小花美甲']);
  r = J(ctx.queryList({ pageSize: 10, sort: 'name' }));
  assert.strictEqual(r.pages, 1);

  // 標記追蹤
  const all = J(ctx.queryList({})).rows;
  const target = all.find((o) => o['店名'] === '小花美甲');
  let m = J(ctx.markStatus([{ row: target._row, name: '小花美甲' }, { row: target._row, name: '名字不符' }], '有興趣'));
  assert.deepStrictEqual(m, { updated: 1, skipped: 1 });
  assert.strictEqual(J(ctx.queryList({ statuses: ['有興趣'] })).total, 1);
  assert.throws(() => ctx.markStatus([], '亂寫'), /不認得/);

  // 編輯 mail
  const saved = J(ctx.saveRecord(target._row, '小花美甲', { mail: 'hi@n1.example.com', place_id: 'hack' }));
  assert.strictEqual(saved['mail'], 'hi@n1.example.com');
  assert.strictEqual(saved['place_id'], 'n1', 'place_id 不可編輯');
  assert.strictEqual(J(ctx.queryList({ hasEmail: true })).total, 1);
  assert.throws(() => ctx.saveRecord(target._row, '別家', { mail: 'x' }), /位置已變動/);

  // 手動新增：電話重複會提醒
  let a = J(ctx.addRecord({ '店名': '某某美甲', '電話': '(02)2700-0001', '資料來源': '104人力銀行' }));
  assert.match(a.duplicate, /電話/);
  a = J(ctx.addRecord({ '店名': '新店', '電話': '0988-000-111', '地址': '高雄市苓雅區四維三路2號', '資料來源': 'GOMAJI', '行業': '美甲' }));
  assert.ok(a.added);
  const added = J(ctx.queryList({ sources: ['GOMAJI'] })).rows[0];
  assert.strictEqual(added['縣市'], '高雄市');
  assert.strictEqual(added['區域'], '苓雅區');
  assert.strictEqual(added['聯絡狀態'], '未聯絡');
  assert.strictEqual(added['place_id'], '');
  assert.throws(() => ctx.addRecord({ '店名': '只有店名' }), /至少填一個/);

  // 匯出
  let e = J(ctx.exportList({ counties: ['高雄市'] }));
  assert.strictEqual(e.rows.length, 1);
  assert.strictEqual(e.headers[0], '店名');
  e = J(ctx.exportList({}, [{ row: target._row, name: '小花美甲' }]));
  assert.strictEqual(e.rows.length, 1);
  assert.strictEqual(e.rows[0][e.headers.indexOf('mail')], 'hi@n1.example.com');

  // 手動新增的店家不會被「查電話」階段處理（沒有 place_id）
  ctx.startJob({ skipSearch: true, phones: true });
  const s2 = runToEnd(ctx);
  assert.strictEqual(s2.job.state, 'done');
});

test('網頁版沒有「目前開啟的試算表」時，用記住的 ID 找名單', () => {
  const { ctx } = load();
  ctx.__noActive = true;
  assert.throws(() => ctx.getDashboard(), /先打開名單所在的 Google 試算表/);
  ctx.__noActive = false;
  ctx.setupSheets();  // 從試算表開啟一次，記住 ID
  ctx.__noActive = true;
  assert.strictEqual(JSON.parse(JSON.stringify(ctx.getDashboard())).stats.total, 0);
});
