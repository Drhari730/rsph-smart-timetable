/* ===========================================================================
   Admin → Attendance dashboard. Reads the same data the CRs record at
   /attendance; nothing to sync — both sides use the same database.
   =========================================================================== */
(function () {
'use strict';

var api = ATT.api, esc = ATT.esc;
var A = { batches: null, batch: null, from: null, to: null, course: '', view: 'students', report: null, pending: null };

function today() { return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10); }
function q(path) { return path + (path.indexOf('?') < 0 ? '?' : '&') + 'batch=' + encodeURIComponent(A.batch.id); }
function sec() { return document.getElementById('sec-attendance'); }
function toast(msg, isErr) {
  var el = document.getElementById('toast');
  el.textContent = msg; el.className = 'toast ' + (isErr ? 'err' : 'ok'); el.style.display = 'block';
  clearTimeout(toast._t); toast._t = setTimeout(function () { el.style.display = 'none'; }, 3200);
}

function render() {
  sec().innerHTML = '<p class="att-empty">Loading attendance…</p>';
  api('GET', '/api/attendance/admin/batches').then(function (list) {
    A.batches = list;
    if (!list.length) {
      sec().innerHTML = '<div class="admin-card"><h2>Attendance</h2><p>No MPH timetable exists yet. Add one under Timetables first.</p></div>';
      return;
    }
    var keep = A.batch && list.filter(function (b) { return b.id === A.batch.id; })[0];
    A.batch = keep || list[list.length - 1];
    load();
  }).catch(function (e) { sec().innerHTML = '<div class="admin-card"><p class="form-error">' + esc(e.message) + '</p></div>'; });
}

function load() {
  var b = A.batch;
  A.from = A.from || b.track_from || b.start || today();
  A.to = A.to || today();
  Promise.all([
    api('GET', q('/api/attendance/report?from=' + A.from + '&to=' + A.to)),
    api('GET', q('/api/attendance/pending'))
  ]).then(function (r) {
    A.report = r[0]; A.pending = r[1]; draw();
  }).catch(function (e) { toast(e.message, true); });
}

function kpi(v, label, sub, hi) {
  return '<div class="stat-card' + (hi ? ' highlight' : '') + '"><span class="stat-num">' + v + '</span>' +
    '<span class="stat-label">' + label + '</span>' + (sub ? '<div class="stat-sub">' + sub + '</div>' : '') + '</div>';
}

function draw() {
  var b = A.batch, st = ATT.compute(A.report, { course: A.course });
  var html =
    '<div class="page-title-bar" style="border-bottom:none;padding-bottom:0">' +
      '<span class="eyebrow smallcaps">Recorded by class representatives</span>' +
      '<h1 style="font-size:22px;margin:6px 0">Attendance dashboard</h1>' +
      '<p style="font-size:13.5px">CRs mark attendance at <a href="/attendance" target="_blank" style="text-decoration:underline">' +
      esc(location.host) + '/attendance</a>; it lands here instantly. Last update: ' +
      (b.last_update ? new Date(b.last_update).toLocaleString('en-IN') : 'nothing recorded yet') + '.</p></div>' +

    '<div class="controls" style="margin-bottom:14px">' +
      '<div class="control-group"><label>Batch</label><div class="seg" id="aa-batch">' +
        A.batches.map(function (x) {
          return '<button type="button" data-b="' + esc(x.id) + '" aria-pressed="' + (x.id === b.id) + '">MPH Sem ' + x.sem + '</button>';
        }).join('') + '</div></div>' +
      '<div class="control-group"><label>From</label><input class="ctrl-input" style="min-width:0" type="date" id="aa-from" value="' + A.from + '"/></div>' +
      '<div class="control-group"><label>To</label><input class="ctrl-input" style="min-width:0" type="date" id="aa-to" value="' + A.to + '"/></div>' +
      '<div class="control-group"><label>Course</label><select class="ctrl-input" id="aa-course"><option value="">All courses</option>' +
        st.courses.map(function (c) {
          return '<option value="' + esc(c.key) + '"' + (c.key === A.course ? ' selected' : '') + '>' + esc((c.code ? c.code + ' · ' : '') + c.title) + '</option>';
        }).join('') + '</select></div>' +
      '<div class="ctrl-actions"><button class="btn primary" id="aa-xlsx" type="button">&#8681; Download Excel</button></div>' +
    '</div>' +

    '<div class="att-kpis">' +
      kpi(st.held, 'Classes held', st.notHeld ? st.notHeld + ' not held / cancelled' : ATT.fmtShort(A.from) + ' – ' + ATT.fmtShort(A.to)) +
      kpi(st.avg == null ? '—' : st.avg + '%', 'Average attendance', b.students + ' students on roll', true) +
      kpi(st.below.length, 'Below ' + ATT.THRESHOLD + '%', st.below.length ? st.below.slice(0, 3).map(function (s) { return esc(s.name.split(' ')[0]); }).join(', ') + (st.below.length > 3 ? '…' : '') : 'everyone eligible') +
      kpi(A.pending.total, 'Unrecorded classes', A.pending.total ? 'since ' + ATT.fmtShort(A.pending.from) : 'all caught up') +
    '</div>' +

    '<div class="seg att-subtabs" id="aa-view" style="display:inline-flex">' +
      [['students', 'Student-wise'], ['courses', 'Course & faculty'], ['classes', 'Class log'], ['pending', 'Pending'], ['setup', 'Roster & CR access']]
        .map(function (v) { return '<button type="button" data-v="' + v[0] + '" aria-pressed="' + (A.view === v[0]) + '">' + v[1] + '</button>'; }).join('') +
    '</div>' +
    '<div class="admin-card" id="aa-body"></div>';

  sec().innerHTML = html;
  body(st);

  document.getElementById('aa-batch').onclick = function (e) {
    var x = e.target.closest('button[data-b]'); if (!x) return;
    A.batch = A.batches.filter(function (y) { return y.id === x.getAttribute('data-b'); })[0];
    A.from = null; A.to = null; A.course = ''; load();
  };
  document.getElementById('aa-from').onchange = function () { A.from = this.value; load(); };
  document.getElementById('aa-to').onchange = function () { A.to = this.value; load(); };
  document.getElementById('aa-course').onchange = function () { A.course = this.value; draw(); };
  document.getElementById('aa-xlsx').onclick = function () {
    var btn = this; btn.disabled = true;
    ATT.downloadExcel(A.report, { course: A.course }).then(function () { btn.disabled = false; }, function () { btn.disabled = false; });
  };
  document.getElementById('aa-view').onclick = function (e) {
    var x = e.target.closest('button[data-v]'); if (!x) return;
    A.view = x.getAttribute('data-v'); draw();
  };
}

function body(st) {
  var el = document.getElementById('aa-body');
  if (A.view === 'students') {
    el.innerHTML = '<h2>Student-wise attendance</h2>' +
      '<p style="font-size:13px;color:var(--ink-soft);margin:-6px 0 14px">Lowest first. Present + On duty count as attended; only classes that were held are counted. Red bar = below ' + ATT.THRESHOLD + '%.</p>' +
      ATT.studentTable(st, { course: A.course, sortByPct: true });
  }
  if (A.view === 'courses') {
    var held = st.sessions.filter(function (s) { return s.held; });
    var rows = st.courses.filter(function (c) { return !A.course || c.key === A.course; }).map(function (c) {
      var list = st.sessions.filter(function (s) { return ATT.courseKey(s) === c.key; });
      var h = list.filter(function (s) { return s.held; });
      var a = 0, t = 0, fac = {};
      h.forEach(function (s) { var ct = ATT.counts(s); a += ct.attended; t += ct.total; if (s.faculty) fac[s.faculty] = (fac[s.faculty] || 0) + 1; });
      var p = t ? Math.round(a / t * 1000) / 10 : null;
      var last = h.length ? h[h.length - 1].date : null;
      return '<tr><td><span class="code">' + esc(c.code || '') + '</span><br/><strong style="color:var(--indigo)">' + esc(c.title) + '</strong></td>' +
        '<td class="att-faculty-list">' + (Object.keys(fac).map(function (f) { return esc(f) + ' <span class="att-dim">×' + fac[f] + '</span>'; }).join('<br/>') || '—') + '</td>' +
        '<td class="num">' + h.length + '</td><td class="num">' + (list.length - h.length || '') + '</td>' +
        '<td>' + bar(p) + ATT.pctPill(p) + '</td><td>' + (last ? ATT.fmtDate(last) : '—') + '</td></tr>';
    }).join('');
    el.innerHTML = '<h2>Course &amp; faculty</h2>' +
      '<div class="att-scroll"><table class="data-table"><thead><tr><th>Course</th><th>Taken by</th><th class="num">Held</th><th class="num">Not held</th><th>Avg attendance</th><th>Last class</th></tr></thead>' +
      '<tbody>' + (rows || '<tr><td colspan="6" class="att-empty">No classes recorded in this range.</td></tr>') + '</tbody></table></div>' +
      '<p style="font-size:12.5px;color:var(--ink-soft);margin:10px 0 0">' + held.length + ' classes held in total.</p>';
  }
  if (A.view === 'classes') {
    var list = st.sessions.slice().reverse();
    el.innerHTML = '<h2>Class log</h2>' + (list.length ?
      '<div class="att-scroll"><table class="data-table"><thead><tr><th>Date</th><th>Class</th><th>Faculty · topic</th><th class="num">Present</th><th>%</th><th>Recorded by</th><th></th></tr></thead><tbody>' +
      list.map(function (s) {
        var c = ATT.counts(s);
        return '<tr' + (s.held ? '' : ' style="opacity:.6"') + '><td style="white-space:nowrap">' + ATT.fmtDate(s.date, true) + '<br/><span class="att-dim" style="font-size:12px">' + esc(ATT.timeRange(s)) + '</span></td>' +
          '<td><span class="code">' + esc(s.course_code || (s.scheduled ? '' : 'EXTRA')) + '</span><br/>' + esc(s.course_title) + '</td>' +
          '<td style="font-size:12.5px">' + esc(s.faculty || '—') + (s.topic ? '<br/><span class="att-dim">' + esc(s.topic) + '</span>' : '') + '</td>' +
          (s.held ? '<td class="num">' + c.attended + ' / ' + c.total + (c.OD ? '<br/><span class="att-dim" style="font-size:11px">incl. ' + c.OD + ' OD</span>' : '') + '</td><td>' + ATT.pctPill(c.pct) + '</td>'
                  : '<td colspan="2"><span class="pill mute">Not held</span> <span class="att-dim" style="font-size:12px">' + esc(s.note || '') + '</span></td>') +
          '<td style="font-size:12px">' + esc(s.marked_by || '') + '<br/><span class="att-dim">' + new Date(s.updated_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) + '</span></td>' +
          '<td><button class="mini-btn danger" data-del="' + s.id + '">Delete</button></td></tr>';
      }).join('') + '</tbody></table></div>' : '<p class="att-empty">No classes recorded in this range.</p>');
    el.onclick = function (e) {
      var x = e.target.closest('button[data-del]'); if (!x) return;
      if (!confirm('Delete this class record and its attendance marks?')) return;
      api('DELETE', q('/api/attendance/session/' + x.getAttribute('data-del'))).then(function () { toast('Deleted.'); load(); })
        .catch(function (err) { toast(err.message, true); });
    };
  } else el.onclick = null;
  if (A.view === 'pending') {
    var p = A.pending;
    el.innerHTML = '<h2>Classes not yet recorded</h2>' + (p.total ?
      '<p style="font-size:13px;color:var(--ink-soft);margin:-6px 0 14px">Timetabled classes since ' + ATT.fmtDate(p.from) +
      ' (tracking start date) that the CR has neither marked nor recorded as not held.</p>' +
      '<div class="att-scroll"><table class="data-table"><thead><tr><th>Date</th><th class="num">Missing</th><th>Classes</th></tr></thead><tbody>' +
      p.days.map(function (d) {
        return '<tr><td style="white-space:nowrap">' + ATT.fmtDate(d.date, true) + '</td><td class="num">' + d.missing.length + ' / ' + d.planned + '</td><td style="font-size:12.5px">' + d.missing.map(esc).join(' · ') + '</td></tr>';
      }).join('') + '</tbody></table></div>' : '<p>Everything since ' + ATT.fmtDate(p.from) + ' has been recorded.</p>');
  }
  if (A.view === 'setup') drawSetup(el);
}

function bar(p) {
  return '<span class="att-bar"><i class="' + (p == null ? '' : ATT.pctClass(p)) + '" style="width:' + (p || 0) + '%"></i></span>';
}

function drawSetup(el) {
  var b = A.batch;
  el.innerHTML =
    '<h2>CR access &mdash; ' + esc(b.label) + '</h2>' +
    '<div class="admin-form"><div class="field-row">' +
      '<div class="field"><label>Class representative<input id="aa-cr" value="' + esc(b.cr_name || '') + '" placeholder="Name of the CR"/></label></div>' +
      '<div class="field"><label>' + (b.has_pin ? 'New PIN (leave blank to keep)' : 'Set a PIN') + '<input id="aa-pin" type="text" autocomplete="off" placeholder="4–32 characters"/></label></div>' +
      '<div class="field"><label>Track attendance from<input id="aa-track" type="date" value="' + esc(b.track_from || '') + '"/></label></div>' +
    '</div>' +
    '<p style="font-size:12.5px;color:var(--ink-soft);margin:0 0 12px">CR sign-in is currently <strong>' + (b.has_pin ? 'ON' : 'OFF') +
      '</strong>. Share the PIN with the CR together with the link <strong>' + esc(location.host) + '/attendance</strong>. ' +
      'Classes before the tracking date are not counted as pending.</p>' +
    '<div class="actions"><button class="btn primary" id="aa-save" type="button">Save</button>' +
      (b.has_pin ? '<button class="btn" id="aa-off" type="button">Turn CR sign-in off</button>' : '') + '</div></div>' +
    '<h2>Class list</h2><div id="aa-roster"><p class="att-empty">Loading…</p></div>' +
    '<div class="admin-form" style="margin-top:14px"><div class="field"><label>Add students &mdash; one per line, optionally <code>Roll no., Name</code>' +
      '<textarea id="aa-paste" rows="5"></textarea></label></div><div class="actions"><button class="btn primary" id="aa-add" type="button">Add to list</button></div></div>';

  function save(body) {
    return api('PUT', '/api/attendance/admin/batches/' + encodeURIComponent(b.id), body).then(function () {
      toast('Saved.'); render();
    }).catch(function (e) { toast(e.message, true); });
  }
  document.getElementById('aa-save').onclick = function () {
    var body = { cr_name: document.getElementById('aa-cr').value, track_from: document.getElementById('aa-track').value || null };
    var pin = document.getElementById('aa-pin').value.trim();
    if (pin) body.pin = pin;
    save(body);
  };
  if (document.getElementById('aa-off')) document.getElementById('aa-off').onclick = function () {
    if (confirm('Turn off CR sign-in for this batch? Anyone signed in will be locked out of marking.')) save({ cr_name: b.cr_name, pin: '' });
  };
  document.getElementById('aa-add').onclick = function () {
    api('POST', q('/api/attendance/students'), { text: document.getElementById('aa-paste').value }).then(function (r) {
      toast(r.added + ' added.'); render();
    }).catch(function (e) { toast(e.message, true); });
  };

  api('GET', q('/api/attendance/students')).then(function (list) {
    document.getElementById('aa-roster').innerHTML = list.length ?
      '<div class="att-scroll"><table class="data-table"><thead><tr><th>#</th><th>Roll no.</th><th>Name</th><th>Status</th><th></th></tr></thead><tbody>' +
      list.map(function (s, i) {
        return '<tr><td>' + (i + 1) + '</td><td>' + esc(s.roll_no || '') + '</td><td>' + esc(s.name) + '</td><td>' +
          (s.active ? '<span class="pill ok">On roll</span>' : '<span class="pill mute">Left</span>') + '</td>' +
          '<td class="row-actions"><button class="edit" data-e="' + s.id + '">Edit</button>' +
          (s.active ? '<button class="del" data-d="' + s.id + '">Remove</button>' : '') + '</td></tr>';
      }).join('') + '</tbody></table></div>' : '<p class="att-empty">No students yet — the CR can paste the list from their phone, or add it below.</p>';
    document.getElementById('aa-roster').onclick = function (e) {
      var x = e.target.closest('button'); if (!x) return;
      var id = x.getAttribute('data-e') || x.getAttribute('data-d');
      var s = list.filter(function (y) { return String(y.id) === id; })[0];
      if (x.hasAttribute('data-e')) {
        var name = prompt('Student name', s.name); if (name === null) return;
        var roll = prompt('Roll / register number', s.roll_no || ''); if (roll === null) return;
        api('PUT', q('/api/attendance/students/' + id), { name: name, roll_no: roll, active: true }).then(render, function (er) { toast(er.message, true); });
      } else if (confirm('Remove ' + s.name + '? Past attendance is kept.')) {
        api('DELETE', q('/api/attendance/students/' + id)).then(render, function (er) { toast(er.message, true); });
      }
    };
  });
}

window.AttAdmin = { render: render };
})();
