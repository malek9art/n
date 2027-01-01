-- الدخول السريع لبوابة الموظف: الأجهزة الموثوقة ومفاتيح المرور (WebAuthn).
-- في مخطط hudhaifa_hr فقط، والصلاحيات لدور التطبيق hudhaifa_app وحده. لا يمس مخطط public.
-- الرمز المميز للجهاز والرمز السري مخزّنان مُجزّأين؛ البصمة لا تُخزَّن (مفتاح عام فقط).

CREATE TABLE IF NOT EXISTS hudhaifa_hr.employee_devices (
  id               TEXT PRIMARY KEY,
  employee_id      INTEGER NOT NULL REFERENCES hudhaifa_hr.employees(id) ON DELETE CASCADE,
  token_hash       TEXT NOT NULL,
  name             TEXT,
  session_version  INTEGER NOT NULL,
  pin_hash         TEXT,
  pin_fails        INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL DEFAULT hudhaifa_hr.now_iso(),
  last_used_at     TEXT,
  revoked_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_employee_devices_emp ON hudhaifa_hr.employee_devices(employee_id);

CREATE TABLE IF NOT EXISTS hudhaifa_hr.employee_passkeys (
  credential_id    TEXT PRIMARY KEY,
  device_id        TEXT NOT NULL REFERENCES hudhaifa_hr.employee_devices(id) ON DELETE CASCADE,
  employee_id      INTEGER NOT NULL REFERENCES hudhaifa_hr.employees(id) ON DELETE CASCADE,
  public_key       TEXT NOT NULL,
  counter          BIGINT NOT NULL DEFAULT 0,
  transports       TEXT,
  created_at       TEXT NOT NULL DEFAULT hudhaifa_hr.now_iso(),
  last_used_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_employee_passkeys_dev ON hudhaifa_hr.employee_passkeys(device_id);

REVOKE ALL ON hudhaifa_hr.employee_devices, hudhaifa_hr.employee_passkeys FROM PUBLIC;
REVOKE ALL ON hudhaifa_hr.employee_devices, hudhaifa_hr.employee_passkeys FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON hudhaifa_hr.employee_devices, hudhaifa_hr.employee_passkeys TO hudhaifa_app;
