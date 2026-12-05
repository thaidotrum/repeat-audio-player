(() => {
  const STORAGE_KEYS = {
    API_BASE: 'toeic_repeat_api_base',
    ADMIN_PIN: 'toeic_repeat_admin_pin',
    LOCAL_TRANSCRIPTS: 'toeic_repeat_local_transcripts',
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

  const state = {
    apiBase: (localStorage.getItem(STORAGE_KEYS.API_BASE) || window.APP_CONFIG?.DEFAULT_API_BASE || '').replace(/\/+$/, ''),
    adminPin: localStorage.getItem(STORAGE_KEYS.ADMIN_PIN) || '',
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

    // Transcript display mode: 'hide' | 'en' | 'both'
    transcriptMode: 'both',
  };

  // DOM refs
  const els = {
    connectionBadge: document.getElementById('connectionBadge'),
    localFileInput: document.getElementById('localFileInput'),
    openUploadBtn: document.getElementById('openUploadBtn'),
    openSettingsBtn: document.getElementById('openSettingsBtn'),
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
    rewindBtn: document.getElementById('rewindBtn'),
    playPauseBtn: document.getElementById('playPauseBtn'),
    forwardBtn: document.getElementById('forwardBtn'),
    restartBtn: document.getElementById('restartBtn'),
    repeatStatusBox: document.getElementById('repeatStatusBox'),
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
        return `
          <div class="track-item ${isActive ? 'active' : ''}" data-id="${escapeHtml(t.id)}" role="button" tabindex="0">
            <div class="track-item-top">
              <div class="badges">
                ${t.isLocal ? '<span class="tag tag-local">File máy</span>' : ''}
                ${t.ets ? `<span class="tag tag-ets">${escapeHtml(t.ets)}</span>` : ''}
                ${t.test ? `<span class="tag">${escapeHtml(t.test)}</span>` : ''}
                ${t.part ? `<span class="tag tag-part">${escapeHtml(t.part)}</span>` : ''}
                ${t.questions ? `<span class="tag tag-q">Câu ${escapeHtml(t.questions)}</span>` : ''}
                ${hasTranscript ? '<span class="tag" title="Đã có transcript">📝</span>' : ''}
              </div>
              ${!t.isLocal && !t.isDemo ? `<button type="button" class="track-delete-btn" data-delete-id="${escapeHtml(t.id)}" title="Xóa khỏi R2">🗑</button>` : ''}
            </div>
            <div class="track-title">${escapeHtml(t.title || t.fileName || 'Untitled')}</div>
          </div>
        `;
      })
      .join('');
  }

  // ===== Player & Repeat Engine =====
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
    els.audioEl.pause();
    state.currentTrack = track;
    state.currentLoop = 0;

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
      ? 'Đây là bài mẫu để xem giao diện Transcript. Bấm "📂 Nghe file máy" hoặc "☁️ Upload lên R2" để nghe file thật.'
      : 'Phím tắt: Space (Phát/Dừng) • ← / → (Tua 5s) • R (Phát lại từ đầu)';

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

    if (hasAudio) {
      const targetText = state.targetRepeats === 0 ? 'vô hạn (∞)' : `${state.targetRepeats} lần`;
      updateRepeatStatus(`Sẵn sàng phát — Đã chọn lặp ${targetText}.`);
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
    els.audioEl.currentTime = 0;
    els.audioEl.playbackRate = state.playbackRate;
    els.audioEl.play().catch((e) => console.error(e));
    announcePlayingLoop();
  }

  function announcePlayingLoop() {
    if (state.targetRepeats === 0) {
      updateRepeatStatus(`🔊 Đang phát — Lần ${state.currentLoop} / ∞`);
    } else {
      updateRepeatStatus(`🔊 Đang phát — Lần ${state.currentLoop} / ${state.targetRepeats}`);
    }
  }

  function togglePlayPause() {
    if (!state.currentTrack?.audioUrl) return;

    // Nếu đang trong khoảng nghỉ giữa 2 lần lặp -> hủy nghỉ và phát luôn
    if (state.gapTimerId) {
      clearGapTimers();
      els.audioEl.currentTime = 0;
      els.audioEl.play().catch((e) => console.error(e));
      announcePlayingLoop();
      return;
    }

    if (els.audioEl.paused) {
      if (state.currentLoop === 0 || (state.targetRepeats > 0 && state.currentLoop >= state.targetRepeats && els.audioEl.ended)) {
        startPlaybackFromLoop1();
      } else {
        if (els.audioEl.ended) els.audioEl.currentTime = 0;
        els.audioEl.playbackRate = state.playbackRate;
        els.audioEl.play().catch((e) => console.error(e));
        announcePlayingLoop();
      }
    } else {
      els.audioEl.pause();
      const total = state.targetRepeats === 0 ? '∞' : state.targetRepeats;
      updateRepeatStatus(`⏸ Đã tạm dừng ở lần ${state.currentLoop} / ${total}`);
    }
  }

  els.audioEl.addEventListener('play', updatePlayButton);
  els.audioEl.addEventListener('pause', updatePlayButton);

  els.audioEl.addEventListener('loadedmetadata', () => {
    els.seekBar.max = els.audioEl.duration || 0;
    els.durationLabel.textContent = formatTime(els.audioEl.duration);
  });

  els.audioEl.addEventListener('timeupdate', () => {
    if (!els.seekBar.matches(':active')) {
      els.seekBar.value = els.audioEl.currentTime;
    }
    els.currentTimeLabel.textContent = formatTime(els.audioEl.currentTime);
  });

  els.audioEl.addEventListener('ended', () => {
    updatePlayButton();
    const shouldContinue = state.targetRepeats === 0 || state.currentLoop < state.targetRepeats;

    if (!shouldContinue) {
      updateRepeatStatus(`✅ Hoàn thành ${state.currentLoop} / ${state.targetRepeats} lần lặp!`, 'done');
      return;
    }

    state.currentLoop += 1;
    const nextTotal = state.targetRepeats === 0 ? '∞' : state.targetRepeats;

    if (state.gapSeconds <= 0) {
      els.audioEl.currentTime = 0;
      els.audioEl.play().catch((e) => console.error(e));
      announcePlayingLoop();
      return;
    }

    let remaining = state.gapSeconds;
    updateRepeatStatus(`⏳ Nghỉ ${remaining.toFixed(1)}s trước lần ${state.currentLoop} / ${nextTotal}...`, 'waiting');

    state.gapCountdownId = setInterval(() => {
      remaining = Math.max(0, remaining - 0.1);
      updateRepeatStatus(`⏳ Nghỉ ${remaining.toFixed(1)}s trước lần ${state.currentLoop} / ${nextTotal}...`, 'waiting');
    }, 100);

    state.gapTimerId = setTimeout(() => {
      clearGapTimers();
      els.audioEl.currentTime = 0;
      els.audioEl.playbackRate = state.playbackRate;
      els.audioEl.play().catch((e) => console.error(e));
      announcePlayingLoop();
    }, state.gapSeconds * 1000);
  });

  els.seekBar.addEventListener('input', () => {
    els.currentTimeLabel.textContent = formatTime(Number(els.seekBar.value));
  });
  els.seekBar.addEventListener('change', () => {
    els.audioEl.currentTime = Number(els.seekBar.value);
  });

  els.playPauseBtn.addEventListener('click', togglePlayPause);
  els.restartBtn.addEventListener('click', startPlaybackFromLoop1);
  els.rewindBtn.addEventListener('click', () => {
    els.audioEl.currentTime = Math.max(0, els.audioEl.currentTime - 5);
  });
  els.forwardBtn.addEventListener('click', () => {
    els.audioEl.currentTime = Math.min(els.audioEl.duration || 0, els.audioEl.currentTime + 5);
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
      updateRepeatStatus(`Đã chọn lặp ${targetText}.`);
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
      els.audioEl.currentTime = Math.max(0, els.audioEl.currentTime - 5);
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      els.audioEl.currentTime = Math.min(els.audioEl.duration || 0, els.audioEl.currentTime + 5);
    } else if (e.key.toLowerCase() === 'r') {
      e.preventDefault();
      startPlaybackFromLoop1();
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
    if (!state.apiBase) return;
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
      if (state.currentTrack?.id === trackId) {
        state.currentTrack = null;
        els.audioEl.pause();
        els.audioEl.src = '';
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
      els.transcriptContent.innerHTML =
        '<p class="empty-state">Bài này chưa có transcript. Bấm nút <strong>✏️ Nhập / Sửa</strong> ở góc phải để thêm Anh - Việt nhé.</p>';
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
    if (!state.currentTrack) return;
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
    if (!state.currentTrack) return;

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
    els.uploadWarning.hidden = Boolean(state.apiBase);
    els.uploadPin.value = state.adminPin;
    els.uploadStatus.textContent = '';
    els.uploadStatus.className = 'status-text';
    els.uploadModal.showModal();
  });

  els.uploadForm.addEventListener('submit', async (e) => {
    e.preventDefault();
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

  // ===== Settings Modal =====
  els.openSettingsBtn.addEventListener('click', () => {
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
    state.apiBase = els.settingsApiUrl.value.trim().replace(/\/+$/, '');
    state.adminPin = els.settingsPin.value.trim();

    if (state.apiBase) localStorage.setItem(STORAGE_KEYS.API_BASE, state.apiBase);
    else localStorage.removeItem(STORAGE_KEYS.API_BASE);

    if (state.adminPin) localStorage.setItem(STORAGE_KEYS.ADMIN_PIN, state.adminPin);
    else localStorage.removeItem(STORAGE_KEYS.ADMIN_PIN);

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
  loadRemoteTracks().then(() => {
    const all = getAllTracks();
    if (all.length > 0 && !state.currentTrack) {
      selectTrack(all[0], false);
    }
  });
})();
