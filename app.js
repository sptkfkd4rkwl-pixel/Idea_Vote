/**
 * Idea Vote — 익명 아이디어 워크숍 & 실시간 투표 웹앱
 * Pure HTML / CSS / JavaScript implementation based on Idea_Vote_PRD.md
 */
(function () {
  'use strict';

  const DB_KEY = 'idea_vote_db_v1';
  const AUTH_KEY = 'idea_vote_host_user_v1';
  const TOKEN_KEY = 'idea_vote_participant_token_v1';
  const CHANNEL_NAME = 'idea_vote_realtime_sync';
  const MAX_IDEA_LEN = 300;
  const SUBMIT_COOLDOWN_MS = 2000;

  // ==================== STATE ====================
  const state = {
    view: 'landing', // 'landing' | 'login' | 'dashboard' | 'host-workshop' | 'participant'
    currentUser: null,
    participantToken: null,
    activeWorkshopId: null,
    hostSort: 'popular', // 'popular' | 'latest'
    partSort: 'popular', // 'popular' | 'latest'
    lastSubmitAt: 0,
    confirmCallback: null,
    db: {
      workshops: [],
      ideas: [],
      votes: [],
    },
  };

  let syncChannel = null;
  if ('BroadcastChannel' in window) {
    syncChannel = new BroadcastChannel(CHANNEL_NAME);
  }

  // ==================== UTILITIES ====================
  function generateId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function generateUniqueJoinCode(existingWorkshops) {
    const used = new Set(existingWorkshops.map((w) => w.joinCode));
    let code = '';
    do {
      code = String(Math.floor(100000 + Math.random() * 900000));
    } while (used.has(code));
    return code;
  }

  function formatDateTime(ts) {
    if (!ts) return '-';
    const d = new Date(ts);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
  }

  function formatTimeOnly(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function showToast(message) {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 2600);
  }

  function getJoinUrl(code) {
    const url = new URL(window.location.href);
    url.search = `?code=${encodeURIComponent(code)}`;
    url.hash = '';
    return url.toString();
  }

  // ==================== STORAGE & REAL-TIME SYNC ====================
  function getSeedDatabase() {
    const now = Date.now();
    const demoHostId = 'host_demo_1';
    const demoWsId = 'ws_demo_1';

    return {
      workshops: [
        {
          workshopId: demoWsId,
          hostId: demoHostId,
          title: '우리 팀의 업무 효율을 높일 수 있는 아이디어는?',
          description: '작은 아이디어도 좋아요. 직급과 눈치에 관계없이 자유롭게 제안해 주세요!',
          joinCode: '123456',
          status: 'active', // waiting | active | paused | ended
          submitLocked: false,
          voteLocked: false,
          createdAt: now - 3600 * 1000,
          startedAt: now - 3500 * 1000,
          endedAt: null,
        },
      ],
      ideas: [
        {
          ideaId: 'idea_demo_1',
          workshopId: demoWsId,
          content: '주간 회의 시간을 30분으로 제한하고, 사전에 문서를 공유해 논의에만 집중하면 좋겠습니다.',
          authorToken: 'anon_seed_1',
          likeCount: 7,
          highlighted: false,
          createdAt: now - 2400 * 1000,
          deleted: false,
        },
        {
          ideaId: 'idea_demo_2',
          workshopId: demoWsId,
          content: '반복적인 주간 보고서 취합을 자동화 템플릿으로 만들어 작성 부담을 줄여봅시다.',
          authorToken: 'anon_seed_2',
          likeCount: 5,
          highlighted: false,
          createdAt: now - 1800 * 1000,
          deleted: false,
        },
        {
          ideaId: 'idea_demo_3',
          workshopId: demoWsId,
          content: '매주 수요일 오전은 메신저 알림 없이 집중 업무 시간(Focus Time)으로 운영해요.',
          authorToken: 'anon_seed_3',
          likeCount: 4,
          highlighted: false,
          createdAt: now - 900 * 1000,
          deleted: false,
        },
      ],
      votes: [],
    };
  }

  function loadDatabase() {
    try {
      const raw = localStorage.getItem(DB_KEY);
      if (!raw) {
        const seed = getSeedDatabase();
        localStorage.setItem(DB_KEY, JSON.stringify(seed));
        state.db = seed;
        return;
      }
      const parsed = JSON.parse(raw);
      state.db = {
        workshops: Array.isArray(parsed.workshops) ? parsed.workshops : [],
        ideas: Array.isArray(parsed.ideas) ? parsed.ideas : [],
        votes: Array.isArray(parsed.votes) ? parsed.votes : [],
      };
    } catch {
      state.db = getSeedDatabase();
    }
  }

  function saveDatabase(broadcast = true) {
    try {
      localStorage.setItem(DB_KEY, JSON.stringify(state.db));
      if (broadcast && syncChannel) {
        syncChannel.postMessage({ type: 'DB_UPDATED', at: Date.now() });
      }
    } catch {
      showToast('데이터 저장에 실패했습니다. 다시 시도해 주세요.');
    }
  }

  function ensureParticipantToken() {
    let token = localStorage.getItem(TOKEN_KEY);
    if (!token) {
      token = generateId('anon');
      localStorage.setItem(TOKEN_KEY, token);
    }
    state.participantToken = token;
  }

  function loadAuthUser() {
    try {
      const raw = localStorage.getItem(AUTH_KEY);
      state.currentUser = raw ? JSON.parse(raw) : null;
    } catch {
      state.currentUser = null;
    }
  }

  function saveAuthUser(user) {
    state.currentUser = user;
    if (user) {
      localStorage.setItem(AUTH_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(AUTH_KEY);
    }
  }

  // ==================== DATA HELPERS ====================
  function getWorkshopById(id) {
    return state.db.workshops.find((w) => w.workshopId === id) || null;
  }

  function getWorkshopByCode(code) {
    const clean = (code || '').trim().toUpperCase();
    return state.db.workshops.find((w) => w.joinCode.toUpperCase() === clean) || null;
  }

  function getWorkshopIdeas(workshopId, sortBy) {
    const list = state.db.ideas.filter(
      (idea) => idea.workshopId === workshopId && !idea.deleted
    );
    if (sortBy === 'latest') {
      return list.sort((a, b) => b.createdAt - a.createdAt);
    }
    // Popular: higher likeCount first; tie-breaker: newer createdAt first (PRD 9.2)
    return list.sort((a, b) => {
      if (b.likeCount !== a.likeCount) return b.likeCount - a.likeCount;
      return b.createdAt - a.createdAt;
    });
  }

  function getPopularRankMap(workshopId) {
    const sorted = getWorkshopIdeas(workshopId, 'popular');
    const rankMap = new Map();
    sorted.forEach((idea, index) => {
      rankMap.set(idea.ideaId, index + 1);
    });
    return rankMap;
  }

  function hasParticipantVoted(ideaId) {
    return state.db.votes.some(
      (v) => v.ideaId === ideaId && v.participantToken === state.participantToken
    );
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

    renderHeader();
    renderCurrentView();
  }

  function renderHeader() {
    const hostControls = document.getElementById('host-nav-controls');
    const loginBtn = document.getElementById('header-host-login-btn');
    const avatarEl = document.getElementById('user-avatar-initial');
    const nameEl = document.getElementById('user-display-name');

    if (state.currentUser) {
      hostControls.classList.remove('hidden');
      loginBtn.classList.add('hidden');
      const displayName = state.currentUser.displayName || '진행자';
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

  // ==================== HOST AUTH ====================
  function handleHostLogin(email, displayName) {
    // Map demo host email to demo userId so seeded workshop appears immediately
    const userId = email === 'host@company.com' ? 'host_demo_1' : `host_${btoa(unescape(encodeURIComponent(email))).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12)}`;
    const user = {
      userId,
      email,
      displayName: displayName || email.split('@')[0],
      createdAt: Date.now(),
    };
    saveAuthUser(user);
    closeModal('modal-google-auth');
    showToast(`${user.displayName}님으로 로그인되었습니다.`);
    setView('dashboard');
  }

  function handleLogout() {
    saveAuthUser(null);
    state.activeWorkshopId = null;
    showToast('로그아웃되었습니다.');
    setView('landing');
  }

  // ==================== DASHBOARD ====================
  function renderDashboard() {
    if (!state.currentUser) {
      setView('login');
      return;
    }

    const listEl = document.getElementById('workshop-list');
    const emptyEl = document.getElementById('workshop-empty-state');
    const myWorkshops = state.db.workshops
      .filter((w) => w.hostId === state.currentUser.userId)
      .sort((a, b) => b.createdAt - a.createdAt);

    listEl.innerHTML = '';

    if (myWorkshops.length === 0) {
      emptyEl.classList.remove('hidden');
      return;
    }
    emptyEl.classList.add('hidden');

    myWorkshops.forEach((ws) => {
      const ideas = state.db.ideas.filter((i) => i.workshopId === ws.workshopId && !i.deleted);
      const totalLikes = ideas.reduce((sum, i) => sum + i.likeCount, 0);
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
      meta.textContent = `생성: ${formatDateTime(ws.createdAt)} · 아이디어 ${ideas.length} · 좋아요 ${totalLikes}`;

      const actions = document.createElement('div');
      actions.className = 'ws-card-actions';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-primary btn-sm';
      openBtn.textContent = '관리 / 발표 화면';
      openBtn.addEventListener('click', () => {
        state.activeWorkshopId = ws.workshopId;
        setView('host-workshop');
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-ghost btn-sm';
      delBtn.style.color = 'var(--danger)';
      delBtn.textContent = '삭제';
      delBtn.addEventListener('click', () => {
        openConfirmModal(
          `"${ws.title}" 워크숍과 모든 아이디어/투표 데이터를 삭제할까요?`,
          () => deleteWorkshop(ws.workshopId)
        );
      });

      actions.append(openBtn, delBtn);
      card.append(top, body, meta, actions);
      listEl.appendChild(card);
    });
  }

  function deleteWorkshop(workshopId) {
    if (!state.currentUser) return;
    const ws = getWorkshopById(workshopId);
    if (!ws || ws.hostId !== state.currentUser.userId) {
      showToast('접근 권한이 없습니다.');
      return;
    }
    state.db.workshops = state.db.workshops.filter((w) => w.workshopId !== workshopId);
    state.db.ideas = state.db.ideas.filter((i) => i.workshopId !== workshopId);
    state.db.votes = state.db.votes.filter((v) => v.workshopId !== workshopId);
    saveDatabase();
    showToast('워크숍이 삭제되었습니다.');
    renderDashboard();
  }

  // ==================== HOST WORKSHOP MANAGE / PRESENTATION ====================
  function renderHostWorkshop() {
    if (!state.currentUser) {
      setView('login');
      return;
    }

    const ws = getWorkshopById(state.activeWorkshopId);
    if (!ws || ws.hostId !== state.currentUser.userId) {
      showToast('워크숍을 찾을 수 없거나 접근 권한이 없습니다.');
      setView('dashboard');
      return;
    }

    const statusInfo = getStatusLabel(ws.status);
    const badge = document.getElementById('host-status-badge');
    badge.className = `status-badge ${statusInfo.cls}`;
    badge.textContent = statusInfo.text;

    document.getElementById('live-indicator').classList.toggle('hidden', ws.status !== 'active');

    // Status action buttons
    const btnStart = document.getElementById('btn-start-ws');
    const btnPause = document.getElementById('btn-pause-ws');
    const btnEnd = document.getElementById('btn-end-ws');

    btnStart.classList.toggle('hidden', ws.status === 'active' || ws.status === 'ended');
    btnStart.textContent = ws.status === 'paused' ? '▶ 재개' : '▶ 시작';
    btnPause.classList.toggle('hidden', ws.status !== 'active');
    btnEnd.classList.toggle('hidden', ws.status === 'ended');

    // Lock toggles
    const lockSubmit = document.getElementById('toggle-lock-submit');
    const lockVote = document.getElementById('toggle-lock-vote');
    lockSubmit.checked = Boolean(ws.submitLocked);
    lockVote.checked = Boolean(ws.voteLocked);
    lockSubmit.disabled = ws.status === 'ended';
    lockVote.disabled = ws.status === 'ended';

    // Workshop Info
    document.getElementById('host-ws-title').textContent = ws.title;
    document.getElementById('host-ws-desc').textContent = ws.description || '';
    document.getElementById('host-join-code').textContent = ws.joinCode;

    // QR Code
    const joinUrl = getJoinUrl(ws.joinCode);
    if (window.IdeaVoteQR) {
      window.IdeaVoteQR.render(document.getElementById('host-qr-canvas'), joinUrl);
      window.IdeaVoteQR.render(document.getElementById('zoom-qr-canvas'), joinUrl);
    }
    document.getElementById('zoom-join-code').textContent = ws.joinCode;

    // Sort Tabs
    document.getElementById('host-sort-popular').classList.toggle('active', state.hostSort === 'popular');
    document.getElementById('host-sort-latest').classList.toggle('active', state.hostSort === 'latest');

    // Ideas & Stats
    const ideas = getWorkshopIdeas(ws.workshopId, state.hostSort);
    const rankMap = getPopularRankMap(ws.workshopId);
    const totalLikes = ideas.reduce((sum, i) => sum + i.likeCount, 0);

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
      const rank = rankMap.get(idea.ideaId) || 0;
      const card = document.createElement('article');
      card.className = 'idea-card card';
      if (rank >= 1 && rank <= 3 && idea.likeCount > 0) {
        card.classList.add(`rank-${rank}`);
      }
      if (idea.highlighted) {
        card.classList.add('is-highlighted');
      }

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
      hlBtn.addEventListener('click', () => toggleHighlightIdea(idea.ideaId));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-outline btn-xs';
      delBtn.style.color = 'var(--danger)';
      delBtn.textContent = '삭제';
      delBtn.addEventListener('click', () => deleteIdea(idea.ideaId));

      hostActions.append(hlBtn, delBtn);

      const likeDisplay = document.createElement('span');
      likeDisplay.className = 'like-display';
      likeDisplay.textContent = `❤️ ${idea.likeCount}`;

      rightWrap.append(hostActions, likeDisplay);
      footer.append(meta, rightWrap);
      card.append(top, content, footer);
      listEl.appendChild(card);
    });
  }

  function updateWorkshopStatus(newStatus) {
    const ws = getWorkshopById(state.activeWorkshopId);
    if (!ws || !state.currentUser || ws.hostId !== state.currentUser.userId) return;

    ws.status = newStatus;
    if (newStatus === 'active' && !ws.startedAt) {
      ws.startedAt = Date.now();
    }
    if (newStatus === 'ended') {
      ws.endedAt = Date.now();
    }
    saveDatabase();
    renderHostWorkshop();

    const msgMap = {
      active: '워크숍이 시작되었습니다.',
      paused: '워크숍이 일시 중지되었습니다.',
      ended: '워크숍이 종료되었습니다.',
    };
    showToast(msgMap[newStatus] || '상태가 변경되었습니다.');
  }

  function toggleHighlightIdea(ideaId) {
    const idea = state.db.ideas.find((i) => i.ideaId === ideaId);
    if (!idea) return;
    idea.highlighted = !idea.highlighted;
    saveDatabase();
    renderHostWorkshop();
  }

  function deleteIdea(ideaId) {
    const idea = state.db.ideas.find((i) => i.ideaId === ideaId);
    if (!idea) return;
    idea.deleted = true;
    saveDatabase();
    showToast('아이디어가 삭제되었습니다.');
    renderHostWorkshop();
  }

  function exportWorkshopCSV() {
    const ws = getWorkshopById(state.activeWorkshopId);
    if (!ws) return;

    const ideas = getWorkshopIdeas(ws.workshopId, 'popular');
    const escapeCsv = (val) => `"${String(val).replace(/"/g, '""')}"`;

    const rows = [['순위', '아이디어', '좋아요 수', '제출 시간']];
    ideas.forEach((idea, idx) => {
      rows.push([
        idx + 1,
        idea.content,
        idea.likeCount,
        formatDateTime(idea.createdAt),
      ]);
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

  // ==================== PARTICIPANT VIEW ====================
  function joinWorkshopByCode(rawCode) {
    const errEl = document.getElementById('join-error-msg');
    const code = (rawCode || '').trim().toUpperCase();

    if (!code || code.length !== 6) {
      errEl.textContent = '6자리 참여 코드를 입력해 주세요.';
      errEl.classList.remove('hidden');
      return;
    }

    const ws = getWorkshopByCode(code);
    if (!ws) {
      errEl.textContent = '유효하지 않은 참여 코드입니다.';
      errEl.classList.remove('hidden');
      return;
    }

    errEl.classList.add('hidden');
    state.activeWorkshopId = ws.workshopId;
    setView('participant');
  }

  function renderParticipantView() {
    const ws = getWorkshopById(state.activeWorkshopId);
    if (!ws) {
      showToast('워크숍 정보를 찾을 수 없습니다.');
      setView('landing');
      return;
    }

    const statusInfo = getStatusLabel(ws.status);
    const badge = document.getElementById('part-status-badge');
    badge.className = `status-badge ${statusInfo.cls}`;
    badge.textContent = statusInfo.text;

    document.getElementById('part-join-code').textContent = ws.joinCode;
    document.getElementById('part-ws-title').textContent = ws.title;
    document.getElementById('part-ws-desc').textContent = ws.description || '';

    // Banners & Submit Card visibility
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

    // Sort Tabs (force popular on ended screen as default if user hasn't switched)
    document.getElementById('part-sort-popular').classList.toggle('active', state.partSort === 'popular');
    document.getElementById('part-sort-latest').classList.toggle('active', state.partSort === 'latest');

    const ideas = getWorkshopIdeas(ws.workshopId, state.partSort);
    const rankMap = getPopularRankMap(ws.workshopId);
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
      const rank = rankMap.get(idea.ideaId) || 0;
      const voted = hasParticipantVoted(idea.ideaId);

      const card = document.createElement('article');
      card.className = 'idea-card card';
      if (ws.status === 'ended' && rank >= 1 && rank <= 3 && idea.likeCount > 0) {
        card.classList.add(`rank-${rank}`);
      }
      if (idea.highlighted) {
        card.classList.add('is-highlighted');
      }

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
      likeBtn.innerHTML = `<span aria-hidden="true">${voted ? '❤️' : '🤍'}</span> <span>${idea.likeCount}</span>`;
      likeBtn.addEventListener('click', () => toggleVote(idea.ideaId));

      footer.append(meta, likeBtn);
      card.append(content, footer);
      listEl.appendChild(card);
    });
  }

  function submitIdea(rawText) {
    const ws = getWorkshopById(state.activeWorkshopId);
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

    const newIdea = {
      ideaId: generateId('idea'),
      workshopId: ws.workshopId,
      content: text,
      authorToken: state.participantToken,
      likeCount: 0,
      highlighted: false,
      createdAt: now,
      deleted: false,
    };

    state.db.ideas.push(newIdea);
    saveDatabase();

    const inputEl = document.getElementById('idea-input');
    inputEl.value = '';
    updateCharCounter('');
    showToast('아이디어가 익명으로 등록되었습니다!');
    renderParticipantView();
  }

  function toggleVote(ideaId) {
    const ws = getWorkshopById(state.activeWorkshopId);
    if (!ws) return;
    if (ws.status === 'ended') {
      showToast('투표가 종료되었습니다.');
      return;
    }
    if (ws.status !== 'active' || ws.voteLocked) {
      showToast('현재 투표할 수 없습니다.');
      return;
    }

    const idea = state.db.ideas.find((i) => i.ideaId === ideaId && !i.deleted);
    if (!idea) return;

    const existingIdx = state.db.votes.findIndex(
      (v) => v.ideaId === ideaId && v.participantToken === state.participantToken
    );

    if (existingIdx >= 0) {
      // Unlike
      state.db.votes.splice(existingIdx, 1);
      idea.likeCount = Math.max(0, idea.likeCount - 1);
    } else {
      // Like
      state.db.votes.push({
        voteId: generateId('vote'),
        workshopId: ws.workshopId,
        ideaId,
        participantToken: state.participantToken,
        createdAt: Date.now(),
      });
      idea.likeCount += 1;
    }

    saveDatabase();
    renderParticipantView();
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
      idInput.value = editWorkshop.workshopId;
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
    // Header & Navigation
    document.getElementById('brand-home-btn').addEventListener('click', () => {
      setView(state.currentUser ? 'dashboard' : 'landing');
    });
    document.getElementById('header-host-login-btn').addEventListener('click', () => setView('login'));
    document.getElementById('landing-host-btn').addEventListener('click', () => {
      setView(state.currentUser ? 'dashboard' : 'login');
    });
    document.getElementById('nav-dashboard-btn').addEventListener('click', () => setView('dashboard'));
    document.getElementById('logout-btn').addEventListener('click', handleLogout);
    document.getElementById('login-back-btn').addEventListener('click', () => setView('landing'));

    // Landing Join Form
    document.getElementById('join-form').addEventListener('submit', (e) => {
      e.preventDefault();
      joinWorkshopByCode(document.getElementById('join-code-input').value);
    });
    document.getElementById('fill-demo-code-btn').addEventListener('click', () => {
      const input = document.getElementById('join-code-input');
      input.value = '123456';
      joinWorkshopByCode('123456');
    });

    // Google Login Modal
    document.getElementById('google-login-btn').addEventListener('click', () => openModal('modal-google-auth'));
    document.querySelectorAll('.google-account-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleHostLogin(btn.dataset.email, btn.dataset.name);
      });
    });
    document.getElementById('custom-google-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('custom-host-name').value.trim();
      const email = document.getElementById('custom-host-email').value.trim();
      if (name && email) handleHostLogin(email, name);
    });

    // Dashboard Create
    document.getElementById('open-create-modal-btn').addEventListener('click', () => openWorkshopFormModal(null));
    document.getElementById('empty-create-btn').addEventListener('click', () => openWorkshopFormModal(null));

    // Workshop Create / Edit Form
    document.getElementById('workshop-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!state.currentUser) return;
      const editId = document.getElementById('ws-edit-id').value;
      const title = document.getElementById('ws-title-input').value.trim();
      const description = document.getElementById('ws-desc-input').value.trim();

      if (!title) {
        showToast('워크숍 주제를 입력해 주세요.');
        return;
      }

      if (editId) {
        const ws = getWorkshopById(editId);
        if (ws && ws.hostId === state.currentUser.userId) {
          ws.title = title;
          ws.description = description;
          saveDatabase();
          closeModal('modal-workshop-form');
          showToast('워크숍 정보가 수정되었습니다.');
          renderCurrentView();
        }
      } else {
        const newWs = {
          workshopId: generateId('ws'),
          hostId: state.currentUser.userId,
          title,
          description,
          joinCode: generateUniqueJoinCode(state.db.workshops),
          status: 'waiting',
          submitLocked: false,
          voteLocked: false,
          createdAt: Date.now(),
          startedAt: null,
          endedAt: null,
        };
        state.db.workshops.push(newWs);
        saveDatabase();
        closeModal('modal-workshop-form');
        showToast(`새 워크숍이 생성되었습니다! (참여 코드: ${newWs.joinCode})`);
        state.activeWorkshopId = newWs.workshopId;
        setView('host-workshop');
      }
    });

    // Host Workshop Toolbar
    document.getElementById('back-to-dashboard-btn').addEventListener('click', () => setView('dashboard'));
    document.getElementById('btn-start-ws').addEventListener('click', () => updateWorkshopStatus('active'));
    document.getElementById('btn-pause-ws').addEventListener('click', () => updateWorkshopStatus('paused'));
    document.getElementById('btn-end-ws').addEventListener('click', () => updateWorkshopStatus('ended'));

    document.getElementById('toggle-lock-submit').addEventListener('change', (e) => {
      const ws = getWorkshopById(state.activeWorkshopId);
      if (!ws) return;
      ws.submitLocked = e.target.checked;
      saveDatabase();
      showToast(ws.submitLocked ? '아이디어 제출이 잠겼습니다.' : '아이디어 제출이 허용되었습니다.');
    });

    document.getElementById('toggle-lock-vote').addEventListener('change', (e) => {
      const ws = getWorkshopById(state.activeWorkshopId);
      if (!ws) return;
      ws.voteLocked = e.target.checked;
      saveDatabase();
      showToast(ws.voteLocked ? '좋아요 투표가 잠겼습니다.' : '좋아요 투표가 허용되었습니다.');
    });

    document.getElementById('btn-edit-ws').addEventListener('click', () => {
      const ws = getWorkshopById(state.activeWorkshopId);
      if (ws) openWorkshopFormModal(ws);
    });
    document.getElementById('btn-export-csv').addEventListener('click', exportWorkshopCSV);
    document.getElementById('btn-presentation-mode').addEventListener('click', enterPresentationMode);
    document.getElementById('btn-exit-presentation').addEventListener('click', exitPresentationMode);

    document.getElementById('btn-copy-code').addEventListener('click', () => {
      const ws = getWorkshopById(state.activeWorkshopId);
      if (!ws) return;
      navigator.clipboard?.writeText(ws.joinCode).then(() => showToast('참여 코드가 복사되었습니다.'));
    });

    document.getElementById('btn-copy-link').addEventListener('click', () => {
      const ws = getWorkshopById(state.activeWorkshopId);
      if (!ws) return;
      navigator.clipboard?.writeText(getJoinUrl(ws.joinCode)).then(() => showToast('참여 링크가 복사되었습니다.'));
    });

    document.getElementById('btn-zoom-qr').addEventListener('click', () => openModal('modal-qr-zoom'));
    document.getElementById('host-qr-box').addEventListener('click', () => openModal('modal-qr-zoom'));

    // Host Sort Tabs
    document.getElementById('host-sort-popular').addEventListener('click', () => {
      state.hostSort = 'popular';
      renderHostWorkshop();
    });
    document.getElementById('host-sort-latest').addEventListener('click', () => {
      state.hostSort = 'latest';
      renderHostWorkshop();
    });

    // Participant View
    document.getElementById('part-leave-btn').addEventListener('click', () => {
      state.activeWorkshopId = null;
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

    // Modals close & confirm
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

    // ESC to exit presentation mode
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && document.body.classList.contains('presentation-mode')) {
        exitPresentationMode();
      }
    });

    // Real-time Cross-Tab Sync
    if (syncChannel) {
      syncChannel.addEventListener('message', (e) => {
        if (e.data?.type === 'DB_UPDATED') {
          loadDatabase();
          renderCurrentView();
        }
      });
    }
    window.addEventListener('storage', (e) => {
      if (e.key === DB_KEY) {
        loadDatabase();
        renderCurrentView();
      }
    });

    // Network status banner
    const updateOnlineStatus = () => {
      const banner = document.getElementById('network-banner');
      banner.classList.toggle('hidden', navigator.onLine);
      if (navigator.onLine) {
        loadDatabase();
        renderCurrentView();
      }
    };
    window.addEventListener('online', updateOnlineStatus);
    window.addEventListener('offline', updateOnlineStatus);
  }

  // ==================== INIT ====================
  function init() {
    ensureParticipantToken();
    loadAuthUser();
    loadDatabase();
    bindEvents();

    // Support direct join via ?code=123456 (QR scan or shared link)
    const params = new URLSearchParams(window.location.search);
    const codeParam = params.get('code');
    if (codeParam) {
      document.getElementById('join-code-input').value = codeParam;
      joinWorkshopByCode(codeParam);
    } else {
      setView('landing');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
