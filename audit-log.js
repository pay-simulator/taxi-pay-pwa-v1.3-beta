import {
  addDoc,
  collection,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  where
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

const AUDIT_COLLECTION = 'auditLogs';

function cleanObject(value) {
  if (!value || typeof value !== 'object') return value ?? null;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, item instanceof Date ? item.toISOString() : item])
  );
}

export async function writeAuditLog(db, actor, event) {
  if (!actor?.uid) throw new Error('監査ログの実行者を確認できません。');
  if (!event?.action) throw new Error('監査ログの操作種別がありません。');

  return addDoc(collection(db, AUDIT_COLLECTION), {
    schemaVersion: 1,
    occurredAt: serverTimestamp(),
    actorUid: actor.uid,
    actorEmail: actor.email || null,
    actorName: actor.name || null,
    actorRoles: Array.isArray(actor.roles) ? actor.roles : [],
    action: event.action,
    targetType: event.targetType || null,
    targetId: event.targetId || null,
    targetName: event.targetName || null,
    before: cleanObject(event.before),
    after: cleanObject(event.after),
    reason: event.reason || null,
    requestId: event.requestId || crypto.randomUUID(),
    result: event.result || 'success',
    source: event.source || 'admin_web'
  });
}

export async function listAuditLogs(db, filters = {}) {
  const clauses = [orderBy('occurredAt', 'desc'), limit(Math.min(filters.limit || 500, 2000))];
  if (filters.actorUid) clauses.unshift(where('actorUid', '==', filters.actorUid));
  if (filters.action) clauses.unshift(where('action', '==', filters.action));
  if (filters.targetId) clauses.unshift(where('targetId', '==', filters.targetId));
  const snapshot = await getDocs(query(collection(db, AUDIT_COLLECTION), ...clauses));
  return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
}

function csvEscape(value) {
  const text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export function auditLogsToCsv(logs) {
  const headers = [
    '日時','操作','実行者氏名','実行者メール','実行者UID','実行者権限',
    '対象種別','対象ID','対象名','変更前','変更後','理由','処理結果','リクエストID'
  ];
  const rows = logs.map(log => [
    log.occurredAt?.toDate?.().toLocaleString('ja-JP') || '',
    log.action, log.actorName, log.actorEmail, log.actorUid,
    (log.actorRoles || []).join('|'), log.targetType, log.targetId,
    log.targetName, log.before, log.after, log.reason, log.result, log.requestId
  ]);
  return [headers, ...rows].map(row => row.map(csvEscape).join(',')).join('\r\n');
}

export function downloadCsv(filename, csvText) {
  const blob = new Blob(['\uFEFF', csvText], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
