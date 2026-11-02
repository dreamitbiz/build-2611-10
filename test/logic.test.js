/* 판정 규칙 고정 — node test/logic.test.js
 * 보고서가 틀리면 팀장이 틀린 판단을 한다. 구분·통합·일정 변경·이슈를 손으로 정한 값과 대조한다. */
'use strict';
var R = require('../js/report.js');
var passed = 0, failed = 0;
function ok(c, label, detail) { if (c) passed++; else { failed++; console.log('  X ' + label + (detail ? '\n      ' + detail : '')); } }
function eq(g, w, label) { ok(JSON.stringify(g) === JSON.stringify(w), label, '기대: ' + JSON.stringify(w) + '  실제: ' + JSON.stringify(g)); }
var REF = R.toDate('2026-11-06');

// 날짜
eq(R.fmt(R.toDate('2026-11-06')), '2026-11-06', 'ISO 날짜');
eq(R.fmt(R.toDate('2026년 11월 6일')), '2026-11-06', '한글 날짜');
eq(R.fmt(R.toDate(46332)), '2026-11-06', '엑셀 일련번호');
eq([R.fmt(R.parseDate('11/6', REF).date), R.parseDate('11/6', REF).guess], ['2026-11-06', true], '연도 없는 날짜는 기준일 연도로 보충하고 표시한다');
eq(R.fmt(R.toDate('1/8', REF)), '2027-01-08', '연말 기준일에서 1월은 다음 해');
eq(R.fmt(R.toDate('11/3~11/7', REF)), '2026-11-07', '기간은 끝 날짜를 기한으로');
eq(R.fmt(R.toDate('11월 13일', REF)), '2026-11-13', '「11월 13일」');
eq(R.toDate('2/30', REF), null, '없는 날짜는 거른다');
eq(R.fmt(R.defaultRef(new Date(2026, 10, 3))), '2026-11-06', '기준일 기본값은 그 주 금요일');

// 업무명 유사도
eq(R.similarity('울산공장 견학 일정조율', '울산 공장견학 일정 조율'), 1, '띄어쓰기만 다르면 같은 업무');
ok(R.similarity('11월 임원 간담회 준비', '임원간담회 준비(11월)') >= 0.75, '어순·괄호가 달라도 같은 업무', R.similarity('11월 임원 간담회 준비', '임원간담회 준비(11월)'));
ok(R.similarity('기념품 입고 정리', '기념품 재고 실사') < 0.6, '앞말만 같은 다른 업무는 묶지 않는다', R.similarity('기념품 입고 정리', '기념품 재고 실사'));
ok(R.similarity('10월 실적 집계', '11월 실적 집계') < 0.6, '숫자(월)가 다르면 다른 업무', R.similarity('10월 실적 집계', '11월 실적 집계'));
ok(R.similarity('보안교육', '하반기 보안교육 실시') >= 0.85, '한쪽이 다른 쪽을 품으면 같은 업무');
eq(R.taskKey('[긴급] 견학 관련 업무'), '긴급견학', '군더더기(관련·업무·괄호) 제거');

// 붙여넣은 텍스트
var t = R.parseText('팀원\t업무명\t추진현황\t일정/기한\t상태\t이슈\n금주\n김민준\t견학 일정\t"2곳 확정\n1곳 대기"\t11/13\t진행중\t-\n차주\n김민준\t견학 일정\t나머지 확정\t11/13\t\t');
eq(t.rows.length, 2, '탭 표 2줄');
eq([t.rows[0]['구분'], t.rows[1]['구분']], ['금주', '차주'], '「금주」「차주」 줄이 아래 줄의 구분이 된다');
eq(t.rows[0]['추진현황'], '2곳 확정\n1곳 대기', '따옴표 안 줄바꿈은 한 칸');
var md = R.parseText('팀원: 이서연\n| 업무명 | 추진현황 | 기한 | 상태 |\n|---|---|---|---|\n| 재고 실사 | 12종 | 11/5 | 진행중 |');
eq([md.rows.length, md.rows[0]['팀원'], md.rows[0]['업무명']], [1, '이서연', '재고 실사'], '마크다운 표 + 「팀원:」 줄');
ok(R.parseText('그냥 메모입니다').issues.some(function (s) { return /머리글/.test(s); }), '머리글이 없으면 알린다');

// 정규화
var n = R.normalize([{ 담당자: '박지훈 님', 과제: '간담회', 진행내용: '장소 확정', 마감일: '11/13', 진행상태: '진행중', 비고: '없음' },
  { 팀원: '', 업무명: '이름 없는 줄', 추진현황: 'x' }, { 팀원: '최', 업무명: '', 추진현황: '내용만' }, {}], { ref: REF });
eq([n.items.length, n.items[0].member, n.items[0].issue], [2, '박지훈', ''], '열 이름 별칭·「님」 제거·「없음」은 이슈 아님');
eq(n.issues.length, 2, '팀원 빈 줄·업무명 빈 줄을 알리고 빈 줄은 조용히 넘긴다');
var wide = R.normalize([{ 팀원: '정하늘', 업무명: '차량 점검', 금주실적: '3대 완료', 차주계획: '보험 갱신', 일정: '11/5', 상태: '완료' }], { ref: REF });
eq(wide.items.map(function (i) { return i.week + ':' + i.progress; }), ['this:3대 완료', 'next:보험 갱신'], '「금주 실적 · 차주 계획」 한 줄 양식은 두 줄로 나눈다');
eq(R.normalize([{ 구분: '기타', 팀원: 'a', 업무명: 'b' }]).issues.length, 1, '모르는 구분 값은 알린다');
eq([R.isDone({ status: '완료' }), R.isDone({ status: '완료 예정' }), R.isDone({ status: '', pct: 100 }), R.isDone({ status: '미완료' })], [true, false, true, false], '완료 판정');

// 구분 판정 — 한 줄씩 손으로 만든 사례
function mk(week, member, task, due, status, issue) { return { 구분: week, 팀원: member, 업무명: task, 추진현황: task + ' 진행', '일정/기한': due, 상태: status || '진행중', 이슈: issue || '' }; }
function run(cur, last) { return R.analyze(R.normalize(cur, { ref: REF }).items, R.normalize(last, { ref: REF }).items, { ref: REF }); }
var a = run([mk('금주', 'A', '견학 일정 조율', '11/13'), mk('금주', 'B', '재고 실사', '11/5'), mk('금주', 'C', '차량 점검', '11/5', '완료'),
  mk('금주', 'D', '보안교육', '11/7'), mk('금주', 'E', '안내문 정비', '11/12'), mk('금주', 'D', '처방 점검', '11/20', '보류')],
[mk('차주', 'A', '견학 일정 조율', '11/6'), mk('금주', 'C', '차량 점검', '11/5'), mk('금주', 'D', '보안교육', '11/7'), mk('금주', 'B', '재고 실사', '11/5'),
  mk('금주', 'D', '처방 점검', '11/20'), mk('금주', 'E', '대장 정리', '10/31')]);
function cat(task) { return a.rows.filter(function (r) { return r.task === task; })[0].cat; }
eq(cat('견학 일정 조율'), 'delayed', '기한이 뒤로 밀리면 지연');
eq(cat('재고 실사'), 'delayed', '기한이 기준일보다 앞서고 미완료면 지연(기한 경과)');
eq(cat('차량 점검'), 'done', '상태 「완료」는 기한이 지났어도 완료');
eq(cat('보안교육'), 'ongoing', '기한이 기준일 이후면 계속');
eq(cat('안내문 정비'), 'new', '지난주에 없으면 신규');
eq(cat('처방 점검'), 'delayed', '상태 「보류」는 지연');
eq(a.changes.map(function (c) { return [c.task, R.fmt(c.from), R.fmt(c.to), c.days]; }), [['견학 일정 조율', '2026-11-06', '2026-11-13', 7]], '일정 변경 추출');
eq(a.missing.map(function (m) { return m.task + ':' + m.kind; }), ['대장 정리:gone'], '지난주에 있던 미완료 업무가 빠지면 확인 필요');
eq(a.rows.map(function (r) { return r.cat; }).slice(0, 3), ['delayed', 'delayed', 'delayed'], '표는 지연부터');
eq(run([mk('금주', 'A', '견학', '11/20')], []).rows[0].cat, 'new', '지난주 보고서가 없으면 신규');
eq(run([mk('금주', 'A', '견학', '11/6')], []).rows[0].cat, 'new', '기한이 기준일 당일이면 경과가 아니다');

// 예제 전체
var s = R.sample(), ref = R.toDate(s.ref);
var res = R.analyze(R.normalize(s.current, { ref: ref }).items, R.normalize(s.last, { ref: ref }).items, { ref: ref });
var c = res.counts;
eq([c.total, c.done, c.ongoing, c.new, c.delayed], [9, 2, 2, 2, 3], '예제: 금주 9건 = 완료 2 · 계속 2 · 신규 2 · 지연 3');
var merged = res.rows.filter(function (r) { return r.merged; });
eq(merged.map(function (r) { return r.members.join(','); }), ['박지훈,정하늘'], '예제: 두 사람이 쓴 임원 간담회 준비를 하나로 통합');
eq(res.changes.length, 3, '예제: 일정 변경 3건');
eq(res.issues.length, 3, '예제: 주요 이슈 3건(같은 문장은 한 번)');
eq(res.missing.filter(function (m) { return m.kind === 'gone'; }).map(function (m) { return m.task; }), ['10월 기념품 불출 대장 정리'], '예제: 빠진 업무 1건');
eq(res.plan.filter(function (p) { return p.kind === '신규 계획'; }).map(function (p) { return p.task; }), ['11월 인천·울산 견학 실적 집계'], '예제: 차주 신규 계획은 숫자가 다른 10월 집계와 구분된다');
eq([R.fmt(res.period.from), R.fmt(res.period.to)], ['2026-11-02', '2026-11-06'], '예제: 보고 기간 월~금');

// 초안·내보내기
var dr = R.draft(res);
ok(/금주 업무 9건\(팀원 5명\) 중 완료 2건, 계속 2건, 신규 2건, 지연 3건/.test(dr.lines[0]), '요약 첫 줄은 숫자를 데이터에서 센다', dr.lines[0]);
ok(dr.lines.some(function (l) { return /^지연: .*울산 공장견학/.test(l); }), '요약에 지연 업무가 들어간다');
var sh = R.sheets(res, dr);
eq(Object.keys(sh), ['보고서요약', '업무별현황', '차주계획', '일정변경', '주요이슈', '지난주대비_빠진업무', '다음주_지난주용'], '엑셀 시트 7장');
eq(sh['업무별현황'].length - 1, 9, '업무별현황 9줄');
var html = R.printHtml(res, dr, { team: '<경영>' });
ok(/<h1>주간업무보고 \(2026-11-02 ~ 2026-11-06\)<\/h1>/.test(html) && /&lt;경영&gt;/.test(html), '인쇄용 HTML 제목과 글자 escape');
ok(/AI 다듬음/.test(R.printHtml(res, dr, { aiLines: ['- x'] })) && !/AI 다듬음/.test(html), 'AI 문장을 쓸 때만 표시가 붙는다');

// 다음 주로 넘기기: 이번 주 결과를 지난주로 다시 읽으면 같은 업무가 「계속」으로 이어진다
var saved = R.fromSaved(JSON.stringify(R.saveObject(res)));
ok(saved && saved.rows.length === res.rows.length + res.plan.length, '저장 JSON 을 되읽는다');
eq(R.fromSaved('{"kind":"other"}'), null, '다른 JSON 은 거절');
var ref2 = R.toDate('2026-11-13');
var nextWeek = [mk('금주', '김민준', '울산 공장견학 일정 조율', '2026-11-13', '완료'), mk('금주', '박지훈', '11월 임원 간담회 준비', '2026-11-13')];
var res2 = R.analyze(R.normalize(nextWeek, { ref: ref2 }).items, R.normalize(saved.rows, { ref: ref2 }).items, { ref: ref2 });
eq(res2.rows.map(function (r) { return r.task + ':' + r.cat; }), ['11월 임원 간담회 준비:ongoing', '울산 공장견학 일정 조율:done'], '저장한 주가 다음 주의 지난주가 된다');
ok(res2.missing.some(function (m) { return m.task === '사무실 이전 견적 비교' && m.kind === 'gone'; }), '다음 주에 빠진 업무를 잡는다');

// 시트 나누기·팀원 짐작
eq(R.guessMember('업무일지_김민준.xlsx'), '김민준', '파일 이름에서 팀원');
eq(R.guessMember('주간업무보고.xlsx'), '', '팀원 이름이 아닌 파일 이름');
eq(R.routeSheets(['업무일지', '지난주보고서'], 'cur').map(function (x) { return x.role; }), ['cur', 'last'], '예제 엑셀의 지난주 시트는 지난주로');
eq(R.routeSheets(['보고서요약', '업무별현황', '다음주_지난주용'], 'last').map(function (x) { return x.role; }), ['skip', 'skip', 'last'], '내보낸 엑셀은 「다음주_지난주용」만 읽는다');

// AI 요청 모양(실제로 보내지 않는다)
var pr = R.aiPrompt(res, dr);
ok(/새로 만들지 마세요/.test(pr.system) && /울산 공장견학/.test(pr.user), 'AI 지시문은 사실만 다듬게 한다');
var oa = R.aiRequest('openai', 'k', pr), an = R.aiRequest('anthropic', 'k', pr);
eq([oa.url, JSON.parse(oa.init.body).model, oa.init.headers.Authorization], ['https://api.openai.com/v1/chat/completions', 'gpt-4o-mini', 'Bearer k'], 'OpenAI 요청');
eq([an.url, JSON.parse(an.init.body).model, an.init.headers['x-api-key'], an.init.headers['anthropic-version'], an.init.headers['anthropic-dangerous-direct-browser-access']],
  ['https://api.anthropic.com/v1/messages', 'claude-haiku-5-5', 'k', '2023-06-01', 'true'], 'Anthropic 요청');
eq(R.aiLines('anthropic', { content: [{ type: 'text', text: '- 첫째 줄\n\n2) 둘째 줄' }] }), ['첫째 줄', '둘째 줄'], 'AI 응답에서 줄만 뽑는다');
eq(R.aiLines('openai', { choices: [{ message: { content: '• 하나' } }] }), ['하나'], 'OpenAI 응답');

console.log('\n규칙 통과 ' + passed + ' · 실패 ' + failed);
process.exit(failed ? 1 : 0);
