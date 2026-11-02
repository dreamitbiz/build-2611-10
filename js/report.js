/* 주간업무보고 자동 생성 — 판정 엔진
 *
 * 화면(app.js)은 판정하지 않는다. 읽기·정규화·업무명 유사도·지난주 대비 구분·일정 변경·이슈 모음·
 * 보고서 초안·내보내기 표·AI 요청 모양까지 전부 여기서 만들고 test/logic.test.js 로 고정한다.
 * 브라우저와 node 양쪽에서 읽힌다(UMD).
 *
 * 업무 한 줄(item)
 *   { week:'this'|'next', member, task, progress, due:Date|null, dueRaw, dueGuess, status, issue, pct, src }
 *   week  this = 금주(실적) · next = 차주(계획)
 *   dueGuess  '11/6' 처럼 연도 없이 적혀 기준일 연도로 보충한 날짜 — 문서 값과 신뢰도가 다르다.
 *
 * 구분(category) — 금주 업무만 판정한다
 *   done     완료 : 상태에 「완료·종료」 또는 진척률 100%
 *   delayed  지연 : 기한 경과(기한 < 기준일, 미완료) · 일정이 뒤로 밀림 · 상태에 「지연·차질·보류·중단」
 *   new      신규 : 지난주 보고서에 비슷한 업무가 없음
 *   ongoing  계속 : 그 밖
 */
(function (root) {
  'use strict';
  var DAY = 86400000;

  /* ---------- 날짜 ---------- */
  function utc(y, m, d) {
    var t = new Date(Date.UTC(y, m - 1, d));
    return (t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d) ? t : null;
  }
  // 엑셀 일련번호 · Date · '2026-11-06' · '2026.11.6' · '2026년 11월 6일' 은 그대로,
  // '11/6' · '11.6' · '11월 6일' 은 기준일 연도로 보충한다(guess=true). 기준일과 6달 넘게 떨어지면 앞뒤 해로 옮긴다.
  // '11/3~11/7' 같은 기간은 끝 날짜를 기한으로 본다.
  function parseDate(v, ref) {
    if (v == null || v === '') return { date: null, guess: false };
    if (v instanceof Date) return { date: isNaN(v) ? null : utc(v.getFullYear(), v.getMonth() + 1, v.getDate()), guess: false };
    if (typeof v === 'number' && isFinite(v)) {
      if (v < 20000 || v > 80000) return { date: null, guess: false };
      return { date: new Date(Date.UTC(1899, 11, 30) + Math.round(v) * DAY), guess: false };
    }
    var s = String(v).trim();
    var parts = s.split(/\s*[~～]\s*|\s+-\s+/);
    if (parts.length > 1 && parts[parts.length - 1]) s = parts[parts.length - 1];
    var m = s.match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/);
    if (m) return { date: utc(+m[1], +m[2], +m[3]), guess: false };
    m = s.match(/(^|[^\d])(\d{1,2})\s*[./월]\s*(\d{1,2})(?!\d)/);
    if (!m) return { date: null, guess: false };
    var ry = ref ? ref.getUTCFullYear() : new Date().getFullYear();
    var d = utc(ry, +m[2], +m[3]);
    if (!d) return { date: null, guess: false };
    if (ref) {
      if (d - ref > 183 * DAY) d = utc(ry - 1, +m[2], +m[3]);
      else if (ref - d > 183 * DAY) d = utc(ry + 1, +m[2], +m[3]);
    }
    return { date: d, guess: true };
  }
  function toDate(v, ref) { return parseDate(v, ref).date; }
  function fmt(d) { return d ? d.toISOString().slice(0, 10) : ''; }
  function md(d) { return d ? (d.getUTCMonth() + 1) + '/' + d.getUTCDate() : ''; }
  function monday(d) { var w = (d.getUTCDay() + 6) % 7; return new Date(d.getTime() - w * DAY); }
  function addDays(d, n) { return new Date(d.getTime() + n * DAY); }
  function days(a, b) { return Math.round((b - a) / DAY); }
  // 기준일 기본값: 그 주 금요일(주간보고는 금요일 기준으로 쓴다)
  function defaultRef(today) {
    var t = today instanceof Date ? utc(today.getFullYear(), today.getMonth() + 1, today.getDate()) : toDate(today);
    return addDays(monday(t), 4);
  }

  /* ---------- 열 이름 ---------- */
  // 양식이 달라도 읽는다. 늘릴 때는 코드가 아니라 이 표를 늘린다.
  var ALIASES = {
    week: ['구분', '주차', '금주/차주', '금주차주', 'week'],
    member: ['팀원', '담당', '담당자', '이름', '성명', '작성자', 'member', 'name', 'owner'],
    task: ['업무명', '업무', '과제', '과제명', '항목', '업무항목', 'task'],
    progress: ['추진현황', '진행현황', '추진내용', '진행내용', '추진실적', '실적', '내용', '현황', '업무내용', 'progress'],
    thisProgress: ['금주실적', '금주추진현황', '금주추진실적', '금주내용', '금주업무', '금주'],
    nextPlan: ['차주계획', '차주추진계획', '차주내용', '차주업무', '차주', '다음주계획'],
    due: ['일정기한', '일정', '기한', '마감', '마감일', '완료예정', '완료예정일', '목표일', '납기', 'due', 'deadline'],
    nextDue: ['차주일정', '차주기한', '차주일정기한'],
    status: ['상태', '진행상태', '진척', 'status'],
    pct: ['진척률', '진행률', '진척도', '%'],
    issue: ['이슈', '주요이슈', '특이사항', '문제점', '비고', 'issue', 'issues']
  };
  function hnorm(s) { return String(s == null ? '' : s).replace(/[\s()\[\]/·._\-:]+/g, '').toLowerCase(); }
  function pick(row, key) {
    var names = ALIASES[key].map(hnorm);
    for (var k in row) if (names.indexOf(hnorm(k)) >= 0) return row[k];
    return undefined;
  }
  function has(row, key) { return pick(row, key) !== undefined; }
  function str(v) { return v == null ? '' : (v instanceof Date ? fmt(toDate(v)) : String(v)).trim(); }
  function parseWeek(v) {
    var s = hnorm(v);
    if (!s) return '';
    if (/^(금주|이번주|당주|this|실적|금주실적)/.test(s)) return 'this';
    if (/^(차주|다음주|익주|next|계획|차주계획)/.test(s)) return 'next';
    return '?';
  }
  function cleanMember(v) { return str(v).replace(/\s+/g, '').replace(/님$/, ''); }
  var EMPTY_ISSUE = /^(-|–|—|없음|해당\s*없음|특이사항\s*없음|n\/?a|x)$/i;

  /* ---------- 붙여넣은 텍스트 ---------- */
  // 엑셀에서 복사한 표(탭) · 마크다운 표(|) · CSV(,) 를 받는다. 따옴표 안 줄바꿈도 한 칸으로 본다.
  // 줄 하나에 「금주」「차주 계획」만 있으면 그 아래 줄의 구분이 되고, 「팀원: 김민준」 줄은 그 아래 줄의 팀원이 된다.
  function splitRecords(text, delim) {
    var out = [], row = [], cell = '', q = false, i, c;
    for (i = 0; i < text.length; i++) {
      c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"' && cell.trim() === '') { q = true; cell = ''; }
      else if (c === delim) { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); out.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    row.push(cell); out.push(row);
    return out.map(function (r) { return r.map(function (x) { return x.trim(); }); });
  }
  function parseText(text, opts) {
    opts = opts || {};
    var issues = [], rows = [];
    text = String(text || '').replace(/^﻿/, '');
    if (!text.trim()) return { rows: rows, issues: ['붙여넣은 내용이 비어 있습니다'] };
    var recs;
    if (/\t/.test(text)) recs = splitRecords(text, '\t');
    else if (/^\s*\|/m.test(text)) {
      recs = text.split(/\r?\n/).map(function (l) {
        l = l.trim();
        if (!/^\|/.test(l)) return [l];
        return l.replace(/^\||\|$/g, '').split('|').map(function (x) { return x.trim(); });
      }).filter(function (r) { return !(r.length > 1 && r.every(function (x) { return /^:?-{2,}:?$/.test(x) || x === ''; })); });
    } else recs = splitRecords(text, ',');
    var header = null, week = opts.defaultWeek || '', member = opts.defaultMember || '';
    var known = Object.keys(ALIASES);
    recs.forEach(function (r, idx) {
      var filled = r.filter(function (x) { return x !== ''; });
      if (!filled.length) return;
      if (filled.length === 1) {
        var only = filled[0].replace(/^[\s\[【■□▶●○#*\-]+|[\]】:：\s]+$/g, '');
        var mm = only.match(/^(팀원|담당자?|이름|성명|작성자)\s*[:：]\s*(.+)$/);
        if (mm) { member = cleanMember(mm[2]); return; }
        var wk = parseWeek(only);
        if ((wk === 'this' || wk === 'next') && only.replace(/\s/g, '').length <= 8) { week = wk; return; }
      }
      var hits = r.filter(function (h) { return known.some(function (k) { return ALIASES[k].map(hnorm).indexOf(hnorm(h)) >= 0; }); }).length;
      if (hits >= 2 && (!header || hits >= header.hits)) { header = { cols: r, hits: hits }; return; }
      if (!header) { issues.push((idx + 1) + '번째 줄: 머리글(팀원·업무명 등) 앞의 줄이라 건너뜁니다'); return; }
      var o = {};
      header.cols.forEach(function (h, j) { if (h) o[h] = r[j] == null ? '' : r[j]; });
      if (week && !has(o, 'week') && !has(o, 'thisProgress') && !has(o, 'nextPlan')) o['구분'] = week === 'this' ? '금주' : '차주';
      if (member && !str(pick(o, 'member'))) o['팀원'] = member;
      rows.push(o);
    });
    if (!header) issues.push('머리글 줄을 찾지 못했습니다 — 첫 줄에 「팀원 · 업무명 · 추진현황 · 일정/기한 · 상태 · 이슈」를 적어 주세요');
    return { rows: rows, issues: issues };
  }

  /* ---------- 정규화 ---------- */
  function pctOf(row, text) {
    var v = pick(row, 'pct');
    if (typeof v === 'number') return v <= 1 && v > 0 ? Math.round(v * 100) : v;
    var m = String(v == null ? '' : v).match(/(\d{1,3})/) || String(text || '').match(/(\d{1,3})\s*%/);
    return m ? +m[1] : null;
  }
  // rows: 객체 배열(엑셀 시트나 parseText 결과). 틀린 줄은 버리지 않고 issues 로 알린다.
  function normalize(rows, opts) {
    opts = opts || {};
    var ref = opts.ref || null, items = [], issues = [], label = opts.label || '업무일지';
    (rows || []).forEach(function (r, i) {
      var rowNo = r.__row || (i + 2);
      var member = cleanMember(pick(r, 'member')) || cleanMember(opts.defaultMember);
      var task = str(pick(r, 'task'));
      var wide = has(r, 'thisProgress') || has(r, 'nextPlan');
      var prog = str(wide ? (pick(r, 'thisProgress') != null ? pick(r, 'thisProgress') : pick(r, 'progress')) : pick(r, 'progress'));
      var plan = wide ? str(pick(r, 'nextPlan')) : '';
      if (!task && !prog && !plan) return;                             // 빈 줄
      if (!task) { issues.push(label + ' ' + rowNo + '행: 업무명이 비어 있어 건너뜁니다'); return; }
      if (!member) { member = '(미기재)'; issues.push(label + ' ' + rowNo + '행(' + task + '): 팀원이 비어 있어 「(미기재)」로 둡니다'); }
      var dueRaw = str(pick(r, 'due')), pd = parseDate(pick(r, 'due'), ref);
      if (dueRaw && !pd.date && !/상시|수시|미정|-/.test(dueRaw)) issues.push(label + ' ' + rowNo + '행(' + task + '): 기한 「' + dueRaw + '」을 날짜로 읽지 못해 원문으로 둡니다');
      var status = str(pick(r, 'status')), issue = str(pick(r, 'issue'));
      if (EMPTY_ISSUE.test(issue)) issue = '';
      var week;
      if (wide) week = 'this';
      else {
        var w = parseWeek(pick(r, 'week'));
        if (w === '?') { issues.push(label + ' ' + rowNo + '행(' + task + '): 구분 「' + str(pick(r, 'week')) + '」을 몰라 금주로 봅니다'); w = ''; }
        week = w || opts.defaultWeek || 'this';
      }
      var base = { member: member, task: task, src: label + ' ' + rowNo + '행' };
      if (!wide || prog || status) {
        items.push(Object.assign({ week: week, progress: prog, due: pd.date, dueRaw: dueRaw, dueGuess: pd.guess,
          status: status, issue: issue, pct: pctOf(r, prog + ' ' + status) }, base));
      }
      if (plan) {
        var ndRaw = str(pick(r, 'nextDue')) || dueRaw, nd = parseDate(pick(r, 'nextDue') || pick(r, 'due'), ref);
        items.push(Object.assign({ week: 'next', progress: plan, due: nd.date, dueRaw: ndRaw, dueGuess: nd.guess,
          status: '', issue: (!prog && !status) ? issue : '', pct: null }, base));
      }
    });
    return { items: items, issues: issues };
  }

  /* ---------- 업무명 유사도 ---------- */
  var STOP = ['관련', '업무', '작업', '건', '등', '및', '의', '건의'];
  function taskKey(s) {
    var t = String(s == null ? '' : s).normalize('NFC').toLowerCase()
      .replace(/[()\[\]{}<>【】「」『』"'`·,.:;\/\\|_\-~!?※*#]+/g, ' ');
    return t.split(/\s+/).filter(function (w) { return w && STOP.indexOf(w) < 0; })
      .map(function (w) { return w.length > 3 ? w.replace(/관련$/, '') : w; }).join('');
  }
  function bigrams(s) { var o = []; for (var i = 0; i < s.length - 1; i++) o.push(s.slice(i, i + 2)); return o; }
  function nums(s) { return (String(s).match(/\d+/g) || []).map(Number).sort(function (a, b) { return a - b; }).join(','); }
  // 0~1. 띄어쓰기·괄호·「관련/업무」 같은 군더더기는 무시, 한쪽이 다른 쪽을 품으면 0.85 이상,
  // 숫자(11월·2차 등)가 서로 다르면 다른 업무로 보아 절반으로 깎는다 — 「10월 실적 집계」와 「11월 실적 집계」는 다른 일이다.
  function similarity(a, b) {
    var x = taskKey(a), y = taskKey(b);
    if (!x || !y) return 0;
    var sc;
    if (x === y) sc = 1;
    else {
      var A = bigrams(x), B = bigrams(y), hit = 0;
      var pool = B.slice();
      A.forEach(function (g) { var k = pool.indexOf(g); if (k >= 0) { hit++; pool.splice(k, 1); } });
      sc = (A.length + B.length) ? 2 * hit / (A.length + B.length) : 0;
      var s = x.length <= y.length ? x : y, l = s === x ? y : x;
      if (s.length >= 4 && l.indexOf(s) >= 0) sc = Math.max(sc, 0.85);
    }
    var na = nums(a), nb = nums(b);
    if (na && nb && na !== nb) sc *= 0.5;
    return Math.round(sc * 1000) / 1000;
  }
  function memberList(s) { return String(s || '').split(/[,/·、\s]+/).filter(Boolean); }

  var CLUSTER_TH = 0.75, MATCH_TH = 0.6;

  // 같은 주의 비슷한 업무를 하나로 묶는다(팀원이 달라도 같은 업무면 통합).
  function cluster(items, th) {
    th = th == null ? CLUSTER_TH : th;
    var groups = [];
    items.forEach(function (it) {
      var best = null, bs = 0;
      groups.forEach(function (g) {
        var s = Math.max.apply(null, g.names.map(function (n) { return similarity(n, it.task); }));
        if (s > bs) { bs = s; best = g; }
      });
      if (best && bs >= th) best.items.push(it);
      else groups.push({ items: [it], names: [] });
      var g = best && bs >= th ? best : groups[groups.length - 1];
      if (g.names.indexOf(it.task) < 0) g.names.push(it.task);
    });
    return groups.map(summarize);
  }
  function isDone(it) {
    var s = String(it.status || '');
    if (/미\s*완료|완료\s*예정|완료\s*전/.test(s)) return false;
    return /완료|종료|마감됨|done|끝/i.test(s) || (it.pct != null && it.pct >= 100);
  }
  function isStatusDelay(it) { return /지연|차질|보류|중단|연기/.test(String(it.status || '')); }
  function summarize(g) {
    var its = g.items, members = [];
    its.forEach(function (i) { memberList(i.member).forEach(function (m) { if (members.indexOf(m) < 0) members.push(m); }); });
    var dated = its.filter(function (i) { return i.due; });
    var latest = dated.reduce(function (a, i) { return !a || i.due > a.due ? i : a; }, null);
    var issues = [];
    its.forEach(function (i) { if (i.issue && !issues.some(function (x) { return x.text === i.issue; })) issues.push({ member: i.member, text: i.issue }); });
    return {
      task: g.names[0], names: g.names, members: members, items: its, merged: its.length > 1 && g.names.length > 1 || members.length > 1,
      progress: its.filter(function (i) { return i.progress; }).map(function (i) { return { member: i.member, text: i.progress }; }),
      due: latest ? latest.due : null, dueRaw: latest ? latest.dueRaw : (its[0].dueRaw || ''), dueGuess: latest ? latest.dueGuess : false,
      status: its.map(function (i) { return i.status; }).filter(Boolean).filter(function (s, k, a) { return a.indexOf(s) === k; }).join(' / '),
      done: its.every(isDone), statusDelay: its.some(isStatusDelay), issues: issues
    };
  }

  // a 그룹들과 b 그룹들을 한 쌍씩 잇는다 — 점수 높은 쌍부터, 한 번 쓴 것은 다시 쓰지 않는다.
  function groupScore(a, b) {
    var s = 0;
    a.names.forEach(function (x) { b.names.forEach(function (y) { s = Math.max(s, similarity(x, y)); }); });
    var same = a.members.some(function (m) { return b.members.indexOf(m) >= 0; });
    return s + (same && s > 0 ? 0.05 : 0);
  }
  function match(A, B, th) {
    th = th == null ? MATCH_TH : th;
    var pairs = [];
    A.forEach(function (a, i) { B.forEach(function (b, j) { var s = groupScore(a, b); if (s >= th) pairs.push([s, i, j]); }); });
    pairs.sort(function (p, q) { return q[0] - p[0] || p[1] - q[1] || p[2] - q[2]; });
    var ua = {}, ub = {}, out = {};
    pairs.forEach(function (p) { if (!ua[p[1]] && !ub[p[2]]) { ua[p[1]] = ub[p[2]] = 1; out[p[1]] = { idx: p[2], score: Math.min(1, p[0]) }; } });
    return out;
  }

  /* ---------- 분석 ---------- */
  var CAT = { delayed: '지연', new: '신규', ongoing: '계속', done: '완료' };
  var CAT_ORDER = ['delayed', 'new', 'ongoing', 'done'];

  // cur: 이번 주 업무일지 item 들(금주+차주), last: 지난주 보고서 item 들, opts.ref: 기준일(금주 금요일)
  function analyze(cur, last, opts) {
    opts = opts || {};
    var ref = opts.ref ? (opts.ref instanceof Date ? opts.ref : toDate(opts.ref)) : defaultRef(new Date());
    var thisG = cluster(cur.filter(function (i) { return i.week === 'this'; }));
    var nextG = cluster(cur.filter(function (i) { return i.week === 'next'; }));
    // 지난주 보고서는 금주(실적)와 차주(계획)를 한 업무로 묶는다. 기한은 차주 계획 쪽이 더 새 값이다.
    var lastAll = (last || []).slice().sort(function (a, b) { return (a.week === 'next') - (b.week === 'next'); });
    var lastG = cluster(lastAll).map(function (g) {
      var plan = g.items.filter(function (i) { return i.week === 'next' && i.due; }).pop();
      if (plan) { g.due = plan.due; g.dueRaw = plan.dueRaw; g.dueGuess = plan.dueGuess; }
      g.done = g.items.some(isDone) && g.items.filter(function (i) { return i.week === 'this'; }).every(isDone);
      return g;
    });
    var mLast = match(thisG, lastG), mNext = match(thisG, nextG);
    var linkedNext = {}; Object.keys(mNext).forEach(function (k) { linkedNext[mNext[k].idx] = +k; });
    var changes = [], rows = [];

    thisG.forEach(function (g, i) {
      var L = mLast[i] ? lastG[mLast[i].idx] : null, N = mNext[i] ? nextG[mNext[i].idx] : null;
      var reasons = [], moved = 0;
      function change(from, to, basis) {
        if (!from || !to || fmt(from) === fmt(to)) return;
        var dd = days(from, to);
        changes.push({ task: g.task, members: g.members, from: from, to: to, days: dd, basis: basis, kind: dd > 0 ? '연기' : '당김' });
        if (dd > 0) { moved = Math.max(moved, dd); reasons.push('일정 변경 ' + md(from) + ' → ' + md(to) + ' (+' + dd + '일, ' + basis + ')'); }
      }
      if (L) change(L.due, g.due, '지난주 보고 대비');
      if (N && N.due && g.due) change(g.due, N.due, '차주 계획');
      else if (N && N.due && !g.due && L) change(L.due, N.due, '지난주 보고 대비');
      var overdue = !g.done && g.due && g.due < ref;
      if (overdue) reasons.unshift('기한 경과 (기한 ' + md(g.due) + ', 기준일 ' + md(ref) + ')');
      if (!g.done && g.statusDelay) reasons.push('상태: ' + g.status);
      var cat = g.done ? 'done' : (overdue || moved > 0 || g.statusDelay) ? 'delayed' : !L ? 'new' : 'ongoing';
      rows.push({ cat: cat, label: CAT[cat], isNew: !L, task: g.task, names: g.names, members: g.members, merged: g.merged,
        progress: g.progress, due: g.due, dueRaw: g.dueRaw, dueGuess: g.dueGuess, status: g.status, issues: g.issues,
        reasons: reasons, last: L ? { task: L.task, due: L.due, score: mLast[i].score, progress: L.progress } : null,
        next: N ? { task: N.task, due: N.due, progress: N.progress } : null });
    });
    rows.sort(function (a, b) {
      return CAT_ORDER.indexOf(a.cat) - CAT_ORDER.indexOf(b.cat) || a.members[0].localeCompare(b.members[0], 'ko') || 0;
    });

    // 지난주에 있었는데 이번 주 금주 일지에 없는 업무
    var usedLast = {}; Object.keys(mLast).forEach(function (k) { usedLast[mLast[k].idx] = 1; });
    var mLastNext = match(lastG.filter(function (g, j) { return !usedLast[j]; }), nextG.filter(function (g, j) { return linkedNext[j] == null; }));
    var restLast = lastG.filter(function (g, j) { return !usedLast[j]; });
    var missing = [];
    restLast.forEach(function (g, k) {
      if (g.done) missing.push({ task: g.task, members: g.members, due: g.due, kind: 'lastDone', note: '지난주 완료 — 이번 주 일지에서 빠진 것이 정상입니다' });
      else if (mLastNext[k]) missing.push({ task: g.task, members: g.members, due: g.due, kind: 'toNext', note: '이번 주 실적은 없고 차주 계획에 있습니다' });
      else missing.push({ task: g.task, members: g.members, due: g.due, kind: 'gone', note: '이번 주 일지에 없습니다 — 완료·중단 여부를 확인해 주세요' });
    });

    // 차주 계획
    var lastForNext = match(nextG, lastG);
    var plan = nextG.map(function (g, j) {
      var linked = linkedNext[j] != null;
      return { task: g.task, names: g.names, members: g.members, merged: g.merged, progress: g.progress, due: g.due,
        dueRaw: g.dueRaw, dueGuess: g.dueGuess, issues: g.issues,
        kind: linked ? '계속' : lastForNext[j] ? '재개' : '신규 계획', soon: !!(g.due && days(ref, g.due) <= 7 && days(ref, g.due) >= 0) };
    }).sort(function (a, b) { return (a.due ? a.due.getTime() : 9e15) - (b.due ? b.due.getTime() : 9e15); });

    // 주요 이슈 — 같은 문장은 한 번만
    var issues = [], seen = {};
    function addIssue(src, g, it) {
      var k = taskKey(it.text);
      if (seen[k]) return; seen[k] = 1;
      issues.push({ week: src, task: g.task, member: it.member, text: it.text });
    }
    rows.forEach(function (r) { r.issues.forEach(function (it) { addIssue('금주', r, it); }); });
    plan.forEach(function (p) { p.issues.forEach(function (it) { addIssue('차주', p, it); }); });

    var counts = { total: rows.length, done: 0, ongoing: 0, new: 0, delayed: 0, next: plan.length,
      nextNew: plan.filter(function (p) { return p.kind === '신규 계획'; }).length,
      issues: issues.length, changes: changes.length, merged: rows.filter(function (r) { return r.merged; }).length + plan.filter(function (p) { return p.merged; }).length,
      gone: missing.filter(function (m) { return m.kind === 'gone'; }).length,
      members: uniq([].concat.apply([], cur.map(function (i) { return memberList(i.member); }))).length };
    rows.forEach(function (r) { counts[r.cat]++; });
    var from = monday(ref);
    return { ref: ref, period: { from: from, to: addDays(from, 4), nextFrom: addDays(from, 7), nextTo: addDays(from, 11) },
      rows: rows, plan: plan, changes: changes, issues: issues, missing: missing, counts: counts, hasLast: !!(last && last.length) };
  }
  function uniq(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }

  /* ---------- 보고서 초안 ---------- */
  function who(ms) { return ms.join('·'); }
  function list(arr, f, n) {
    n = n || 4;
    var s = arr.slice(0, n).map(f).join(', ');
    return arr.length > n ? s + ' 외 ' + (arr.length - n) + '건' : s;
  }
  // 규칙으로 만든 요약 문장. AI 는 이것을 다듬기만 한다.
  function draft(res) {
    var c = res.counts, lines = [];
    var parts = [];
    ['done', 'ongoing', 'new', 'delayed'].forEach(function (k) { if (c[k]) parts.push(CAT[k] + ' ' + c[k] + '건'); });
    lines.push('금주 업무 ' + c.total + '건(팀원 ' + c.members + '명)' + (parts.length ? ' 중 ' + parts.join(', ') : '') + '입니다.');
    var by = function (k) { return res.rows.filter(function (r) { return r.cat === k; }); };
    if (by('done').length) lines.push('완료: ' + list(by('done'), function (r) { return r.task + '(' + who(r.members) + ')'; }) + '.');
    if (by('delayed').length) lines.push('지연: ' + list(by('delayed'), function (r) { return r.task + ' — ' + (r.reasons[0] || '지연'); }, 3) + '.');
    if (by('new').length) lines.push('신규: ' + list(by('new'), function (r) { return r.task + '(' + who(r.members) + ')'; }) + '.');
    if (res.issues.length) lines.push('주요 이슈 ' + res.issues.length + '건: ' + list(res.issues, function (i) { return i.text; }, 2) + '.');
    if (c.next) {
      var soon = res.plan.filter(function (p) { return p.soon; });
      lines.push('차주 계획 ' + c.next + '건' + (c.nextNew ? '(신규 ' + c.nextNew + '건)' : '') +
        (soon.length ? ', 1주 안 기한: ' + list(soon, function (p) { return p.task + ' ' + md(p.due); }, 3) : '') + '.');
    }
    if (c.merged) lines.push('비슷한 업무명 ' + c.merged + '건을 하나로 통합했습니다.');
    if (c.gone) lines.push('지난주 보고서에 있던 ' + c.gone + '건이 이번 주 일지에 없어 확인이 필요합니다.');
    if (!res.hasLast) lines.push('지난주 보고서가 없어 모든 업무를 신규로 보았습니다.');
    var p = res.period;
    return { title: '주간업무보고 (' + fmt(p.from) + ' ~ ' + fmt(p.to) + ')', lines: lines };
  }

  /* ---------- 내보내기 ---------- */
  function joinProg(ps, multi) {
    return ps.map(function (p) { return (multi ? p.member + ': ' : '') + p.text; }).join(multi ? '\n' : ' / ');
  }
  function dueText(d, raw, guess) { return d ? fmt(d) + (guess ? '*' : '') : (raw || ''); }
  // 엑셀 시트(배열의 배열) — 화면 표와 같은 내용
  function sheets(res, dr) {
    dr = dr || draft(res);
    var o = {};
    o['보고서요약'] = [[dr.title], ['기준일', fmt(res.ref)], []].concat(dr.lines.map(function (l) { return [l]; }))
      .concat([[], ['* 표시 날짜는 연도가 없어 기준일 연도로 보충한 값입니다. 구분은 자동 판정입니다.']]);
    o['업무별현황'] = [['구분(자동)', '팀원', '업무명', '금주 추진현황', '일정/기한', '상태', '판정 사유', '지난주 업무명', '이슈', '통합']]
      .concat(res.rows.map(function (r) {
        return [r.label, who(r.members), r.task, joinProg(r.progress, r.members.length > 1), dueText(r.due, r.dueRaw, r.dueGuess), r.status,
          r.reasons.join(' / '), r.last ? r.last.task : '', r.issues.map(function (i) { return i.text; }).join(' / '), r.merged ? r.names.join(' + ') : ''];
      }));
    o['차주계획'] = [['구분', '팀원', '업무명', '차주 계획', '일정/기한', '1주 안 기한']].concat(res.plan.map(function (p) {
      return [p.kind, who(p.members), p.task, joinProg(p.progress, p.members.length > 1), dueText(p.due, p.dueRaw, p.dueGuess), p.soon ? '예' : ''];
    }));
    o['일정변경'] = [['업무명', '팀원', '이전', '변경', '일수', '종류', '비교 기준']].concat(res.changes.map(function (c) {
      return [c.task, who(c.members), fmt(c.from), fmt(c.to), c.days, c.kind, c.basis];
    }));
    o['주요이슈'] = [['구분', '업무명', '팀원', '이슈']].concat(res.issues.map(function (i) { return [i.week, i.task, i.member, i.text]; }));
    o['지난주대비_빠진업무'] = [['업무명', '팀원', '지난주 기한', '확인']].concat(res.missing.map(function (m) { return [m.task, who(m.members), fmt(m.due), m.note]; }));
    o['다음주_지난주용'] = [HEAD].concat(toLastWeek(res).map(function (r) { return HEAD.map(function (h) { return r[h]; }); }));
    return o;
  }
  var HEAD = ['구분', '팀원', '업무명', '추진현황', '일정/기한', '상태', '이슈'];
  // 이번 주 결과를 다음 주에 「지난주 보고서」로 다시 읽을 수 있는 줄로 바꾼다(같은 양식).
  function toLastWeek(res) {
    var out = [];
    res.rows.forEach(function (r) {
      out.push({ 구분: '금주', 팀원: r.members.join(', '), 업무명: r.task, 추진현황: joinProg(r.progress, false),
        '일정/기한': r.due ? fmt(r.due) : r.dueRaw, 상태: r.cat === 'done' ? '완료' : (r.status || r.label), 이슈: r.issues.map(function (i) { return i.text; }).join(' / ') });
    });
    res.plan.forEach(function (p) {
      out.push({ 구분: '차주', 팀원: p.members.join(', '), 업무명: p.task, 추진현황: joinProg(p.progress, false),
        '일정/기한': p.due ? fmt(p.due) : p.dueRaw, 상태: '계획', 이슈: p.issues.map(function (i) { return i.text; }).join(' / ') });
    });
    return out;
  }
  var SAVE_KIND = 'build-2611-10/weekly-report';
  function saveObject(res) {
    return { kind: SAVE_KIND, version: 1, period: { from: fmt(res.period.from), to: fmt(res.period.to) }, ref: fmt(res.ref), rows: toLastWeek(res) };
  }
  // 저장해 둔 JSON 을 「지난주 보고서」 줄로 되돌린다
  function fromSaved(obj) {
    if (typeof obj === 'string') { try { obj = JSON.parse(obj); } catch (e) { return null; } }
    if (!obj || obj.kind !== SAVE_KIND || !Array.isArray(obj.rows)) return null;
    return obj;
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function br(s) { return esc(s).replace(/\n/g, '<br>'); }
  // 인쇄용 HTML 문서 한 장(팀장 보고용). aiLines 가 있으면 요약 자리에 넣고 「AI 다듬음 — 검토 필요」를 붙인다.
  function printHtml(res, dr, opts) {
    dr = dr || draft(res); opts = opts || {};
    var sum = opts.aiLines && opts.aiLines.length ? opts.aiLines : dr.lines;
    var h = [];
    h.push('<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><title>' + esc(dr.title) + '</title><style>' +
      'body{font-family:"Pretendard","Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#152232;margin:28px;font-size:12.5px;line-height:1.55;word-break:keep-all;overflow-wrap:break-word}' +
      'h1{font-size:19px;margin:0 0 4px}h2{font-size:14.5px;margin:20px 0 6px;border-bottom:2px solid #154b6e;padding-bottom:3px}' +
      '.meta{color:#5b6b7b;margin-bottom:10px}table{border-collapse:collapse;width:100%;margin:4px 0}th,td{border:1px solid #b9c5d1;padding:5px 7px;text-align:left;vertical-align:top}' +
      'th{background:#eef2f6}ul{margin:4px 0 0 18px;padding:0}.tag{font-weight:700}.c-delayed{color:#b0261a}.c-new{color:#0b6e99}.c-done{color:#0a6045}' +
      '.ai{font-size:11px;font-weight:700;background:#efe7fb;color:#4a2e86;border-radius:4px;padding:1px 6px;margin-left:6px}.foot{color:#5b6b7b;font-size:11px;margin-top:16px}' +
      '@page{size:A4;margin:14mm}@media print{body{margin:0}}</style></head><body>');
    h.push('<h1>' + esc(dr.title) + '</h1><div class="meta">기준일 ' + fmt(res.ref) + (opts.team ? ' · ' + esc(opts.team) : '') + '</div>');
    h.push('<h2>1. 핵심 추진사항 요약' + (opts.aiLines && opts.aiLines.length ? '<span class="ai">AI 다듬음 — 검토 필요</span>' : '') + '</h2><ul>' +
      sum.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ul>');
    h.push('<h2>2. 업무별 추진현황</h2><table><thead><tr><th>구분</th><th>팀원</th><th>업무명</th><th>금주 추진현황</th><th>일정/기한</th><th>비고</th></tr></thead><tbody>' +
      res.rows.map(function (r) {
        var note = r.reasons.concat(r.issues.map(function (i) { return '이슈: ' + i.text; }));
        return '<tr><td class="tag c-' + r.cat + '">' + r.label + '</td><td>' + esc(who(r.members)) + '</td><td>' + esc(r.task) + '</td><td>' +
          br(joinProg(r.progress, r.members.length > 1)) + '</td><td>' + esc(dueText(r.due, r.dueRaw, r.dueGuess)) + '</td><td>' + br(note.join('\n')) + '</td></tr>';
      }).join('') + '</tbody></table>');
    if (res.changes.length) h.push('<h2>3. 일정 변경</h2><table><thead><tr><th>업무명</th><th>팀원</th><th>이전</th><th>변경</th><th>일수</th><th>기준</th></tr></thead><tbody>' +
      res.changes.map(function (c) { return '<tr><td>' + esc(c.task) + '</td><td>' + esc(who(c.members)) + '</td><td>' + fmt(c.from) + '</td><td>' + fmt(c.to) + '</td><td>' + (c.days > 0 ? '+' : '') + c.days + '</td><td>' + esc(c.basis) + '</td></tr>'; }).join('') + '</tbody></table>');
    if (res.issues.length) h.push('<h2>' + (res.changes.length ? 4 : 3) + '. 주요 이슈</h2><ul>' + res.issues.map(function (i) { return '<li>' + esc(i.text) + ' — ' + esc(i.task) + '(' + esc(i.member) + ')</li>'; }).join('') + '</ul>');
    var n = 3 + (res.changes.length ? 1 : 0) + (res.issues.length ? 1 : 0);
    h.push('<h2>' + n + '. 차주 계획 (' + fmt(res.period.nextFrom) + ' ~ ' + fmt(res.period.nextTo) + ')</h2><table><thead><tr><th>구분</th><th>팀원</th><th>업무명</th><th>차주 계획</th><th>일정/기한</th></tr></thead><tbody>' +
      res.plan.map(function (p) { return '<tr><td>' + esc(p.kind) + '</td><td>' + esc(who(p.members)) + '</td><td>' + esc(p.task) + '</td><td>' + br(joinProg(p.progress, p.members.length > 1)) + '</td><td>' + esc(dueText(p.due, p.dueRaw, p.dueGuess)) + '</td></tr>'; }).join('') + '</tbody></table>');
    h.push('<div class="foot">구분은 지난주 보고서와 비교한 자동 판정입니다. * 표시 날짜는 연도를 기준일 연도로 보충했습니다. 제출 전 내용을 확인해 주세요.</div></body></html>');
    return h.join('');
  }

  /* ---------- AI (선택) ---------- */
  var AI = {
    openai: { model: 'gpt-4o-mini', url: 'https://api.openai.com/v1/chat/completions' },
    anthropic: { model: 'claude-haiku-5-5', url: 'https://api.anthropic.com/v1/messages' }
  };
  function aiPrompt(res, dr) {
    dr = dr || draft(res);
    var system = '당신은 팀장에게 올릴 주간업무보고의 「핵심 추진사항 요약」 문장을 다듬는 편집자입니다. ' +
      '주어진 사실만 쓰고 숫자·날짜·업무명·담당자를 바꾸거나 새로 만들지 마세요. ' +
      '보고서 문체(~함, ~예정, ~필요)로 한 줄에 한 항목, 5~7줄, 각 줄은 「- 」로 시작합니다. 머리말·맺음말 없이 줄만 출력하세요.';
    var facts = dr.lines.map(function (l) { return '- ' + l; }).join('\n') + '\n\n[업무별]\n' +
      res.rows.map(function (r) { return '- [' + r.label + '] ' + r.task + ' (' + who(r.members) + ') ' + joinProg(r.progress, false) + (r.reasons.length ? ' / ' + r.reasons.join(', ') : ''); }).join('\n');
    return { system: system, user: '다음 규칙 기반 초안을 다듬어 주세요.\n\n' + facts };
  }
  function aiRequest(provider, key, prompt) {
    var p = AI[provider];
    if (!p) throw new Error('알 수 없는 제공자: ' + provider);
    if (provider === 'openai') {
      return { url: p.url, init: { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({ model: p.model, temperature: 0.2, messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }] }) } };
    }
    return { url: p.url, init: { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: p.model, max_tokens: 1024, system: prompt.system, messages: [{ role: 'user', content: prompt.user }] }) } };
  }
  // 응답에서 줄만 뽑는다
  function aiLines(provider, json) {
    var t = '';
    if (provider === 'openai') t = json && json.choices && json.choices[0] && json.choices[0].message ? json.choices[0].message.content : '';
    else t = json && json.content ? json.content.filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('\n') : '';
    return String(t || '').split(/\r?\n/).map(function (l) { return l.replace(/^\s*[-*•·]\s*|^\s*\d+[.)]\s*/, '').trim(); }).filter(Boolean);
  }

  /* ---------- 파일·시트 나누기 ---------- */
  var NOT_NAME = ['업무일지', '주간보고', '주간업무', '보고서', '일지', '업무', '금주', '차주', '지난주', '전주', '시트', '양식', '예제', '계획', '실적', '현황'];
  // 파일 이름·시트 이름에서 팀원 이름(한글 2~4자)을 짐작한다. 「업무일지_김민준.xlsx」 → 김민준
  function guessMember(name) {
    var t = String(name || '').replace(/\.[a-z0-9]+$/i, '').replace(/[\d\s._\-()\[\]]+$/g, '');
    var m = t.match(/(?:^|[_\-\s.])([가-힣]{2,4})$/);
    if (!m || NOT_NAME.some(function (w) { return m[1].indexOf(w) >= 0 || w.indexOf(m[1]) >= 0; })) return '';
    return m[1];
  }
  // 통합문서의 시트를 어디에 쓸지 정한다.
  //   target='cur' : 「지난주·전주」 시트는 지난주 보고서로, 「금주」「차주」 시트는 그 구분으로, 그 밖은 구분 열을 따른다.
  //   target='last': 이 도구가 내보낸 「다음주_지난주용」 시트가 있으면 그것만, 없으면 「지난주」 이름 시트, 그것도 없으면 전부.
  //   요약·안내 시트는 건너뛴다.
  var SKIP_SHEET = /요약|안내|readme|설명|보고서요약|일정변경|주요이슈|빠진업무|업무별현황|차주계획$/i;
  function routeSheets(names, target) {
    var nn = names.map(function (n) { return hnorm(n); });
    if (target === 'last') {
      var own = names.filter(function (n, i) { return nn[i] === hnorm('다음주_지난주용'); });
      var lw = names.filter(function (n, i) { return /지난주|전주/.test(nn[i]); });
      var use = own.length ? own : lw.length ? lw : names.filter(function (n) { return !SKIP_SHEET.test(hnorm(n)); });
      return names.map(function (n) {
        var w = own.indexOf(n) >= 0 ? '' : parseWeek(n);
        return { name: n, role: use.indexOf(n) >= 0 ? 'last' : 'skip', week: w === 'this' || w === 'next' ? w : '', member: guessMember(n) };
      });
    }
    return names.map(function (n, i) {
      if (/지난주|전주/.test(nn[i]) && !/지난주용/.test(nn[i])) return { name: n, role: 'last', week: '', member: '' };
      if (SKIP_SHEET.test(nn[i]) || /지난주용/.test(nn[i])) return { name: n, role: 'skip', week: '', member: '' };
      var w = parseWeek(n);
      return { name: n, role: 'cur', week: w === 'this' || w === 'next' ? w : '', member: guessMember(n) };
    });
  }

  /* ---------- 예제 (가짜 팀원 5명 · 실제 사내 데이터가 아닙니다) ---------- */
  function sample() {
    var R = function (a) { return { 구분: a[0], 팀원: a[1], 업무명: a[2], 추진현황: a[3], '일정/기한': a[4], 상태: a[5], 이슈: a[6] || '' }; };
    var last = [
      ['금주', '김민준', '울산공장 견학 일정조율', '협력사 3곳 견학 희망일 접수', '11/6', '진행중'],
      ['금주', '김민준', '인천 견학 실적 집계(10월)', '10월 견학 12회·방문객 248명 집계', '10/30', '완료'],
      ['금주', '이서연', '기념품 입고 정리', '텀블러 200개 입고 대기', '11/4', '진행중', '납품 업체 입고일 미확정'],
      ['금주', '이서연', '10월 기념품 불출 대장 정리', '불출 내역 엑셀 정리 중', '10/31', '진행중'],
      ['금주', '박지훈', '11월 임원 간담회 준비', '장소 후보 2곳 섭외', '11/13', '진행중'],
      ['금주', '최유진', '하반기 보안교육 실시', '교육자료 초안 작성', '11/7', '진행중'],
      ['금주', '정하늘', '업무차량 정기점검', '3대 중 1대 점검 완료', '11/5', '진행중'],
      ['금주', '정하늘', '사무실 이전 견적 비교', '견적 2건 접수', '11/20', '진행중'],
      ['차주', '김민준', '울산공장 견학 일정조율', '견학 일정 확정 통보', '11/6', '계획'],
      ['차주', '이서연', '기념품 입고 정리', '입고 검수', '11/4', '계획'],
      ['차주', '박지훈', '11월 임원 간담회 준비', '장소 확정', '11/13', '계획'],
      ['차주', '최유진', '하반기 보안교육 실시', '교육 공지', '11/7', '계획'],
      ['차주', '정하늘', '업무차량 정기점검', '나머지 2대 점검', '11/5', '계획']
    ].map(R);
    var cur = [
      ['금주', '김민준', '울산 공장견학 일정 조율', '협력사 3곳 중 2곳 일정 확정, 1곳 회신 대기', '11/13', '진행중', '1곳 담당자 회신 지연'],
      ['금주', '김민준', '견학 안내 문구 정비(주차·준비물)', '자주 묻는 질문 초안 15문항 작성', '11/12', '진행중'],
      ['금주', '이서연', '기념품 입고 정리', '텀블러 200개 입고·검수 완료', '11/4', '완료'],
      ['금주', '이서연', '기념품 재고 실사', '품목 18종 중 12종 실사', '11/5', '진행중', '일부 품목 장부와 수량 불일치'],
      ['금주', '박지훈', '임원간담회 준비(11월)', '장소 확정, 참석자 명단 취합 중', '11/13', '진행중'],
      ['금주', '정하늘', '11월 임원간담회 준비', '참석자 차량 배차 계획 작성', '11/13', '진행중'],
      ['금주', '최유진', '하반기 보안교육 실시', '교육 공지 완료, 11/7 시행 예정', '11/7', '진행중'],
      ['금주', '최유진', '개인정보 처리방침 점검', '부서별 체크리스트 작성', '11/20', '진행중'],
      ['금주', '정하늘', '업무차량 정기점검', '3대 점검 완료', '11/5', '완료'],
      ['금주', '정하늘', '사무실 이전 견적 비교', '견적 3건 비교표 작성', '11/27', '진행중', '업체 1곳 현장실사 일정 연기'],
      ['차주', '김민준', '울산 공장견학 일정 조율', '남은 1곳 확정, 방문객 명단 접수', '11/13', ''],
      ['차주', '김민준', '11월 인천·울산 견학 실적 집계', '사업장 통합 실적표 작성', '11/30', ''],
      ['차주', '이서연', '기념품 재고 실사', '수량 불일치 품목 재확인', '11/10', ''],
      ['차주', '박지훈', '11월 임원 간담회 준비', '간담회 진행(11/13) 및 결과 정리', '11/13', ''],
      ['차주', '최유진', '개인정보 처리방침 점검', '부서별 점검 결과 취합', '11/20', ''],
      ['차주', '정하늘', '사무실 이전 견적 비교', '현장실사 후 업체 선정', '11/27', '']
    ].map(R);
    return { ref: '2026-11-06', current: cur, last: last };
  }

  var api = { parseDate: parseDate, toDate: toDate, fmt: fmt, md: md, monday: monday, defaultRef: defaultRef,
    parseText: parseText, normalize: normalize, taskKey: taskKey, similarity: similarity, cluster: cluster, match: match,
    isDone: isDone, analyze: analyze, draft: draft, sheets: sheets, toLastWeek: toLastWeek, saveObject: saveObject, fromSaved: fromSaved,
    printHtml: printHtml, guessMember: guessMember, routeSheets: routeSheets, aiPrompt: aiPrompt, aiRequest: aiRequest, aiLines: aiLines, sample: sample,
    ALIASES: ALIASES, CAT: CAT, HEAD: HEAD, AI: AI, SAVE_KIND: SAVE_KIND, CLUSTER_TH: CLUSTER_TH, MATCH_TH: MATCH_TH };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Report = api;
})(this);
