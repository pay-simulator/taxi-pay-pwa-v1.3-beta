import {
  doc,
  getDoc,
  runTransaction,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { writeAuditLog } from './audit-log.js';

const HEADER_ALIASES = {
  name: ['氏名', '氏名（必須）'],
  email: ['Googleアカウント', 'メールアドレス', 'Googleアカウント（メールアドレス/必須）'],
  driverNumber: ['乗務員番号', '乗務員番号（必須）'],
  officeName: ['営業所名', '営業所名（必須）'],
  shiftType: ['勤務形態', '勤務形態（任意）'],
  existingBetaUser: ['既存テストユーザー', 'v1.2利用者'],
  unionCategory: ['組合員区分'],
  status: ['利用状態'],
  note: ['備考'],
  importResult: ['登録結果']
};

function normalizeText(value) {
  return String(value ?? '').replace(/[\r\n\s　]+/g, '').trim();
}

function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

function canonicalHeader(value) {
  const source = normalizeText(value);
  return Object.entries(HEADER_ALIASES).find(([, aliases]) =>
    aliases.some(alias => source.includes(normalizeText(alias)))
  )?.[0] || null;
}

function normalizeStatus(value) {
  const text = normalizeText(value);
  if (text.includes('退職')) return 'retired';
  if (text.includes('停止')) return 'suspended';
  return 'active';
}

function normalizeUnionCategory(value) {
  const text = normalizeText(value);
  if (text.includes('非組合')) return 'non_union';
  if (text.includes('組合員')) return 'union_member';
  return 'unknown';
}

function normalizeShiftType(value) {
  const text = normalizeText(value);
  if (!text) return null;
  if (text.includes('隔日')) return 'alternate_day';
  if (text.includes('昼')) return 'day';
  if (text.includes('夜')) return 'night';
  return text;
}

export function parsePreregistrationRows(sheetRows) {
  const headerIndex = sheetRows.findIndex(row =>
    row.some(cell => canonicalHeader(cell) === 'email') &&
    row.some(cell => canonicalHeader(cell) === 'name')
  );
  if (headerIndex < 0) throw new Error('事前登録マスターの見出し行を確認できません。');

  const headerMap = new Map();
  sheetRows[headerIndex].forEach((value, index) => {
    const key = canonicalHeader(value);
    if (key && !headerMap.has(key)) headerMap.set(key, index);
  });

  const get = (row, key) => row[headerMap.get(key)] ?? null;
  const records = [];
  const errors = [];
  const seenEmails = new Set();
  const seenDriverNumbers = new Set();

  sheetRows.slice(headerIndex + 1).forEach((row, offset) => {
    const excelRow = headerIndex + offset + 2;
    const name = String(get(row, 'name') ?? '').trim();
    const email = normalizeEmail(get(row, 'email'));
    const rawDriverNumber = normalizeText(get(row, 'driverNumber'));
    const driverNumber = rawDriverNumber ? rawDriverNumber.replace(/\.0$/, '') : null;
    const officeName = String(get(row, 'officeName') ?? '').trim();

    if (!name && !email && !driverNumber && !officeName) return;
    const rowErrors = [];
    if (!name) rowErrors.push('氏名未入力');
    if (!email) rowErrors.push('Googleアカウント未入力');
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) rowErrors.push('Googleアカウント形式不正');
    if (!officeName) rowErrors.push('営業所名未入力');

    // v1.2既存利用者は乗務員番号の後日登録を許容する。
    const existingBetaUser = normalizeText(get(row, 'existingBetaUser')).includes('対象');
    if (!driverNumber && !existingBetaUser) rowErrors.push('乗務員番号未入力');
    if (email && seenEmails.has(email)) rowErrors.push('Googleアカウント重複');
    if (driverNumber && seenDriverNumbers.has(driverNumber)) rowErrors.push('乗務員番号重複');
    if (email) seenEmails.add(email);
    if (driverNumber) seenDriverNumbers.add(driverNumber);

    const record = {
      sourceRow: excelRow,
      name,
      email,
      driverNumber,
      driverNumberPending: !driverNumber && existingBetaUser,
      officeName,
      shiftType: normalizeShiftType(get(row, 'shiftType')),
      existingBetaUser,
      unionCategory: normalizeUnionCategory(get(row, 'unionCategory')),
      status: normalizeStatus(get(row, 'status')),
      note: String(get(row, 'note') ?? '').trim() || null
    };

    if (rowErrors.length) errors.push({ sourceRow: excelRow, errors: rowErrors, record });
    else records.push(record);
  });

  return { records, errors, headerIndex };
}

export async function importPreregistrationRecord(db, actor, record) {
  const preregRef = doc(db, 'preregistrations', record.email);
  const driverRef = record.driverNumber ? doc(db, 'driverNumberIndex', record.driverNumber) : null;
  let before = null;

  await runTransaction(db, async tx => {
    const current = await tx.get(preregRef);
    before = current.exists() ? current.data() : null;

    if (driverRef) {
      const driverIndex = await tx.get(driverRef);
      if (driverIndex.exists() && driverIndex.data().email !== record.email) {
        throw new Error(`乗務員番号${record.driverNumber}は別の利用者に登録済みです。`);
      }
      tx.set(driverRef, { email: record.email, updatedAt: serverTimestamp() }, { merge: true });
    }

    tx.set(preregRef, {
      ...record,
      email: record.email,
      enabled: record.status === 'active',
      importedAt: serverTimestamp(),
      importedBy: actor.uid,
      updatedAt: serverTimestamp(),
      createdAt: before?.createdAt || serverTimestamp()
    }, { merge: true });
  });

  await writeAuditLog(db, actor, {
    action: before ? 'preregistration.updated' : 'preregistration.created',
    targetType: 'preregistration',
    targetId: record.email,
    targetName: record.name,
    before,
    after: record,
    source: 'excel_import'
  });
}
