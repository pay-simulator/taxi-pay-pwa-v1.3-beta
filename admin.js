import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  browserLocalPersistence,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
  updateDoc,
  serverTimestamp,
  orderBy,
  query
} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { parsePreregistrationRows, importPreregistrationRecord } from './preregistration-import.js';
import { writeAuditLog, listAuditLogs, auditLogsToCsv, downloadCsv } from './audit-log.js';

const config = window.TAXI_PAY_FIREBASE_CONFIG || {};

const gate = document.getElementById('adminAuthGate');
const message = document.getElementById('adminMessage');
const usersBody = document.getElementById('usersBody');
const allowlistBody = document.getElementById('allowlistBody');

function formatTimestamp(timestamp) {
  try {
    return timestamp?.toDate().toLocaleString('ja-JP') || '—';
  } catch {
    return '—';
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[character]
  );
}

function setStatus(element, text = '', kind = '') {
  element.textContent = text;
  element.dataset.kind = kind;
}

function errorText(error, fallback) {
  console.error(error);
  const code = error?.code ? `（${error.code}）` : '';
  return `${error?.message || fallback}${code}`;
}

function showGate(text = '管理者のGoogleアカウントでログインしてください。') {
  document.body.classList.add('auth-pending');
  gate.hidden = false;
  setStatus(message, text, text.includes('してください') ? 'info' : 'error');
}

function showPage() {
  document.body.classList.remove('auth-pending');
  gate.hidden = true;
  setStatus(message);
}

function positiveInteger(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`${label}は1人以上の整数で入力してください。`);
  }
  return number;
}

async function sha256(text) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text.trim())
  );

  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

if (!config.enabled || !config.apiKey || config.apiKey === 'REPLACE_ME') {
  showGate('Firebaseの初期設定が未完了です。firebase-config.jsを確認してください。');
} else {
  const app = initializeApp(config);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const provider = new GoogleAuthProvider();

  provider.setCustomParameters({ prompt: 'select_account' });

  document.getElementById('adminGoogleLogin').addEventListener('click', async () => {
    setStatus(message, 'Googleアカウントを確認しています…', 'info');

    try {
      await setPersistence(auth, browserLocalPersistence);
      await signInWithPopup(auth, provider);
    } catch (error) {
      const code = error?.code || '';

      if (code === 'auth/popup-blocked' || code === 'auth/cancelled-popup-request') {
        await signInWithRedirect(auth, provider);
        return;
      }

      if (code === 'auth/popup-closed-by-user') {
        setStatus(message, 'Googleログインがキャンセルされました。', 'error');
      } else if (code === 'auth/unauthorized-domain') {
        setStatus(
          message,
          'この公開URLがFirebase Authenticationの承認済みドメインに登録されていません。',
          'error'
        );
      } else {
        setStatus(message, errorText(error, 'Googleログインできませんでした。'), 'error');
      }
    }
  });

  document.getElementById('adminLogout').addEventListener('click', async () => {
    await signOut(auth);
  });

  document.getElementById('codeForm').addEventListener('submit', async (event) => {
    event.preventDefault();

    const form = event.currentTarget;
    const status = document.getElementById('codeStatus');

    try {
      setStatus(status, '登録しています…', 'info');

      const code = document.getElementById('newAccessCode').value.trim();
      const maxUses = positiveInteger(
        document.getElementById('newAccessMaxUses').value,
        '利用上限'
      );

      if (!code) throw new Error('利用コードを入力してください。');

      const codeRef = doc(db, 'accessCodes', await sha256(code));
      const existing = await getDoc(codeRef);

      if (existing.exists()) {
        throw new Error('この利用コードは既に登録されています。上限変更欄を使用してください。');
      }

      await setDoc(codeRef, {
        active: true,
        version: 'v1.3-beta',
        maxUses,
        usageCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });

      setStatus(
        status,
        `新しい利用コードを登録しました。利用上限は${maxUses}人です。`,
        'success'
      );

      form.reset();
      document.getElementById('newAccessMaxUses').value = '10';
    } catch (error) {
      setStatus(status, errorText(error, '利用コードを登録できませんでした。'), 'error');
    }
  });

  document.getElementById('limitForm').addEventListener('submit', async (event) => {
    event.preventDefault();

    const status = document.getElementById('limitStatus');

    try {
      setStatus(status, '変更しています…', 'info');

      const code = document.getElementById('limitAccessCode').value.trim();
      const maxUses = positiveInteger(
        document.getElementById('limitMaxUses').value,
        '新しい利用上限'
      );

      if (!code) throw new Error('利用コードを入力してください。');

      const codeRef = doc(db, 'accessCodes', await sha256(code));
      const snapshot = await getDoc(codeRef);

      if (!snapshot.exists()) {
        throw new Error('入力された利用コードは登録されていません。');
      }

      const usageCount = Number(snapshot.data().usageCount || 0);

      if (!Number.isInteger(usageCount) || usageCount < 0) {
        throw new Error('現在の登録人数が不正です。');
      }

      if (maxUses < usageCount) {
        throw new Error(
          `現在${usageCount}人が登録済みのため、上限を${maxUses}人には減らせません。`
        );
      }

      await updateDoc(codeRef, {
        active: true,
        version: 'v1.3-beta',
        maxUses,
        updatedAt: serverTimestamp()
      });

      setStatus(
        status,
        `利用上限を${maxUses}人に変更しました。現在${usageCount}人が登録済みです。`,
        'success'
      );
    } catch (error) {
      setStatus(status, errorText(error, '利用上限を変更できませんでした。'), 'error');
    }
  });

  document.getElementById('allowlistForm').addEventListener('submit', async (event) => {
    event.preventDefault();

    const form = event.currentTarget;
    const status = document.getElementById('allowlistStatus');

    try {
      setStatus(status, '追加しています…', 'info');

      const email = document.getElementById('allowEmail').value.trim().toLowerCase();
      const displayName = document.getElementById('allowDisplayName').value.trim();

      if (!email) throw new Error('メールアドレスを入力してください。');

      const allowRef = doc(db, 'betaAllowlist', email);
      const existing = await getDoc(allowRef);

      if (existing.exists()) {
        throw new Error('このメールアドレスは既に許可リストへ登録されています。');
      }

      await setDoc(allowRef, {
        email,
        displayName,
        enabled: true,
        invitationUsed: false,
        registeredUid: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });

      setStatus(status, '許可リストへ追加しました。', 'success');
      form.reset();
      await loadAllowlist();
    } catch (error) {
      setStatus(status, errorText(error, '許可リストへ追加できませんでした。'), 'error');
    }
  });

  async function loadAllowlist() {
    const snapshot = await getDocs(collection(db, 'betaAllowlist'));

    const entries = snapshot.docs
      .map((item) => ({ id: item.id, ...item.data() }))
      .sort((left, right) => left.id.localeCompare(right.id, 'ja'));

    allowlistBody.innerHTML = '';

    for (const entry of entries) {
      const row = document.createElement('tr');

      row.innerHTML = `
        <td>${escapeHtml(entry.displayName || '—')}</td>
        <td>${escapeHtml(entry.id)}</td>
        <td>${entry.enabled === true ? '許可' : '停止'}</td>
        <td>${entry.invitationUsed === true ? '登録済み' : '未登録'}</td>
        <td>
          <button
            type="button"
            data-allow-email="${escapeHtml(entry.id)}"
            data-enabled="${entry.enabled === true}"
          >
            ${entry.enabled === true ? '利用停止' : '利用再開'}
          </button>
        </td>
      `;

      allowlistBody.appendChild(row);
    }
  }

  allowlistBody.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-allow-email]');
    if (!button) return;

    const nextEnabled = button.dataset.enabled !== 'true';
    const action = nextEnabled ? '利用を再開' : '利用を停止';

    if (!confirm(`${button.dataset.allowEmail} の${action}しますか？`)) return;

    try {
      button.disabled = true;

      await updateDoc(
        doc(db, 'betaAllowlist', button.dataset.allowEmail),
        {
          enabled: nextEnabled,
          updatedAt: serverTimestamp()
        }
      );

      await loadAllowlist();
    } catch (error) {
      alert(errorText(error, '許可状態を変更できませんでした。'));
      button.disabled = false;
    }
  });

  async function loadUsers() {
    const status = document.getElementById('adminStatus');
    setStatus(status, '読み込み中…', 'info');

    try {
      const snapshot = await getDocs(
        query(collection(db, 'users'), orderBy('createdAt', 'desc'))
      );

      const users = snapshot.docs.map((item) => ({
        id: item.id,
        ...item.data()
      }));

      usersBody.innerHTML = '';

      let activeCount = 0;
      let lockedCount = 0;

      for (const user of users) {
        if (user.status === 'active') activeCount += 1;
        else lockedCount += 1;

        const row = document.createElement('tr');

        row.innerHTML = `
          <td>${escapeHtml(user.name || user.displayName || '—')}</td>
          <td>${escapeHtml(user.email || '—')}</td>
          <td>${escapeHtml(user.plan || '—')}</td>
          <td>${user.status === 'active' ? '利用中' : '利用停止'}</td>
          <td>${formatTimestamp(user.createdAt)}</td>
          <td>${formatTimestamp(user.lastLoginAt)}</td>
          <td>
            <button
              type="button"
              data-user-id="${escapeHtml(user.id)}"
              data-status="${escapeHtml(user.status || '')}"
            >
              ${user.status === 'active' ? '利用停止' : '利用再開'}
            </button>
          </td>
        `;

        usersBody.appendChild(row);
      }

      document.getElementById('userCount').textContent = `${users.length}人`;
      document.getElementById('activeCount').textContent = `${activeCount}人`;
      document.getElementById('lockedCount').textContent = `${lockedCount}人`;
      setStatus(status);
    } catch (error) {
      setStatus(status, errorText(error, '利用者一覧を読み込めませんでした。'), 'error');
    }
  }

  usersBody.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-user-id]');
    if (!button) return;

    const nextStatus = button.dataset.status === 'active' ? 'locked' : 'active';
    const action = nextStatus === 'locked' ? '利用停止' : '利用再開';

    if (!confirm(`このユーザーを${action}にしますか？`)) return;

    try {
      button.disabled = true;

      await updateDoc(
        doc(db, 'users', button.dataset.userId),
        {
          status: nextStatus,
          statusUpdatedAt: serverTimestamp()
        }
      );

      await loadUsers();
    } catch (error) {
      alert(errorText(error, '利用状態を変更できませんでした。'));
      button.disabled = false;
    }
  });


  let preregistrationPreview = null;
  let currentAdminProfile = null;
  let currentAuditLogs = [];

  function actorOf(user) {
    const role = currentAdminProfile?.role || 'system_admin';
    return {
      uid: user.uid,
      email: user.email || null,
      name: user.displayName || currentAdminProfile?.displayName || null,
      roles: [role]
    };
  }

  function renderPreregistrationPreview(result) {
    const body = document.getElementById('preregistrationBody');
    body.innerHTML = '';
    for (const record of result.records) {
      const row = document.createElement('tr');
      row.innerHTML = `<td>${record.sourceRow}</td><td>${escapeHtml(record.name)}</td><td>${escapeHtml(record.email)}</td><td>${escapeHtml(record.driverNumber || '登録待ち')}</td><td>${escapeHtml(record.officeName)}</td><td>取込可能</td>`;
      body.appendChild(row);
    }
    for (const item of result.errors) {
      const row = document.createElement('tr');
      row.innerHTML = `<td>${item.sourceRow}</td><td>${escapeHtml(item.record.name)}</td><td>${escapeHtml(item.record.email)}</td><td>${escapeHtml(item.record.driverNumber || '—')}</td><td>${escapeHtml(item.record.officeName)}</td><td>${escapeHtml(item.errors.join('・'))}</td>`;
      body.appendChild(row);
    }
  }

  document.getElementById('previewPreregistration').addEventListener('click', async () => {
    const status = document.getElementById('preregistrationStatus');
    try {
      const file = document.getElementById('preregistrationFile').files[0];
      if (!file) throw new Error('事前登録マスターExcelを選択してください。');
      if (!window.XLSX) throw new Error('Excel読込ライブラリを読み込めませんでした。');
      setStatus(status, 'Excelを確認しています…', 'info');
      const data = await file.arrayBuffer();
      const workbook = window.XLSX.read(data, { type: 'array' });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
      preregistrationPreview = parsePreregistrationRows(rows);
      renderPreregistrationPreview(preregistrationPreview);
      document.getElementById('importPreregistration').disabled = preregistrationPreview.records.length === 0;
      setStatus(status, `取込可能${preregistrationPreview.records.length}件、要修正${preregistrationPreview.errors.length}件です。`, preregistrationPreview.errors.length ? 'info' : 'success');
    } catch (error) {
      preregistrationPreview = null;
      document.getElementById('importPreregistration').disabled = true;
      setStatus(status, errorText(error, 'Excelを確認できませんでした。'), 'error');
    }
  });

  document.getElementById('importPreregistration').addEventListener('click', async () => {
    const status = document.getElementById('preregistrationStatus');
    const user = auth.currentUser;
    if (!user || !preregistrationPreview) return;
    if (!confirm(`${preregistrationPreview.records.length}件をFirestoreへ取り込みますか？`)) return;
    try {
      const button = document.getElementById('importPreregistration');
      button.disabled = true;
      let completed = 0;
      for (const record of preregistrationPreview.records) {
        await importPreregistrationRecord(db, actorOf(user), record);
        completed += 1;
        setStatus(status, `${completed}/${preregistrationPreview.records.length}件を取り込みました。`, 'info');
      }
      setStatus(status, `${completed}件の取込が完了しました。`, 'success');
      await loadAuditLogs();
    } catch (error) {
      setStatus(status, errorText(error, '事前登録マスターを取り込めませんでした。'), 'error');
      document.getElementById('importPreregistration').disabled = false;
    }
  });

  async function loadAuditLogs() {
    const status = document.getElementById('auditStatus');
    try {
      setStatus(status, '監査ログを読み込んでいます…', 'info');
      currentAuditLogs = await listAuditLogs(db, { limit: 500 });
      const body = document.getElementById('auditBody');
      body.innerHTML = currentAuditLogs.map(log => `<tr><td>${escapeHtml(formatTimestamp(log.occurredAt))}</td><td>${escapeHtml(log.action || '—')}</td><td>${escapeHtml(log.actorName || log.actorEmail || '—')}</td><td>${escapeHtml(log.targetName || log.targetId || '—')}</td><td>${escapeHtml(log.result || '—')}</td></tr>`).join('');
      setStatus(status, `${currentAuditLogs.length}件を表示しています。`, 'success');
    } catch (error) {
      setStatus(status, errorText(error, '監査ログを読み込めませんでした。'), 'error');
    }
  }

  document.getElementById('reloadAuditLogs').addEventListener('click', loadAuditLogs);
  document.getElementById('exportAuditLogs').addEventListener('click', async () => {
    const user = auth.currentUser;
    if (!user) return;
    if (!currentAuditLogs.length) await loadAuditLogs();
    downloadCsv(`audit-log-${new Date().toISOString().slice(0,10)}.csv`, auditLogsToCsv(currentAuditLogs));
    await writeAuditLog(db, actorOf(user), {
      action: 'audit.exported', targetType: 'auditLogs', targetId: 'csv', after: { count: currentAuditLogs.length }
    });
  });

  getRedirectResult(auth).catch((error) => {
    setStatus(message, errorText(error, 'Googleログインに失敗しました。'), 'error');
  });

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      showGate();
      return;
    }

    try {
      const adminSnapshot = await getDoc(doc(db, 'admins', user.uid));

      if (!adminSnapshot.exists() || adminSnapshot.data().enabled === false) {
        await signOut(auth);
        showGate('このGoogleアカウントには管理者権限がありません。');
        return;
      }

      currentAdminProfile = adminSnapshot.data();
      showPage();
      await Promise.all([loadAllowlist(), loadUsers(), loadAuditLogs()]);
    } catch (error) {
      await signOut(auth).catch(() => {});
      showGate(errorText(error, '管理者権限を確認できませんでした。'));
    }
  });
}
