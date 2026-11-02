/* 브라우저에 실제로 띄워 화면이 그려지는지 본다 — node test/smoke.browser.js
 * 규칙 테스트가 다 통과해도 app.js 오타 하나면 빈 화면이 된다. playwright 가 없으면 건너뛴다. */
'use strict';
var http = require('http'), fs = require('fs'), path = require('path');
var chromium;
try { chromium = require('playwright').chromium; }
catch (e) { console.log('playwright 가 없어 화면 연기 테스트를 건너뜁니다.'); process.exit(0); }
var ROOT = path.join(__dirname, '..');
var MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
var srv = http.createServer(function (q, s) {
  var p = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  fs.readFile(p, function (e, b) { if (e) { s.writeHead(404); return s.end(); } s.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' }); s.end(b); });
});
var passed = 0, failed = 0;
function ok(c, label, d) { if (c) passed++; else { failed++; console.log('  X ' + label + (d ? '  ' + d : '')); } }
srv.listen(0, async function () {
  var base = 'http://127.0.0.1:' + srv.address().port + '/';
  var br = await chromium.launch();
  var pg = await br.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  var errs = []; pg.on('pageerror', function (e) { errs.push(e.message); });
  try {
    await pg.goto(base);
    ok(await pg.isHidden('#s-result'), '처음에는 분석 영역이 닫혀 있다');
    await pg.click('#btn-sample');
    await pg.waitForSelector('#rows tbody tr', { timeout: 5000 });
    ok(await pg.isVisible('#s-result') && await pg.isVisible('#s-out'), '분석·보고서 영역이 열린다');
    ok(await pg.$$eval('#rows tbody tr', function (t) { return t.length; }) === 9, '업무별 표 9줄');
    ok(await pg.$$eval('#rows tr[data-cat="delayed"]', function (t) { return t.length; }) === 3, '지연 3줄');
    ok(/통합 2/.test(await pg.textContent('#rows')), '통합 표시가 보인다');
    ok(/11-06 → 2026-11-13|2026-11-06 → 2026-11-13/.test(await pg.textContent('#changes')), '일정 변경이 그려진다');
    ok((await pg.$$eval('#issues li', function (t) { return t.length; })) === 3, '주요 이슈 3건');
    ok(/10월 기념품 불출 대장 정리/.test(await pg.textContent('#missing')), '빠진 업무가 보인다');
    ok(/금주 업무 9건/.test(await pg.textContent('#draft')), '보고서 초안 요약');
    await pg.click('#filter .chip[data-f="done"]');
    ok(await pg.$$eval('#rows tbody tr', function (t) { return t.length; }) === 2, '완료만 거르기');
    var dl = await Promise.all([pg.waitForEvent('download'), pg.click('#btn-export')]);
    ok(/\.xlsx$/.test(dl[0].suggestedFilename()), '엑셀 내보내기', dl[0].suggestedFilename());
    var dh = await Promise.all([pg.waitForEvent('download'), pg.click('#btn-html')]);
    ok(/\.html$/.test(dh[0].suggestedFilename()), '인쇄용 HTML 저장');
    await pg.click('#btn-save');
    ok(/저장했습니다/.test(await pg.textContent('#save-status')), '다음 주용으로 저장');
    await pg.reload();
    ok(await pg.isVisible('#load-saved'), '다시 열면 「저장해 둔 지난주」 버튼이 보인다');
    // 붙여넣기만으로도 돈다
    await pg.fill('#text-cur', '구분\t팀원\t업무명\t추진현황\t일정/기한\t상태\t이슈\n금주\t김민준\t울산 공장견학 일정 조율\t확정\t2026-11-13\t완료\t');
    await pg.click('#add-cur');
    await pg.click('#load-saved');
    await pg.fill('#ref', '2026-11-13');
    await pg.click('#btn-build');
    await pg.waitForSelector('#rows tbody tr', { timeout: 5000 });
    ok(/완료/.test(await pg.textContent('#rows')) && /사무실 이전 견적 비교/.test(await pg.textContent('#missing')), '붙여넣기 + 저장된 지난주로 다음 주 보고서');
    // 좁은 화면 가로 넘침
    await pg.setViewportSize({ width: 360, height: 800 });
    var over = await pg.evaluate(function () {
      var W = document.documentElement.clientWidth, bad = [];
      document.querySelectorAll('body *').forEach(function (el) {
        var r = el.getBoundingClientRect(); if (!r.width) return;
        for (var p = el.parentElement; p; p = p.parentElement) { var ox = getComputedStyle(p).overflowX; if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') return; }
        if (r.right > W + 1) bad.push(el.tagName + '.' + el.className);
      });
      return bad.slice(0, 5);
    });
    ok(!over.length, '360px 가로 넘침 없음', over.join(', '));
    await pg.goto(base + 'guide.html');
    ok(/지난주/.test(await pg.textContent('main')), '사용법 페이지');
  } catch (e) { failed++; console.log('  X 예외: ' + e.message); }
  ok(!errs.length, '페이지 오류 없음', errs.join(' | '));
  await br.close(); srv.close();
  console.log('\n화면 통과 ' + passed + ' · 실패 ' + failed);
  process.exit(failed ? 1 : 0);
});
