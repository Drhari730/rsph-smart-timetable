-- RSPH Smart Timetable — schema
-- JSONB is used for the shape that is naturally nested (slot grids, per-day
-- blocks, flags) rather than forcing a deep relational model onto data that
-- the admin UI and the frontend both already treat as one editable document.

CREATE TABLE IF NOT EXISTS admin_users (
  id            SERIAL PRIMARY KEY,
  username      TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS site_settings (
  key   TEXT PRIMARY KEY,
  value JSONB NOT NULL
);
-- keys used: 'meta', 'programmes', 'kinds'

CREATE TABLE IF NOT EXISTS courses (
  id         SERIAL PRIMARY KEY,
  prog       TEXT NOT NULL,
  sem        INT NOT NULL,
  code       TEXT NOT NULL,
  title      TEXT NOT NULL,
  credits    NUMERIC NOT NULL DEFAULT 0,
  type       TEXT NOT NULL DEFAULT 'core',   -- core | elective | ogec | experiential
  notes      TEXT,                            -- optional relative link to a course-notes page
  faculty    TEXT,                            -- who is in charge of this subject (for load/appraisal)
  sort_order INT NOT NULL DEFAULT 0,
  UNIQUE(prog, code)
);
-- Added after the first release; safe to run again on an already-existing table.
ALTER TABLE courses ADD COLUMN IF NOT EXISTS faculty TEXT;
-- Aim and Course Outcomes from the approved Course Specifications (shown when a session is clicked).
ALTER TABLE courses ADD COLUMN IF NOT EXISTS aim TEXT;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS outcomes JSONB;
-- Date the course's day-wise teaching plan starts, when it isn't the
-- timetable's own start date (e.g. a course that begins later in the term).
ALTER TABLE courses ADD COLUMN IF NOT EXISTS plan_start DATE;
-- Date the plan must be finished by; units are compressed to fit when the
-- specified hours would run past it.
ALTER TABLE courses ADD COLUMN IF NOT EXISTS plan_end DATE;

CREATE TABLE IF NOT EXISTS electives (
  id         SERIAL PRIMARY KEY,
  prog       TEXT NOT NULL,
  code       TEXT NOT NULL,
  title      TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  UNIQUE(prog, code)
);

-- Module-level syllabus content, sourced from the approved Course
-- Specifications (via the existing MPH course-notes site's already-authored
-- module breakdown). Modules are consumed in seq order against a course's
-- real weekly timetable hours to work out which module falls on which
-- calendar date — the "day-wise micro plan" the timetable itself doesn't
-- carry. MHA has none yet; add rows here when its module content exists.
CREATE TABLE IF NOT EXISTS course_modules (
  id         SERIAL PRIMARY KEY,
  prog       TEXT NOT NULL,
  code       TEXT NOT NULL,               -- matches courses.code
  seq        INT NOT NULL,                -- 1-based order within the course
  title      TEXT NOT NULL,
  hours      NUMERIC NOT NULL DEFAULT 0,  -- approved classroom hours for this module
  objectives JSONB NOT NULL DEFAULT '[]', -- [{text,bloom,co}]
  topics     JSONB NOT NULL DEFAULT '[]', -- [{text,priority}]
  guide      JSONB NOT NULL DEFAULT '{}', -- {notesFocus,pptOutline[],videoIdea,readingIdea,exercise}
  UNIQUE(prog, code, seq)
);

CREATE TABLE IF NOT EXISTS timetables (
  id         TEXT PRIMARY KEY,               -- e.g. 'mph-1'
  prog       TEXT NOT NULL,
  sem        INT NOT NULL,
  batch      TEXT,
  ay         TEXT,
  faculty    TEXT,
  venue      TEXT,
  start_date DATE,
  end_date   DATE,
  source     TEXT,
  flags      JSONB NOT NULL DEFAULT '[]',
  slots      JSONB NOT NULL DEFAULT '[]',     -- [{s,e,label,lunch?}]
  days       JSONB NOT NULL DEFAULT '{}',     -- {Mon:[{i,n,t,c?,f?,k,v?}], ...}
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(prog, sem)
);

-- ===========================================================================
-- Attendance (MPH only for now). A batch is one MPH semester timetable
-- (att_batches.id = timetables.id, e.g. 'mph-3'). The class representative
-- (CR) signs in with the batch PIN the admin sets and records, per class,
-- who was present; the class list for a date is generated from that batch's
-- timetable so the CR only confirms / corrects it.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS att_batches (
  id         TEXT PRIMARY KEY,               -- = timetables.id
  cr_name    TEXT,                           -- who the admin issued the PIN to
  pin_hash   TEXT,                           -- bcrypt of the CR PIN; NULL = CR sign-in disabled
  track_from DATE,                           -- first date attendance is tracked from
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS att_students (
  id         SERIAL PRIMARY KEY,
  batch_id   TEXT NOT NULL,
  roll_no    TEXT,
  name       TEXT NOT NULL,
  active     BOOLEAN NOT NULL DEFAULT true,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS att_students_uniq ON att_students (batch_id, lower(name));

CREATE TABLE IF NOT EXISTS att_sessions (
  id           SERIAL PRIMARY KEY,
  batch_id     TEXT NOT NULL,
  date         DATE NOT NULL,
  slot_key     TEXT NOT NULL,                -- 's<i>' = timetable slot i; 'x…' = extra class
  start_time   TEXT,
  end_time     TEXT,
  course_code  TEXT,
  course_title TEXT NOT NULL,
  faculty      TEXT,
  kind         TEXT,
  topic        TEXT,
  held         BOOLEAN NOT NULL DEFAULT true, -- false = class did not happen (holiday, cancelled)
  note         TEXT,
  scheduled    BOOLEAN NOT NULL DEFAULT true, -- false = extra class not on the timetable
  marked_by    TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (batch_id, date, slot_key)
);

-- room typed by the CR for each class
ALTER TABLE att_sessions ADD COLUMN IF NOT EXISTS room TEXT;

CREATE TABLE IF NOT EXISTS att_marks (
  session_id INT NOT NULL REFERENCES att_sessions(id) ON DELETE CASCADE,
  student_id INT NOT NULL REFERENCES att_students(id) ON DELETE CASCADE,
  status     TEXT NOT NULL CHECK (status IN ('P','A','OD')),
  PRIMARY KEY (session_id, student_id)
);
