-- نظام استبيان رضا الموظفين — أبو حذيفة للصرافة والتحويلات
-- SQLite schema (node:sqlite). All statements are idempotent.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- الأقسام والفروع
CREATE TABLE IF NOT EXISTS departments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE,
  kind        TEXT NOT NULL DEFAULT 'department' CHECK (kind IN ('department','branch')),
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- الموظفون (بيانات تعريفية فقط — لا تحوي أي إجابة)
CREATE TABLE IF NOT EXISTS employees (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_number   TEXT NOT NULL UNIQUE,
  full_name         TEXT NOT NULL,
  job_title         TEXT,
  department_id     INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  access_code_hash  TEXT,
  access_code_set_at TEXT,
  is_active         INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_employees_department ON employees(department_id);
CREATE INDEX IF NOT EXISTS idx_employees_active ON employees(is_active);

-- الاستبيانات (كل نسخة استبيان مستقل؛ النسخ السابقة تحتفظ بنتائجها)
CREATE TABLE IF NOT EXISTS surveys (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  title             TEXT NOT NULL,
  description       TEXT,
  version           INTEGER NOT NULL DEFAULT 1,
  status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','closed','archived')),
  identity_mode     TEXT NOT NULL DEFAULT 'confidential' CHECK (identity_mode IN ('confidential','anonymous')),
  starts_at         TEXT,
  ends_at           TEXT,
  parent_survey_id  INTEGER REFERENCES surveys(id) ON DELETE SET NULL,
  created_by        INTEGER,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- إعدادات (survey_id = 0 للإعدادات العامة للنظام)
CREATE TABLE IF NOT EXISTS survey_settings (
  survey_id   INTEGER NOT NULL,
  key         TEXT NOT NULL,
  value       TEXT,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (survey_id, key)
);

CREATE TABLE IF NOT EXISTS survey_sections (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  survey_id    INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  key          TEXT NOT NULL,
  title        TEXT NOT NULL,
  description  TEXT,
  icon         TEXT,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  is_active    INTEGER NOT NULL DEFAULT 1,
  UNIQUE (survey_id, key)
);
CREATE INDEX IF NOT EXISTS idx_sections_survey ON survey_sections(survey_id, sort_order);

CREATE TABLE IF NOT EXISTS survey_questions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  survey_id       INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  section_id      INTEGER NOT NULL REFERENCES survey_sections(id) ON DELETE CASCADE,
  key             TEXT NOT NULL,
  text            TEXT NOT NULL,
  help_text       TEXT,
  type            TEXT NOT NULL CHECK (type IN ('rating','single','multi','text','textarea','employee','profile')),
  scale           TEXT,
  is_required     INTEGER NOT NULL DEFAULT 0,
  reverse_scored  INTEGER NOT NULL DEFAULT 0,
  show_if         TEXT,
  settings        TEXT,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  is_active       INTEGER NOT NULL DEFAULT 1,
  UNIQUE (survey_id, key)
);
CREATE INDEX IF NOT EXISTS idx_questions_section ON survey_questions(section_id, sort_order);

CREATE TABLE IF NOT EXISTS survey_options (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id  INTEGER NOT NULL REFERENCES survey_questions(id) ON DELETE CASCADE,
  value        TEXT NOT NULL,
  label        TEXT NOT NULL,
  description  TEXT,
  icon         TEXT,
  is_exclusive INTEGER NOT NULL DEFAULT 0,  -- خيار يلغي غيره في الاختيار المتعدد (مثل: لا أواجه مشكلات)
  sort_order   INTEGER NOT NULL DEFAULT 0,
  UNIQUE (question_id, value)
);

-- سجل المشاركة: يمنع تكرار الإرسال (موظف واحد = مشاركة واحدة لكل استبيان)
-- منفصل عن الإجابات حتى يعمل منع التكرار حتى في الوضع مجهول الهوية.
CREATE TABLE IF NOT EXISTS survey_participations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  survey_id     INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  employee_id   INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  submitted_on  TEXT NOT NULL,
  UNIQUE (survey_id, employee_id)
);

-- الإجابات التحليلية. employee_id يُملأ فقط في الوضع "سري" ويبقى فارغاً في الوضع "مجهول".
CREATE TABLE IF NOT EXISTS survey_responses (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id       TEXT NOT NULL UNIQUE,
  survey_id       INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  employee_id     INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  department_id   INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  job_title       TEXT,
  tenure          TEXT,
  submitted_at    TEXT NOT NULL,
  review_status   TEXT NOT NULL DEFAULT 'new' CHECK (review_status IN ('new','reviewed','follow_up')),
  review_note     TEXT,
  reviewed_by     INTEGER,
  reviewed_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_responses_survey ON survey_responses(survey_id, submitted_at);
CREATE INDEX IF NOT EXISTS idx_responses_department ON survey_responses(department_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_responses_employee ON survey_responses(survey_id, employee_id) WHERE employee_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS response_answers (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  response_id   INTEGER NOT NULL REFERENCES survey_responses(id) ON DELETE CASCADE,
  question_id   INTEGER NOT NULL REFERENCES survey_questions(id) ON DELETE CASCADE,
  value_number  REAL,
  value_text    TEXT,
  value_json    TEXT,
  UNIQUE (response_id, question_id)
);
CREATE INDEX IF NOT EXISTS idx_answers_question ON response_answers(question_id, value_number);

CREATE TABLE IF NOT EXISTS admin_users (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  username         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name        TEXT NOT NULL,
  password_hash    TEXT NOT NULL,
  role             TEXT NOT NULL CHECK (role IN ('owner','manager','analyst')),
  scopes           TEXT NOT NULL DEFAULT 'surveys,customers',  -- نطاق المستخدم: surveys و/أو customers
  is_active        INTEGER NOT NULL DEFAULT 1,
  failed_attempts  INTEGER NOT NULL DEFAULT 0,
  locked_until     TEXT,
  last_login_at    TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id          TEXT PRIMARY KEY,           -- SHA-256 of the session token (the raw token is never stored)
  admin_id    INTEGER NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  csrf_token  TEXT NOT NULL,
  ip          TEXT,
  user_agent  TEXT,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin ON admin_sessions(admin_id);

CREATE TABLE IF NOT EXISTS admin_activity_logs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id     INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  username     TEXT,
  action       TEXT NOT NULL,
  entity_type  TEXT,
  entity_id    TEXT,
  details      TEXT,
  ip           TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_logs_created ON admin_activity_logs(created_at);

CREATE TABLE IF NOT EXISTS ai_insights (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  survey_id       INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  source          TEXT NOT NULL CHECK (source IN ('rules','llm')),
  content         TEXT NOT NULL,
  response_count  INTEGER NOT NULL,
  created_by      INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_insights_survey ON ai_insights(survey_id, created_at);

-- ═════════════ العملاء: طلبات فتح الحساب وأرشيف السجلات ═════════════
CREATE TABLE IF NOT EXISTS customer_applications (
  id              INTEGER PRIMARY KEY,
  reference       TEXT UNIQUE,                       -- رقم مرجعي يُعطى للعميل (AC-2026-00012)
  status          TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','under_review','approved','rejected','archived')),
  account_type    TEXT NOT NULL CHECK (account_type IN ('individual','business')),
  full_name       TEXT NOT NULL,
  phone           TEXT NOT NULL,
  whatsapp        TEXT,
  id_type         TEXT,
  id_number       TEXT,
  branch_id       INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  business_name   TEXT,
  data            TEXT NOT NULL,                     -- JSON بكل حقول النموذج
  account_number  TEXT,                              -- رقم الحساب بعد الفتح
  review_note     TEXT,
  reviewed_by     INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  reviewed_at     TEXT,
  source          TEXT NOT NULL DEFAULT 'online' CHECK (source IN ('online','staff')),
  submitted_ip    TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_status ON customer_applications(status, created_at);
CREATE INDEX IF NOT EXISTS idx_customer_idnum ON customer_applications(id_number);
CREATE INDEX IF NOT EXISTS idx_customer_phone ON customer_applications(phone);
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_account ON customer_applications(account_number) WHERE account_number IS NOT NULL;

-- المستندات تُحفظ داخل قاعدة البيانات نفسها لتشملها النسخ الاحتياطية ولا تُخدم كملفات عامة
CREATE TABLE IF NOT EXISTS customer_documents (
  id              INTEGER PRIMARY KEY,
  application_id  INTEGER NOT NULL REFERENCES customer_applications(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL,                     -- doc_id_front | doc_id_back | doc_photo | doc_commercial_reg | other
  label           TEXT,
  filename        TEXT,
  mime            TEXT NOT NULL,
  size            INTEGER NOT NULL,
  sha256          TEXT NOT NULL,
  content         BLOB NOT NULL,
  uploaded_by     INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_docs ON customer_documents(application_id);

-- سجل حالة كل طلب (من غيّر ماذا ومتى)
CREATE TABLE IF NOT EXISTS customer_events (
  id              INTEGER PRIMARY KEY,
  application_id  INTEGER NOT NULL REFERENCES customer_applications(id) ON DELETE CASCADE,
  admin_id        INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  action          TEXT NOT NULL,
  from_status     TEXT,
  to_status       TEXT,
  note            TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_events ON customer_events(application_id, id);

-- ═════════════ الموارد البشرية ═════════════
-- الملف الوظيفي (بيانات حساسة منفصلة عن جدول الموظفين المستخدم في الاستبيان)
CREATE TABLE IF NOT EXISTS hr_profiles (
  employee_id        INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
  national_id        TEXT,
  id_type            TEXT,
  id_expiry          TEXT,
  birth_date         TEXT,
  gender             TEXT,
  nationality        TEXT,
  marital_status     TEXT,
  phone              TEXT,
  whatsapp           TEXT,
  email              TEXT,
  address            TEXT,
  emergency_name     TEXT,
  emergency_phone    TEXT,
  emergency_relation TEXT,
  hire_date          TEXT,
  qualification      TEXT,
  manager_id         INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  bank_name          TEXT,
  bank_account       TEXT,
  notes              TEXT,
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- مستندات الموظف (تُحفظ داخل قاعدة البيانات ولا تُخدم كملفات عامة)
CREATE TABLE IF NOT EXISTS hr_documents (
  id                   INTEGER PRIMARY KEY,
  employee_id          INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind                 TEXT NOT NULL,
  label                TEXT,
  expiry_date          TEXT,
  filename             TEXT,
  mime                 TEXT NOT NULL,
  size                 INTEGER NOT NULL,
  sha256               TEXT NOT NULL,
  content              BLOB NOT NULL,
  visible_to_employee  INTEGER NOT NULL DEFAULT 0,
  uploaded_by          INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_hr_documents_emp ON hr_documents(employee_id);

-- عقود العمل (البنود تُحفظ نسخة منها في العقد نفسه حتى لا يتغير عقد موقّع بتعديل القالب)
CREATE TABLE IF NOT EXISTS hr_contracts (
  id                  INTEGER PRIMARY KEY,
  reference           TEXT UNIQUE,
  employee_id         INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind                TEXT NOT NULL CHECK (kind IN ('full_time','part_time','temporary','probation')),
  status              TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','ended','terminated')),
  job_title           TEXT,
  department_id       INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  work_location       TEXT,
  start_date          TEXT NOT NULL,
  end_date            TEXT,
  probation_months    INTEGER NOT NULL DEFAULT 0,
  basic_salary        REAL,
  allowances          TEXT,
  currency            TEXT NOT NULL DEFAULT 'YER',
  weekly_hours        INTEGER,
  annual_leave_days   INTEGER,
  notice_days         INTEGER,
  clauses             TEXT NOT NULL,
  extra_terms         TEXT,
  previous_id         INTEGER REFERENCES hr_contracts(id) ON DELETE SET NULL,
  signed_document_id  INTEGER REFERENCES hr_documents(id) ON DELETE SET NULL,
  end_reason          TEXT,
  created_by          INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  activated_at        TEXT,
  ended_at            TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_hr_contracts_emp ON hr_contracts(employee_id, status);

-- حسابات بوابة الموظف (كلمات المرور مشفّرة scrypt فقط)
CREATE TABLE IF NOT EXISTS employee_accounts (
  employee_id      INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
  password_hash    TEXT NOT NULL,
  must_change      INTEGER NOT NULL DEFAULT 1,
  is_enabled       INTEGER NOT NULL DEFAULT 1,
  session_version  INTEGER NOT NULL DEFAULT 1,
  failed_attempts  INTEGER NOT NULL DEFAULT 0,
  locked_until     TEXT,
  last_login_at    TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- أجهزة الموظف الموثوقة (الدخول السريع بالرمز السري أو البصمة). الرمز المميز مخزّن مُجزّأً (sha256) فقط.
CREATE TABLE IF NOT EXISTS employee_devices (
  id               TEXT PRIMARY KEY,
  employee_id      INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  token_hash       TEXT NOT NULL,
  name             TEXT,
  session_version  INTEGER NOT NULL,
  pin_hash         TEXT,
  pin_fails        INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at     TEXT,
  revoked_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_employee_devices_emp ON employee_devices(employee_id);
-- مفاتيح المرور (WebAuthn) المرتبطة بجهاز موثوق
CREATE TABLE IF NOT EXISTS employee_passkeys (
  credential_id    TEXT PRIMARY KEY,
  device_id        TEXT NOT NULL REFERENCES employee_devices(id) ON DELETE CASCADE,
  employee_id      INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  public_key       TEXT NOT NULL,
  counter          BIGINT NOT NULL DEFAULT 0,
  transports       TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_employee_passkeys_dev ON employee_passkeys(device_id);

-- إشعارات الموظفين
CREATE TABLE IF NOT EXISTS employee_notifications (
  id           INTEGER PRIMARY KEY,
  employee_id  INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  batch_id     TEXT,
  kind         TEXT NOT NULL DEFAULT 'general',
  title        TEXT NOT NULL,
  body         TEXT,
  link         TEXT,
  read_at      TEXT,
  created_by   INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_emp_notif ON employee_notifications(employee_id, id);
CREATE INDEX IF NOT EXISTS idx_emp_notif_batch ON employee_notifications(batch_id);

-- اشتراكات إشعارات الجوال (Web Push)
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id            INTEGER PRIMARY KEY,
  employee_id   INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  endpoint      TEXT NOT NULL UNIQUE,
  p256dh        TEXT NOT NULL,
  auth          TEXT NOT NULL,
  user_agent    TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_push_emp ON push_subscriptions(employee_id);

-- طلبات الموظفين (إجازة، استئذان، سلفة، خطاب، شكوى، تظلّم…)
CREATE TABLE IF NOT EXISTS hr_requests (
  id               INTEGER PRIMARY KEY,
  reference        TEXT NOT NULL UNIQUE,
  employee_id      INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  type             TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_review','approved','rejected','completed','cancelled')),
  data             TEXT NOT NULL DEFAULT '{}',
  details          TEXT,
  attachment       BLOB,
  attachment_name  TEXT,
  attachment_mime  TEXT,
  attachment_size  INTEGER,
  decided_by       INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  decided_at       TEXT,
  decision_note    TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_hr_requests_emp ON hr_requests(employee_id, id);
CREATE INDEX IF NOT EXISTS idx_hr_requests_status ON hr_requests(status, type);

-- سجل الطلب: ردود الموظف والإدارة وتغييرات الحالة (internal = ملاحظة داخلية لا يراها الموظف)
CREATE TABLE IF NOT EXISTS hr_request_events (
  id           INTEGER PRIMARY KEY,
  request_id   INTEGER NOT NULL REFERENCES hr_requests(id) ON DELETE CASCADE,
  author_type  TEXT NOT NULL CHECK (author_type IN ('employee','admin')),
  admin_id     INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  kind         TEXT NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment','status')),
  to_status    TEXT,
  body         TEXT,
  internal     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_hr_request_events ON hr_request_events(request_id, id);

-- ═════════════ الدوام والحضور ═════════════
-- الورديات (قابلة للتعديل)
CREATE TABLE IF NOT EXISTS hr_shifts (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL,
  start_time     TEXT NOT NULL,
  end_time       TEXT NOT NULL,
  color          TEXT NOT NULL DEFAULT 'turq',
  is_active      INTEGER NOT NULL DEFAULT 1,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- جدول الدوام: يوم واحد لكل موظف (وردية أو راحة)، مع نسخة من وقت الوردية حتى لا يتغيّر السجل بتعديل الوردية لاحقاً
CREATE TABLE IF NOT EXISTS hr_schedule (
  id           INTEGER PRIMARY KEY,
  employee_id  INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  work_date    TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('shift','off')),
  shift_id     INTEGER REFERENCES hr_shifts(id) ON DELETE SET NULL,
  start_time   TEXT,
  end_time     TEXT,
  updated_by   INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_hr_schedule_date ON hr_schedule(work_date);

-- الأسابيع المنشورة (لا يرى الموظف جدول أسبوع قبل نشره)
CREATE TABLE IF NOT EXISTS hr_schedule_weeks (
  week_start    TEXT PRIMARY KEY,
  published_at  TEXT NOT NULL,
  published_by  INTEGER REFERENCES admin_users(id) ON DELETE SET NULL
);

-- الإجازات الرسمية (عيد الفطر، عيد الأضحى…)
CREATE TABLE IF NOT EXISTS hr_holidays (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  start_date  TEXT NOT NULL,
  end_date    TEXT NOT NULL,
  created_by  INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- سجل الحضور والانصراف (يوم عمل واحد لكل موظف)
CREATE TABLE IF NOT EXISTS hr_attendance (
  id           INTEGER PRIMARY KEY,
  employee_id  INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  work_date    TEXT NOT NULL,
  check_in     TEXT,
  check_out    TEXT,
  in_method    TEXT,
  out_method   TEXT,
  in_ip        TEXT,
  out_ip       TEXT,
  note         TEXT,
  edited_by    INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_hr_attendance_date ON hr_attendance(work_date);

-- ═════════════ الرواتب (المرحلة الرابعة) ═════════════
-- مسيّر شهري: يُراجَع ويُعدَّل ثم يُعتمد ويُقفل، ثم يُصدَّر لنظام المحاسبة. النظام لا يصرف الرواتب.
CREATE TABLE IF NOT EXISTS hr_payroll_runs (
  id           INTEGER PRIMARY KEY,
  period       TEXT NOT NULL UNIQUE,
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  from_date    TEXT NOT NULL,
  to_date      TEXT NOT NULL,
  notes        TEXT,
  created_by   INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  approved_by  INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  approved_at  TEXT,
  exported_at  TEXT,
  calculated_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS hr_payroll_lines (
  id                  INTEGER PRIMARY KEY,
  run_id              INTEGER NOT NULL REFERENCES hr_payroll_runs(id) ON DELETE CASCADE,
  employee_id         INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  contract_id         INTEGER REFERENCES hr_contracts(id) ON DELETE SET NULL,
  employee_number     TEXT NOT NULL,
  full_name           TEXT NOT NULL,
  department_name     TEXT,
  job_title           TEXT,
  currency            TEXT NOT NULL,
  monthly_basic       REAL NOT NULL DEFAULT 0,
  monthly_allowances  REAL NOT NULL DEFAULT 0,
  allowances          TEXT NOT NULL DEFAULT '[]',
  paid_days           INTEGER NOT NULL DEFAULT 0,
  period_days         INTEGER NOT NULL DEFAULT 30,
  basic               REAL NOT NULL DEFAULT 0,
  allowances_total    REAL NOT NULL DEFAULT 0,
  gross               REAL NOT NULL DEFAULT 0,
  attendance          TEXT NOT NULL DEFAULT '{}',
  late_deduction      REAL NOT NULL DEFAULT 0,
  absence_deduction   REAL NOT NULL DEFAULT 0,
  attendance_override REAL,
  advance_suggested   REAL NOT NULL DEFAULT 0,
  advance_override    REAL,
  advances            TEXT NOT NULL DEFAULT '[]',
  bonus               REAL NOT NULL DEFAULT 0,
  other_deduction     REAL NOT NULL DEFAULT 0,
  attendance_deduction REAL NOT NULL DEFAULT 0,
  advance_deduction   REAL NOT NULL DEFAULT 0,
  net                 REAL NOT NULL DEFAULT 0,
  note                TEXT,
  updated_by          INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (run_id, employee_id)
);
CREATE INDEX IF NOT EXISTS idx_hr_payroll_lines_employee ON hr_payroll_lines(employee_id);

-- ═════════════ العهد والأصول الثابتة ═════════════
-- سجل الأصول (أجهزة، خزائن، أثاث، مركبات…) مع الإهلاك بالقسط الثابت، والعهد المسلّمة للموظفين (أصل أو نقد أو غرض آخر).
CREATE TABLE IF NOT EXISTS assets (
  id                  INTEGER PRIMARY KEY,
  code                TEXT NOT NULL UNIQUE,
  name                TEXT NOT NULL,
  category            TEXT NOT NULL,
  brand               TEXT,
  model               TEXT,
  serial_number       TEXT,
  department_id       INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  location_note       TEXT,
  purchase_date       TEXT,
  purchase_cost       REAL,
  currency            TEXT NOT NULL DEFAULT 'YER',
  supplier            TEXT,
  invoice_number      TEXT,
  warranty_until      TEXT,
  useful_life_months  INTEGER,
  salvage_value       REAL NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','assigned','maintenance','lost','disposed')),
  condition           TEXT NOT NULL DEFAULT 'good' CHECK (condition IN ('new','good','fair','damaged')),
  notes               TEXT,
  disposed_at         TEXT,
  disposal_reason     TEXT,
  created_by          INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_assets_status ON assets(status);

CREATE TABLE IF NOT EXISTS asset_custody (
  id                    INTEGER PRIMARY KEY,
  reference             TEXT NOT NULL UNIQUE,
  employee_id           INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind                  TEXT NOT NULL CHECK (kind IN ('asset','cash','item')),
  asset_id              INTEGER REFERENCES assets(id) ON DELETE SET NULL,
  description           TEXT NOT NULL,
  quantity              INTEGER NOT NULL DEFAULT 1,
  amount                REAL,
  currency              TEXT,
  issued_date           TEXT NOT NULL,
  expected_return_date  TEXT,
  condition_out         TEXT,
  issue_note            TEXT,
  issued_by             INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  acknowledged_at       TEXT,
  status                TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','returned','lost')),
  returned_date         TEXT,
  condition_in          TEXT,
  returned_amount       REAL,
  return_note           TEXT,
  received_by           INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_asset_custody_employee ON asset_custody(employee_id, status);
CREATE INDEX IF NOT EXISTS idx_asset_custody_asset ON asset_custody(asset_id);

CREATE TABLE IF NOT EXISTS asset_events (
  id           INTEGER PRIMARY KEY,
  asset_id     INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,
  employee_id  INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  custody_id   INTEGER REFERENCES asset_custody(id) ON DELETE SET NULL,
  note         TEXT,
  admin_id     INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_asset_events_asset ON asset_events(asset_id);

-- متابعة شخصية بعد الاستبيان: رد الإدارة + أسئلة توضيح لموظف واحد (للاستبيان السري فقط، لا المجهول)
CREATE TABLE IF NOT EXISTS survey_followups (
  id           INTEGER PRIMARY KEY,
  survey_id    INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  response_id  INTEGER NOT NULL REFERENCES survey_responses(id) ON DELETE CASCADE,
  employee_id  INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  message      TEXT,
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','closed')),
  created_by   INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  answered_at  TEXT,
  closed_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_followups_employee ON survey_followups(employee_id, id);
CREATE INDEX IF NOT EXISTS idx_followups_response ON survey_followups(response_id);
CREATE INDEX IF NOT EXISTS idx_followups_survey ON survey_followups(survey_id, id);

CREATE TABLE IF NOT EXISTS survey_followup_items (
  id           INTEGER PRIMARY KEY,
  followup_id  INTEGER NOT NULL REFERENCES survey_followups(id) ON DELETE CASCADE,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  question     TEXT NOT NULL,
  answer       TEXT,
  answered_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_followup_items ON survey_followup_items(followup_id, sort_order);

-- ═════ إدارة المناديب (المرحلة الأولى: قراءة فقط) ═════
-- في الإنتاج: ag_* «عروض قراءة» (VIEWS) داخل مخطط hudhaifa_hr فوق جداول نظام المناديب القائم (مخطط public)
-- تُنشأ بترحيل منفصل، وتعرض أعمدة آمنة فقط (لا رمز PIN ولا رقم بطاقة كامل). لا كتابة على نظام المناديب إطلاقاً.
-- محلياً وفي الاختبارات: جداول بنفس الأسماء والأعمدة تُملأ ببيانات تجريبية.
CREATE TABLE IF NOT EXISTS ag_users (id TEXT PRIMARY KEY, username TEXT, display_name TEXT, role TEXT, is_active BOOLEAN, last_login TEXT, account_number TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS ag_companies (id TEXT PRIMARY KEY, name TEXT, account_number TEXT);
CREATE TABLE IF NOT EXISTS ag_bank_accounts (id TEXT PRIMARY KEY, name TEXT, account_number TEXT, internal_account_number TEXT, company_id TEXT, financial_ceiling REAL, reset_time TEXT, card_holder TEXT, card_last4 TEXT);
CREATE TABLE IF NOT EXISTS ag_debtors (id TEXT PRIMARY KEY, name TEXT, debt_amount REAL, region TEXT, phone TEXT, whatsapp TEXT, assigned_agents TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS ag_transactions (id TEXT PRIMARY KEY, type TEXT, amount REAL, date TEXT, time TEXT, agent_id TEXT, company_id TEXT, bank_account_id TEXT, customer_id TEXT, customer_name TEXT,
  from_agent_id TEXT, to_agent_id TEXT, expense_type TEXT, details TEXT, is_reversed BOOLEAN, reverses_id TEXT, approval_status TEXT, executed_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS ag_ledger (id TEXT PRIMARY KEY, voucher_number TEXT, date TEXT, account_id TEXT, debit REAL, credit REAL, description TEXT, reference_id TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS ag_balances (account_id TEXT PRIMARY KEY, balance REAL, last_updated TEXT);
CREATE TABLE IF NOT EXISTS ag_failed_deposits (id TEXT PRIMARY KEY, date TEXT, time TEXT, bank_account_id TEXT, account_number TEXT, amount REAL, agent_id TEXT, status TEXT, refund_amount REAL,
  rejection_reason TEXT, branch_name TEXT, region TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS ag_transfer_requests (id TEXT PRIMARY KEY, from_user_id TEXT, to_user_id TEXT, amount REAL, reason TEXT, status TEXT, rejection_reason TEXT, created_at TEXT);
-- المرحلة الرابعة: قيود المندوب (عرض في الإنتاج) + إشعارات تجريبية (محلياً فقط؛ الإنتاج يقرأ إشعارات النظام القديم عبر دالة)
CREATE TABLE IF NOT EXISTS ag_user_limits (id TEXT PRIMARY KEY, allowed_companies TEXT, allowed_banks TEXT, allowed_users TEXT);
CREATE TABLE IF NOT EXISTS ag_demo_notifications (id TEXT PRIMARY KEY, title TEXT, body TEXT, type TEXT, target TEXT, read_by TEXT, metadata TEXT, created_at TEXT);
-- المرحلة الخامسة: حسابات المصروفات وسجل الإقفال اليومي (عروض في الإنتاج)
CREATE TABLE IF NOT EXISTS ag_expense_accounts (id TEXT PRIMARY KEY, name TEXT, code TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS ag_daily_closings (id TEXT PRIMARY KEY, date TEXT, closing_data TEXT, created_at TEXT);
-- ربط حساب المندوب (في نظام المناديب) بملفه الوظيفي في الموارد البشرية — جدول حقيقي في كل البيئات
CREATE TABLE IF NOT EXISTS agent_links (
  agent_id     TEXT PRIMARY KEY,
  employee_id  INTEGER NOT NULL UNIQUE REFERENCES employees(id) ON DELETE CASCADE,
  linked_by    INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  linked_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- المرحلة الثالثة: ربط مستخدم لوحتنا بحساب إدارة (admin / admin_assistant) في نظام المناديب؛ العمليات تُنفّذ بهويته
CREATE TABLE IF NOT EXISTS agent_operators (
  admin_id    INTEGER PRIMARY KEY REFERENCES admin_users(id) ON DELETE CASCADE,
  ag_user_id  TEXT NOT NULL UNIQUE,
  linked_by   INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  linked_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- مفضلة المندوب في بوابته (شركات، عملاء مدينون، حسابات بنكية) — في نظامنا فقط
CREATE TABLE IF NOT EXISTS agent_favorites (
  employee_id  INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('company', 'debtor', 'bank')),
  ref_id       TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (employee_id, kind, ref_id)
);
-- إقرار المندوب بالتنبيهات الملزمة في بوابته (مثل: إضافة رصيد العهدة الافتتاحي قبل أي عملية)
CREATE TABLE IF NOT EXISTS agent_notice_acks (
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  notice      TEXT NOT NULL,
  amount      REAL,
  transaction_id TEXT,
  acked_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (employee_id, notice)
);

-- سجل أرشيفات الإقفال السنوي لنظام المناديب (البصمة فقط؛ الملف نفسه عند المدير)
CREATE TABLE IF NOT EXISTS ag_year_archives (
  id           TEXT PRIMARY KEY,
  year         INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  bytes        INTEGER,
  fingerprint  TEXT NOT NULL,
  counts       TEXT,
  created_by   INTEGER,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_at    TEXT,
  close_result TEXT
);
