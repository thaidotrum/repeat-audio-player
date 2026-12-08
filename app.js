(() => {
  const STORAGE_KEYS = {
    API_BASE: 'toeic_repeat_api_base',
    ADMIN_PIN: 'toeic_repeat_admin_pin',
    AUTH_SESSION: 'toeic_repeat_auth',
    LOCAL_TRANSCRIPTS: 'toeic_repeat_local_transcripts',
    TRACK_SEGMENTS: 'toeic_repeat_segments',
  };

  // Dữ liệu mẫu hiển thị khi chưa kết nối Cloudflare Worker (giúp xem thử giao diện lọc & transcript)
  const DEMO_TRACKS = [
    {
      id: 'demo-ets2024-t1-p3-32-34',
      ets: 'ETS 2024',
      test: 'Test 1',
      part: 'Part 3',
      questions: '32-34',
      title: '[Mẫu] Hội thoại đặt phòng họp (chưa có audio thật)',
      isDemo: true,
      audioUrl: '',
      transcript: [
        {
          speaker: 'Woman',
          en: 'Good morning. I would like to reserve a conference room for next Tuesday afternoon.',
          vi: 'Chào buổi sáng. Tôi muốn đặt một phòng họp cho chiều thứ Ba tuần tới.',
        },
        {
          speaker: 'Man',
          en: 'Sure. How many people will be attending the meeting?',
          vi: 'Chắc chắn rồi. Sẽ có bao nhiêu người tham dự cuộc họp ạ?',
        },
        {
          speaker: 'Woman',
          en: 'About fifteen people, and we will also need a projector.',
          vi: 'Khoảng mười lăm người, và chúng tôi cũng sẽ cần một máy chiếu.',
        },
      ],
    },
  ];

  function readStoredAuth() {
    for (const store of [sessionStorage, localStorage]) {
      try {
        const raw = store.getItem(STORAGE_KEYS.AUTH_SESSION);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.role === 'admin' && typeof parsed.pin === 'string' && parsed.pin) {
          return { role: 'admin', username: parsed.username || 'admin', pin: parsed.pin };
        }
      } catch {
        // ignore corrupted storage
      }
    }
    return { role: 'guest', username: 'guest', pin: '' };
  }

  const initialAuth = readStoredAuth();

  const state = {
    apiBase: (localStorage.getItem(STORAGE_KEYS.API_BASE) || window.APP_CONFIG?.DEFAULT_API_BASE || '').replace(/\/+$/, ''),
    role: initialAuth.role,
    username: initialAuth.username,
    adminPin: initialAuth.pin,
    remoteTracks: [],
    localTracks: [],
    currentTrack: null,

    // Player repeat state
    targetRepeats: 3, // 0 = vô hạn
    currentLoop: 0,
    gapSeconds: 1.5,
    playbackRate: 1,
    gapTimerId: null,
    gapCountdownId: null,
    finishedAllLoops: false,
    loopEndingGuard: false,
    segmentRafId: null,

    // Per-track custom A-B segment state
    segment: {
      start: null,
      end: null,
      enabled: false,
    },

    // Transcript display mode: 'hide' | 'en' | 'both'
    transcriptMode: 'both',
  };

  // DOM refs
  const els = {
    connectionBadge: document.getElementById('connectionBadge'),
    roleBadge: document.getElementById('roleBadge'),
    localFileInput: document.getElementById('localFileInput'),
    openUploadBtn: document.getElementById('openUploadBtn'),
    openSettingsBtn: document.getElementById('openSettingsBtn'),
    openLoginBtn: document.getElementById('openLoginBtn'),
    logoutBtn: document.getElementById('logoutBtn'),
    refreshBtn: document.getElementById('refreshBtn'),
    trackCount: document.getElementById('trackCount'),

    filterEts: document.getElementById('filterEts'),
    filterTest: document.getElementById('filterTest'),
    filterPart: document.getElementById('filterPart'),
    filterSearch: document.getElementById('filterSearch'),
    clearFiltersBtn: document.getElementById('clearFiltersBtn'),
    trackList: document.getElementById('trackList'),

    audioEl: document.getElementById('audioEl'),
    playerBadges: document.getElementById('playerBadges'),
    playerTitle: document.getElementById('playerTitle'),
    playerMeta: document.getElementById('playerMeta'),
    currentTimeLabel: document.getElementById('currentTimeLabel'),
    durationLabel: document.getElementById('durationLabel'),
    seekBar: document.getElementById('seekBar'),
    segmentHighlight: document.getElementById('segmentHighlight'),
    rewindBtn: document.getElementById('rewindBtn'),
    playPauseBtn: document.getElementById('playPauseBtn'),
    forwardBtn: document.getElementById('forwardBtn'),
    restartBtn: document.getElementById('restartBtn'),
    repeatStatusBox: document.getElementById('repeatStatusBox'),
    segmentBox: document.getElementById('segmentBox'),
    segmentSummaryBadge: document.getElementById('segmentSummaryBadge'),
    segmentToggleWrap: document.getElementById('segmentToggleWrap'),
    segmentToggle: document.getElementById('segmentToggle'),
    segmentToggleLabel: document.getElementById('segmentToggleLabel'),
    segmentControlsRow: document.getElementById('segmentControlsRow'),
    setStartBtn: document.getElementById('setStartBtn'),
    segmentStartInput: document.getElementById('segmentStartInput'),
    setEndBtn: document.getElementById('setEndBtn'),
    segmentEndInput: document.getElementById('segmentEndInput'),
    resetSegmentBtn: document.getElementById('resetSegmentBtn'),
    saveSegmentCloudBtn: document.getElementById('saveSegmentCloudBtn'),
    segmentFeedback: document.getElementById('segmentFeedback'),
    repeatPresets: document.getElementById('repeatPresets'),
    customRepeatInput: document.getElementById('customRepeatInput'),
    gapPresets: document.getElementById('gapPresets'),
    speedPresets: document.getElementById('speedPresets'),

    transcriptModeGroup: document.getElementById('transcriptModeGroup'),
    editTranscriptBtn: document.getElementById('editTranscriptBtn'),
    transcriptContent: document.getElementById('transcriptContent'),

    // Upload modal
    uploadModal: document.getElementById('uploadModal'),
    uploadForm: document.getElementById('uploadForm'),
    uploadWarning: document.getElementById('uploadWarning'),
    uploadFile: document.getElementById('uploadFile'),
    uploadEts: document.getElementById('uploadEts'),
    uploadTest: document.getElementById('uploadTest'),
    uploadPart: document.getElementById('uploadPart'),
    uploadQuestions: document.getElementById('uploadQuestions'),
    uploadTitle: document.getElementById('uploadTitle'),
    uploadPin: document.getElementById('uploadPin'),
    uploadStatus: document.getElementById('uploadStatus'),
    uploadSubmitBtn: document.getElementById('uploadSubmitBtn'),

    // Transcript modal
    transcriptModal: document.getElementById('transcriptModal'),
    transcriptForm: document.getElementById('transcriptForm'),
    transcriptModalTrackName: document.getElementById('transcriptModalTrackName'),
    quickPasteEn: document.getElementById('quickPasteEn'),
    quickPasteVi: document.getElementById('quickPasteVi'),
    applyQuickPasteBtn: document.getElementById('applyQuickPasteBtn'),
    transcriptRows: document.getElementById('transcriptRows'),
    addTranscriptRowBtn: document.getElementById('addTranscriptRowBtn'),
    transcriptPinWrap: document.getElementById('transcriptPinWrap'),
    transcriptPin: document.getElementById('transcriptPin'),
    transcriptSaveStatus: document.getElementById('transcriptSaveStatus'),
    saveTranscriptBtn: document.getElementById('saveTranscriptBtn'),

    // Login modal
    loginModal: document.getElementById('loginModal'),
    loginForm: document.getElementById('loginForm'),
    loginUsername: document.getElementById('loginUsername'),
    loginPassword: document.getElementById('loginPassword'),
    loginRemember: document.getElementById('loginRemember'),
    loginStatus: document.getElementById('loginStatus'),
    loginSubmitBtn: document.getElementById('loginSubmitBtn'),
    continueGuestBtn: document.getElementById('continueGuestBtn'),

    // Settings modal
    settingsModal: document.getElementById('settingsModal'),
    settingsForm: document.getElementById('settingsForm'),
    settingsApiUrl: document.getElementById('settingsApiUrl'),
    settingsPin: document.getElementById('settingsPin'),
    settingsStatus: document.getElementById('settingsStatus'),
    testConnectionBtn: document.getElementById('testConnectionBtn'),
  };

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function formatTimePrecise(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '';
    const rounded = Math.round(sec * 10) / 10;
    const m = Math.floor(rounded / 60);
    const rem = rounded - m * 60;
    const whole = Math.floor(rem);
    const tenths = Math.round((rem - whole) * 10);
    const base = `${m}:${String(whole).padStart(2, '0')}`;
    return tenths > 0 ? `${base}.${tenths}` : base;
  }

  function parseTimeInput(raw) {
    const text = String(raw || '').trim();
    if (!text) return null;
    if (/^\d+(\.\d+)?$/.test(text)) {
      const val = parseFloat(text);
      return Number.isFinite(val) && val >= 0 ? Math.round(val * 10) / 10 : null;
    }
    const parts = text.split(':');
    if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+(\.\d+)?$/.test(parts[1])) {
      const mins = parseInt(parts[0], 10);
      const secs = parseFloat(parts[1]);
      if (secs >= 60) return null;
      return Math.round((mins * 60 + secs) * 10) / 10;
    }
    return null;
  }

  function isAdmin() {
    return state.role === 'admin';
  }

  function persistAuthSession({ role, username, pin, remember }) {
    sessionStorage.removeItem(STORAGE_KEYS.AUTH_SESSION);
    localStorage.removeItem(STORAGE_KEYS.AUTH_SESSION);
    localStorage.removeItem(STORAGE_KEYS.ADMIN_PIN);

    if (role === 'admin' && pin) {
      const payload = JSON.stringify({ role: 'admin', username: username || 'admin', pin });
      if (remember) localStorage.setItem(STORAGE_KEYS.AUTH_SESSION, payload);
      else sessionStorage.setItem(STORAGE_KEYS.AUTH_SESSION, payload);
    }
  }

  function applyAuthUI() {
    const admin = isAdmin();
    els.roleBadge.textContent = admin ? '🛡️ Admin' : '👤 Guest';
    els.roleBadge.className = `status-badge ${admin ? 'role-admin' : 'role-guest'}`;
    els.roleBadge.title = admin
      ? `Đang đăng nhập Admin (${state.username}) — Có toàn quyền upload & chỉnh sửa`
      : 'Chế độ Guest — Chỉ xem và nghe audio';

    els.openUploadBtn.hidden = !admin;
    els.openSettingsBtn.hidden = !admin;
    els.openLoginBtn.hidden = admin;
    els.logoutBtn.hidden = !admin;
    els.editTranscriptBtn.hidden = !admin;

    if (state.currentTrack) {
      if (!state.currentTrack.isDemo) {
        els.playerMeta.textContent = admin
          ? 'Phím tắt: Space (Phát/Dừng) • ← / → (Tua 5s) • R (Lại từ đầu) • [ / ] (Đặt Start / End)'
          : 'Phím tắt: Space (Phát/Dừng) • ← / → (Tua 5s) • R (Lại từ đầu)';
      }
      if (!admin) {
        state.segment = loadTrackSegment(state.currentTrack);
      }
    }

    renderTrackList();
    renderSegmentUI();
    renderTranscript();
  }

  function logoutToGuest() {
    persistAuthSession({ role: 'guest', username: 'guest', pin: '', remember: false });
    state.role = 'guest';
    state.username = 'guest';
    state.adminPin = '';
    applyAuthUI();
  }

  async function verifyStoredAdminSession() {
    if (!isAdmin() || !state.apiBase || !state.adminPin) return;
    try {
      const res = await fetch(`${state.apiBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: state.username, password: state.adminPin }),
      });
      if (res.status === 401) {
        logoutToGuest();
      }
    } catch {
      // Mất mạng tạm thời thì giữ nguyên trạng thái đã lưu
    }
  }

  function isRemoteTrack(track) {
    return Boolean(track && !track.isLocal && !track.isDemo && state.apiBase);
  }

  function normalizeSegment(raw) {
    if (!raw || typeof raw !== 'object') return { start: null, end: null, enabled: false };
    const start = typeof raw.start === 'number' && Number.isFinite(raw.start) && raw.start >= 0 ? Math.round(raw.start * 10) / 10 : null;
    const end = typeof raw.end === 'number' && Number.isFinite(raw.end) && raw.end >= 0 ? Math.round(raw.end * 10) / 10 : null;
    const enabled = Boolean(raw.enabled && start !== null && end !== null && end > start);
    return { start, end, enabled };
  }

  function segmentsEqual(a, b) {
    const na = normalizeSegment(a);
    const nb = normalizeSegment(b);
    return na.start === nb.start && na.end === nb.end && na.enabled === nb.enabled;
  }

  function getSegmentStorageKey(track) {
    if (!track) return '';
    return track.isLocal ? `local:${track.fileName || track.title || track.id}` : track.id;
  }

  function getTrackSegmentMap() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.TRACK_SEGMENTS) || '{}');
    } catch {
      return {};
    }
  }

  function loadTrackSegment(track) {
    const key = getSegmentStorageKey(track);
    if (!key) return { start: null, end: null, enabled: false };
    const localEntry = getTrackSegmentMap()[key];

    if (isRemoteTrack(track)) {
      const cloudSeg = normalizeSegment(track.segment);
      if (!isAdmin()) return cloudSeg;
      const cloudTime = track.segmentUpdatedAt ? Date.parse(track.segmentUpdatedAt) || 0 : 0;
      const localTime = localEntry && typeof localEntry.savedAt === 'number' ? localEntry.savedAt : 0;
      if (localEntry && localTime > cloudTime) {
        return normalizeSegment(localEntry);
      }
      return cloudSeg;
    }

    return isAdmin() ? normalizeSegment(localEntry) : { start: null, end: null, enabled: false };
  }

  function saveTrackSegment(track, seg, syncedWithCloud = false) {
    const key = getSegmentStorageKey(track);
    if (!key) return;
    const map = getTrackSegmentMap();
    if (syncedWithCloud && isRemoteTrack(track)) {
      delete map[key];
    } else if (!isRemoteTrack(track) && seg.start === null && seg.end === null) {
      delete map[key];
    } else {
      map[key] = {
        start: seg.start,
        end: seg.end,
        enabled: Boolean(seg.enabled && hasValidSegment(seg)),
        savedAt: Date.now(),
      };
    }
    localStorage.setItem(STORAGE_KEYS.TRACK_SEGMENTS, JSON.stringify(map));
  }

  function hasValidSegment(seg = state.segment) {
    return (
      typeof seg.start === 'number' &&
      typeof seg.end === 'number' &&
      Number.isFinite(seg.start) &&
      Number.isFinite(seg.end) &&
      seg.end > seg.start
    );
  }

  function isSegmentActive() {
    return Boolean(state.segment.enabled && hasValidSegment());
  }

  function getStartPoint() {
    return isSegmentActive() ? state.segment.start : 0;
  }

  function getSegmentRangeLabel() {
    return isSegmentActive()
      ? ` [${formatTimePrecise(state.segment.start)} → ${formatTimePrecise(state.segment.end)}]`
      : '';
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getLocalTranscriptMap() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_TRANSCRIPTS) || '{}');
    } catch {
      return {};
    }
  }

  function saveLocalTranscript(trackId, transcript) {
    const map = getLocalTranscriptMap();
    map[trackId] = transcript;
    localStorage.setItem(STORAGE_KEYS.LOCAL_TRANSCRIPTS, JSON.stringify(map));
  }

  function getAllTracks() {
    if (state.apiBase) {
      return [...state.localTracks, ...state.remoteTracks];
    }
    const localMap = getLocalTranscriptMap();
    const demos = DEMO_TRACKS.map((t) => ({
      ...t,
      transcript: localMap[t.id] || t.transcript,
    }));
    return [...state.localTracks, ...demos];
  }

  // ===== Connection & Catalog Loading =====
  function updateConnectionBadge(online, text) {
    els.connectionBadge.textContent = text;
    els.connectionBadge.className = `status-badge ${online ? 'status-online' : 'status-offline'}`;
  }

  async function loadRemoteTracks() {
    if (!state.apiBase) {
      updateConnectionBadge(false, 'Chế độ Local');
      state.remoteTracks = [];
      populateFilterOptions();
      renderTrackList();
      return;
    }

    updateConnectionBadge(false, 'Đang kết nối R2...');
    try {
      const res = await fetch(`${state.apiBase}/api/tracks`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.remoteTracks = Array.isArray(data.tracks) ? data.tracks : [];
      updateConnectionBadge(true, `Cloudflare R2 (${state.remoteTracks.length})`);
      if (state.currentTrack && !state.currentTrack.isLocal && !state.currentTrack.isDemo) {
        const refreshed = state.remoteTracks.find((t) => t.id === state.currentTrack.id);
        if (refreshed) {
          state.currentTrack = refreshed;
          state.segment = loadTrackSegment(refreshed);
          renderSegmentUI();
          renderTranscript();
        }
      }
    } catch (err) {
      console.error(err);
      updateConnectionBadge(false, 'Lỗi kết nối Worker');
    }
    populateFilterOptions();
    renderTrackList();
  }

  // ===== Filtering & Library Rendering =====
  function populateFilterOptions() {
    const all = getAllTracks();
    const currentEts = els.filterEts.value;
    const currentTest = els.filterTest.value;

    const etsList = [...new Set(all.map((t) => t.ets).filter(Boolean))].sort().reverse();
    els.filterEts.innerHTML =
      '<option value="">Tất cả ETS</option>' +
      etsList.map((e) => `<option value="${escapeHtml(e)}">${escapeHtml(e)}</option>`).join('');
    if (etsList.includes(currentEts)) els.filterEts.value = currentEts;

    const filteredForTest = els.filterEts.value
      ? all.filter((t) => t.ets === els.filterEts.value)
      : all;
    const testList = [...new Set(filteredForTest.map((t) => t.test).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true })
    );
    els.filterTest.innerHTML =
      '<option value="">Tất cả Test</option>' +
      testList.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
    if (testList.includes(currentTest)) els.filterTest.value = currentTest;
  }

  function getFilteredTracks() {
    const ets = els.filterEts.value;
    const test = els.filterTest.value;
    const part = els.filterPart.value;
    const q = els.filterSearch.value.trim().toLowerCase();

    return getAllTracks().filter((t) => {
      if (ets && t.ets !== ets) return false;
      if (test && t.test !== test) return false;
      if (part && t.part !== part) return false;
      if (q) {
        const hay = `${t.ets} ${t.test} ${t.part} ${t.questions} ${t.title}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderTrackList() {
    const tracks = getFilteredTracks();
    els.trackCount.textContent = `${tracks.length} bài`;

    if (tracks.length === 0) {
      els.trackList.innerHTML =
        '<p class="empty-state">Không có bài nghe nào khớp bộ lọc. Hãy thử xóa bộ lọc, chọn file máy hoặc Upload lên R2.</p>';
      return;
    }

    els.trackList.innerHTML = tracks
      .map((t) => {
        const isActive = state.currentTrack && state.currentTrack.id === t.id;
        const hasTranscript = Array.isArray(t.transcript) && t.transcript.length > 0;
        const seg = isActive ? state.segment : loadTrackSegment(t);
        const hasSeg = seg && hasValidSegment(seg);
        return `
          <div class="track-item ${isActive ? 'active' : ''}" data-id="${escapeHtml(t.id)}" role="button" tabindex="0">
            <div class="track-item-top">
              <div class="badges">
                ${t.isLocal ? '<span class="tag tag-local">File máy</span>' : ''}
                ${t.ets ? `<span class="tag tag-ets">${escapeHtml(t.ets)}</span>` : ''}
                ${t.test ? `<span class="tag">${escapeHtml(t.test)}</span>` : ''}
                ${t.part ? `<span class="tag tag-part">${escapeHtml(t.part)}</span>` : ''}
                ${t.questions ? `<span class="tag tag-q">Câu ${escapeHtml(t.questions)}</span>` : ''}
                ${hasSeg ? `<span class="tag tag-seg" title="Đã đặt đoạn tùy chỉnh">✂️ ${formatTimePrecise(seg.start)}–${formatTimePrecise(seg.end)}</span>` : ''}
                ${hasTranscript ? '<span class="tag" title="Đã có transcript">📝</span>' : ''}
              </div>
              ${isAdmin() && !t.isLocal && !t.isDemo ? `<button type="button" class="track-delete-btn" data-delete-id="${escapeHtml(t.id)}" title="Xóa khỏi R2">🗑</button>` : ''}
            </div>
            <div class="track-title">${escapeHtml(t.title || t.fileName || 'Untitled')}</div>
          </div>
        `;
      })
      .join('');
  }

  // ===== Player, Repeat & A-B Segment Engine =====
  function clearGapTimers() {
    if (state.gapTimerId) {
      clearTimeout(state.gapTimerId);
      state.gapTimerId = null;
    }
    if (state.gapCountdownId) {
      clearInterval(state.gapCountdownId);
      state.gapCountdownId = null;
    }
  }

  function stopSegmentMonitor() {
    if (state.segmentRafId) {
      cancelAnimationFrame(state.segmentRafId);
      state.segmentRafId = null;
    }
  }

  function startSegmentMonitor() {
    stopSegmentMonitor();
    if (!isSegmentActive() || els.audioEl.paused) return;

    const tick = () => {
      if (!isSegmentActive() || els.audioEl.paused) {
        state.segmentRafId = null;
        return;
      }
      checkSegmentEnd();
      if (!els.audioEl.paused && isSegmentActive()) {
        state.segmentRafId = requestAnimationFrame(tick);
      } else {
        state.segmentRafId = null;
      }
    };
    state.segmentRafId = requestAnimationFrame(tick);
  }

  function checkSegmentEnd() {
    if (!isSegmentActive() || els.audioEl.paused || state.loopEndingGuard) return;
    if (els.audioEl.currentTime >= state.segment.end - 0.03) {
      state.loopEndingGuard = true;
      stopSegmentMonitor();
      els.audioEl.pause();
      els.audioEl.currentTime = state.segment.end;
      if (!els.seekBar.matches(':active')) {
        els.seekBar.value = state.segment.end;
      }
      els.currentTimeLabel.textContent = formatTime(state.segment.end);
      handleLoopComplete();
    }
  }

  function handleLoopComplete() {
    updatePlayButton();
    const shouldContinue = state.targetRepeats === 0 || state.currentLoop < state.targetRepeats;
    const rangeLabel = getSegmentRangeLabel();

    if (!shouldContinue) {
      state.finishedAllLoops = true;
      state.loopEndingGuard = false;
      updateRepeatStatus(`✅ Hoàn thành ${state.currentLoop} / ${state.targetRepeats} lần lặp${rangeLabel}!`, 'done');
      return;
    }

    state.currentLoop += 1;
    const nextTotal = state.targetRepeats === 0 ? '∞' : state.targetRepeats;

    if (state.gapSeconds <= 0) {
      els.audioEl.currentTime = getStartPoint();
      els.audioEl.playbackRate = state.playbackRate;
      state.loopEndingGuard = false;
      els.audioEl.play().catch((e) => console.error(e));
      startSegmentMonitor();
      announcePlayingLoop();
      return;
    }

    let remaining = state.gapSeconds;
    updateRepeatStatus(`⏳ Nghỉ ${remaining.toFixed(1)}s trước lần ${state.currentLoop} / ${nextTotal}${rangeLabel}...`, 'waiting');

    state.gapCountdownId = setInterval(() => {
      remaining = Math.max(0, remaining - 0.1);
      updateRepeatStatus(`⏳ Nghỉ ${remaining.toFixed(1)}s trước lần ${state.currentLoop} / ${nextTotal}${rangeLabel}...`, 'waiting');
    }, 100);

    state.gapTimerId = setTimeout(() => {
      clearGapTimers();
      els.audioEl.currentTime = getStartPoint();
      els.audioEl.playbackRate = state.playbackRate;
      state.loopEndingGuard = false;
      els.audioEl.play().catch((e) => console.error(e));
      startSegmentMonitor();
      announcePlayingLoop();
    }, state.gapSeconds * 1000);
  }

  function updateSegmentHighlight() {
    const duration = els.audioEl.duration;
    if (!Number.isFinite(duration) || duration <= 0 || !hasValidSegment()) {
      els.segmentHighlight.hidden = true;
      return;
    }
    const startPct = Math.max(0, Math.min(100, (state.segment.start / duration) * 100));
    const endPct = Math.max(startPct, Math.min(100, (state.segment.end / duration) * 100));
    els.segmentHighlight.style.left = `${startPct}%`;
    els.segmentHighlight.style.width = `${Math.max(0.5, endPct - startPct)}%`;
    els.segmentHighlight.classList.toggle('active', isSegmentActive());
    els.segmentHighlight.hidden = false;
  }

  function renderSegmentUI(feedbackMsg = '', feedbackType = 'error') {
    const hasAudio = Boolean(state.currentTrack?.audioUrl);
    const valid = hasValidSegment();
    const active = isSegmentActive();
    const admin = isAdmin();
    const remote = isRemoteTrack(state.currentTrack);
    const invalidRange = state.segment.start !== null && state.segment.end !== null && state.segment.end <= state.segment.start;

    // Guest không có quyền chỉnh sửa Start/End: chỉ thấy công tắc bật/tắt nếu Admin đã lưu sẵn đoạn cho bài này
    els.segmentControlsRow.hidden = !admin;
    els.segmentBox.hidden = !admin && !valid;

    els.setStartBtn.disabled = !hasAudio || !admin;
    els.setEndBtn.disabled = !hasAudio || !admin;
    els.segmentStartInput.disabled = !hasAudio || !admin;
    els.segmentEndInput.disabled = !hasAudio || !admin;
    els.resetSegmentBtn.disabled = !hasAudio || !admin || (state.segment.start === null && state.segment.end === null);

    // Nút Lưu lên Cloudflare R2 (chỉ hiện cho Admin trên bài R2)
    els.saveSegmentCloudBtn.hidden = !admin || !remote;
    if (admin && remote) {
      const cloudSeg = normalizeSegment(state.currentTrack.segment);
      const isDirty = !segmentsEqual(state.segment, cloudSeg);
      els.saveSegmentCloudBtn.disabled = !hasAudio || invalidRange;
      els.saveSegmentCloudBtn.className = `btn btn-sm ${isDirty ? 'btn-primary' : 'btn-secondary'}`;
      els.saveSegmentCloudBtn.textContent = isDirty ? '☁️ Lưu lên R2' : '☁️ Đã lưu R2';
    }

    const canToggle = hasAudio && valid;
    els.segmentToggle.disabled = !canToggle;
    els.segmentToggleWrap.classList.toggle('disabled', !canToggle);
    els.segmentToggle.checked = active;
    els.segmentBox.classList.toggle('is-active', active);

    if (document.activeElement !== els.segmentStartInput) {
      els.segmentStartInput.value = state.segment.start !== null ? formatTimePrecise(state.segment.start) : '';
    }
    if (document.activeElement !== els.segmentEndInput) {
      els.segmentEndInput.value = state.segment.end !== null ? formatTimePrecise(state.segment.end) : '';
    }

    if (active) {
      els.segmentSummaryBadge.textContent = `Đang bật: ${formatTimePrecise(state.segment.start)} → ${formatTimePrecise(state.segment.end)}`;
      els.segmentSummaryBadge.className = 'segment-badge active';
    } else if (valid) {
      els.segmentSummaryBadge.textContent = `Đã chọn: ${formatTimePrecise(state.segment.start)} → ${formatTimePrecise(state.segment.end)} (đang tắt)`;
      els.segmentSummaryBadge.className = 'segment-badge ready';
    } else if (state.segment.start !== null && state.segment.end === null) {
      els.segmentSummaryBadge.textContent = `Start: ${formatTimePrecise(state.segment.start)} — Chọn thêm End`;
      els.segmentSummaryBadge.className = 'segment-badge';
    } else if (state.segment.start === null && state.segment.end !== null) {
      els.segmentSummaryBadge.textContent = `End: ${formatTimePrecise(state.segment.end)} — Chọn thêm Start`;
      els.segmentSummaryBadge.className = 'segment-badge';
    } else {
      els.segmentSummaryBadge.textContent = 'Mặc định: Toàn bài';
      els.segmentSummaryBadge.className = 'segment-badge';
    }

    let msg = feedbackMsg;
    let msgType = feedbackType;
    if (!msg && invalidRange) {
      msg = `Điểm End (${formatTimePrecise(state.segment.end)}) phải lớn hơn điểm Start (${formatTimePrecise(state.segment.start)}).`;
      msgType = 'error';
    }
    if (msg) {
      els.segmentFeedback.textContent = msg;
      els.segmentFeedback.className = `segment-feedback ${msgType}`.trim();
      els.segmentFeedback.hidden = false;
    } else {
      els.segmentFeedback.textContent = '';
      els.segmentFeedback.className = 'segment-feedback';
      els.segmentFeedback.hidden = true;
    }

    updateSegmentHighlight();
  }

  async function saveSegmentToCloud() {
    if (!isAdmin() || !isRemoteTrack(state.currentTrack)) return;
    if (state.segment.start !== null && state.segment.end !== null && state.segment.end <= state.segment.start) {
      renderSegmentUI('Điểm End phải lớn hơn điểm Start trước khi lưu lên R2.', 'error');
      return;
    }

    const pin = state.adminPin || prompt('Nhập mã PIN quản trị (ADMIN_PIN) để lưu đoạn Start – End lên Cloudflare R2:');
    if (!pin) return;

    els.saveSegmentCloudBtn.disabled = true;
    renderSegmentUI('Đang lưu đoạn Start – End lên Cloudflare R2...', 'info');

    const payloadSegment =
      state.segment.start === null && state.segment.end === null
        ? null
        : {
            start: state.segment.start,
            end: state.segment.end,
            enabled: isSegmentActive(),
          };

    try {
      const res = await fetch(`${state.apiBase}/api/tracks/${encodeURIComponent(state.currentTrack.id)}/segment`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': pin.trim(),
        },
        body: JSON.stringify({ segment: payloadSegment }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      const savedTrack = data.track || {};
      state.currentTrack.segment = savedTrack.segment ?? payloadSegment;
      state.currentTrack.segmentUpdatedAt = savedTrack.segmentUpdatedAt || new Date().toISOString();

      const idx = state.remoteTracks.findIndex((t) => t.id === state.currentTrack.id);
      if (idx !== -1) {
        state.remoteTracks[idx].segment = state.currentTrack.segment;
        state.remoteTracks[idx].segmentUpdatedAt = state.currentTrack.segmentUpdatedAt;
      }

      state.segment = normalizeSegment(state.currentTrack.segment);
      saveTrackSegment(state.currentTrack, state.segment, true);
      renderTrackList();
      renderSegmentUI(
        payloadSegment
          ? '✅ Đã lưu đoạn Start – End lên Cloudflare R2 (đồng bộ trên mọi thiết bị)!'
          : '✅ Đã xóa đoạn tùy chỉnh trên Cloudflare R2 (về mặc định toàn bài)!',
        'success'
      );
    } catch (err) {
      renderSegmentUI(`Lỗi lưu lên R2: ${err.message}`, 'error');
    } finally {
      if (isRemoteTrack(state.currentTrack)) {
        els.saveSegmentCloudBtn.disabled = false;
      }
    }
  }

  function applySegmentChange(nextStart, nextEnd, nextEnabled, feedbackMsg = '') {
    if (!state.currentTrack?.audioUrl) return;
    const duration = Number.isFinite(els.audioEl.duration) && els.audioEl.duration > 0 ? els.audioEl.duration : null;

    let start = nextStart;
    let end = nextEnd;
    if (start !== null && duration !== null) start = Math.max(0, Math.min(duration, start));
    if (end !== null && duration !== null) end = Math.max(0, Math.min(duration, end));

    const valid = typeof start === 'number' && typeof end === 'number' && end > start;
    const enabled = Boolean(nextEnabled && valid);

    state.segment = { start, end, enabled };
    if (isAdmin()) {
      saveTrackSegment(state.currentTrack, state.segment);
    }
    renderSegmentUI(feedbackMsg);
    renderTrackList();

    if (enabled) {
      if (!els.audioEl.paused) {
        if (els.audioEl.currentTime < start || els.audioEl.currentTime >= end - 0.05) {
          els.audioEl.currentTime = start;
        }
        state.loopEndingGuard = false;
        startSegmentMonitor();
        announcePlayingLoop();
      } else {
        clearGapTimers();
        if (els.audioEl.currentTime < start || els.audioEl.currentTime >= end - 0.05) {
          els.audioEl.currentTime = start;
          els.seekBar.value = start;
          els.currentTimeLabel.textContent = formatTime(start);
        }
        const targetText = state.targetRepeats === 0 ? 'vô hạn (∞)' : `${state.targetRepeats} lần`;
        updateRepeatStatus(`✂️ Sẵn sàng phát đoạn [${formatTimePrecise(start)} → ${formatTimePrecise(end)}] — Lặp ${targetText}.`);
      }
    } else {
      stopSegmentMonitor();
      if (!els.audioEl.paused) {
        announcePlayingLoop();
      } else if (state.currentTrack?.audioUrl && !state.gapTimerId) {
        const targetText = state.targetRepeats === 0 ? 'vô hạn (∞)' : `${state.targetRepeats} lần`;
        updateRepeatStatus(`Sẵn sàng phát toàn bài — Đã chọn lặp ${targetText}.`);
      }
    }
  }

  function setStartFromCurrent() {
    if (!isAdmin() || !state.currentTrack?.audioUrl) return;
    const now = Math.round(els.audioEl.currentTime * 10) / 10;
    applySegmentChange(now, state.segment.end, state.segment.enabled);
  }

  function setEndFromCurrent() {
    if (!isAdmin() || !state.currentTrack?.audioUrl) return;
    const now = Math.round(els.audioEl.currentTime * 10) / 10;
    applySegmentChange(state.segment.start, now, state.segment.enabled);
  }

  function resetSegment() {
    if (!isAdmin() || !state.currentTrack?.audioUrl) return;
    clearGapTimers();
    stopSegmentMonitor();
    state.loopEndingGuard = false;
    state.finishedAllLoops = false;
    applySegmentChange(null, null, false);
  }

  function updateRepeatStatus(text, tone = '') {
    els.repeatStatusBox.textContent = text;
    els.repeatStatusBox.className = `repeat-status ${tone}`.trim();
  }

  function updatePlayButton() {
    const isPlaying = !els.audioEl.paused && !els.audioEl.ended;
    els.playPauseBtn.textContent = isPlaying ? '⏸ Tạm dừng' : '▶ Phát';
  }

  function selectTrack(track, autoPlay = false) {
    clearGapTimers();
    stopSegmentMonitor();
    els.audioEl.pause();
    state.currentTrack = track;
    state.currentLoop = 0;
    state.finishedAllLoops = false;
    state.loopEndingGuard = false;
    state.segment = loadTrackSegment(track);

    // Badges
    const tags = [];
    if (track.isLocal) tags.push('<span class="tag tag-local">File máy</span>');
    if (track.ets) tags.push(`<span class="tag tag-ets">${escapeHtml(track.ets)}</span>`);
    if (track.test) tags.push(`<span class="tag">${escapeHtml(track.test)}</span>`);
    if (track.part) tags.push(`<span class="tag tag-part">${escapeHtml(track.part)}</span>`);
    if (track.questions) tags.push(`<span class="tag tag-q">Câu ${escapeHtml(track.questions)}</span>`);
    els.playerBadges.innerHTML = tags.join('');

    els.playerTitle.textContent = track.title || track.fileName || 'Bài nghe';
    els.playerMeta.textContent = track.isDemo
      ? 'Đây là bài mẫu để xem giao diện Transcript. Bấm "📂 Nghe file máy" hoặc đăng nhập Admin để Upload lên R2.'
      : isAdmin()
        ? 'Phím tắt: Space (Phát/Dừng) • ← / → (Tua 5s) • R (Lại từ đầu) • [ / ] (Đặt Start / End)'
        : 'Phím tắt: Space (Phát/Dừng) • ← / → (Tua 5s) • R (Lại từ đầu)';

    const hasAudio = Boolean(track.audioUrl);
    els.audioEl.src = hasAudio ? track.audioUrl : '';
    els.audioEl.playbackRate = state.playbackRate;

    els.seekBar.disabled = !hasAudio;
    els.seekBar.value = 0;
    els.currentTimeLabel.textContent = '0:00';
    els.durationLabel.textContent = '0:00';
    els.rewindBtn.disabled = !hasAudio;
    els.playPauseBtn.disabled = !hasAudio;
    els.forwardBtn.disabled = !hasAudio;
    els.restartBtn.disabled = !hasAudio;
    els.editTranscriptBtn.disabled = false;

    renderSegmentUI();

    if (hasAudio) {
      const targetText = state.targetRepeats === 0 ? 'vô hạn (∞)' : `${state.targetRepeats} lần`;
      if (isSegmentActive()) {
        updateRepeatStatus(`✂️ Sẵn sàng phát đoạn [${formatTimePrecise(state.segment.start)} → ${formatTimePrecise(state.segment.end)}] — Lặp ${targetText}.`);
      } else {
        updateRepeatStatus(`Sẵn sàng phát — Đã chọn lặp ${targetText}.`);
      }
      if (autoPlay) startPlaybackFromLoop1();
    } else {
      updateRepeatStatus('Bài mẫu chưa có file audio — Hãy mở file từ máy hoặc upload lên R2.');
    }

    updatePlayButton();
    renderTrackList();
    renderTranscript();
  }

  function startPlaybackFromLoop1() {
    if (!state.currentTrack?.audioUrl) return;
    clearGapTimers();
    state.currentLoop = 1;
    state.finishedAllLoops = false;
    state.loopEndingGuard = false;
    els.audioEl.currentTime = getStartPoint();
    els.audioEl.playbackRate = state.playbackRate;
    els.audioEl.play().catch((e) => console.error(e));
    startSegmentMonitor();
    announcePlayingLoop();
  }

  function announcePlayingLoop() {
    const rangeLabel = getSegmentRangeLabel();
    if (state.targetRepeats === 0) {
      updateRepeatStatus(`🔊 Đang phát${rangeLabel} — Lần ${state.currentLoop} / ∞`);
    } else {
      updateRepeatStatus(`🔊 Đang phát${rangeLabel} — Lần ${state.currentLoop} / ${state.targetRepeats}`);
    }
  }

  function togglePlayPause() {
    if (!state.currentTrack?.audioUrl) return;

    // Nếu đang trong khoảng nghỉ giữa 2 lần lặp -> hủy nghỉ và phát luôn
    if (state.gapTimerId) {
      clearGapTimers();
      state.loopEndingGuard = false;
      els.audioEl.currentTime = getStartPoint();
      els.audioEl.playbackRate = state.playbackRate;
      els.audioEl.play().catch((e) => console.error(e));
      startSegmentMonitor();
      announcePlayingLoop();
      return;
    }

    if (els.audioEl.paused) {
      if (state.currentLoop === 0 || state.finishedAllLoops || (state.targetRepeats > 0 && state.currentLoop >= state.targetRepeats && els.audioEl.ended)) {
        startPlaybackFromLoop1();
      } else {
        if (els.audioEl.ended) {
          els.audioEl.currentTime = getStartPoint();
        } else if (isSegmentActive() && (els.audioEl.currentTime < state.segment.start || els.audioEl.currentTime >= state.segment.end - 0.05)) {
          els.audioEl.currentTime = state.segment.start;
        }
        state.loopEndingGuard = false;
        els.audioEl.playbackRate = state.playbackRate;
        els.audioEl.play().catch((e) => console.error(e));
        startSegmentMonitor();
        announcePlayingLoop();
      }
    } else {
      stopSegmentMonitor();
      els.audioEl.pause();
      const total = state.targetRepeats === 0 ? '∞' : state.targetRepeats;
      updateRepeatStatus(`⏸ Đã tạm dừng${getSegmentRangeLabel()} ở lần ${state.currentLoop} / ${total}`);
    }
  }

  els.audioEl.addEventListener('play', () => {
    updatePlayButton();
    startSegmentMonitor();
  });
  els.audioEl.addEventListener('pause', () => {
    updatePlayButton();
    stopSegmentMonitor();
  });

  els.audioEl.addEventListener('loadedmetadata', () => {
    const duration = els.audioEl.duration || 0;
    els.seekBar.max = duration;
    els.durationLabel.textContent = formatTime(duration);

    // Kẹp lại segment đã lưu nếu vượt quá thời lượng file
    if (duration > 0 && (state.segment.start !== null || state.segment.end !== null)) {
      let changed = false;
      if (state.segment.start !== null && state.segment.start > duration) {
        state.segment.start = Math.max(0, Math.round((duration - 0.5) * 10) / 10);
        changed = true;
      }
      if (state.segment.end !== null && state.segment.end > duration) {
        state.segment.end = Math.round(duration * 10) / 10;
        changed = true;
      }
      if (changed) {
        if (!hasValidSegment()) state.segment.enabled = false;
        if (isAdmin()) saveTrackSegment(state.currentTrack, state.segment);
      }
    }

    if (isSegmentActive() && els.audioEl.paused && els.audioEl.currentTime < state.segment.start) {
      els.audioEl.currentTime = state.segment.start;
      els.seekBar.value = state.segment.start;
      els.currentTimeLabel.textContent = formatTime(state.segment.start);
    }
    renderSegmentUI();
  });

  els.audioEl.addEventListener('timeupdate', () => {
    if (!els.seekBar.matches(':active')) {
      els.seekBar.value = els.audioEl.currentTime;
    }
    els.currentTimeLabel.textContent = formatTime(els.audioEl.currentTime);
    checkSegmentEnd();
  });

  els.audioEl.addEventListener('ended', () => {
    stopSegmentMonitor();
    if (state.loopEndingGuard) return;
    state.loopEndingGuard = true;
    handleLoopComplete();
  });

  els.seekBar.addEventListener('input', () => {
    els.currentTimeLabel.textContent = formatTime(Number(els.seekBar.value));
  });
  els.seekBar.addEventListener('change', () => {
    els.audioEl.currentTime = Number(els.seekBar.value);
    state.loopEndingGuard = false;
  });

  function seekBy(deltaSec) {
    const duration = els.audioEl.duration || 0;
    const minT = isSegmentActive() ? state.segment.start : 0;
    const maxT = isSegmentActive() ? Math.max(minT, state.segment.end - 0.2) : duration;
    els.audioEl.currentTime = Math.max(minT, Math.min(maxT, els.audioEl.currentTime + deltaSec));
  }

  els.playPauseBtn.addEventListener('click', togglePlayPause);
  els.restartBtn.addEventListener('click', startPlaybackFromLoop1);
  els.rewindBtn.addEventListener('click', () => seekBy(-5));
  els.forwardBtn.addEventListener('click', () => seekBy(5));

  // Segment UI Events
  els.setStartBtn.addEventListener('click', setStartFromCurrent);
  els.setEndBtn.addEventListener('click', setEndFromCurrent);
  els.resetSegmentBtn.addEventListener('click', resetSegment);
  els.saveSegmentCloudBtn.addEventListener('click', saveSegmentToCloud);

  els.segmentToggle.addEventListener('change', () => {
    if (!hasValidSegment()) {
      els.segmentToggle.checked = false;
      return;
    }
    applySegmentChange(state.segment.start, state.segment.end, els.segmentToggle.checked);
  });

  els.segmentStartInput.addEventListener('change', () => {
    if (!isAdmin()) return;
    const raw = els.segmentStartInput.value.trim();
    if (!raw) {
      applySegmentChange(null, state.segment.end, false);
      return;
    }
    const parsed = parseTimeInput(raw);
    if (parsed === null) {
      renderSegmentUI('Định dạng Start không hợp lệ (dùng dạng 0:12 hoặc 12.5).');
      return;
    }
    applySegmentChange(parsed, state.segment.end, state.segment.enabled);
  });

  els.segmentEndInput.addEventListener('change', () => {
    if (!isAdmin()) return;
    const raw = els.segmentEndInput.value.trim();
    if (!raw) {
      applySegmentChange(state.segment.start, null, false);
      return;
    }
    const parsed = parseTimeInput(raw);
    if (parsed === null) {
      renderSegmentUI('Định dạng End không hợp lệ (dùng dạng 0:33 hoặc 33.5).');
      return;
    }
    applySegmentChange(state.segment.start, parsed, state.segment.enabled);
  });

  // Repeat / Gap / Speed presets
  els.repeatPresets.addEventListener('click', (e) => {
    const btn = e.target.closest('.chip[data-repeat]');
    if (!btn) return;
    const val = Number(btn.dataset.repeat);
    state.targetRepeats = val;
    if (val > 0) els.customRepeatInput.value = val;
    els.repeatPresets.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === btn));
    if (state.currentTrack?.audioUrl && els.audioEl.paused) {
      const targetText = val === 0 ? 'vô hạn (∞)' : `${val} lần`;
      updateRepeatStatus(`Đã chọn lặp ${targetText}${getSegmentRangeLabel()}.`);
    }
  });

  els.customRepeatInput.addEventListener('input', () => {
    const val = Math.max(1, Math.min(99, parseInt(els.customRepeatInput.value, 10) || 1));
    state.targetRepeats = val;
    els.repeatPresets.querySelectorAll('.chip').forEach((c) => {
      c.classList.toggle('active', Number(c.dataset.repeat) === val);
    });
  });

  els.gapPresets.addEventListener('click', (e) => {
    const btn = e.target.closest('.chip[data-gap]');
    if (!btn) return;
    state.gapSeconds = Number(btn.dataset.gap);
    els.gapPresets.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === btn));
  });

  els.speedPresets.addEventListener('click', (e) => {
    const btn = e.target.closest('.chip[data-speed]');
    if (!btn) return;
    state.playbackRate = Number(btn.dataset.speed);
    els.audioEl.playbackRate = state.playbackRate;
    els.speedPresets.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === btn));
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!state.currentTrack?.audioUrl) return;

    if (e.code === 'Space') {
      e.preventDefault();
      togglePlayPause();
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      seekBy(-5);
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      seekBy(5);
    } else if (e.key.toLowerCase() === 'r') {
      e.preventDefault();
      startPlaybackFromLoop1();
    } else if (e.key === '[' && isAdmin()) {
      e.preventDefault();
      setStartFromCurrent();
    } else if (e.key === ']' && isAdmin()) {
      e.preventDefault();
      setEndFromCurrent();
    }
  });

  // ===== Local File Quick Play =====
  els.localFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const localId = `local-${Date.now().toString(36)}`;
    const track = {
      id: localId,
      ets: 'Local',
      test: '',
      part: '',
      questions: '',
      title: file.name,
      fileName: file.name,
      audioUrl: url,
      isLocal: true,
      transcript: getLocalTranscriptMap()[localId] || [],
    };
    state.localTracks.unshift(track);
    populateFilterOptions();
    selectTrack(track, true);
    els.localFileInput.value = '';
  });

  // ===== Track List Click & Delete =====
  els.trackList.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('.track-delete-btn');
    if (delBtn) {
      e.stopPropagation();
      const id = delBtn.dataset.deleteId;
      await handleDeleteTrack(id);
      return;
    }

    const item = e.target.closest('.track-item');
    if (!item) return;
    const id = item.dataset.id;
    const track = getAllTracks().find((t) => t.id === id);
    if (track) selectTrack(track, false);
  });

  async function handleDeleteTrack(trackId) {
    if (!isAdmin() || !state.apiBase) return;
    const pin = state.adminPin || prompt('Nhập mã PIN quản trị (ADMIN_PIN) để xóa bài này khỏi Cloudflare R2:');
    if (!pin) return;
    if (!confirm('Bạn chắc chắn muốn xóa bài nghe này khỏi Cloudflare R2?')) return;

    try {
      const res = await fetch(`${state.apiBase}/api/tracks/${encodeURIComponent(trackId)}`, {
        method: 'DELETE',
        headers: { 'X-Admin-Pin': pin },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const map = getTrackSegmentMap();
      if (map[trackId]) {
        delete map[trackId];
        localStorage.setItem(STORAGE_KEYS.TRACK_SEGMENTS, JSON.stringify(map));
      }
      if (state.currentTrack?.id === trackId) {
        clearGapTimers();
        stopSegmentMonitor();
        state.currentTrack = null;
        state.segment = { start: null, end: null, enabled: false };
        els.audioEl.pause();
        els.audioEl.src = '';
        renderSegmentUI();
      }
      await loadRemoteTracks();
    } catch (err) {
      alert(`Không xóa được: ${err.message}`);
    }
  }

  // ===== Filters Events =====
  els.filterEts.addEventListener('change', () => {
    populateFilterOptions();
    renderTrackList();
  });
  els.filterTest.addEventListener('change', renderTrackList);
  els.filterPart.addEventListener('change', renderTrackList);
  els.filterSearch.addEventListener('input', renderTrackList);
  els.clearFiltersBtn.addEventListener('click', () => {
    els.filterEts.value = '';
    els.filterTest.value = '';
    els.filterPart.value = '';
    els.filterSearch.value = '';
    populateFilterOptions();
    renderTrackList();
  });
  els.refreshBtn.addEventListener('click', loadRemoteTracks);

  // ===== Transcript Viewer =====
  function renderTranscript() {
    const track = state.currentTrack;
    if (!track) {
      els.transcriptContent.innerHTML =
        '<p class="empty-state">Chọn một bài nghe để xem hoặc nhập transcript song ngữ Anh - Việt.</p>';
      return;
    }

    const lines = Array.isArray(track.transcript) ? track.transcript : [];
    if (lines.length === 0) {
      els.transcriptContent.innerHTML = isAdmin()
        ? '<p class="empty-state">Bài này chưa có transcript. Bấm nút <strong>✏️ Nhập / Sửa</strong> ở góc phải để thêm Anh - Việt nhé.</p>'
        : '<p class="empty-state">Bài này chưa có transcript.</p>';
      return;
    }

    if (state.transcriptMode === 'hide') {
      els.transcriptContent.innerHTML =
        '<p class="empty-state">🙈 Transcript đang được ẩn để bạn tập trung nghe. Chọn <strong>Chỉ Anh</strong> hoặc <strong>Anh + Việt</strong> để mở lại.</p>';
      return;
    }

    const onlyEn = state.transcriptMode === 'en';
    els.transcriptContent.innerHTML = lines
      .map(
        (line, idx) => `
        <div class="transcript-line ${onlyEn && line.vi ? 'clickable' : ''}" data-line-idx="${idx}">
          ${line.speaker ? `<div class="line-speaker">${escapeHtml(line.speaker)}</div>` : ''}
          ${line.en ? `<div class="line-en">${escapeHtml(line.en)}</div>` : ''}
          ${
            line.vi
              ? `<div class="line-vi ${onlyEn ? 'hidden-vi' : ''}">${escapeHtml(line.vi)}</div>` +
                (onlyEn ? '<div class="line-vi-hint">Bấm để xem nghĩa tiếng Việt</div>' : '')
              : ''
          }
        </div>
      `
      )
      .join('');
  }

  els.transcriptContent.addEventListener('click', (e) => {
    if (state.transcriptMode !== 'en') return;
    const card = e.target.closest('.transcript-line.clickable');
    if (!card) return;
    const vi = card.querySelector('.line-vi');
    const hint = card.querySelector('.line-vi-hint');
    if (vi) {
      const hidden = vi.classList.toggle('hidden-vi');
      if (hint) hint.textContent = hidden ? 'Bấm để xem nghĩa tiếng Việt' : 'Bấm để ẩn nghĩa tiếng Việt';
    }
  });

  els.transcriptModeGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn[data-mode]');
    if (!btn) return;
    state.transcriptMode = btn.dataset.mode;
    els.transcriptModeGroup.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
    renderTranscript();
  });

  // ===== Transcript Editor Modal =====
  function createEditorRow(line = { speaker: '', en: '', vi: '' }) {
    const row = document.createElement('div');
    row.className = 'editor-row';
    row.innerHTML = `
      <input type="text" class="ed-speaker" placeholder="Man/Woman" value="${escapeHtml(line.speaker)}" />
      <textarea rows="2" class="ed-en" placeholder="Câu tiếng Anh...">${escapeHtml(line.en)}</textarea>
      <textarea rows="2" class="ed-vi" placeholder="Dịch tiếng Việt...">${escapeHtml(line.vi)}</textarea>
      <button type="button" class="btn-icon ed-remove" title="Xóa dòng">✕</button>
    `;
    row.querySelector('.ed-remove').addEventListener('click', () => row.remove());
    return row;
  }

  els.editTranscriptBtn.addEventListener('click', () => {
    if (!isAdmin() || !state.currentTrack) return;
    els.transcriptModalTrackName.textContent = state.currentTrack.title || '';
    els.transcriptRows.innerHTML = '';
    const existing = state.currentTrack.transcript || [];
    if (existing.length > 0) {
      existing.forEach((line) => els.transcriptRows.appendChild(createEditorRow(line)));
    } else {
      els.transcriptRows.appendChild(createEditorRow());
      els.transcriptRows.appendChild(createEditorRow());
    }

    const isRemote = !state.currentTrack.isLocal && !state.currentTrack.isDemo && Boolean(state.apiBase);
    els.transcriptPinWrap.hidden = !isRemote;
    els.transcriptPin.value = state.adminPin;
    els.transcriptSaveStatus.textContent = '';
    els.transcriptSaveStatus.className = 'status-text';
    els.transcriptModal.showModal();
  });

  els.addTranscriptRowBtn.addEventListener('click', () => {
    els.transcriptRows.appendChild(createEditorRow());
  });

  els.applyQuickPasteBtn.addEventListener('click', () => {
    const enLines = els.quickPasteEn.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const viLines = els.quickPasteVi.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const count = Math.max(enLines.length, viLines.length);
    if (count === 0) return;

    els.transcriptRows.innerHTML = '';
    for (let i = 0; i < count; i++) {
      let speaker = '';
      let en = enLines[i] || '';
      const speakerMatch = en.match(/^([A-Za-z0-9\s]{1,18}):\s*(.+)$/);
      if (speakerMatch) {
        speaker = speakerMatch[1].trim();
        en = speakerMatch[2].trim();
      }
      els.transcriptRows.appendChild(createEditorRow({ speaker, en, vi: viLines[i] || '' }));
    }
  });

  els.transcriptForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdmin() || !state.currentTrack) return;

    const lines = [...els.transcriptRows.querySelectorAll('.editor-row')]
      .map((row) => ({
        speaker: row.querySelector('.ed-speaker').value.trim(),
        en: row.querySelector('.ed-en').value.trim(),
        vi: row.querySelector('.ed-vi').value.trim(),
      }))
      .filter((l) => l.en || l.vi);

    const isRemote = !state.currentTrack.isLocal && !state.currentTrack.isDemo && Boolean(state.apiBase);
    if (!isRemote) {
      state.currentTrack.transcript = lines;
      saveLocalTranscript(state.currentTrack.id, lines);
      renderTranscript();
      renderTrackList();
      els.transcriptModal.close();
      return;
    }

    const pin = els.transcriptPin.value.trim();
    if (!pin) {
      els.transcriptSaveStatus.textContent = 'Vui lòng nhập ADMIN_PIN để lưu lên R2.';
      els.transcriptSaveStatus.className = 'status-text error';
      return;
    }

    els.saveTranscriptBtn.disabled = true;
    els.transcriptSaveStatus.textContent = 'Đang lưu transcript lên Cloudflare R2...';
    els.transcriptSaveStatus.className = 'status-text';

    try {
      const res = await fetch(`${state.apiBase}/api/tracks/${encodeURIComponent(state.currentTrack.id)}/transcript`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Pin': pin,
        },
        body: JSON.stringify({ transcript: lines }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      state.currentTrack.transcript = data.track?.transcript || lines;
      const idx = state.remoteTracks.findIndex((t) => t.id === state.currentTrack.id);
      if (idx !== -1) state.remoteTracks[idx].transcript = state.currentTrack.transcript;

      renderTranscript();
      renderTrackList();
      els.transcriptModal.close();
    } catch (err) {
      els.transcriptSaveStatus.textContent = `Lỗi: ${err.message}`;
      els.transcriptSaveStatus.className = 'status-text error';
    } finally {
      els.saveTranscriptBtn.disabled = false;
    }
  });

  // ===== Upload Modal =====
  els.openUploadBtn.addEventListener('click', () => {
    if (!isAdmin()) return;
    els.uploadWarning.hidden = Boolean(state.apiBase);
    els.uploadPin.value = state.adminPin;
    els.uploadStatus.textContent = '';
    els.uploadStatus.className = 'status-text';
    els.uploadModal.showModal();
  });

  els.uploadForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdmin()) return;
    if (!state.apiBase) {
      els.uploadStatus.textContent = 'Hãy cấu hình Worker API URL trong ⚙️ Cài đặt trước.';
      els.uploadStatus.className = 'status-text error';
      return;
    }

    const file = els.uploadFile.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);
    formData.append('ets', els.uploadEts.value.trim());
    formData.append('test', els.uploadTest.value.trim());
    formData.append('part', els.uploadPart.value.trim());
    formData.append('questions', els.uploadQuestions.value.trim());
    formData.append('title', els.uploadTitle.value.trim());

    els.uploadSubmitBtn.disabled = true;
    els.uploadStatus.textContent = 'Đang upload file lên Cloudflare R2...';
    els.uploadStatus.className = 'status-text';

    try {
      const res = await fetch(`${state.apiBase}/api/upload`, {
        method: 'POST',
        headers: {
          'X-Admin-Pin': els.uploadPin.value.trim(),
        },
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      els.uploadStatus.textContent = '✅ Upload thành công!';
      els.uploadStatus.className = 'status-text success';
      els.uploadForm.reset();
      await loadRemoteTracks();
      if (data.track) selectTrack(data.track, false);
      setTimeout(() => els.uploadModal.close(), 500);
    } catch (err) {
      els.uploadStatus.textContent = `Lỗi upload: ${err.message}`;
      els.uploadStatus.className = 'status-text error';
    } finally {
      els.uploadSubmitBtn.disabled = false;
    }
  });

  // ===== Login / Logout Modal =====
  els.openLoginBtn.addEventListener('click', () => {
    els.loginUsername.value = 'admin';
    els.loginPassword.value = '';
    els.loginStatus.textContent = '';
    els.loginStatus.className = 'status-text';
    els.loginModal.showModal();
    setTimeout(() => els.loginPassword.focus(), 50);
  });

  els.continueGuestBtn.addEventListener('click', () => {
    logoutToGuest();
    els.loginModal.close();
  });

  els.logoutBtn.addEventListener('click', () => {
    logoutToGuest();
  });

  els.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = els.loginUsername.value.trim();
    const password = els.loginPassword.value;
    const remember = els.loginRemember.checked;

    if (!username || !password) {
      els.loginStatus.textContent = 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.';
      els.loginStatus.className = 'status-text error';
      return;
    }

    if (!state.apiBase) {
      if (username.toLowerCase() === 'admin') {
        state.role = 'admin';
        state.username = 'admin';
        state.adminPin = password;
        persistAuthSession({ role: 'admin', username: 'admin', pin: password, remember });
        applyAuthUI();
        els.loginModal.close();
      } else {
        els.loginStatus.textContent = 'Chế độ Local chỉ hỗ trợ tên đăng nhập "admin".';
        els.loginStatus.className = 'status-text error';
      }
      return;
    }

    els.loginSubmitBtn.disabled = true;
    els.loginStatus.textContent = 'Đang xác thực tài khoản Admin...';
    els.loginStatus.className = 'status-text';

    try {
      const res = await fetch(`${state.apiBase}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Sai tên đăng nhập hoặc mật khẩu Admin.');
      }

      state.role = 'admin';
      state.username = data.username || 'admin';
      state.adminPin = password;
      persistAuthSession({ role: 'admin', username: state.username, pin: password, remember });
      applyAuthUI();
      els.loginModal.close();
    } catch (err) {
      els.loginStatus.textContent = err.message;
      els.loginStatus.className = 'status-text error';
    } finally {
      els.loginSubmitBtn.disabled = false;
    }
  });

  // ===== Settings Modal =====
  els.openSettingsBtn.addEventListener('click', () => {
    if (!isAdmin()) return;
    els.settingsApiUrl.value = state.apiBase;
    els.settingsPin.value = state.adminPin;
    els.settingsStatus.textContent = '';
    els.settingsStatus.className = 'status-text';
    els.settingsModal.showModal();
  });

  els.testConnectionBtn.addEventListener('click', async () => {
    const url = els.settingsApiUrl.value.trim().replace(/\/+$/, '');
    if (!url) {
      els.settingsStatus.textContent = 'Nhập URL Worker trước khi test.';
      els.settingsStatus.className = 'status-text error';
      return;
    }
    els.settingsStatus.textContent = 'Đang kiểm tra kết nối...';
    els.settingsStatus.className = 'status-text';
    try {
      const res = await fetch(`${url}/api/health`);
      const data = await res.json();
      if (res.ok && data.ok) {
        els.settingsStatus.textContent = '✅ Kết nối Cloudflare Worker thành công!';
        els.settingsStatus.className = 'status-text success';
      } else {
        throw new Error(`HTTP ${res.status}`);
      }
    } catch (err) {
      els.settingsStatus.textContent = `Không kết nối được: ${err.message}`;
      els.settingsStatus.className = 'status-text error';
    }
  });

  els.settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!isAdmin()) return;
    state.apiBase = els.settingsApiUrl.value.trim().replace(/\/+$/, '');
    state.adminPin = els.settingsPin.value.trim();

    if (state.apiBase) localStorage.setItem(STORAGE_KEYS.API_BASE, state.apiBase);
    else localStorage.removeItem(STORAGE_KEYS.API_BASE);

    const remembered = Boolean(localStorage.getItem(STORAGE_KEYS.AUTH_SESSION));
    if (state.adminPin) {
      persistAuthSession({ role: 'admin', username: state.username, pin: state.adminPin, remember: remembered });
    }

    els.settingsModal.close();
    await loadRemoteTracks();
  });

  // Close modal buttons
  document.querySelectorAll('.close-modal').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.close;
      document.getElementById(id)?.close();
    });
  });

  // Init
  applyAuthUI();
  verifyStoredAdminSession();
  loadRemoteTracks().then(() => {
    const all = getAllTracks();
    if (all.length > 0 && !state.currentTrack) {
      selectTrack(all[0], false);
    }
  });
})();
