/* ===========================================================================
   Attendance API — MPH batches only.

   Two kinds of caller:
     • the class representative (CR), signed in with the batch PIN, scoped to
       their own batch only (cookie `rsph_cr`);
     • the admin (existing `rsph_admin` cookie), who can read and edit any
       batch by passing ?batch=<timetable id>.

   The classes for a date are generated from that batch's timetable, so the
   CR only has to confirm faculty / topic and tick who was absent. Anything
   not on the timetable can be added as an "extra" class.
   =========================================================================== */
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db/pool');
const { requireAdmin, readAdmin } = require('../middleware/auth');

const router = express.Router();

const CR_COOKIE = 'rsph_cr';
const secret = () => process.env.JWT_SECRET || 'dev-only-insecure-secret-change-me';
const PROG = 'mph';                       // attendance is MPH-only for now
const NOT_A_CLASS = new Set(['lunch', 'selfstudy', 'optional', 'exam']);
const DAY_KEYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/* ---------- small helpers ---------- */
function todayIST() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}
function dayKeyOf(iso) { return DAY_KEYS[new Date(iso + 'T00:00:00Z').getUTCDay()]; }
function addDaysISO(iso, n) {
  const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function plain(s) {
  return String(s || '').replace(/<[^>]*>/g, '')
    .replace(/&ndash;/g, '–').replace(/&mdash;/g, '—').replace(/&amp;/g, '&')
    .replace(/&ldquo;|&rdquo;/g, '"').replace(/&rsquo;/g, '’').replace(/&middot;/g, '·')
    .replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim();
}
function clean(s, max) { return s == null ? null : String(s).trim().slice(0, max || 300) || null; }
function bad(res, msg, code) { return res.status(code || 400).json({ error: msg }); }

/* ---------- batches (one per MPH timetable) ---------- */
async function loadBatch(id) {
  const { rows } = await pool.query(
    `SELECT t.id, t.prog, t.sem, t.batch, t.slots, t.days,
            to_char(t.start_date,'YYYY-MM-DD') AS start, to_char(t.end_date,'YYYY-MM-DD') AS end,
            b.cr_name, (b.pin_hash IS NOT NULL) AS has_pin,
            to_char(b.track_from,'YYYY-MM-DD') AS track_from
     FROM timetables t LEFT JOIN att_batches b ON b.id = t.id
     WHERE t.id = $1 AND t.prog = $2`, [id, PROG]);
  return rows[0] || null;
}

/* Every MPH timetable gets a batch row the first time it is seen. Tracking
   starts at the term start, but no earlier than two months before the batch
   was first set up — the window the CRs are back-filling. */
async function ensureBatches() {
  await pool.query(
    `INSERT INTO att_batches (id, track_from)
     SELECT t.id, GREATEST(COALESCE(t.start_date, current_date), (current_date - interval '2 months')::date)
     FROM timetables t WHERE t.prog = $1
     ON CONFLICT (id) DO NOTHING`, [PROG]);
}

function batchLabel(b) {
  return 'MPH Semester ' + b.sem + (b.batch ? ' · ' + b.batch + ' batch' : '');
}

/* ---------- the timetable's classes for one date ---------- */
async function courseFaculty() {
  const { rows } = await pool.query('SELECT code, title, faculty FROM courses WHERE prog = $1', [PROG]);
  const map = {};
  rows.forEach(r => { map[r.code] = r; });
  return map;
}

function scheduledFor(batch, iso, courses) {
  if (batch.start && iso < batch.start) return [];
  if (batch.end && iso > batch.end) return [];
  const blocks = (batch.days || {})[dayKeyOf(iso)] || [];
  const slots = batch.slots || [];
  return blocks
    .filter(b => !NOT_A_CLASS.has(b.k))
    .map(b => {
      const first = slots[b.i] || {}, last = slots[b.i + (b.n || 1) - 1] || first;
      const c = b.c && courses[b.c];
      return {
        slot_key: 's' + b.i,
        start_time: first.s || null,
        end_time: last.e || null,
        course_code: b.c || null,
        course_title: plain(b.t),
        faculty: plain(b.f || (c && c.faculty) || '') || null,
        kind: b.k || null
      };
    })
    .sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
}

/* ---------- auth / scope ---------- */
const failures = new Map(); // ip -> {n, t}
function tooMany(ip) {
  const f = failures.get(ip);
  if (!f) return false;
  if (Date.now() - f.t > 15 * 60 * 1000) { failures.delete(ip); return false; }
  return f.n >= 10;
}
function noteFailure(ip) {
  const f = failures.get(ip) || { n: 0, t: Date.now() };
  f.n++; failures.set(ip, f);
}

function readCR(req) {
  const tok = req.cookies && req.cookies[CR_COOKIE];
  if (!tok) return null;
  try { return jwt.verify(tok, secret()); } catch (e) { return null; }
}

/* Resolves which batch this request may act on. CRs are locked to their own
   batch; the admin may name any MPH batch. */
async function scope(req, res, next) {
  try { await scopeInner(req, res, next); } catch (e) {
    console.error('[attendance] scope', e);
    res.status(500).json({ error: 'The attendance database is not ready — please try again shortly.' });
  }
}
async function scopeInner(req, res, next) {
  const admin = readAdmin(req);
  const cr = readCR(req);
  const asked = (req.query.batch || (req.body && req.body.batch) || '').toString();
  let id = null, who = null;
  if (admin && asked) { id = asked; who = 'Admin (' + admin.u + ')'; }
  else if (cr) { id = cr.b; who = cr.n; }
  else if (admin) return bad(res, 'Choose a batch.');
  else return bad(res, 'Please sign in again.', 401);
  const batch = await loadBatch(id);
  if (!batch) return bad(res, 'Unknown batch.', 404);
  req.batch = batch; req.who = who; req.isAdmin = !!(admin && asked);
  next();
}

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => {
  console.error('[attendance]', e);
  res.status(500).json({ error: 'Something went wrong on the server — please try again.' });
});

/* =========================================================================
   PUBLIC
   ========================================================================= */
router.get('/batches', wrap(async (req, res) => {
  await ensureBatches();
  const { rows } = await pool.query(
    `SELECT t.id, t.sem, t.batch, (b.pin_hash IS NOT NULL) AS has_pin
     FROM timetables t JOIN att_batches b ON b.id = t.id
     WHERE t.prog = $1 ORDER BY t.sem`, [PROG]);
  res.json(rows.map(r => ({ id: r.id, sem: r.sem, label: batchLabel(r), hasPin: r.has_pin })));
}));

router.post('/cr/login', wrap(async (req, res) => {
  const ip = req.ip;
  if (tooMany(ip)) return bad(res, 'Too many wrong PINs. Wait 15 minutes and try again.', 429);
  const { batch, pin, name } = req.body || {};
  const who = clean(name, 60);
  if (!batch || !pin || !who) return bad(res, 'Choose your batch and enter your name and the PIN.');
  const { rows } = await pool.query('SELECT pin_hash FROM att_batches WHERE id = $1', [batch]);
  if (!rows.length || !rows[0].pin_hash) return bad(res, 'Attendance sign-in is not switched on for this batch yet. Ask the programme office for the PIN.', 403);
  if (!(await bcrypt.compare(String(pin), rows[0].pin_hash))) {
    noteFailure(ip);
    return bad(res, 'That PIN is not right for this batch.', 401);
  }
  failures.delete(ip);
  const token = jwt.sign({ b: batch, n: who }, secret(), { expiresIn: '30d' });
  res.cookie(CR_COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
    maxAge: 30 * 24 * 3600 * 1000
  });
  res.json({ ok: true });
}));

router.post('/cr/logout', (req, res) => { res.clearCookie(CR_COOKIE); res.json({ ok: true }); });

router.get('/me', scope, wrap(async (req, res) => {
  const b = req.batch;
  res.json({
    batch: b.id, label: batchLabel(b), who: req.who, isAdmin: req.isAdmin,
    start: b.start, end: b.end, trackFrom: b.track_from || b.start, today: todayIST()
  });
}));

/* =========================================================================
   CR + ADMIN (scoped to one batch)
   ========================================================================= */

/* ---- roster ---- */
router.get('/students', scope, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, roll_no, name, active FROM att_students WHERE batch_id = $1
     ORDER BY active DESC, sort_order, lower(name)`, [req.batch.id]);
  res.json(rows);
}));

/* Bulk add from pasted text: one student per line, "Name" or "Roll, Name"
   (comma or tab). Names already on the roster are skipped. */
router.post('/students', scope, wrap(async (req, res) => {
  const text = String((req.body && req.body.text) || '');
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 300);
  if (!lines.length) return bad(res, 'Paste at least one name.');
  const { rows: [{ m }] } = await pool.query(
    'SELECT COALESCE(max(sort_order), 0) AS m FROM att_students WHERE batch_id = $1', [req.batch.id]);
  let order = Number(m), added = 0;
  for (const line of lines) {
    const parts = line.split(/\t|,/).map(s => s.trim()).filter(Boolean);
    let roll = null, name = line;
    if (parts.length >= 2) {
      // whichever part has a digit in it is the roll number
      const ri = /\d/.test(parts[0]) ? 0 : (/\d/.test(parts[parts.length - 1]) ? parts.length - 1 : -1);
      if (ri >= 0) { roll = parts[ri]; name = parts.filter((_, i) => i !== ri).join(' '); }
    }
    name = clean(name.replace(/^\d+[.)]\s*/, ''), 100);
    if (!name) continue;
    const r = await pool.query(
      `INSERT INTO att_students (batch_id, roll_no, name, sort_order) VALUES ($1,$2,$3,$4)
       ON CONFLICT (batch_id, lower(name)) DO UPDATE SET active = true,
         roll_no = COALESCE(EXCLUDED.roll_no, att_students.roll_no)
       RETURNING (xmax = 0) AS inserted`,
      [req.batch.id, clean(roll, 40), name, ++order]);
    if (r.rows[0].inserted) added++;
  }
  res.json({ ok: true, added });
}));

router.put('/students/:id', scope, wrap(async (req, res) => {
  const s = req.body || {};
  const name = clean(s.name, 100);
  if (!name) return bad(res, 'Name is required.');
  try {
    const { rowCount } = await pool.query(
      `UPDATE att_students SET name = $1, roll_no = $2, active = $3 WHERE id = $4 AND batch_id = $5`,
      [name, clean(s.roll_no, 40), s.active !== false, req.params.id, req.batch.id]);
    if (!rowCount) return bad(res, 'Student not found.', 404);
    res.json({ ok: true });
  } catch (e) {
    if (e.code === '23505') return bad(res, 'Another student already has that name.', 409);
    throw e;
  }
}));

/* Removing a student who already has attendance only hides them (keeps the
   history intact); a student with no marks yet is deleted outright. */
router.delete('/students/:id', scope, wrap(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT count(*)::int AS n FROM att_marks m JOIN att_students s ON s.id = m.student_id WHERE s.id = $1 AND s.batch_id = $2',
    [req.params.id, req.batch.id]);
  if (rows[0].n) await pool.query('UPDATE att_students SET active = false WHERE id = $1 AND batch_id = $2', [req.params.id, req.batch.id]);
  else await pool.query('DELETE FROM att_students WHERE id = $1 AND batch_id = $2', [req.params.id, req.batch.id]);
  res.json({ ok: true, archived: !!rows[0].n });
}));

/* ---- one day: the timetable's classes merged with what has been recorded ---- */
router.get('/day', scope, wrap(async (req, res) => {
  const date = String(req.query.date || todayIST());
  if (!ISO.test(date)) return bad(res, 'Bad date.');
  const courses = await courseFaculty();
  const planned = scheduledFor(req.batch, date, courses);
  const { rows: sess } = await pool.query(
    `SELECT id, slot_key, start_time, end_time, course_code, course_title, faculty, kind, topic, held, note,
            room, scheduled, marked_by, updated_at
     FROM att_sessions WHERE batch_id = $1 AND date = $2`, [req.batch.id, date]);
  const ids = sess.map(s => s.id);
  const marks = {};
  if (ids.length) {
    const { rows } = await pool.query('SELECT session_id, student_id, status FROM att_marks WHERE session_id = ANY($1)', [ids]);
    rows.forEach(r => { (marks[r.session_id] = marks[r.session_id] || {})[r.student_id] = r.status; });
  }
  const byKey = {};
  sess.forEach(s => { s.marks = marks[s.id] || {}; byKey[s.slot_key] = s; });

  // Where the timetable names no teacher, prefill whoever the CR last
  // recorded for that course in this batch.
  if (planned.some(p => !p.faculty)) {
    const { rows: last } = await pool.query(
      `SELECT DISTINCT ON (COALESCE(course_code, course_title)) COALESCE(course_code, course_title) AS k, faculty
       FROM att_sessions WHERE batch_id = $1 AND faculty IS NOT NULL AND date <= $2
       ORDER BY COALESCE(course_code, course_title), date DESC, updated_at DESC`, [req.batch.id, date]);
    const fac = {};
    last.forEach(r => { fac[r.k] = r.faculty; });
    planned.forEach(p => { if (!p.faculty) p.faculty = fac[p.course_code || p.course_title] || null; });
  }
  // The timetable is tentative, so the CR enters each class (subject, faculty,
  // time, room) as it actually happened; only recorded classes are listed.
  const classes = [];
  sess.forEach(s => {
    classes.push({
      planned: false, slot_key: s.slot_key, start_time: s.start_time, end_time: s.end_time,
      course_code: s.course_code, course_title: s.course_title, faculty: s.faculty, kind: s.kind, room: s.room, record: s
    });
  });
  classes.sort((a, b) => String(a.start_time || '99').localeCompare(String(b.start_time || '99')));
  const tf = req.batch.track_from || req.batch.start;
  res.json({
    date, day: dayKeyOf(date), classes,
    inTerm: !(req.batch.start && date < req.batch.start) && !(req.batch.end && date > req.batch.end),
    beforeTracking: !!(tf && date < tf), future: date > todayIST()
  });
}));

/* ---- save one class (create or update) with its marks ---- */
router.put('/session', scope, wrap(async (req, res) => {
  const s = req.body || {};
  if (!ISO.test(s.date || '')) return bad(res, 'Bad date.');
  if (s.date > todayIST()) return bad(res, 'You can only record classes up to today.');
  const title = clean(s.course_title, 200);
  if (!title) return bad(res, 'The class needs a course title.');
  const slotKey = clean(s.slot_key, 40) || ('x' + Date.now().toString(36));
  const held = s.held !== false;
  const marks = s.marks && typeof s.marks === 'object' ? s.marks : {};

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [row] } = await client.query(
      `INSERT INTO att_sessions (batch_id, date, slot_key, start_time, end_time, course_code, course_title,
                                 faculty, kind, topic, held, note, scheduled, marked_by, room)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (batch_id, date, slot_key) DO UPDATE SET
         start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time,
         course_code = EXCLUDED.course_code, course_title = EXCLUDED.course_title,
         faculty = EXCLUDED.faculty, kind = EXCLUDED.kind, topic = EXCLUDED.topic,
         held = EXCLUDED.held, note = EXCLUDED.note, marked_by = EXCLUDED.marked_by, room = EXCLUDED.room, updated_at = now()
       RETURNING id`,
      [req.batch.id, s.date, slotKey, clean(s.start_time, 5), clean(s.end_time, 5), clean(s.course_code, 20),
       title, clean(s.faculty, 120), clean(s.kind, 20), clean(s.topic, 300), held, clean(s.note, 300),
       !slotKey.startsWith('x'), req.who, clean(s.room, 80)]);

    await client.query('DELETE FROM att_marks WHERE session_id = $1', [row.id]);
    if (held) {
      const { rows: valid } = await client.query('SELECT id FROM att_students WHERE batch_id = $1', [req.batch.id]);
      const ok = new Set(valid.map(v => String(v.id)));
      for (const sid of Object.keys(marks)) {
        const st = marks[sid];
        if (!ok.has(String(sid)) || !['P', 'A', 'OD'].includes(st)) continue;
        await client.query('INSERT INTO att_marks (session_id, student_id, status) VALUES ($1,$2,$3)', [row.id, sid, st]);
      }
    }
    await client.query('COMMIT');
    res.json({ ok: true, id: row.id, slot_key: slotKey });
  } catch (e) {
    await client.query('ROLLBACK'); throw e;
  } finally { client.release(); }
}));

router.delete('/session/:id', scope, wrap(async (req, res) => {
  await pool.query('DELETE FROM att_sessions WHERE id = $1 AND batch_id = $2', [req.params.id, req.batch.id]);
  res.json({ ok: true });
}));

/* Mark every timetabled class on a date as not held (holiday, strike, exam
   day). Classes already recorded as held are left alone. */
router.post('/holiday', scope, wrap(async (req, res) => {
  const { date, note } = req.body || {};
  if (!ISO.test(date || '')) return bad(res, 'Bad date.');
  const planned = scheduledFor(req.batch, date, await courseFaculty());
  let n = 0;
  for (const p of planned) {
    const r = await pool.query(
      `INSERT INTO att_sessions (batch_id, date, slot_key, start_time, end_time, course_code, course_title,
                                 faculty, kind, held, note, scheduled, marked_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false,$10,true,$11)
       ON CONFLICT (batch_id, date, slot_key) DO NOTHING`,
      [req.batch.id, date, p.slot_key, p.start_time, p.end_time, p.course_code, p.course_title,
       p.faculty, p.kind, clean(note, 300) || 'Holiday', req.who]);
    n += r.rowCount;
  }
  res.json({ ok: true, marked: n });
}));

/* ---- what is still unrecorded, from the tracking start date to today ---- */
router.get('/pending', scope, wrap(async (req, res) => {
  const b = req.batch;
  const from = b.track_from || b.start;
  const today = todayIST();
  if (!from) return res.json({ from: null, days: [], total: 0 });
  const courses = await courseFaculty();
  const { rows } = await pool.query(
    `SELECT to_char(date,'YYYY-MM-DD') AS d, slot_key FROM att_sessions WHERE batch_id = $1 AND date >= $2`,
    [b.id, from]);
  const done = new Set(rows.map(r => r.d + '|' + r.slot_key));
  const days = [];
  let total = 0;
  for (let d = from, guard = 0; d <= today && guard < 400; d = addDaysISO(d, 1), guard++) {
    const planned = scheduledFor(b, d, courses);
    const missing = planned.filter(p => !done.has(d + '|' + p.slot_key));
    if (missing.length) {
      days.push({ date: d, day: dayKeyOf(d), planned: planned.length, missing: missing.map(m => m.course_title) });
      total += missing.length;
    }
  }
  res.json({ from, total, days: days.reverse() });
}));

/* ---- full register for a date range: every class + every mark ---- */
router.get('/report', scope, wrap(async (req, res) => {
  const b = req.batch;
  const from = ISO.test(req.query.from || '') ? req.query.from : (b.track_from || b.start || '2000-01-01');
  const to = ISO.test(req.query.to || '') ? req.query.to : todayIST();
  const [students, sessions, marks] = await Promise.all([
    pool.query('SELECT id, roll_no, name, active FROM att_students WHERE batch_id = $1 ORDER BY sort_order, lower(name)', [b.id]),
    pool.query(
      `SELECT id, to_char(date,'YYYY-MM-DD') AS date, slot_key, start_time, end_time, course_code, course_title,
              faculty, kind, topic, held, note, scheduled, marked_by, updated_at
       FROM att_sessions WHERE batch_id = $1 AND date BETWEEN $2 AND $3
       ORDER BY date, start_time NULLS LAST, slot_key`, [b.id, from, to]),
    pool.query(
      `SELECT m.session_id, m.student_id, m.status FROM att_marks m
       JOIN att_sessions s ON s.id = m.session_id
       WHERE s.batch_id = $1 AND s.date BETWEEN $2 AND $3`, [b.id, from, to])
  ]);
  const mk = {};
  marks.rows.forEach(r => { (mk[r.session_id] = mk[r.session_id] || {})[r.student_id] = r.status; });
  sessions.rows.forEach(s => { s.marks = mk[s.id] || {}; });
  res.json({
    batch: b.id, label: batchLabel(b), from, to,
    students: students.rows, sessions: sessions.rows
  });
}));

/* =========================================================================
   ADMIN ONLY — batch access settings
   ========================================================================= */
router.get('/admin/batches', requireAdmin, wrap(async (req, res) => {
  await ensureBatches();
  const { rows } = await pool.query(
    `SELECT t.id, t.sem, t.batch, to_char(t.start_date,'YYYY-MM-DD') AS start,
            b.cr_name, (b.pin_hash IS NOT NULL) AS has_pin, to_char(b.track_from,'YYYY-MM-DD') AS track_from,
            (SELECT count(*)::int FROM att_students s WHERE s.batch_id = t.id AND s.active) AS students,
            (SELECT count(*)::int FROM att_sessions s WHERE s.batch_id = t.id) AS sessions,
            (SELECT max(updated_at) FROM att_sessions s WHERE s.batch_id = t.id) AS last_update
     FROM timetables t JOIN att_batches b ON b.id = t.id
     WHERE t.prog = $1 ORDER BY t.sem`, [PROG]);
  res.json(rows.map(r => Object.assign(r, { label: batchLabel(r) })));
}));

router.put('/admin/batches/:id', requireAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  const batch = await loadBatch(req.params.id);
  if (!batch) return bad(res, 'Unknown batch.', 404);
  if (b.track_from && !ISO.test(b.track_from)) return bad(res, 'Bad tracking start date.');
  let pinHash;
  if (b.pin === '') pinHash = null;                       // switch CR sign-in off
  else if (b.pin != null) {
    if (!/^\S{4,32}$/.test(String(b.pin))) return bad(res, 'PIN must be 4–32 characters, no spaces.');
    pinHash = await bcrypt.hash(String(b.pin), 10);
  }
  await pool.query(
    `UPDATE att_batches SET cr_name = $1, track_from = COALESCE($2, track_from),
       pin_hash = CASE WHEN $3 THEN $4 ELSE pin_hash END, updated_at = now() WHERE id = $5`,
    [clean(b.cr_name, 80), b.track_from || null, pinHash !== undefined, pinHash === undefined ? null : pinHash, req.params.id]);
  res.json({ ok: true });
}));

module.exports = router;
