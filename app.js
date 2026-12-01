/**
 * Idea Vote — 익명 아이디어 워크숍 & 실시간 투표 웹앱
 * Firebase Auth (Google + Anonymous) & Cloud Firestore Real-time Integration
 */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInAnonymously,
  signOut,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  query,
  where,
  orderBy,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const googleProvider = new GoogleAuthProvider();

const MAX_IDEA_LEN = 300;
const SUBMIT_COOLDOWN_MS = 2000;

// ==================== STATE ====================
const state = {
  view: 'landing', // 'landing' | 'login' | 'dashboard' | 'host-workshop' | 'participant'
  authUser: null, // Firebase User (either Google host or Anonymous participant)
  hostWorkshops: [],
  activeWorkshop: null,
  activeWorkshopId: null,
  ideas: [],
  myVotedIdeaIds: new Set(),
  hostSort: 'popular',
  partSort: 'popular',
  lastSubmitAt: 0,
  confirmCallback: null,
  unsubHostWorkshops: null,
  unsubWorkshop: null,
  unsubIdeas: null,
  unsubMyVotes: null,
};

// ==================== HELPERS ====================
function isHostUser(user = state.authUser) {
  return Boolean(user && !user.isAnonymous);
}

function toMillis(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts === 'number') return ts;
  if (ts.seconds) return ts.seconds * 1000;
  return 0;
}

function formatDateTime(ts) {
  const ms = toMillis(ts);
  if (!ms) return '-';
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

function formatTimeOnly(ts) {
  const ms = toMillis(ts);
  if (!ms) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function showToast(message) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 2800);
}

function getJoinUrl(code) {
  const url = new URL(window.location.href);
  url.search = `?code=${encodeURIComponent(code)}`;
  url.hash = '';
  return url.toString();
}

function getStatusLabel(status) {
  switch (status) {
    case 'waiting': return { text: '대기 중', cls: 'status-waiting' };
    case 'active': return { text: '진행 중', cls: 'status-active' };
    case 'paused': return { text: '일시 중지', cls: 'status-paused' };
    case 'ended': return { text: '종료됨', cls: 'status-ended' };
    default: return { text: '대기 중', cls: 'status-waiting' };
  }
}

async function generateUniqueJoinCode() {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const q = query(collection(db, 'workshops'), where('joinCode', '==', code));
    const snap = await getDocs(q);
    if (snap.empty) return code;
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}

function getSortedIdeas(sortBy) {
  const activeIdeas = state.ideas.filter((i) => !i.deleted);
  if (sortBy === 'latest') {
    return [...activeIdeas].sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
  }
  return [...activeIdeas].sort((a, b) => {
    if (b.likeCount !== a.likeCount) return b.likeCount - a.likeCount;
    return toMillis(b.createdAt) - toMillis(a.createdAt);
  });
}

function getPopularRankMap() {
  const sorted = getSortedIdeas('popular');
  const map = new Map();
  sorted.forEach((idea, idx) => map.set(idea.id, idx + 1));
  return map;
}

// ==================== SUBSCRIPTION CLEANUP ====================
function clearWorkshopSubscriptions() {
  if (state.unsubWorkshop) { state.unsubWorkshop(); state.unsubWorkshop = null; }
  if (state.unsubIdeas) { state.unsubIdeas(); state.unsubIdeas = null; }
  if (state.unsubMyVotes) { state.unsubMyVotes(); state.unsubMyVotes = null; }
  state.activeWorkshop = null;
  state.ideas = [];
  state.myVotedIdeaIds = new Set();
}

function clearHostDashboardSubscription() {
  if (state.unsubHostWorkshops) { state.unsubHostWorkshops(); state.unsubHostWorkshops = null; }
  state.hostWorkshops = [];
}

// ==================== VIEW ROUTING ====================
function setView(viewName) {
  state.view = viewName;
  const views = ['landing', 'login', 'dashboard', 'host-workshop', 'participant'];
  views.forEach((v) => {
    const el = document.getElementById(`view-${v}`);
    if (el) {
      el.classList.toggle('hidden', v !== viewName);
      el.classList.toggle('active', v === viewName);
    }
  });

  if (viewName !== 'host-workshop') {
    exitPresentationMode();
  }
  if (viewName !== 'host-workshop' && viewName !== 'participant') {
    clearWorkshopSubscriptions();
    state.activeWorkshopId = null;
  }

  renderHeader();
  renderCurrentView();
}

function renderHeader() {
  const hostControls = document.getElementById('host-nav-controls');
  const loginBtn = document.getElementById('header-host-login-btn');
  const avatarEl = document.getElementById('user-avatar-initial');
  const nameEl = document.getElementById('user-display-name');

  if (isHostUser()) {
    hostControls.classList.remove('hidden');
    loginBtn.classList.add('hidden');
    const displayName = state.authUser.displayName || state.authUser.email || '진행자';
    avatarEl.textContent = displayName.charAt(0).toUpperCase();
    nameEl.textContent = displayName;
  } else {
    hostControls.classList.add('hidden');
    loginBtn.classList.remove('hidden');
  }
}

function renderCurrentView() {
  switch (state.view) {
    case 'dashboard':
      renderDashboard();
      break;
    case 'host-workshop':
      renderHostWorkshop();
      break;
    case 'participant':
      renderParticipantView();
      break;
    default:
      break;
  }
}

// ==================== FIREBASE AUTH ====================
async function ensureAuthenticatedForParticipant() {
  if (auth.currentUser) return auth.currentUser;
  const cred = await signInAnonymously(auth);
  return cred.user;
}

async function handleGoogleLogin() {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    showToast(`${result.user.displayName || '진행자'}님으로 로그인되었습니다.`);
    subscribeHostDashboard();
    setView('dashboard');
  } catch (err) {
    console.error('Google Sign-In error:', err);
    if (err.code === 'auth/unauthorized-domain') {
      showToast('승인되지 않은 도메인입니다. Firebase 콘솔의 승인된 도메인을 확인해 주세요.');
    } else if (err.code === 'auth/popup-closed-by-user') {
      showToast('로그인이 취소되었습니다.');
    } else {
      showToast('Google 로그인에 실패했습니다. 다시 시도해 주세요.');
    }
  }
}

async function handleLogout() {
  try {
    clearHostDashboardSubscription();
    clearWorkshopSubscriptions();
    await signOut(auth);
    showToast('로그아웃되었습니다.');
    setView('landing');
  } catch {
    showToast('로그아웃 중 오류가 발생했습니다.');
  }
}

// ==================== HOST DASHBOARD ====================
function subscribeHostDashboard() {
  clearHostDashboardSubscription();
  if (!isHostUser()) return;

  const q = query(
    collection(db, 'workshops'),
    where('hostId', '==', state.authUser.uid),
    orderBy('createdAt', 'desc')
  );

  state.unsubHostWorkshops = onSnapshot(
    q,
    (snap) => {
      state.hostWorkshops = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (state.view === 'dashboard') renderDashboard();
    },
    (err) => {
      console.error('Host dashboard snapshot error:', err);
      showToast('워크숍 목록을 불러오지 못했습니다.');
    }
  );
}

function renderDashboard() {
  if (!isHostUser()) {
    setView('login');
    return;
  }

  const listEl = document.getElementById('workshop-list');
  const emptyEl = document.getElementById('workshop-empty-state');
  listEl.innerHTML = '';

  if (state.hostWorkshops.length === 0) {
    emptyEl.classList.remove('hidden');
    return;
  }
  emptyEl.classList.add('hidden');

  state.hostWorkshops.forEach((ws) => {
    const statusInfo = getStatusLabel(ws.status);
    const card = document.createElement('article');
    card.className = 'workshop-card card';

    const top = document.createElement('div');
    top.className = 'ws-card-top';

    const badge = document.createElement('span');
    badge.className = `status-badge ${statusInfo.cls}`;
    badge.textContent = statusInfo.text;

    const codeSpan = document.createElement('span');
    codeSpan.className = 'part-code-pill';
    codeSpan.textContent = `코드: ${ws.joinCode}`;
    top.append(badge, codeSpan);

    const body = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'ws-card-title';
    title.textContent = ws.title;

    const desc = document.createElement('p');
    desc.className = 'ws-card-desc';
    desc.textContent = ws.description || '안내 문구 없음';
    body.append(title, desc);

    const meta = document.createElement('div');
    meta.className = 'ws-card-meta';
    meta.textContent = `생성: ${formatDateTime(ws.createdAt)}`;

    const actions = document.createElement('div');
    actions.className = 'ws-card-actions';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-primary btn-sm';
    openBtn.textContent = '관리 / 발표 화면';
    openBtn.addEventListener('click', () => openWorkshopAsHost(ws.id));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost btn-sm';
    delBtn.style.color = 'var(--danger)';
    delBtn.textContent = '삭제';
    delBtn.addEventListener('click', () => {
      openConfirmModal(
        `"${ws.title}" 워크숍과 모든 아이디어/투표 데이터를 삭제할까요?`,
        () => deleteWorkshop(ws.id)
      );
    });

    actions.append(openBtn, delBtn);
    card.append(top, body, meta, actions);
    listEl.appendChild(card);
  });
}

async function deleteWorkshop(workshopId) {
  if (!isHostUser()) return;
  try {
    // Delete subcollections (ideas, votes) then workshop doc
    const ideasSnap = await getDocs(collection(db, 'workshops', workshopId, 'ideas'));
    const votesSnap = await getDocs(collection(db, 'workshops', workshopId, 'votes'));
    const batch = writeBatch(db);
    ideasSnap.forEach((d) => batch.delete(d.ref));
    votesSnap.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'workshops', workshopId));
    await batch.commit();
    showToast('워크숍이 삭제되었습니다.');
  } catch (err) {
    console.error('Delete workshop error:', err);
    showToast('워크숍 삭제에 실패했습니다.');
  }
}

// ==================== REALTIME WORKSHOP SUBSCRIPTION ====================
function subscribeToWorkshop(workshopId, isHost) {
  clearWorkshopSubscriptions();
  state.activeWorkshopId = workshopId;

  state.unsubWorkshop = onSnapshot(
    doc(db, 'workshops', workshopId),
    (snap) => {
      if (!snap.exists()) {
        showToast('워크숍이 삭제되었거나 존재하지 않습니다.');
        setView(isHost ? 'dashboard' : 'landing');
        return;
      }
      state.activeWorkshop = { id: snap.id, ...snap.data() };
      renderCurrentView();
    },
    (err) => {
      console.error('Workshop listener error:', err);
      showToast('실시간 연결 중 오류가 발생했습니다.');
    }
  );

  const ideasQ = query(
    collection(db, 'workshops', workshopId, 'ideas'),
    orderBy('createdAt', 'desc')
  );
  state.unsubIdeas = onSnapshot(ideasQ, (snap) => {
    state.ideas = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderCurrentView();
  });

  if (state.authUser) {
    const myVotesQ = query(
      collection(db, 'workshops', workshopId, 'votes'),
      where('participantToken', '==', state.authUser.uid)
    );
    state.unsubMyVotes = onSnapshot(myVotesQ, (snap) => {
      state.myVotedIdeaIds = new Set(snap.docs.map((d) => d.data().ideaId));
      if (state.view === 'participant') renderParticipantView();
    });
  }
}

function openWorkshopAsHost(workshopId) {
  subscribeToWorkshop(workshopId, true);
  setView('host-workshop');
}

// ==================== HOST MANAGE / PRESENTATION ====================
function renderHostWorkshop() {
  if (!isHostUser()) {
    setView('login');
    return;
  }
  const ws = state.activeWorkshop;
  if (!ws) return;

  if (ws.hostId !== state.authUser.uid) {
    showToast('접근 권한이 없습니다.');
    setView('dashboard');
    return;
  }

  const statusInfo = getStatusLabel(ws.status);
  const badge = document.getElementById('host-status-badge');
  badge.className = `status-badge ${statusInfo.cls}`;
  badge.textContent = statusInfo.text;

  document.getElementById('live-indicator').classList.toggle('hidden', ws.status !== 'active');

  const btnStart = document.getElementById('btn-start-ws');
  const btnPause = document.getElementById('btn-pause-ws');
  const btnEnd = document.getElementById('btn-end-ws');

  btnStart.classList.toggle('hidden', ws.status === 'active' || ws.status === 'ended');
  btnStart.textContent = ws.status === 'paused' ? '▶ 재개' : '▶ 시작';
  btnPause.classList.toggle('hidden', ws.status !== 'active');
  btnEnd.classList.toggle('hidden', ws.status === 'ended');

  const lockSubmit = document.getElementById('toggle-lock-submit');
  const lockVote = document.getElementById('toggle-lock-vote');
  lockSubmit.checked = Boolean(ws.submitLocked);
  lockVote.checked = Boolean(ws.voteLocked);
  lockSubmit.disabled = ws.status === 'ended';
  lockVote.disabled = ws.status === 'ended';

  document.getElementById('host-ws-title').textContent = ws.title;
  document.getElementById('host-ws-desc').textContent = ws.description || '';
  document.getElementById('host-join-code').textContent = ws.joinCode;

  const joinUrl = getJoinUrl(ws.joinCode);
  if (window.IdeaVoteQR) {
    window.IdeaVoteQR.render(document.getElementById('host-qr-canvas'), joinUrl);
    window.IdeaVoteQR.render(document.getElementById('zoom-qr-canvas'), joinUrl);
  }
  document.getElementById('zoom-join-code').textContent = ws.joinCode;

  document.getElementById('host-sort-popular').classList.toggle('active', state.hostSort === 'popular');
  document.getElementById('host-sort-latest').classList.toggle('active', state.hostSort === 'latest');

  const ideas = getSortedIdeas(state.hostSort);
  const rankMap = getPopularRankMap();
  const totalLikes = ideas.reduce((sum, i) => sum + (i.likeCount || 0), 0);

  document.getElementById('host-idea-count').textContent = String(ideas.length);
  document.getElementById('host-like-count').textContent = String(totalLikes);

  const listEl = document.getElementById('host-ideas-list');
  const emptyEl = document.getElementById('host-ideas-empty');
  listEl.innerHTML = '';

  if (ideas.length === 0) {
    emptyEl.classList.remove('hidden');
    return;
  }
  emptyEl.classList.add('hidden');

  ideas.forEach((idea) => {
    const rank = rankMap.get(idea.id) || 0;
    const card = document.createElement('article');
    card.className = 'idea-card card';
    if (rank >= 1 && rank <= 3 && idea.likeCount > 0) card.classList.add(`rank-${rank}`);
    if (idea.highlighted) card.classList.add('is-highlighted');

    const top = document.createElement('div');
    top.className = 'idea-card-top';

    const rankBadge = document.createElement('span');
    rankBadge.className = 'rank-badge';
    if (rank === 1 && idea.likeCount > 0) {
      rankBadge.classList.add('top-1');
      rankBadge.textContent = '🥇 1위';
    } else if (rank === 2 && idea.likeCount > 0) {
      rankBadge.classList.add('top-2');
      rankBadge.textContent = '🥈 2위';
    } else if (rank === 3 && idea.likeCount > 0) {
      rankBadge.classList.add('top-3');
      rankBadge.textContent = '🥉 3위';
    } else {
      rankBadge.textContent = `#${rank}`;
    }
    top.appendChild(rankBadge);

    if (idea.highlighted) {
      const hl = document.createElement('span');
      hl.className = 'highlight-tag';
      hl.textContent = '⭐ 강조됨';
      top.appendChild(hl);
    }

    const content = document.createElement('p');
    content.className = 'idea-content';
    content.textContent = idea.content;

    const footer = document.createElement('div');
    footer.className = 'idea-footer';

    const meta = document.createElement('span');
    meta.className = 'idea-meta';
    meta.textContent = `익명 · ${formatTimeOnly(idea.createdAt)}`;

    const rightWrap = document.createElement('div');
    rightWrap.style.display = 'flex';
    rightWrap.style.alignItems = 'center';
    rightWrap.style.gap = '8px';

    const hostActions = document.createElement('div');
    hostActions.className = 'host-idea-actions';

    const hlBtn = document.createElement('button');
    hlBtn.type = 'button';
    hlBtn.className = 'btn btn-outline btn-xs';
    hlBtn.textContent = idea.highlighted ? '강조 해제' : '강조';
    hlBtn.addEventListener('click', () => toggleHighlightIdea(idea.id, !idea.highlighted));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-outline btn-xs';
    delBtn.style.color = 'var(--danger)';
    delBtn.textContent = '삭제';
    delBtn.addEventListener('click', () => deleteIdea(idea.id));

    hostActions.append(hlBtn, delBtn);

    const likeDisplay = document.createElement('span');
    likeDisplay.className = 'like-display';
    likeDisplay.textContent = `❤️ ${idea.likeCount || 0}`;

    rightWrap.append(hostActions, likeDisplay);
    footer.append(meta, rightWrap);
    card.append(top, content, footer);
    listEl.appendChild(card);
  });
}

async function updateWorkshopStatus(newStatus) {
  const ws = state.activeWorkshop;
  if (!ws || !isHostUser() || ws.hostId !== state.authUser.uid) return;
  try {
    const updates = { status: newStatus };
    if (newStatus === 'active' && !ws.startedAt) updates.startedAt = serverTimestamp();
    if (newStatus === 'ended') updates.endedAt = serverTimestamp();

    await updateDoc(doc(db, 'workshops', ws.id), updates);
    const msgMap = {
      active: '워크숍이 시작되었습니다.',
      paused: '워크숍이 일시 중지되었습니다.',
      ended: '워크숍이 종료되었습니다.',
    };
    showToast(msgMap[newStatus] || '상태가 변경되었습니다.');
  } catch {
    showToast('상태 변경에 실패했습니다.');
  }
}

async function toggleHighlightIdea(ideaId, nextHighlighted) {
  if (!state.activeWorkshopId) return;
  try {
    await updateDoc(doc(db, 'workshops', state.activeWorkshopId, 'ideas', ideaId), {
      highlighted: nextHighlighted,
    });
  } catch {
    showToast('강조 상태 변경에 실패했습니다.');
  }
}

async function deleteIdea(ideaId) {
  if (!state.activeWorkshopId) return;
  try {
    await updateDoc(doc(db, 'workshops', state.activeWorkshopId, 'ideas', ideaId), {
      deleted: true,
    });
    showToast('아이디어가 삭제되었습니다.');
  } catch {
    showToast('아이디어 삭제에 실패했습니다.');
  }
}

function exportWorkshopCSV() {
  const ws = state.activeWorkshop;
  if (!ws) return;

  const ideas = getSortedIdeas('popular');
  const escapeCsv = (val) => `"${String(val).replace(/"/g, '""')}"`;
  const rows = [['순위', '아이디어', '좋아요 수', '제출 시간']];
  ideas.forEach((idea, idx) => {
    rows.push([idx + 1, idea.content, idea.likeCount || 0, formatDateTime(idea.createdAt)]);
  });

  const csvString = '\uFEFF' + rows.map((r) => r.map(escapeCsv).join(',')).join('\r\n');
  const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `IdeaVote_${ws.joinCode}_결과.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast('CSV 결과 파일이 다운로드되었습니다.');
}

function enterPresentationMode() {
  document.body.classList.add('presentation-mode');
  document.getElementById('btn-exit-presentation').classList.remove('hidden');
  if (document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {});
  }
}

function exitPresentationMode() {
  document.body.classList.remove('presentation-mode');
  document.getElementById('btn-exit-presentation').classList.add('hidden');
  if (document.fullscreenElement && document.exitFullscreen) {
    document.exitFullscreen().catch(() => {});
  }
}

// ==================== PARTICIPANT FLOW ====================
async function joinWorkshopByCode(rawCode) {
  const errEl = document.getElementById('join-error-msg');
  const code = (rawCode || '').trim().toUpperCase();

  if (!code || code.length !== 6) {
    errEl.textContent = '6자리 참여 코드를 입력해 주세요.';
    errEl.classList.remove('hidden');
    return;
  }

  try {
    errEl.classList.add('hidden');
    await ensureAuthenticatedForParticipant();

    const q = query(collection(db, 'workshops'), where('joinCode', '==', code));
    const snap = await getDocs(q);
    if (snap.empty) {
      errEl.textContent = '유효하지 않은 참여 코드입니다.';
      errEl.classList.remove('hidden');
      return;
    }

    const wsDoc = snap.docs[0];
    subscribeToWorkshop(wsDoc.id, false);
    setView('participant');
  } catch (err) {
    console.error('Join workshop error:', err);
    errEl.textContent = '워크숍 입장에 실패했습니다. 잠시 후 다시 시도해 주세요.';
    errEl.classList.remove('hidden');
  }
}

function renderParticipantView() {
  const ws = state.activeWorkshop;
  if (!ws) return;

  const statusInfo = getStatusLabel(ws.status);
  const badge = document.getElementById('part-status-badge');
  badge.className = `status-badge ${statusInfo.cls}`;
  badge.textContent = statusInfo.text;

  document.getElementById('part-join-code').textContent = ws.joinCode;
  document.getElementById('part-ws-title').textContent = ws.title;
  document.getElementById('part-ws-desc').textContent = ws.description || '';

  const waitingBanner = document.getElementById('part-waiting-banner');
  const pausedBanner = document.getElementById('part-paused-banner');
  const endedBanner = document.getElementById('part-ended-banner');
  const submitCard = document.getElementById('part-submit-card');
  const submitLockedMsg = document.getElementById('part-submit-locked-msg');

  waitingBanner.classList.toggle('hidden', ws.status !== 'waiting');
  pausedBanner.classList.toggle('hidden', ws.status !== 'paused');
  endedBanner.classList.toggle('hidden', ws.status !== 'ended');

  const canSubmit = ws.status === 'active' && !ws.submitLocked;
  submitCard.classList.toggle('hidden', !canSubmit);
  submitLockedMsg.classList.toggle('hidden', !(ws.status === 'active' && ws.submitLocked));

  document.getElementById('part-sort-popular').classList.toggle('active', state.partSort === 'popular');
  document.getElementById('part-sort-latest').classList.toggle('active', state.partSort === 'latest');

  const ideas = getSortedIdeas(state.partSort);
  const rankMap = getPopularRankMap();
  document.getElementById('part-idea-count').textContent = String(ideas.length);

  const listEl = document.getElementById('part-ideas-list');
  const emptyEl = document.getElementById('part-ideas-empty');
  listEl.innerHTML = '';

  if (ideas.length === 0) {
    emptyEl.classList.remove('hidden');
    return;
  }
  emptyEl.classList.add('hidden');

  const canVote = ws.status === 'active' && !ws.voteLocked;

  ideas.forEach((idea) => {
    const rank = rankMap.get(idea.id) || 0;
    const voted = state.myVotedIdeaIds.has(idea.id);

    const card = document.createElement('article');
    card.className = 'idea-card card';
    if (ws.status === 'ended' && rank >= 1 && rank <= 3 && idea.likeCount > 0) {
      card.classList.add(`rank-${rank}`);
    }
    if (idea.highlighted) card.classList.add('is-highlighted');

    if (idea.highlighted || (ws.status === 'ended' && rank <= 3 && idea.likeCount > 0)) {
      const top = document.createElement('div');
      top.className = 'idea-card-top';
      if (ws.status === 'ended' && rank <= 3 && idea.likeCount > 0) {
        const rb = document.createElement('span');
        rb.className = `rank-badge top-${rank}`;
        rb.textContent = rank === 1 ? '🥇 1위' : rank === 2 ? '🥈 2위' : '🥉 3위';
        top.appendChild(rb);
      }
      if (idea.highlighted) {
        const hl = document.createElement('span');
        hl.className = 'highlight-tag';
        hl.textContent = '⭐ 진행자 강조';
        top.appendChild(hl);
      }
      card.appendChild(top);
    }

    const content = document.createElement('p');
    content.className = 'idea-content';
    content.textContent = idea.content;

    const footer = document.createElement('div');
    footer.className = 'idea-footer';

    const meta = document.createElement('span');
    meta.className = 'idea-meta';
    meta.textContent = `익명 · ${formatTimeOnly(idea.createdAt)}`;

    const likeBtn = document.createElement('button');
    likeBtn.type = 'button';
    likeBtn.className = `btn-like${voted ? ' liked' : ''}`;
    likeBtn.disabled = !canVote;
    likeBtn.setAttribute('aria-pressed', voted ? 'true' : 'false');
    likeBtn.innerHTML = `<span aria-hidden="true">${voted ? '❤️' : '🤍'}</span> <span>${idea.likeCount || 0}</span>`;
    likeBtn.addEventListener('click', () => toggleVote(idea.id));

    footer.append(meta, likeBtn);
    card.append(content, footer);
    listEl.appendChild(card);
  });
}

async function submitIdea(rawText) {
  const ws = state.activeWorkshop;
  const errEl = document.getElementById('idea-error-msg');
  const text = (rawText || '').trim();

  if (!ws || ws.status !== 'active' || ws.submitLocked) {
    showToast('현재 아이디어를 제출할 수 없습니다.');
    return;
  }
  if (!text) {
    errEl.textContent = '아이디어를 입력해 주세요.';
    errEl.classList.remove('hidden');
    return;
  }
  if (text.length > MAX_IDEA_LEN) {
    errEl.textContent = `아이디어는 ${MAX_IDEA_LEN}자 이내로 작성해 주세요.`;
    errEl.classList.remove('hidden');
    return;
  }

  const now = Date.now();
  if (now - state.lastSubmitAt < SUBMIT_COOLDOWN_MS) {
    errEl.textContent = '잠시 후 다시 제출해 주세요.';
    errEl.classList.remove('hidden');
    return;
  }

  errEl.classList.add('hidden');
  state.lastSubmitAt = now;

  try {
    const user = await ensureAuthenticatedForParticipant();
    await addDoc(collection(db, 'workshops', ws.id, 'ideas'), {
      content: text,
      authorToken: user.uid,
      likeCount: 0,
      highlighted: false,
      deleted: false,
      createdAt: serverTimestamp(),
    });

    const inputEl = document.getElementById('idea-input');
    inputEl.value = '';
    updateCharCounter('');
    showToast('아이디어가 익명으로 등록되었습니다!');
  } catch (err) {
    console.error('Submit idea error:', err);
    showToast('아이디어 등록에 실패했습니다. 다시 시도해 주세요.');
  }
}

async function toggleVote(ideaId) {
  const ws = state.activeWorkshop;
  if (!ws) return;
  if (ws.status === 'ended') {
    showToast('투표가 종료되었습니다.');
    return;
  }
  if (ws.status !== 'active' || ws.voteLocked) {
    showToast('현재 투표할 수 없습니다.');
    return;
  }

  try {
    const user = await ensureAuthenticatedForParticipant();
    const voteId = `${ideaId}_${user.uid}`;
    const ideaRef = doc(db, 'workshops', ws.id, 'ideas', ideaId);
    const voteRef = doc(db, 'workshops', ws.id, 'votes', voteId);

    await runTransaction(db, async (tx) => {
      const [ideaSnap, voteSnap] = await Promise.all([tx.get(ideaRef), tx.get(voteRef)]);
      if (!ideaSnap.exists() || ideaSnap.data().deleted) return;

      const currentLikes = ideaSnap.data().likeCount || 0;
      if (voteSnap.exists()) {
        tx.delete(voteRef);
        tx.update(ideaRef, { likeCount: Math.max(0, currentLikes - 1) });
      } else {
        tx.set(voteRef, {
          ideaId,
          participantToken: user.uid,
          createdAt: serverTimestamp(),
        });
        tx.update(ideaRef, { likeCount: currentLikes + 1 });
      }
    });
  } catch (err) {
    console.error('Toggle vote error:', err);
    showToast('투표 처리 중 오류가 발생했습니다.');
  }
}

function updateCharCounter(text) {
  const counter = document.getElementById('idea-char-count');
  const len = text.length;
  counter.textContent = `${len} / ${MAX_IDEA_LEN}`;
  counter.classList.toggle('over', len > MAX_IDEA_LEN);
}

// ==================== MODALS ====================
function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

function openWorkshopFormModal(editWorkshop = null) {
  const titleEl = document.getElementById('ws-modal-title');
  const submitBtn = document.getElementById('ws-form-submit-btn');
  const idInput = document.getElementById('ws-edit-id');
  const nameInput = document.getElementById('ws-title-input');
  const descInput = document.getElementById('ws-desc-input');

  if (editWorkshop) {
    titleEl.textContent = '워크숍 정보 수정';
    submitBtn.textContent = '저장하기';
    idInput.value = editWorkshop.id;
    nameInput.value = editWorkshop.title;
    descInput.value = editWorkshop.description || '';
  } else {
    titleEl.textContent = '새 워크숍 만들기';
    submitBtn.textContent = '워크숍 생성';
    idInput.value = '';
    nameInput.value = '';
    descInput.value = '';
  }

  openModal('modal-workshop-form');
  nameInput.focus();
}

function openConfirmModal(msg, onConfirm) {
  document.getElementById('confirm-modal-msg').textContent = msg;
  state.confirmCallback = onConfirm;
  openModal('modal-confirm');
}

// ==================== EVENT BINDINGS ====================
function bindEvents() {
  document.getElementById('brand-home-btn').addEventListener('click', () => {
    setView(isHostUser() ? 'dashboard' : 'landing');
  });
  document.getElementById('header-host-login-btn').addEventListener('click', () => setView('login'));
  document.getElementById('landing-host-btn').addEventListener('click', () => {
    setView(isHostUser() ? 'dashboard' : 'login');
  });
  document.getElementById('nav-dashboard-btn').addEventListener('click', () => setView('dashboard'));
  document.getElementById('logout-btn').addEventListener('click', handleLogout);
  document.getElementById('login-back-btn').addEventListener('click', () => setView('landing'));

  document.getElementById('join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    joinWorkshopByCode(document.getElementById('join-code-input').value);
  });

  document.getElementById('google-login-btn').addEventListener('click', handleGoogleLogin);

  document.getElementById('open-create-modal-btn').addEventListener('click', () => openWorkshopFormModal(null));
  document.getElementById('empty-create-btn').addEventListener('click', () => openWorkshopFormModal(null));

  document.getElementById('workshop-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isHostUser()) return;

    const editId = document.getElementById('ws-edit-id').value;
    const title = document.getElementById('ws-title-input').value.trim();
    const description = document.getElementById('ws-desc-input').value.trim();

    if (!title) {
      showToast('워크숍 주제를 입력해 주세요.');
      return;
    }

    try {
      if (editId) {
        await updateDoc(doc(db, 'workshops', editId), { title, description });
        closeModal('modal-workshop-form');
        showToast('워크숍 정보가 수정되었습니다.');
      } else {
        const joinCode = await generateUniqueJoinCode();
        const docRef = await addDoc(collection(db, 'workshops'), {
          hostId: state.authUser.uid,
          title,
          description,
          joinCode,
          status: 'waiting',
          submitLocked: false,
          voteLocked: false,
          createdAt: serverTimestamp(),
          startedAt: null,
          endedAt: null,
        });
        closeModal('modal-workshop-form');
        showToast(`새 워크숍이 생성되었습니다! (참여 코드: ${joinCode})`);
        openWorkshopAsHost(docRef.id);
      }
    } catch (err) {
      console.error('Save workshop error:', err);
      showToast('워크숍 저장에 실패했습니다.');
    }
  });

  document.getElementById('back-to-dashboard-btn').addEventListener('click', () => setView('dashboard'));
  document.getElementById('btn-start-ws').addEventListener('click', () => updateWorkshopStatus('active'));
  document.getElementById('btn-pause-ws').addEventListener('click', () => updateWorkshopStatus('paused'));
  document.getElementById('btn-end-ws').addEventListener('click', () => updateWorkshopStatus('ended'));

  document.getElementById('toggle-lock-submit').addEventListener('change', async (e) => {
    if (!state.activeWorkshopId) return;
    const locked = e.target.checked;
    try {
      await updateDoc(doc(db, 'workshops', state.activeWorkshopId), { submitLocked: locked });
      showToast(locked ? '아이디어 제출이 잠겼습니다.' : '아이디어 제출이 허용되었습니다.');
    } catch {
      showToast('설정 변경에 실패했습니다.');
    }
  });

  document.getElementById('toggle-lock-vote').addEventListener('change', async (e) => {
    if (!state.activeWorkshopId) return;
    const locked = e.target.checked;
    try {
      await updateDoc(doc(db, 'workshops', state.activeWorkshopId), { voteLocked: locked });
      showToast(locked ? '좋아요 투표가 잠겼습니다.' : '좋아요 투표가 허용되었습니다.');
    } catch {
      showToast('설정 변경에 실패했습니다.');
    }
  });

  document.getElementById('btn-edit-ws').addEventListener('click', () => {
    if (state.activeWorkshop) openWorkshopFormModal(state.activeWorkshop);
  });
  document.getElementById('btn-export-csv').addEventListener('click', exportWorkshopCSV);
  document.getElementById('btn-presentation-mode').addEventListener('click', enterPresentationMode);
  document.getElementById('btn-exit-presentation').addEventListener('click', exitPresentationMode);

  document.getElementById('btn-copy-code').addEventListener('click', () => {
    if (!state.activeWorkshop) return;
    navigator.clipboard?.writeText(state.activeWorkshop.joinCode).then(() => showToast('참여 코드가 복사되었습니다.'));
  });

  document.getElementById('btn-copy-link').addEventListener('click', () => {
    if (!state.activeWorkshop) return;
    navigator.clipboard?.writeText(getJoinUrl(state.activeWorkshop.joinCode)).then(() => showToast('참여 링크가 복사되었습니다.'));
  });

  document.getElementById('btn-zoom-qr').addEventListener('click', () => openModal('modal-qr-zoom'));
  document.getElementById('host-qr-box').addEventListener('click', () => openModal('modal-qr-zoom'));

  document.getElementById('host-sort-popular').addEventListener('click', () => {
    state.hostSort = 'popular';
    renderHostWorkshop();
  });
  document.getElementById('host-sort-latest').addEventListener('click', () => {
    state.hostSort = 'latest';
    renderHostWorkshop();
  });

  document.getElementById('part-leave-btn').addEventListener('click', () => {
    clearWorkshopSubscriptions();
    setView('landing');
  });

  const ideaInput = document.getElementById('idea-input');
  ideaInput.addEventListener('input', (e) => {
    updateCharCounter(e.target.value);
    document.getElementById('idea-error-msg').classList.add('hidden');
  });

  document.getElementById('idea-submit-form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitIdea(ideaInput.value);
  });

  document.getElementById('part-sort-popular').addEventListener('click', () => {
    state.partSort = 'popular';
    renderParticipantView();
  });
  document.getElementById('part-sort-latest').addEventListener('click', () => {
    state.partSort = 'latest';
    renderParticipantView();
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });
  document.getElementById('confirm-ok-btn').addEventListener('click', () => {
    if (typeof state.confirmCallback === 'function') {
      state.confirmCallback();
    }
    state.confirmCallback = null;
    closeModal('modal-confirm');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('presentation-mode')) {
      exitPresentationMode();
    }
  });

  const updateOnlineStatus = () => {
    document.getElementById('network-banner').classList.toggle('hidden', navigator.onLine);
  };
  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
}

// ==================== INIT ====================
function init() {
  bindEvents();

  let initialHandled = false;
  onAuthStateChanged(auth, (user) => {
    state.authUser = user;
    renderHeader();

    if (isHostUser(user)) {
      subscribeHostDashboard();
    } else {
      clearHostDashboardSubscription();
    }

    if (!initialHandled) {
      initialHandled = true;
      const params = new URLSearchParams(window.location.search);
      const codeParam = params.get('code');
      if (codeParam) {
        document.getElementById('join-code-input').value = codeParam;
        joinWorkshopByCode(codeParam);
      } else if (isHostUser(user)) {
        setView('dashboard');
      } else {
        setView('landing');
      }
    }
  });
}

document.addEventListener('DOMContentLoaded', init);
