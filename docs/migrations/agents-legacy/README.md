# نسخ مرجعية من دوال نظام المناديب (public)

نُسخت حرفياً من قاعدة الإنتاج للقراءة فقط بتاريخ 2026-12-19، لغرضين:
1. **الرجوع (rollback):** `create_transaction_with_entries.original.sql` هو التعريف قبل الإصلاح الأمني.
2. **الاختبار المحلي:** `scripts/agents-live-sim.sh` يبني قاعدة محلية بنفس هذه الدوال ويختبر عليها دوال لوحتنا قبل أي تطبيق على الإنتاج.

لا تحتوي هذه الملفات على أي أسرار. (دالة `trigger_send_push` لم تُنسخ لأنها تحتوي سراً.)
- `get_pending_approvals.original.sql` — نسخة حرفية قبل «الإصلاح الأمني ٢» (للتراجع). نسخة approve/reject قبل الإصلاح نفسه في `approve_reject_reverse.original.sql`.
