'use strict';

/** Records an administrative action. Never stores answers or passwords in details. */
async function audit(db, req, action, { entityType = null, entityId = null, details = null } = {}) {
  const admin = req && req.admin;
  (await db.prepare(`INSERT INTO admin_activity_logs (admin_id, username, action, entity_type, entity_id, details, ip)
              VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(admin ? admin.id : null, admin ? admin.username : (details && details.username) || null, action,
      entityType, entityId == null ? null : String(entityId),
      details ? JSON.stringify(details) : null, req ? req.ip : null));
}

module.exports = { audit };
