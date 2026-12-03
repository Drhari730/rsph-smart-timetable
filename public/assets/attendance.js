/* ===========================================================================
   Class Attendance — CR app (/attendance)
   =========================================================================== */
(function () {
'use strict';

var api = ATT.api, esc = ATT.esc;
var S = { me: null, students: [], date: null, day: null, tab: 'mark', pending: null };

function $(id) { return document.getElementById(id); }
function toast(msg, isErr) {
  var el = $('toast');
  el.textContent = msg; el.className = 'toast ' + (isErr ? 'err' : 'ok'); el.style.display = 'block';
  clearTimeout(toast._t); toast._t = setTimeout(function () { el.style.display = 'none'; }, 3200);
}
function fail(e) {
  if (e && e.status === 401) { showLogin(); return; }
  toast(e && e.message || 'Something went wrong.', true);
}
function addDays(iso, n) {
  var p = iso.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n));
  return d.toISOString().slice(0, 10);
}
function activeStudents() { return S.students.filter(function (s) { return s.active; }); }

/* =========================================================================
   SIGN IN
   ========================================================================= */
function showLogin(msg) {
  $('app').style.display = 'none';
  $('login').style.display = 'block';
  $('l-err').textContent = msg || '';
  api('GET', '/api/attendance/batches').then(function (list) {
    if (!Array.isArray(list) || !list.length) {
      $('l-err').textContent = 'No MPH batch is set up for attendance yet. Ask the programme office.';
      return;
    }
    $('l-batch').innerHTML = list.map(function (b) {
      return '<option value="' + esc(b.id) + '"' + (b.hasPin ? '' : ' disabled') + '>' + esc(b.label) +
        (b.hasPin ? '' : ' — not open yet') + '</option>';
    }).join('');
    var firstOpen = list.filter(function (b) { return b.hasPin; })[0];
    if (firstOpen) $('l-batch').value = firstOpen.id;
    if (!firstOpen && !msg) $('l-err').textContent = 'Attendance sign-in has not been switched on for any batch yet. The programme office sets the PIN in Admin → Attendance.';
    try { var n = localStorage.getItem('att-name'); if (n) $('l-name').value = n; } catch (e) {}
  }).catch(function (e) {
    $('l-batch').innerHTML = '<option value="">(unavailable)</option>';
    $('l-err').textContent = e.status === 404 ?
      'The attendance service is not running on this server yet — the latest version may still be deploying. Refresh in a few minutes.' :
      'Could not reach the attendance service (' + e.message + '). Refresh in a moment.';
  });
}

$('login-form').addEventListener('submit', function (e) {
  e.preventDefault();
  $('l-err').textContent = '';
  var name = $('l-name').value.trim();
  api('POST', '/api/attendance/cr/login', { batch: $('l-batch').value, name: name, pin: $('l-pin').value })
    .then(function () { try { localStorage.setItem('att-name', name); } catch (e) {} $('l-pin').value = ''; boot(); })
    .catch(function (err) { $('l-err').textContent = err.message; });
});

$('a-logout').addEventListener('click', function () {
  api('POST', '/api/attendance/cr/logout').then(function () { location.reload(); });
});

function boot() {
  api('GET', '/api/attendance/me').then(function (me) {
    S.me = me;
    $('login').style.display = 'none';
    $('app').style.display = 'block';
    $('a-label').textContent = me.label;
    $('a-who').textContent = me.who;
    S.date = S.date || me.today;
    return loadStudents();
  }).then(function () {
    switchTab(S.students.length ? 'mark' : 'students');
    refreshPending();
  }).catch(function (e) {
    // Never leave a blank page: any failure lands on the sign-in card with a reason.
    if (e.status === 401 || e.status === 400) showLogin();
    else if (e.status === 404 && /batch/i.test(e.message)) {
      api('POST', '/api/attendance/cr/logout').catch(function () {});
      showLogin('Your batch is no longer set up. Please sign in again.');
    } else showLogin(e.status === 404 ?
      'The attendance service is not running on this server yet — the latest version may still be deploying.' :
      'Could not load attendance (' + e.message + ').');
  });
}

function loadStudents() {
  return api('GET', '/api/attendance/students').then(function (list) { S.students = list; });
}

/* =========================================================================
   TABS
   ========================================================================= */
$('tabs').addEventListener('click', function (e) {
  var b = e.target.closest('button[data-tab]'); if (b) switchTab(b.getAttribute('data-tab'));
});
function switchTab(t) {
  S.tab = t;
  Array.prototype.forEach.call($('tabs').querySelectorAll('button'), function (b) {
    b.setAttribute('aria-pressed', String(b.getAttribute('data-tab') === t));
  });
  ['mark', 'pending', 'report', 'students'].forEach(function (k) { $('t-' + k).style.display = k === t ? 'block' : 'none'; });
  if (t === 'mark') loadDay();
  if (t === 'pending') renderPending();
  if (t === 'report') renderReport();
  if (t === 'students') renderStudents();
}

/* =========================================================================
   MARK — one day
   ========================================================================= */
function loadDay() {
  var box = $('t-mark');
  box.innerHTML = dateBar() + '<p class="att-empty">Loading classes…</p>';
  wireDateBar();
  api('GET', '/api/attendance/day?date=' + S.date).then(function (d) {
    S.day = d; renderDay();
  }).catch(fail);
}

function dateBar() {
  return '<div class="att-card" style="padding:14px 16px">' +
    '<div class="att-datebar">' +
      '<button class="att-icon-btn" id="d-prev" type="button" aria-label="Previous day">&lsaquo;</button>' +
      '<input type="date" id="d-pick" value="' + S.date + '" max="' + S.me.today + '"/>' +
      '<button class="att-icon-btn" id="d-next" type="button" aria-label="Next day"' + (S.date >= S.me.today ? ' disabled' : '') + '>&rsaquo;</button>' +
      '<button class="btn" id="d-today" type="button">Today</button>' +
    '</div>' +
    '<div class="att-dayname">' + ATT.fmtDate(S.date, true) + '</div></div>';
}
function wireDateBar() {
  $('d-prev').onclick = function () { S.date = addDays(S.date, -1); loadDay(); };
  $('d-next').onclick = function () { if (S.date < S.me.today) { S.date = addDays(S.date, 1); loadDay(); } };
  $('d-today').onclick = function () { S.date = S.me.today; loadDay(); };
  $('d-pick').onchange = function () { if (this.value) { S.date = this.value > S.me.today ? S.me.today : this.value; loadDay(); } };
}

function renderDay() {
  var d = S.day, html = dateBar();
  if (!S.students.length) html += '<div class="att-note warn">Add your class list under <strong>Students</strong> first.</div>';
  if (!d.classes.length) {
    html += '<p class="att-empty">No classes recorded for this day yet. Tap <strong>+ Add class</strong> for each class held.</p>';
  } else {
    html += d.classes.map(function (c, i) {
      var r = c.record, cls = 'todo', state = '<span class="big">—</span>Not recorded';
      if (r && !r.held) { cls = 'off'; state = 'Not held' + (r.note ? '<br/><span style="font-weight:400">' + esc(r.note) + '</span>' : ''); }
      else if (r) {
        var ct = ATT.counts(r);
        cls = 'done';
        state = '<span class="big">' + ct.attended + '/' + ct.total + '</span>' + (ct.pct == null ? '' : ct.pct + '% present');
      }
      var fac = r ? r.faculty : c.faculty;
      var topic = r && r.topic;
      return '<div class="att-class ' + cls + '" data-i="' + i + '" role="button" tabindex="0">' +
        '<div class="main"><span class="time">' + esc(ATT.timeRange(r && r.start_time ? r : c)) + (r && r.room ? ' · ' + esc(r.room) : '') + '</span>' +
        '<span class="title">' + esc(r ? r.course_title : c.course_title) + '</span>' +
        '<span class="meta">' + esc([r ? r.course_code : c.course_code, fac || 'Faculty not set'].filter(Boolean).join(' · ')) +
        (topic ? '<br/>Topic: ' + esc(topic) : '') + '</span></div>' +
        '<div class="state">' + state + '</div></div>';
    }).join('');
  }
  html += '<div class="att-actions">' +
    '<button class="btn primary" id="d-extra" type="button">+ Add class</button>' +
    '</div>';

  $('t-mark').innerHTML = html;
  wireDateBar();
  Array.prototype.forEach.call(document.querySelectorAll('.att-class'), function (el) {
    var open = function () { openSheet(S.day.classes[+el.getAttribute('data-i')]); };
    el.addEventListener('click', open);
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
  $('d-extra').onclick = function () { openSheet(null); };
  if ($('d-holiday')) $('d-holiday').onclick = function () {
    var why = prompt('Mark every unrecorded class on ' + ATT.fmtDate(S.date, true) + ' as not held.\n\nReason (e.g. Holiday, Exam, Field visit):', 'Holiday');
    if (why === null) return;
    api('POST', '/api/attendance/holiday', { date: S.date, note: why }).then(function (r) {
      toast(r.marked + ' class' + (r.marked === 1 ? '' : 'es') + ' marked as not held.');
      loadDay(); refreshPending();
    }).catch(fail);
  };
}

/* =========================================================================
   MARKING SHEET
   ========================================================================= */
function openSheet(c) {
  if (!S.students.length) { toast('Add your class list under Students first.', true); switchTab('students'); return; }
  var r = c && c.record;
  var base = Object.assign({}, c || {}, r || {});
  if (c && r && !r.start_time) { base.start_time = c.start_time; base.end_time = c.end_time; }
  var marks = {};
  var roster = S.students.filter(function (s) { return s.active || (r && r.marks[s.id]); });
  roster.forEach(function (s) { marks[s.id] = r && r.held ? (r.marks[s.id] || 'P') : 'P'; });
  var held = r ? r.held : true;

  // an earlier held class today whose marks can be copied (students rarely change between periods)
  var prev = null;
  S.day.classes.forEach(function (o) {
    if (o === c || !o.record || !o.record.held || !Object.keys(o.record.marks).length) return;
    if (!c || !c.start_time || (o.record.start_time || '') < c.start_time) prev = o.record;
  });

  var ov = document.createElement('div');
  ov.className = 'att-overlay';
  ov.innerHTML =
    '<div class="att-sheet" role="dialog" aria-modal="true">' +
    '<div class="att-sheet-head"><div><h3>' + (c ? esc(base.course_title) : 'New class') + '</h3>' +
      '<div class="sub">' + ATT.fmtDate(S.date, true) + (c ? ' · ' + esc(ATT.timeRange(base)) : '') + '</div></div>' +
      '<button class="att-close" type="button" aria-label="Close">&times;</button></div>' +
    '<div class="att-sheet-body">' +
      '<div class="att-held"><button type="button" class="yes" data-h="1">Class held</button><button type="button" class="no" data-h="0">Not held</button></div>' +
      '<label>Class / subject<input id="f-title" list="f-titles" value="' + esc(base.course_title || '') + '" placeholder="Pick or type, e.g. Epidemiology, Seminar"/></label>' +
      '<datalist id="f-titles">' + classSuggestions().map(function (t) { return '<option value="' + esc(t) + '"></option>'; }).join('') + '</datalist>' +
      '<div class="att-grid3">' +
        '<label>Faculty<input id="f-fac" value="' + esc(base.faculty || '') + '" placeholder="Who took the class"/></label>' +
        '<label>Start<input id="f-start" type="time" value="' + esc(base.start_time || '') + '"/></label>' +
        '<label>End<input id="f-end" type="time" value="' + esc(base.end_time || '') + '"/></label>' +
      '</div>' +
      '<label>Room<input id="f-room" list="f-rooms" value="' + esc(base.room || '') + '" placeholder="e.g. Community Medicine Demo room 1"/></label>' +
      '<datalist id="f-rooms">' + roomSuggestions().map(function (t) { return '<option value="' + esc(t) + '"></option>'; }).join('') + '</datalist>' +
      '<div id="f-heldbox">' +
        '<label>Topic covered <span style="text-transform:none;font-weight:400">(optional)</span><input id="f-topic" value="' + esc((r && r.topic) || '') + '" placeholder="e.g. Unit 2 – Demographic transition"/></label>' +
        '<div class="att-quick">' +
          '<button class="mini-btn" type="button" data-q="P">All present</button>' +
          '<button class="mini-btn" type="button" data-q="A">All absent</button>' +
          (prev ? '<button class="mini-btn" type="button" data-q="copy">Same as ' + esc(prev.course_code || prev.course_title) + ' class</button>' : '') +
        '</div>' +
        '<label>Quick absent entry <span style="text-transform:none;font-weight:400">— roll numbers or names, separated by commas</span>' +
          '<input id="f-absent" placeholder="e.g. 07, 12, Ravi"/></label>' +
        '<div class="att-count" id="f-count"></div>' +
        '<ul class="att-roster" id="f-roster"></ul>' +
      '</div>' +
      '<div id="f-notbox" style="display:none"><label>Reason<input id="f-note" value="' + esc((r && !r.held && r.note) || '') + '" placeholder="e.g. Faculty on leave, holiday"/></label></div>' +
    '</div>' +
    '<div class="att-sheet-foot">' +
      (r ? '<button class="att-del" type="button" id="f-del">Clear record</button>' : '<span></span>') +
      '<button class="btn primary" type="button" id="f-save">Save attendance</button></div>' +
    '</div>';
  document.body.appendChild(ov);
  document.body.style.overflow = 'hidden';
  var q = function (sel) { return ov.querySelector(sel); };

  function close() { ov.remove(); document.body.style.overflow = ''; }
  q('.att-close').onclick = close;
  ov.addEventListener('click', function (e) { if (e.target === ov) close(); });

  function setHeld(h) {
    held = h;
    Array.prototype.forEach.call(ov.querySelectorAll('.att-held button'), function (b) {
      b.setAttribute('aria-pressed', String((b.getAttribute('data-h') === '1') === h));
    });
    q('#f-heldbox').style.display = h ? 'block' : 'none';
    q('#f-notbox').style.display = h ? 'none' : 'block';
    q('#f-save').textContent = h ? 'Save attendance' : 'Save as not held';
  }
  ov.querySelector('.att-held').onclick = function (e) {
    var b = e.target.closest('button'); if (b) setHeld(b.getAttribute('data-h') === '1');
  };

  function drawRoster() {
    q('#f-roster').innerHTML = roster.map(function (s) {
      var m = marks[s.id];
      return '<li class="' + m + '" data-id="' + s.id + '"><span class="nm">' + esc(s.name) +
        (s.roll_no ? '<small>' + esc(s.roll_no) + '</small>' : '') + '</span>' +
        '<span class="att-pao">' + ['P', 'A', 'OD'].map(function (k) {
          return '<button type="button" data-m="' + k + '" class="' + k + (m === k ? ' on' : '') + '" aria-pressed="' + (m === k) + '">' + k + '</button>';
        }).join('') + '</span></li>';
    }).join('');
    var n = { P: 0, A: 0, OD: 0 };
    roster.forEach(function (s) { n[marks[s.id]]++; });
    q('#f-count').innerHTML = '<span class="p"><b>' + n.P + '</b> present</span><span class="a"><b>' + n.A + '</b> absent</span>' +
      (n.OD ? '<span class="o"><b>' + n.OD + '</b> on duty</span>' : '') +
      '<span>of ' + roster.length + ' · tap a name to flip present/absent</span>';
  }
  q('#f-roster').addEventListener('click', function (e) {
    var li = e.target.closest('li'); if (!li) return;
    var id = li.getAttribute('data-id'), b = e.target.closest('button[data-m]');
    marks[id] = b ? b.getAttribute('data-m') : (marks[id] === 'P' ? 'A' : 'P');
    drawRoster();
  });
  q('.att-quick').onclick = function (e) {
    var b = e.target.closest('button[data-q]'); if (!b) return;
    var k = b.getAttribute('data-q');
    roster.forEach(function (s) { marks[s.id] = k === 'copy' ? (prev.marks[s.id] || 'P') : k; });
    drawRoster();
  };
  q('#f-absent').addEventListener('change', function () {
    var tokens = this.value.split(/[,;\n]+/).map(function (t) { return t.trim().toLowerCase(); }).filter(Boolean);
    var hit = 0, miss = [];
    tokens.forEach(function (t) {
      var found = roster.filter(function (s) {
        var roll = String(s.roll_no || '').toLowerCase();
        return roll === t || (roll && /^\d+$/.test(t) && roll.replace(/^.*?(\d+)$/, '$1').replace(/^0+/, '') === t.replace(/^0+/, '')) ||
          s.name.toLowerCase() === t || s.name.toLowerCase().split(/\s+/)[0] === t;
      });
      if (found.length === 1) { marks[found[0].id] = 'A'; hit++; } else miss.push(t);
    });
    drawRoster();
    toast(hit + ' marked absent' + (miss.length ? ' · not matched: ' + miss.join(', ') : ''), !!miss.length);
  });

  q('#f-save').onclick = function () {
    var title = q('#f-title').value.trim();
    if (!title) { toast('Enter the course title.', true); return; }
    var body = {
      date: S.date, slot_key: c ? c.slot_key : null,
      course_title: title, course_code: base.course_code || null, kind: base.kind || 'lecture',
      faculty: q('#f-fac').value.trim(), start_time: q('#f-start').value, end_time: q('#f-end').value,
      room: q('#f-room').value.trim(),
      held: held, topic: held ? q('#f-topic').value.trim() : null,
      note: held ? null : q('#f-note').value.trim(), marks: held ? marks : {}
    };
    this.disabled = true;
    try { var rs = JSON.parse(localStorage.getItem('att-rooms') || '[]'); if (body.room && rs.indexOf(body.room) < 0) { rs.unshift(body.room); localStorage.setItem('att-rooms', JSON.stringify(rs.slice(0, 8))); } } catch (e) {}
    api('PUT', '/api/attendance/session', body).then(function () {
      close(); toast('Saved.'); loadDay(); refreshPending();
    }).catch(function (e) { q('#f-save').disabled = false; fail(e); });
  };
  if (r) q('#f-del').onclick = function () {
    if (!confirm('Clear this class record? Attendance marked for it will be removed.')) return;
    api('DELETE', '/api/attendance/session/' + r.id).then(function () {
      close(); toast('Record cleared.'); loadDay(); refreshPending();
    }).catch(fail);
  };

  setHeld(held);
  drawRoster();
  q(c ? '#f-fac' : '#f-title').focus();
}

/* Suggestions so the CR mostly picks instead of typing: this programme's
   courses plus the usual academic activities, and rooms used before. */
function classSuggestions() {
  var out = [];
  (RSPH.courses || []).forEach(function (c) { if (c.prog === 'mph') out.push(TT.plain(c.title)); });
  ['Seminar', 'Seminar / Article Discussion', 'Group Discussion', 'Journal Club', 'Guest Lecture', 'Case-based Discussion',
   'Hands-on Exercises', 'Brainstorming Session', 'Mentor–Mentee Meeting', 'Public Health Lecture Series', 'Remedial Classes']
    .forEach(function (t) { out.push(t); });
  return out.filter(function (t, i) { return out.indexOf(t) === i; });
}
function roomSuggestions() {
  var out = ['Community Medicine Demo room 1'];
  ((S.day && S.day.classes) || []).forEach(function (c) { if (c.record && c.record.room && out.indexOf(c.record.room) < 0) out.push(c.record.room); });
  try { (JSON.parse(localStorage.getItem('att-rooms') || '[]')).forEach(function (r) { if (out.indexOf(r) < 0) out.push(r); }); } catch (e) {}
  return out;
}

/* =========================================================================
   PENDING
   ========================================================================= */
function refreshPending() {
  return api('GET', '/api/attendance/pending').then(function (p) {
    S.pending = p;
    var b = $('pend-badge');
    b.style.display = p.total ? 'inline-block' : 'none';
    b.textContent = p.total > 99 ? '99+' : p.total;
    if (S.tab === 'pending') renderPending();
  }).catch(function () {});
}

function renderPending() {
  var p = S.pending, box = $('t-pending');
  if (!p) { box.innerHTML = '<p class="att-empty">Loading…</p>'; refreshPending(); return; }
  if (!p.total) {
    box.innerHTML = '<div class="att-card"><h2>All caught up</h2><p style="margin:0;font-size:14px">Every timetabled class since ' +
      ATT.fmtDate(p.from) + ' has been recorded.</p></div>';
    return;
  }
  box.innerHTML = '<div class="att-note warn"><strong>' + p.total + '</strong> timetabled class' + (p.total === 1 ? '' : 'es') +
    ' since ' + ATT.fmtDate(p.from) + ' still need recording, across ' + p.days.length + ' day' + (p.days.length === 1 ? '' : 's') +
    '. Tap a day to fill it in, or mark it as a holiday there.</div>' +
    p.days.map(function (d) {
      return '<div class="att-pend" data-d="' + d.date + '" role="button" tabindex="0"><div><strong>' + ATT.fmtDate(d.date, true) + '</strong>' +
        '<div class="miss">' + d.missing.map(esc).join(' · ') + '</div></div>' +
        '<span class="n">' + d.missing.length + ' of ' + d.planned + ' &rsaquo;</span></div>';
    }).join('');
  Array.prototype.forEach.call(box.querySelectorAll('.att-pend'), function (el) {
    el.onclick = function () { S.date = el.getAttribute('data-d'); switchTab('mark'); };
  });
}

/* =========================================================================
   REPORT (read-only, same numbers the admin sees)
   ========================================================================= */
var R = { from: null, to: null, course: '', data: null };
function renderReport() {
  R.from = R.from || S.me.trackFrom || S.me.start || S.me.today;
  R.to = R.to || S.me.today;
  var box = $('t-report');
  box.innerHTML = '<p class="att-empty">Loading…</p>';
  api('GET', '/api/attendance/report?from=' + R.from + '&to=' + R.to).then(function (rep) {
    R.data = rep;
    var st = ATT.compute(rep, { course: R.course });
    box.innerHTML =
      '<div class="att-card"><div class="att-grid3" style="align-items:end">' +
        '<label>From<input type="date" id="r-from" value="' + R.from + '"/></label>' +
        '<label>To<input type="date" id="r-to" value="' + R.to + '" max="' + S.me.today + '"/></label>' +
        '<label>Course<select id="r-course"><option value="">All courses</option>' +
          st.courses.map(function (c) { return '<option value="' + esc(c.key) + '"' + (c.key === R.course ? ' selected' : '') + '>' + esc((c.code ? c.code + ' · ' : '') + c.title) + '</option>'; }).join('') +
        '</select></label></div>' +
        '<button class="btn primary" id="r-xlsx" type="button">Download Excel</button></div>' +
      '<div class="att-kpis">' +
        kpi(st.held, 'Classes held', st.notHeld ? st.notHeld + ' not held' : '') +
        kpi(st.avg == null ? '—' : st.avg + '%', 'Average attendance', '', true) +
        kpi(st.below.length, 'Below ' + ATT.THRESHOLD + '%', st.below.length ? 'need attention' : 'none') +
        kpi(activeStudents().length, 'Students', '') +
      '</div>' + ATT.studentTable(st, { course: R.course });
    $('r-from').onchange = function () { R.from = this.value; renderReport(); };
    $('r-to').onchange = function () { R.to = this.value; renderReport(); };
    $('r-course').onchange = function () { R.course = this.value; renderReport(); };
    $('r-xlsx').onclick = function () { ATT.downloadExcel(R.data, { course: R.course }); };
  }).catch(fail);
}
function kpi(v, label, sub, hi) {
  return '<div class="stat-card' + (hi ? ' highlight' : '') + '"><span class="stat-num">' + v + '</span>' +
    '<span class="stat-label">' + label + '</span>' + (sub ? '<div class="stat-sub">' + sub + '</div>' : '') + '</div>';
}

/* =========================================================================
   STUDENTS
   ========================================================================= */
function renderStudents() {
  var list = S.students;
  $('t-students').innerHTML =
    '<div class="att-card"><h2>Add students</h2>' +
      '<p style="font-size:13.5px;margin:0 0 10px">Paste the class list — one student per line. Optionally put the roll / register number first, e.g. <code>24MPH07, Priya S</code>. Names already on the list are skipped.</p>' +
      '<label>Class list<textarea id="s-paste" rows="6" placeholder="24MPH01, Anitha R&#10;24MPH02, Bharath K&#10;…"></textarea></label>' +
      '<button class="btn primary" id="s-add" type="button">Add to list</button></div>' +
    '<div class="att-card"><h2>Class list (' + list.filter(function (s) { return s.active; }).length + ')</h2>' +
      (list.length ? '<div class="att-scroll"><table class="data-table"><thead><tr><th>#</th><th>Roll no.</th><th>Name</th><th></th></tr></thead><tbody>' +
        list.map(function (s, i) {
          return '<tr' + (s.active ? '' : ' style="opacity:.55"') + '><td>' + (i + 1) + '</td><td>' + esc(s.roll_no || '') + '</td><td><strong style="color:var(--indigo)">' +
            esc(s.name) + '</strong>' + (s.active ? '' : ' <span class="pill mute">left</span>') + '</td>' +
            '<td class="row-actions" style="text-align:right"><button class="mini-btn" data-edit="' + s.id + '">Edit</button> ' +
            (s.active ? '<button class="mini-btn danger" data-del="' + s.id + '">Remove</button>' : '<button class="mini-btn" data-back="' + s.id + '">Restore</button>') + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<p class="att-empty">No students yet.</p>') +
    '</div>';

  $('s-add').onclick = function () {
    var text = $('s-paste').value;
    if (!text.trim()) return;
    api('POST', '/api/attendance/students', { text: text }).then(function (r) {
      toast(r.added + ' student' + (r.added === 1 ? '' : 's') + ' added.');
      return loadStudents();
    }).then(renderStudents).catch(fail);
  };
  $('t-students').querySelector('.att-card:last-child').onclick = function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var id = b.getAttribute('data-edit') || b.getAttribute('data-del') || b.getAttribute('data-back');
    var s = S.students.filter(function (x) { return String(x.id) === id; })[0];
    if (!s) return;
    var p;
    if (b.hasAttribute('data-edit')) {
      var name = prompt('Student name', s.name); if (name === null) return;
      var roll = prompt('Roll / register number (optional)', s.roll_no || ''); if (roll === null) return;
      p = api('PUT', '/api/attendance/students/' + id, { name: name, roll_no: roll, active: s.active });
    } else if (b.hasAttribute('data-back')) {
      p = api('PUT', '/api/attendance/students/' + id, { name: s.name, roll_no: s.roll_no, active: true });
    } else {
      if (!confirm('Remove ' + s.name + ' from the class list? Their past attendance is kept.')) return;
      p = api('DELETE', '/api/attendance/students/' + id);
    }
    p.then(loadStudents).then(renderStudents).catch(fail);
  };
}

/* =========================================================================
   START
   ========================================================================= */
/* The CR page stands alone: just the school logo, no links to the timetable,
   course pages or admin. */
(function () {
  var h = document.getElementById('site-header');
  if (h) h.outerHTML = '<header class="site-header"><div class="bar"><span class="brand">' +
    '<img src="/assets/rsph_logo.svg" alt="Ramaiah School of Public Health"/>' +
    '<span class="brand-text">Class Attendance<br/>MPH</span></span></div><div class="header-rule"></div></header>';
  var f = document.getElementById('site-footer');
  if (f) f.remove();
})();
boot();

})();
