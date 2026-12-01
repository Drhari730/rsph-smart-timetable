/* ===========================================================================
   Attendance — shared maths + Excel export.
   Used by the CR app (/attendance) and the admin dashboard (admin.html).
   Everything is computed from one /api/attendance/report payload.

   Rules
     • Only classes marked "held" count.
     • P (present) and OD (on duty / excused) count as attended; A does not.
     • A student is only counted for classes they have a mark in, so someone
       added to the roster mid-term is not penalised for earlier classes.
   =========================================================================== */
(function (global) {
'use strict';

var THRESHOLD = 75;
var DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function parse(iso) { var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
function fmtDate(iso, withDay) {
  if (!iso) return '';
  var d = parse(iso);
  return (withDay ? DAY[d.getDay()] + ', ' : '') + d.getDate() + ' ' + MON[d.getMonth()] + ' ' + d.getFullYear();
}
function fmtShort(iso) { var d = parse(iso); return d.getDate() + ' ' + MON[d.getMonth()]; }
function fmtTime(hm) {
  if (!hm) return '';
  var p = hm.split(':'), h = +p[0], m = p[1];
  return (h % 12 || 12) + ':' + m + (h < 12 ? ' am' : ' pm');
}
function timeRange(s) {
  return s.start_time ? fmtTime(s.start_time) + (s.end_time ? ' – ' + fmtTime(s.end_time) : '') : 'Time not set';
}
function pct(a, t) { return t ? Math.round(a / t * 1000) / 10 : null; }
function courseKey(s) { return s.course_code || s.course_title; }
function counts(s) {
  var c = { P: 0, A: 0, OD: 0, total: 0 };
  Object.keys(s.marks || {}).forEach(function (k) { c[s.marks[k]]++; c.total++; });
  c.attended = c.P + c.OD;
  c.pct = pct(c.attended, c.total);
  return c;
}

/* report → { courses, students, held, notHeld, avg, below } */
function compute(report, opts) {
  opts = opts || {};
  var course = opts.course || '';
  var sessions = report.sessions.filter(function (s) { return !course || courseKey(s) === course; });
  var held = sessions.filter(function (s) { return s.held; });

  var courses = {}, order = [];
  report.sessions.forEach(function (s) {
    var k = courseKey(s);
    if (!courses[k]) { courses[k] = { key: k, code: s.course_code, title: s.course_title, held: 0, faculty: {} }; order.push(k); }
    if (s.held) courses[k].held++;
    if (s.faculty) courses[k].faculty[s.faculty] = true;
  });
  order.sort(function (a, b) { return String(courses[a].title).localeCompare(String(courses[b].title)); });

  var students = report.students.map(function (st) {
    var r = { id: st.id, name: st.name, roll: st.roll_no || '', active: st.active,
              attended: 0, total: 0, absent: 0, od: 0, byCourse: {} };
    held.forEach(function (s) {
      var m = s.marks[st.id];
      if (!m) return;
      var k = courseKey(s);
      var bc = r.byCourse[k] = r.byCourse[k] || { attended: 0, total: 0 };
      bc.total++; r.total++;
      if (m === 'A') r.absent++; else { bc.attended++; r.attended++; }
      if (m === 'OD') r.od++;
    });
    r.pct = pct(r.attended, r.total);
    Object.keys(r.byCourse).forEach(function (k) { r.byCourse[k].pct = pct(r.byCourse[k].attended, r.byCourse[k].total); });
    return r;
  });

  var withData = students.filter(function (s) { return s.total; });
  var sumA = 0, sumT = 0;
  held.forEach(function (s) { var c = counts(s); sumA += c.attended; sumT += c.total; });
  return {
    courses: order.map(function (k) { return courses[k]; }),
    students: students,
    sessions: sessions,
    held: held.length,
    notHeld: sessions.length - held.length,
    avg: pct(sumA, sumT),
    below: withData.filter(function (s) { return s.pct < THRESHOLD; })
  };
}

function pctClass(p) { return p == null ? 'mute' : p >= THRESHOLD ? 'ok' : p >= 65 ? 'warn' : 'alert'; }
function pctPill(p) {
  return '<span class="att-pct ' + pctClass(p) + '">' + (p == null ? '—' : p + '%') + '</span>';
}

/* ---------------------------------------------------------------------------
   Excel workbook (ExcelJS, loaded from cdnjs by the page)
     1. Summary   — one row per student: per-course % and overall %
     2. Register  — student × class grid of P / A / OD
     3. Classes   — log of every class: faculty, topic, present / absent
   --------------------------------------------------------------------------- */
var C = { indigo: 'FF381A6B', wine: 'FF9E2A57', ok: 'FFE4F2EE', okInk: 'FF0F6E5C', warn: 'FFFBEDE2',
          alert: 'FFFBEAE7', alertInk: 'FFC0383A', head: 'FFEFEAF6', grey: 'FFF1EDF1', line: 'FFD9D2DE' };
function fill(argb) { return { type: 'pattern', pattern: 'solid', fgColor: { argb: argb } }; }
function border() { var b = { style: 'thin', color: { argb: C.line } }; return { top: b, left: b, bottom: b, right: b }; }

function titleRows(ws, title, sub, width) {
  ws.mergeCells(1, 1, 1, Math.max(width, 4));
  ws.getCell(1, 1).value = title;
  ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: C.indigo } };
  ws.mergeCells(2, 1, 2, Math.max(width, 4));
  ws.getCell(2, 1).value = sub;
  ws.getCell(2, 1).font = { italic: true, size: 10, color: { argb: 'FF5A6472' } };
  ws.addRow([]);
}
function headRow(ws, values) {
  var r = ws.addRow(values);
  r.eachCell(function (c) {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = fill(C.indigo); c.border = border();
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  r.height = 34;
  return r;
}
function pctCell(c, p) {
  c.value = p == null ? '—' : p / 100;
  if (p != null) c.numFmt = '0.0%';
  c.alignment = { horizontal: 'center' };
  if (p != null) {
    c.fill = fill(p >= THRESHOLD ? C.ok : p >= 65 ? C.warn : C.alert);
    c.font = { bold: true, color: { argb: p >= THRESHOLD ? C.okInk : C.alertInk } };
  }
}

function downloadExcel(report, opts) {
  if (!global.ExcelJS) { alert('The Excel library is still loading — try again in a moment.'); return Promise.resolve(); }
  opts = opts || {};
  var st = compute(report, opts);
  var wb = new global.ExcelJS.Workbook();
  wb.creator = 'RSPH Smart Timetable — Attendance';
  wb.created = new Date();
  var range = fmtDate(report.from) + ' to ' + fmtDate(report.to);
  var focus = opts.course ? ' · ' + (st.courses.filter(function (c) { return c.key === opts.course; })[0] || {}).title : '';
  var sub = 'Ramaiah School of Public Health · ' + range + focus + ' · generated ' + new Date().toLocaleString('en-IN');

  /* 1. Summary */
  var courses = opts.course ? st.courses.filter(function (c) { return c.key === opts.course; }) : st.courses.filter(function (c) { return c.held; });
  var ws = wb.addWorksheet('Summary', { views: [{ state: 'frozen', xSplit: 3, ySplit: 4 }] });
  var width = 3 + courses.length + 5;
  titleRows(ws, report.label + ' — Attendance summary', sub, width);
  headRow(ws, ['#', 'Roll no.', 'Student'].concat(courses.map(function (c) {
    return (c.code ? c.code + '\n' : '') + c.title + '\n(' + c.held + ' held)';
  })).concat(['Classes', 'Attended', 'Absent', 'Overall %', 'Status']));
  st.students.forEach(function (s, i) {
    var row = ws.addRow([i + 1, s.roll, s.name + (s.active ? '' : ' (left)')]);
    courses.forEach(function (c, j) {
      var bc = s.byCourse[c.key];
      pctCell(row.getCell(4 + j), bc ? bc.pct : null);
    });
    var base = 4 + courses.length;
    row.getCell(base).value = s.total;
    row.getCell(base + 1).value = s.attended;
    row.getCell(base + 2).value = s.absent;
    pctCell(row.getCell(base + 3), s.pct);
    var status = row.getCell(base + 4);
    status.value = s.pct == null ? 'No classes' : s.pct >= THRESHOLD ? 'Eligible' : 'Shortage (< ' + THRESHOLD + '%)';
    status.font = { bold: true, color: { argb: s.pct != null && s.pct < THRESHOLD ? C.alertInk : C.okInk } };
    row.eachCell(function (c) { c.border = border(); });
  });
  ws.addRow([]);
  var note = ws.addRow(['', '', 'Attended = Present + On duty. Only classes that were held are counted. Eligibility threshold: ' + THRESHOLD + '%.']);
  note.getCell(3).font = { italic: true, size: 9, color: { argb: 'FF5A6472' } };
  ws.getColumn(1).width = 5; ws.getColumn(2).width = 14; ws.getColumn(3).width = 30;
  for (var k = 4; k <= width; k++) ws.getColumn(k).width = 14;

  /* 2. Register */
  var held = st.sessions.filter(function (s) { return s.held; });
  var wr = wb.addWorksheet('Register', { views: [{ state: 'frozen', xSplit: 3, ySplit: 6 }] });
  titleRows(wr, report.label + ' — Day-wise register', sub, 3 + held.length + 2);
  var h1 = wr.addRow(['', '', 'Date →'].concat(held.map(function (s) { return fmtShort(s.date); })));
  var h2 = wr.addRow(['', '', 'Class →'].concat(held.map(function (s) { return s.course_code || s.course_title; })));
  headRow(wr, ['#', 'Roll no.', 'Student'].concat(held.map(function (s) { return fmtTime(s.start_time) || '—'; })).concat(['Attended', '%']));
  [h1, h2].forEach(function (r) {
    r.eachCell(function (c, n) {
      if (n < 3) return;
      c.font = { bold: true, size: 9, color: { argb: C.indigo } }; c.fill = fill(C.head); c.border = border();
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true, textRotation: n > 3 ? 90 : 0 };
    });
  });
  h2.height = 110;
  st.students.forEach(function (s, i) {
    var row = wr.addRow([i + 1, s.roll, s.name]);
    held.forEach(function (ses, j) {
      var m = ses.marks[s.id], c = row.getCell(4 + j);
      c.value = m || '';
      c.alignment = { horizontal: 'center' };
      if (m === 'A') { c.fill = fill(C.alert); c.font = { bold: true, color: { argb: C.alertInk } }; }
      else if (m === 'OD') c.fill = fill(C.warn);
      else if (!m) c.fill = fill(C.grey);
    });
    row.getCell(4 + held.length).value = s.attended + ' / ' + s.total;
    pctCell(row.getCell(5 + held.length), s.pct);
    row.eachCell(function (c) { c.border = border(); });
  });
  var tot = wr.addRow(['', '', 'Present in class'].concat(held.map(function (s) { var c = counts(s); return c.attended + '/' + c.total; })));
  tot.eachCell(function (c) { c.font = { bold: true, size: 9 }; c.alignment = { horizontal: 'center' }; });
  wr.getColumn(1).width = 5; wr.getColumn(2).width = 14; wr.getColumn(3).width = 30;
  for (var q = 4; q <= 3 + held.length; q++) wr.getColumn(q).width = 5.5;
  wr.getColumn(4 + held.length).width = 11; wr.getColumn(5 + held.length).width = 9;

  /* 3. Classes */
  var wc = wb.addWorksheet('Classes', { views: [{ state: 'frozen', ySplit: 4 }] });
  titleRows(wc, report.label + ' — Classes taken', sub, 14);
  headRow(wc, ['Date', 'Day', 'Time', 'Course code', 'Course title', 'Faculty', 'Topic covered',
               'Held?', 'Present', 'On duty', 'Absent', 'Strength', 'Attendance %', 'Recorded by']);
  st.sessions.forEach(function (s) {
    var c = counts(s);
    var row = wc.addRow([fmtDate(s.date), DAY[parse(s.date).getDay()], timeRange(s), s.course_code || '',
      s.course_title, s.faculty || '', s.topic || '', s.held ? (s.scheduled ? 'Yes' : 'Yes (extra class)') : 'Not held' + (s.note ? ' — ' + s.note : ''),
      s.held ? c.P : '', s.held ? c.OD : '', s.held ? c.A : '', s.held ? c.total : '', '', s.marked_by || '']);
    if (s.held) pctCell(row.getCell(13), c.pct);
    else row.eachCell(function (x) { x.font = { italic: true, color: { argb: 'FF7A6C7D' } }; });
    row.eachCell(function (x) { x.border = border(); x.alignment = Object.assign({ vertical: 'top', wrapText: true }, x.alignment || {}); });
  });
  [14, 6, 18, 12, 34, 24, 34, 16, 9, 9, 9, 9, 12, 20].forEach(function (w, i) { wc.getColumn(i + 1).width = w; });

  return wb.xlsx.writeBuffer().then(function (buf) {
    var blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'Attendance_' + report.label.replace(/[^A-Za-z0-9]+/g, '_').replace(/_+$/, '') +
      '_' + report.from + '_to_' + report.to + '.xlsx';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  });
}

/* Student-wise table (HTML) — shared by CR "Report" tab and the admin dashboard. */
function studentTable(st, opts) {
  opts = opts || {};
  var courses = opts.course ? st.courses.filter(function (c) { return c.key === opts.course; }) : st.courses.filter(function (c) { return c.held; });
  if (!st.students.length) return '<p class="att-empty">No students on the roster yet.</p>';
  return '<div class="att-scroll"><table class="data-table att-table"><thead><tr>' +
    '<th>Student</th><th class="num">Overall</th><th class="num">Attended</th>' +
    courses.map(function (c) { return '<th class="num" title="' + esc(c.title) + '">' + esc(c.code || c.title) + '</th>'; }).join('') +
    '</tr></thead><tbody>' +
    st.students.slice().sort(function (a, b) {
      return opts.sortByPct ? ((a.pct == null ? 999 : a.pct) - (b.pct == null ? 999 : b.pct)) : 0;
    }).map(function (s) {
      return '<tr' + (s.pct != null && s.pct < THRESHOLD ? ' class="att-low"' : '') + '><td><strong>' + esc(s.name) + '</strong>' +
        (s.roll ? '<span class="att-roll">' + esc(s.roll) + '</span>' : '') + (s.active ? '' : ' <span class="pill mute">left</span>') + '</td>' +
        '<td class="num">' + pctPill(s.pct) + '</td><td class="num">' + s.attended + ' / ' + s.total + '</td>' +
        courses.map(function (c) { var bc = s.byCourse[c.key]; return '<td class="num">' + (bc ? pctPill(bc.pct) : '<span class="att-dim">—</span>') + '</td>'; }).join('') +
        '</tr>';
    }).join('') + '</tbody></table></div>';
}

global.ATT = {
  THRESHOLD: THRESHOLD, esc: esc, fmtDate: fmtDate, fmtShort: fmtShort, fmtTime: fmtTime, timeRange: timeRange,
  courseKey: courseKey, counts: counts, compute: compute, pctPill: pctPill, pctClass: pctClass,
  downloadExcel: downloadExcel, studentTable: studentTable,
  api: function (method, url, body) {
    return fetch(url, {
      method: method, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.error || (r.status + ' ' + r.statusText)); e.status = r.status; throw e; }
        return d;
      });
    });
  }
};

})(window);
