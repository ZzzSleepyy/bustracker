/* BusTracker Dashboard AI Companion Prompt (chat-prompt.js)
 * - Fast Gemini Flash streaming (3.5 Flash Lite / 3.5 Flash / 3.6 Flash + automatic 503 failover)
 * - 100% Free, Zero-Quota On-Device Neural Voice: Permanently locked to Kokoro-82M 'Fenrir' (am_fenrir)
 *   running in a dedicated background Web Worker (WebGPU fp32 on desktop -> WASM q8 on mobile/fallback)
 * - Default Voice ON & Companion J auto-open on dashboard load
 */
(function (global) {
  'use strict';

  var ICON_SEND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V6M6.5 11.5 12 6l5.5 5.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var ICON_BUDDY = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5.4 12.1V11a6.4 6.4 0 0 1 12.5-1.9h2.6a1.5 1.5 0 0 1 0 3Z" fill="currentColor" stroke="none"/><path d="M7 12.6a5 5 0 0 0 10 0"/><path d="M4.6 22c.5-2.5 3.4-3.7 7.4-3.7s6.9 1.2 7.4 3.7"/></svg>';
  var ICON_SPARK = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 6.2L20.5 11l-6.3 1.8L12 19l-2.2-6.2L3.5 11l6.3-1.8L12 3z"/></svg>';
  var ICON_EXPAND = '<svg class="cp-ico-expand" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var ICON_SHRINK = '<svg class="cp-ico-shrink" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var ICON_CHAT_BUBBLE = '<svg class="cp-head-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>';
  var SHORT = {
    'gemini-3.5-flash-lite': 'Gemini 3.5 Flash Lite',
    'gemini-3.5-flash': 'Gemini 3.5 Flash',
    'gemini-3.6-flash': 'Gemini 3.6 Flash',
    gemini: 'Gemini 3.5 Flash Lite',
  };
  var ACTIONS = { wave: 1, nod: 1, think: 1, point: 1, happy: 1, shake: 1 };
  var MARK = '\u0001';
  var SILENT_WAV = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
  var KOKORO_WORKER_URL = '/dashboard/companion/kokoro-worker.js?v=5';
  var LOCKED_VOICE_ID = 'kokoro:am_fenrir';
  var LOCKED_VOICE_LABEL = 'Fenrir (Kokoro)';
  var DEFAULT_VOICES = [
    { id: LOCKED_VOICE_ID, label: LOCKED_VOICE_LABEL }
  ];
  var count = 0;

  function store(key, value) {
    try { if (value === undefined) return global.localStorage.getItem(key); global.localStorage.setItem(key, value); } catch (e) { /* storage blocked */ }
    return null;
  }
  function escapeHtml(s) { return s.replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function format(text) {
    return text.split('\n').map(function (line) {
      var h = escapeHtml(line)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/^#{1,6}\s+/, '');
      if (/^\s*([-*•]|\d+\.)\s+/.test(line)) h = '<span class="cp-li">' + h.replace(/^\s*([-*•]|\d+\.)\s+/, '') + '</span>';
      return h;
    }).join('<br>');
  }

  function speechPieces(text, maxLen) {
    var out = [], max = maxLen || 220;
    text = text.replace(/\s+/g, ' ').trim();
    while (text.length > max) {
      var cut = -1, part = text.slice(0, max);
      [/[.!?;:]\s(?!.*[.!?;:]\s)/, /,\s(?!.*,\s)/, /\s(?!.*\s)/].some(function (re) {
        var m = part.search(re);
        if (m > 12) { cut = m + 1; return true; }
        return false;
      });
      if (cut < 0) cut = max;
      out.push(text.slice(0, cut).trim());
      text = text.slice(cut).trim();
    }
    if (text) out.push(text);
    return out;
  }

  // Progressive chunk splitter: starts with a tiny 2-5 word micro-lead so mobile WASM speaks in ~1.5s instead of 15s
  function progressiveSpeechPieces(text, isMobile) {
    var out = [];
    var s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return out;
    var caps = isMobile ? [32, 54, 82] : [64, 130, 165];
    var idx = 0;
    while (s.length > 0) {
      var max = caps[Math.min(idx, caps.length - 1)];
      idx++;
      if (s.length <= max) {
        out.push(s);
        break;
      }
      var part = s.slice(0, max);
      var cut = -1;
      // 1. Prefer sentence boundary (. ! ?)
      var sentMatch = part.search(/[.!?]\s/);
      if (sentMatch >= 6) {
        cut = sentMatch + 1;
      } else {
        // 2. Prefer clause boundary (, ; : — -)
        var clauseMatch = part.search(/[,;:\u2014-]\s/);
        if (clauseMatch >= 8) {
          cut = clauseMatch + 1;
        }
      }
      // 3. Fall back to clean word boundary so lead chunk stays short and fast on mobile CPU
      if (cut < 0) {
        var lastSpace = part.lastIndexOf(' ');
        cut = lastSpace >= 10 ? lastSpace : max;
      }
      var piece = s.slice(0, cut).trim();
      if (piece) out.push(piece);
      s = s.slice(cut).trim();
    }
    return out;
  }

  function cleanSpeechText(text) {
    return String(text || '')
      .replace(/\[goto:[a-z0-9_-]+\]/gi, ' ')
      .replace(/\[(wave|nod|think|point|happy|shake)\]/gi, ' ')
      .replace(/\*\*|`|#+\s/g, '')
      .replace(/^\s*([-*\u2022]|\d+\.)\s+/gm, '')
      .replace(/₱/g, 'pesos ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function encodePcm16Wav(float32, sampleRate) {
    var sr = sampleRate || 24000;
    var len = float32 ? float32.length : 0;
    var buf = new ArrayBuffer(44 + len * 2);
    var view = new DataView(buf);
    function writeStr(off, s) {
      for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    }
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + len * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, len * 2, true);
    for (var i = 0; i < len; i++) {
      var s = Math.max(-1, Math.min(1, float32[i]));
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  // ------------------------------------------------------------ chat prompt
  function ChatPrompt(container, options) {
    if (!container) throw new Error('CompanionChat.create needs a page element to put the chat prompt in.');
    options = options || {};
    this.opts = {
      endpoint: options.endpoint ? String(options.endpoint).replace(/\/$/, '') : '',
      placeholder: options.placeholder || 'Ask J about fleet, earnings, or quotas...',
      look: options.look === 'soft' ? 'soft' : 'toon',
      voiceName: options.voiceName || '',
      voiceRate: Math.min(2, Math.max(0.5, Number(options.voiceRate) || 1.0)),
      voicePitch: Math.min(2, Math.max(0, options.voicePitch === 0 ? 0 : (Number(options.voicePitch) || 1.0))),
      autoOpen: options.autoOpen === true,
      deferStart: options.deferStart === true,
      contextProvider: typeof options.contextProvider === 'function' ? options.contextProvider : null,
      onGuide: typeof options.onGuide === 'function' ? options.onGuide : null,
      onClearGuide: typeof options.onClearGuide === 'function' ? options.onClearGuide : null,
      inferGuideTarget: typeof options.inferGuideTarget === 'function' ? options.inferGuideTarget : null,
      onRequestBrief: typeof options.onRequestBrief === 'function' ? options.onRequestBrief : null,
    };

    var id = 'cp-input-' + (++count);
    var root = document.createElement('div');
    root.className = 'cp';
    root.innerHTML =
      '<button type="button" class="cp-head-trigger" hidden aria-expanded="false" aria-label="Open J chat bubble">' +
        ICON_CHAT_BUBBLE +
        '<span class="cp-head-label">Tap to read</span>' +
        '<span class="cp-head-dots" aria-hidden="true"><i></i><i></i><i></i></span>' +
      '</button>' +
      '<div class="cp-bubble" hidden>' +
        '<div class="cp-bubble-bar">' +
          '<button type="button" class="cp-brief-chip" aria-label="Toggle expanded chat bubble">' +
            '<span class="cp-brief-chip-dot" aria-hidden="true"></span>' +
            '<span class="cp-brief-title">J</span>' +
          '</button>' +
          '<div class="cp-brief-actions">' +
            '<button type="button" class="cp-brief-action cp-brief-refresh" hidden>Refresh</button>' +
            '<button type="button" class="cp-brief-action cp-bubble-hide" aria-label="Hide chat bubble to J\'s head" title="Hide chat bubble">' + ICON_SHRINK + '<span>Hide</span></button>' +
          '</div>' +
        '</div>' +
        '<div class="cp-bubble-body">' +
          '<div class="cp-bubble-text"></div>' +
          '<div class="cp-dots" aria-hidden="true"><i></i><i></i><i></i></div>' +
        '</div>' +
      '</div>' +
      '<div class="cp-stage" aria-hidden="true">' +
        '<div class="cp-buddy"></div>' +
      '</div>' +
      '<div class="cp-dock">' +
      '<div class="cp-ring">' +
        '<form class="cp-bar" aria-label="Chat with your AI helper">' +
          '<label class="cp-sr" for="' + id + '">Message</label>' +
          '<input class="cp-input" id="' + id + '" type="text" autocomplete="off" enterkeyhint="send" maxlength="2000">' +
          '<button type="submit" class="cp-send" aria-label="Send">' + ICON_SEND + '</button>' +
          '<button type="button" class="cp-talk" aria-pressed="false" aria-label="AI talk" title="Open AI companion">' + ICON_BUDDY + '</button>' +
        '</form>' +
      '</div>' +
      '<div class="cp-tools">' +
        '<label class="cp-tool">Model <select class="cp-model" aria-label="AI model"><option value="gemini-3.5-flash-lite">Gemini 3.5 Flash Lite</option></select></label>' +
        '<button type="button" class="cp-tool cp-voice" aria-pressed="true">Voice <span class="cp-switch" aria-hidden="true"></span></button>' +
        '<label class="cp-tool cp-voice-pick" hidden>Sound <select class="cp-voicesel" aria-label="Voice type"></select></label>' +
        '<button type="button" class="cp-tool cp-guide" aria-pressed="true" title="Auto-navigate and point to sections J explains">Guide <span class="cp-switch" aria-hidden="true"></span></button>' +
        '<button type="button" class="cp-tool cp-brief-btn" hidden title="Run today\'s full data analysis and insights">' + ICON_SPARK + ' Daily Brief</button>' +
        '<span class="cp-tool-note"></span>' +
      '</div>' +
      '</div>' +
      '<p class="cp-sr" aria-live="polite"></p>';
    container.appendChild(root);

    var q = function (sel) { return root.querySelector(sel); };
    this.el = {
      root: root, buddy: q('.cp-buddy'), input: q('.cp-input'), form: q('.cp-bar'), talk: q('.cp-talk'),
      status: q('p.cp-sr'), headTrigger: q('.cp-head-trigger'), headLabel: q('.cp-head-label'),
      bubble: q('.cp-bubble'), bubbleBody: q('.cp-bubble-body'), text: q('.cp-bubble-text'), model: q('.cp-model'),
      voice: q('.cp-voice'), guide: q('.cp-guide'), note: q('.cp-tool-note'),
      voicePick: q('.cp-voice-pick'), voiceSel: q('.cp-voicesel'),
      briefBtn: q('.cp-brief-btn'), briefHead: q('.cp-bubble-bar'), briefChip: q('.cp-brief-chip'), briefTitle: q('.cp-brief-title'),
      briefRefresh: q('.cp-brief-refresh'), bubbleHide: q('.cp-bubble-hide'),
    };
    this.el.input.placeholder = this.opts.placeholder;
    this.isOpen = false;
    this.bubbleOpen = !this._isMobileViewport();
    this.el.root.classList.toggle('is-bubble-open', this.bubbleOpen);
    this.buddy = null;
    this.history = [];
    this.cloudVoices = DEFAULT_VOICES.slice();
    this.voices = [];
    this.ttsReady = Boolean(global.Worker);
    this._audioQueue = [];
    this._audioPlaying = false;
    this._audioCtx = null;
    this._activeSource = null;
    // Attach <audio> directly to the DOM (Android Chrome & iOS Safari handle DOM-mounted audio elements far more reliably)
    this._audioEl = document.createElement('audio');
    this._audioEl.preload = 'auto';
    this._audioEl.playsInline = true;
    this._audioEl.setAttribute('playsinline', '');
    this._audioEl.setAttribute('webkit-playsinline', '');
    this._audioEl.hidden = true;
    root.appendChild(this._audioEl);
    this._audioUnlocked = false;
    this._audioUrl = null;
    this._ttsGen = 0;
    this._ttsCache = Object.create(null);
    this._ttsCacheKeys = [];
    this._kokoroWorker = null;
    this._kokoroState = 'idle';
    this._kokoroProgress = 0;
    this._kokoroMessage = '';
    this._voiceListeners = [];
    this._kokoroReqId = 0;
    this._kokoroPending = Object.create(null);
    this._kokoroNoteTimer = null;
    this._mouthTimer = null;
    this._guideTimers = [];
    this._guideClearTimer = null;
    this._guidePoseTimer = null;
    this._lastGuideAt = 0;
    this._isGuiding = false;
    this._lastBriefText = '';
    this._autoplayPaused = false;
    this._hasUserGesture = false;

    var canSpeak = Boolean(global.Worker && (this._audioEl || global.AudioContext || global.webkitAudioContext));
    var savedVoiceToggle = store('companion-voice-on');
    var defaultVoiceOn = options.voice !== false;
    this.voice = canSpeak && (savedVoiceToggle === null ? defaultVoiceOn : savedVoiceToggle === 'true');
    this.el.voice.setAttribute('aria-pressed', String(this.voice));
    if (!canSpeak) this.el.voice.hidden = true;

    var canGuide = Boolean(this.opts.onGuide);
    var savedGuideToggle = store('companion-guide-on');
    var defaultGuideOn = options.guide !== false;
    this.guide = canGuide && (savedGuideToggle === null ? defaultGuideOn : savedGuideToggle === 'true');
    this.el.guide.setAttribute('aria-pressed', String(this.guide));
    if (!canGuide) this.el.guide.hidden = true;

    if (this.opts.onRequestBrief) {
      this.el.briefBtn.hidden = false;
    }

    var self = this;
    // Unlock mobile Web Audio & HTMLAudio and immediately resume any autoplay-paused briefing on the first gesture
    this._onFirstGesture = function () {
      self._hasUserGesture = true;
      var hasQueuedPaused = Boolean(self._autoplayPaused && self.voice && self._audioQueue.length && self.isOpen);
      // Avoid clobbering HTMLAudioElement with SILENT_WAV when we are about to play a queued Fenrir clip immediately
      self.unlockAudio({ skipHtmlPrime: hasQueuedPaused });
      if (hasQueuedPaused) {
        self._autoplayPaused = false;
        self._audioUnlocked = true;
        if (self.el.note && /Tap anywhere/i.test(self.el.note.textContent || '')) {
          self.el.note.textContent = '';
        }
        self._updateHeadTrigger(self._lastBriefText ? 'Daily Insights · Click to read' : 'Show chat');
        self._drainAudioQueue();
      }
      var ctxReady = Boolean(self._audioCtx && self._audioCtx.state === 'running');
      // Keep gesture listener alive until Fenrir is ready AND AudioContext is running so mobile never loses audio unlock
      if (self._audioUnlocked && ctxReady && !self._autoplayPaused && self._kokoroState === 'ready') {
        document.removeEventListener('touchend', self._onFirstGesture, true);
        document.removeEventListener('pointerdown', self._onFirstGesture, true);
        document.removeEventListener('keydown', self._onFirstGesture, true);
        document.removeEventListener('click', self._onFirstGesture, true);
      }
    };
    document.addEventListener('touchend', this._onFirstGesture, true);
    document.addEventListener('pointerdown', this._onFirstGesture, true);
    document.addEventListener('keydown', this._onFirstGesture, true);
    document.addEventListener('click', this._onFirstGesture, true);

    // Re-arm gesture unlock if mobile OS suspends AudioContext while backgrounded
    this._onVisibility = function () {
      if (document.hidden || !self.voice) return;
      if (self._audioCtx && self._audioCtx.state === 'suspended') {
        self._audioCtx.resume().catch(function () {});
        document.addEventListener('touchend', self._onFirstGesture, true);
        document.addEventListener('click', self._onFirstGesture, true);
      }
    };
    document.addEventListener('visibilitychange', this._onVisibility);

    this.el.talk.addEventListener('click', function () { self.unlockAudio(); self.toggle(); });
    this.el.form.addEventListener('submit', function (e) { e.preventDefault(); self.unlockAudio(); self.send(); });
    this.el.input.addEventListener('input', function () { root.classList.toggle('has-text', self.el.input.value.trim() !== ''); });
    this.el.model.addEventListener('change', function () { store('companion-model', self.el.model.value); });
    this.el.voice.addEventListener('click', function () {
      self.voice = !self.voice;
      store('companion-voice-on', String(self.voice));
      self.el.voice.setAttribute('aria-pressed', String(self.voice));
      self.loadVoices(true);
      self.showVoicePick();
      if (!self.voice) {
        self.hush();
      } else {
        self.unlockAudio();
        self._initKokoroWorker();
        if (self.isOpen && !self.answer) {
          self.speak('Voice is on.');
        }
      }
    });
    this.el.voiceSel.addEventListener('change', function () {
      store('companion-voice', LOCKED_VOICE_ID);
      self.hush();
      self.unlockAudio();
      self.speak('Hi, I am ' + self.name + '. This is how I sound.');
    });
    this.el.guide.addEventListener('click', function () {
      self.guide = !self.guide;
      store('companion-guide-on', String(self.guide));
      self.el.guide.setAttribute('aria-pressed', String(self.guide));
      if (!self.guide) {
        self.clearGuide();
      }
    });
    this.el.briefBtn.addEventListener('click', function () {
      self.unlockAudio();
      if (self.opts.onRequestBrief) self.opts.onRequestBrief({ force: true });
    });
    this.el.briefRefresh.addEventListener('click', function () {
      self.unlockAudio();
      if (self.opts.onRequestBrief) self.opts.onRequestBrief({ force: true });
    });
    this.el.headTrigger.addEventListener('click', function () {
      var wasPaused = Boolean(self._autoplayPaused && self.voice && self._audioQueue.length);
      self.unlockAudio({ skipHtmlPrime: wasPaused });
      if (wasPaused) {
        self._autoplayPaused = false;
        self._audioUnlocked = true;
        if (self.el.note && /Tap anywhere/i.test(self.el.note.textContent || '')) {
          self.el.note.textContent = '';
        }
        self._drainAudioQueue();
      }
      self.setBubbleOpen(true);
    });
    this.el.bubbleHide.addEventListener('click', function () {
      self.unlockAudio();
      self.setBubbleOpen(false);
    });
    this.el.briefChip.addEventListener('click', function () {
      self.setBubbleOpen(false);
    });
    this.name = options.name || 'J';
    this.el.briefTitle.textContent = this.name;

    this.loadVoices(true);
    if (this.voice) {
      this._initKokoroWorker();
    }

    this._onKey = function (e) { if (e.key === 'Escape' && self.isOpen) self.close(); };
    document.addEventListener('keydown', this._onKey);

    this.loadModels();

    if (this.opts.deferStart) {
      if (!this._isMobileDevice()) this.prepare();
    } else if (this.opts.autoOpen) {
      setTimeout(function () {
        if (!self._dead && !self.isOpen) self.open({ greet: true });
      }, 260);
    } else {
      var later = global.requestIdleCallback || function (f) { return setTimeout(f, 350); };
      later(function () { self.prepare(); }, { timeout: 1500 });
    }
  }

  ChatPrompt.prototype._isMobileViewport = function () {
    return global.innerWidth <= 720;
  };

  ChatPrompt.prototype._updateHeadTrigger = function (labelText) {
    if (!this.el.headTrigger) return;
    if (labelText && this.el.headLabel) {
      this.el.headLabel.textContent = labelText;
    }
    var hasContent = !this.el.bubble.hidden;
    this.el.headTrigger.hidden = !this.isOpen || !hasContent;
    this.el.headTrigger.setAttribute('aria-expanded', String(this.bubbleOpen));
  };

  ChatPrompt.prototype.setBubbleOpen = function (open) {
    this.bubbleOpen = Boolean(open);
    this.el.root.classList.toggle('is-bubble-open', this.bubbleOpen);
    if (this.el.headTrigger) {
      this.el.headTrigger.setAttribute('aria-expanded', String(this.bubbleOpen));
    }
    return this;
  };

  ChatPrompt.prototype.unlockAudio = function (opts) {
    opts = opts || {};
    // 1. Unlock Web Audio API AudioContext (gold standard on Android Chrome & iOS Safari)
    var AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (AudioCtx) {
      try {
        if (!this._audioCtx) {
          this._audioCtx = new AudioCtx();
          var selfCtx = this;
          this._audioCtx.onstatechange = function () {
            if (selfCtx._audioCtx && selfCtx._audioCtx.state === 'running' && selfCtx._autoplayPaused && selfCtx.voice && selfCtx._audioQueue.length && selfCtx.isOpen) {
              selfCtx._autoplayPaused = false;
              selfCtx._audioUnlocked = true;
              if (selfCtx.el.note && /Tap anywhere/i.test(selfCtx.el.note.textContent || '')) {
                selfCtx.el.note.textContent = '';
              }
              selfCtx._updateHeadTrigger(selfCtx._lastBriefText ? 'Daily Insights · Click to read' : 'Show chat');
              selfCtx._drainAudioQueue();
            }
          };
        }
        if (this._audioCtx.state === 'suspended') {
          this._audioCtx.resume().catch(function () {});
        }
        // Play a 1-sample silent buffer synchronously to open mobile audio hardware cleanly
        var silentBuf = this._audioCtx.createBuffer(1, 1, 22050);
        var src = this._audioCtx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(this._audioCtx.destination);
        src.start(0);
      } catch (e) {}
    }

    // 2. Also unlock HTMLAudioElement unmuted unless a real Fenrir clip is about to play synchronously
    if (opts.skipHtmlPrime || !this._audioEl || this._audioUnlocked) return;
    this._audioUnlocked = true;
    try {
      this._audioEl.muted = false;
      this._audioEl.volume = 1;
      this._audioEl.src = SILENT_WAV;
      var p = this._audioEl.play();
      if (p && typeof p.then === 'function') {
        p.then(function () {
          try {
            if (this._audioEl.src === SILENT_WAV) this._audioEl.pause();
          } catch (e) {}
        }.bind(this)).catch(function () {
          this._audioUnlocked = false;
        }.bind(this));
      }
    } catch (e) {
      this._audioUnlocked = false;
    }
  };

  ChatPrompt.prototype.loadModels = function () {
    var self = this, sel = this.el.model;
    function fill(list, note) {
      sel.innerHTML = '';
      var items = (list && list.length) ? list : [{ id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', ready: true }];
      var saved = store('companion-model');
      if (saved === 'demo' || saved === 'gemini') saved = 'gemini-3.5-flash-lite';
      var pick = null;
      items.forEach(function (p) {
        var o = document.createElement('option');
        o.value = p.id;
        o.textContent = (SHORT[p.id] || p.label) + (p.ready ? '' : ' (offline)');
        o.disabled = !p.ready;
        o.title = p.label + (p.model ? ', ' + p.model : '');
        sel.appendChild(o);
        if (p.ready && (pick === null || p.id === saved)) pick = p.id;
      });
      sel.value = pick || items[0].id;
      if (note) {
        self.el.note.textContent = note;
      } else if (self._kokoroState !== 'loading') {
        self.el.note.textContent = '';
      }
    }
    if (!this.opts.endpoint || !global.fetch || location.protocol === 'file:') {
      fill([], 'Bridge endpoint not configured.');
      return;
    }
    var ctl = global.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 4500);
    fetch(this.opts.endpoint + '/models', { signal: ctl && ctl.signal })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (j) {
        var list = j.providers || [];
        var any = list.some(function (p) { return p.ready; });
        fill(list, any ? '' : 'Gemini key not active yet.');
      })
      .catch(function () { fill([], ''); })
      .then(function () { clearTimeout(timer); });
  };

  ChatPrompt.prototype.loadVoices = function () {
    var sel = this.el.voiceSel;
    // Permanently locked strictly to Kokoro-82M Fenrir (am_fenrir) — never drifts to any other voice
    store('companion-voice', LOCKED_VOICE_ID);
    this.cloudVoices = DEFAULT_VOICES.slice();
    this.voices = [];
    sel.innerHTML = '';
    var o = document.createElement('option');
    o.value = LOCKED_VOICE_ID;
    o.textContent = LOCKED_VOICE_LABEL;
    sel.appendChild(o);
    sel.value = LOCKED_VOICE_ID;
    this.showVoicePick();
  };

  ChatPrompt.prototype.showVoicePick = function () {
    // Locked to Kokoro Fenrir only — hide multi-voice dropdown so the voice can never change
    this.el.voicePick.hidden = true;
  };

  ChatPrompt.prototype.currentVoice = function () {
    return null;
  };

  ChatPrompt.prototype._isMobileDevice = function () {
    return global.innerWidth <= 768 || /Android|iPhone|iPad|iPod|Mobile/i.test((global.navigator && global.navigator.userAgent) || '');
  };

  ChatPrompt.prototype._isSpeaking = function () {
    return Boolean(this.voice && (this._audioPlaying || (!this._autoplayPaused && this._audioQueue.length > 0)));
  };

  ChatPrompt.prototype._startMouthSync = function () {
    if (this._mouthTimer) return;
    var self = this;
    this._mouthTimer = setInterval(function () {
      if (!self.buddy || !self._isSpeaking()) {
        clearInterval(self._mouthTimer);
        self._mouthTimer = null;
        if (self.buddy && !self.answer) {
          self.buddy.stopTalking();
          if (self._isGuiding) self._scheduleGuideRest();
        }
        return;
      }
      self.buddy.talk(0.24);
    }, 150);
  };

  ChatPrompt.prototype._emitVoiceStatus = function () {
    var payload = this.getVoiceStatus();
    for (var i = 0; i < this._voiceListeners.length; i++) {
      try { this._voiceListeners[i](payload); } catch (e) {}
    }
  };

  ChatPrompt.prototype.getVoiceStatus = function () {
    return {
      enabled: Boolean(this.voice),
      state: this.voice ? this._kokoroState : 'disabled',
      progress: this.voice ? this._kokoroProgress : 100,
      message: this._kokoroMessage || '',
    };
  };

  ChatPrompt.prototype.onVoiceStatus = function (fn) {
    if (typeof fn !== 'function') return function () {};
    this._voiceListeners.push(fn);
    try { fn(this.getVoiceStatus()); } catch (e) {}
    var self = this;
    return function () {
      var idx = self._voiceListeners.indexOf(fn);
      if (idx >= 0) self._voiceListeners.splice(idx, 1);
    };
  };

  ChatPrompt.prototype.isAudioUnlocked = function () {
    return Boolean(this._hasUserGesture || (this._audioCtx && this._audioCtx.state === 'running'));
  };

  ChatPrompt.prototype._initKokoroWorker = function () {
    if (this._kokoroWorker || !global.Worker || this._dead) return this._kokoroWorker;
    var self = this;
    try {
      var worker = new Worker(KOKORO_WORKER_URL, { type: 'module' });
      this._kokoroWorker = worker;
      this._kokoroState = 'loading';
      this._kokoroProgress = 1;
      this._kokoroMessage = 'Loading Fenrir voice…';
      this._emitVoiceStatus();
      worker.addEventListener('message', function (ev) {
        var msg = ev.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'status') {
          self._kokoroState = msg.state || self._kokoroState;
          if (typeof msg.progress === 'number') {
            self._kokoroProgress = Math.max(0, Math.min(100, msg.progress));
          } else if (msg.state === 'ready' || msg.state === 'error') {
            self._kokoroProgress = 100;
          }
          self._kokoroMessage = msg.message || self._kokoroMessage;
          self._emitVoiceStatus();
          if (self.el.note) {
            clearTimeout(self._kokoroNoteTimer);
            if (msg.state === 'loading') {
              self.el.note.textContent = msg.message || 'Loading Fenrir…';
            } else if (msg.state === 'ready') {
              self.el.note.textContent = msg.message || 'Fenrir ready';
              self._kokoroNoteTimer = setTimeout(function () {
                if (self.el.note && self.el.note.textContent === (msg.message || 'Fenrir ready')) {
                  self.el.note.textContent = '';
                }
              }, 2600);
            } else if (msg.state === 'error') {
              self.el.note.textContent = 'Fenrir voice load failed';
            }
          }
          return;
        }
        var pending = self._kokoroPending[msg.id];
        if (!pending) return;
        delete self._kokoroPending[msg.id];
        if (msg.type === 'audio' && msg.pcm) {
          pending.resolve({
            pcm: new Float32Array(msg.pcm),
            sampleRate: msg.sampleRate || 24000,
          });
        } else if (msg.type === 'cancelled') {
          pending.resolve(null);
        } else {
          pending.reject(new Error(msg.error || 'Fenrir synthesis failed'));
        }
      });
      worker.addEventListener('error', function (err) {
        self._kokoroState = 'error';
        self._kokoroProgress = 100;
        self._kokoroMessage = 'Fenrir worker error';
        self._emitVoiceStatus();
        // Release dead worker reference so the next speak() can respawn cleanly from cache (Android OOM recovery)
        if (self._kokoroWorker === worker) {
          try { worker.terminate(); } catch (e) {}
          self._kokoroWorker = null;
        }
        if (self.el.note) self.el.note.textContent = 'Fenrir voice retrying…';
        var keys = Object.keys(self._kokoroPending);
        for (var i = 0; i < keys.length; i++) {
          var p = self._kokoroPending[keys[i]];
          delete self._kokoroPending[keys[i]];
          if (p) p.reject(err || new Error('Kokoro worker error'));
        }
      });
      worker.postMessage({ type: 'init', isMobile: this._isMobileDevice() });
      return worker;
    } catch (e) {
      this._kokoroState = 'error';
      this._kokoroProgress = 100;
      this._kokoroMessage = 'Fenrir unavailable';
      this._emitVoiceStatus();
      if (this.el.note) this.el.note.textContent = 'Fenrir unavailable in this browser';
      return null;
    }
  };

  // Yield 3D WebGL rendering on mobile while waiting for the first Fenrir audio chunk so WASM gets 100% of phone CPU
  ChatPrompt.prototype._syncMobileCpuYield = function () {
    if (!this._isMobileDevice() || !this.buddy || !this.isOpen) return;
    var waitingForFirstClip = !this._audioPlaying && Object.keys(this._kokoroPending).length > 0;
    if (waitingForFirstClip) {
      if (!this._mobileYieldPaused) {
        this._mobileYieldPaused = true;
        try { this.buddy.pause(); } catch (e) {}
      }
    } else if (this._mobileYieldPaused) {
      this._mobileYieldPaused = false;
      try { this.buddy.resume(); } catch (e) {}
    }
  };

  ChatPrompt.prototype._synthKokoro = function (text, gen) {
    var cacheKey = 'am_fenrir|' + text;
    if (this._ttsCache[cacheKey]) {
      return Promise.resolve(this._ttsCache[cacheKey]);
    }
    var worker = this._initKokoroWorker();
    if (!worker) return Promise.resolve(null);
    var self = this;
    var mobile = this._isMobileDevice();
    var speed = mobile && this.opts.voiceRate === 1.0 ? 1.06 : this.opts.voiceRate;
    var reqId = ++this._kokoroReqId;
    var p = new Promise(function (resolve, reject) {
      self._kokoroPending[reqId] = { resolve: resolve, reject: reject };
      worker.postMessage({
        type: 'speak',
        id: reqId,
        gen: gen,
        text: text,
        speed: speed,
        isMobile: mobile,
      });
    });
    this._syncMobileCpuYield();
    return p.then(function (clip) {
      self._syncMobileCpuYield();
      if (clip && clip.pcm && clip.pcm.length > 0) {
        self._ttsCache[cacheKey] = clip;
        self._ttsCacheKeys.push(cacheKey);
        if (self._ttsCacheKeys.length > 32) {
          delete self._ttsCache[self._ttsCacheKeys.shift()];
        }
      }
      if (gen !== self._ttsGen) return null;
      return clip;
    }, function (err) {
      self._syncMobileCpuYield();
      throw err;
    });
  };

  // Pre-synthesize the opening chunk(s) of a text into _ttsCache during the Radar Preloader so J speaks in 0ms on entry
  ChatPrompt.prototype.preloadSpeech = function (text, opts) {
    opts = opts || {};
    var clean = cleanSpeechText(text);
    if (!clean || !this.voice) return Promise.resolve();
    var pieces = progressiveSpeechPieces(clean, this._isMobileDevice());
    if (!pieces.length) return Promise.resolve();
    var count = Math.min(pieces.length, opts.maxChunks || 1);
    var gen = this._ttsGen;
    var self = this;
    // Wait for piece 1 (and kick piece 2 in background) so first audio plays instantaneously
    var firstPromise = this._synthKokoro(pieces[0], gen).catch(function () {});
    if (count > 1 && pieces[1]) {
      firstPromise.then(function () {
        if (gen === self._ttsGen) self._synthKokoro(pieces[1], gen).catch(function () {});
      });
    }
    return firstPromise;
  };

  ChatPrompt.prototype._drainAudioQueue = function () {
    var self = this;
    if (this._audioPlaying || this._autoplayPaused || !this._audioQueue.length) return;
    var item = this._audioQueue.shift();
    if (!item || item.gen !== this._ttsGen) {
      this._drainAudioQueue();
      return;
    }
    this._audioPlaying = true;

    var playViaHtmlAudio = function (clip) {
      var audio = self._audioEl;
      if (!audio) {
        self._audioPlaying = false;
        self._drainAudioQueue();
        return;
      }
      if (!clip.blob) {
        clip.blob = encodePcm16Wav(clip.pcm, clip.sampleRate);
      }
      if (self._audioUrl) {
        try { URL.revokeObjectURL(self._audioUrl); } catch (e) {}
        self._audioUrl = null;
      }
      var url = URL.createObjectURL(clip.blob);
      self._audioUrl = url;
      audio.muted = false;
      audio.volume = 1;
      audio.src = url;

      var finished = false;
      var done = function () {
        if (finished) return;
        finished = true;
        audio.onended = null;
        audio.onerror = null;
        if (self._audioUrl === url) {
          try { URL.revokeObjectURL(url); } catch (e) {}
          self._audioUrl = null;
        }
        self._audioPlaying = false;
        if (!self._audioQueue.length && self.buddy && !self.answer) {
          self.buddy.stopTalking();
          if (self._isGuiding) self._scheduleGuideRest();
        }
        self._drainAudioQueue();
      };

      audio.onended = done;
      audio.onerror = done;
      self._startMouthSync();
      var playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(function (err) {
          var isAutoplayBlock = err && err.name === 'NotAllowedError';
          if (isAutoplayBlock) {
            finished = true;
            audio.onended = null;
            audio.onerror = null;
            if (self._audioUrl === url) {
              try { URL.revokeObjectURL(url); } catch (e) {}
              self._audioUrl = null;
            }
            // Keep pre-synthesized Fenrir clip at front of queue and play automatically on first tap/gesture
            self._audioQueue.unshift(item);
            self._audioPlaying = false;
            self._autoplayPaused = true;
            self._audioUnlocked = false;
            self._updateHeadTrigger('Tap to hear J');
            if (self.el.note) self.el.note.textContent = 'Tap anywhere for Fenrir voice';
            document.addEventListener('touchend', self._onFirstGesture, true);
            document.addEventListener('pointerdown', self._onFirstGesture, true);
            document.addEventListener('keydown', self._onFirstGesture, true);
            document.addEventListener('click', self._onFirstGesture, true);
            return;
          }
          done();
        });
      }
    };

    var playViaWebAudio = function (clip) {
      if (self._activeSource) {
        try { self._activeSource.onended = null; self._activeSource.stop(); self._activeSource.disconnect(); } catch (e) {}
        self._activeSource = null;
      }
      var sr = clip.sampleRate || 24000;
      var audioBuffer = self._audioCtx.createBuffer(1, clip.pcm.length, sr);
      if (typeof audioBuffer.copyToChannel === 'function') {
        audioBuffer.copyToChannel(clip.pcm, 0);
      } else {
        audioBuffer.getChannelData(0).set(clip.pcm);
      }
      var source = self._audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(self._audioCtx.destination);
      self._activeSource = source;
      source.onended = function () {
        if (self._activeSource === source) self._activeSource = null;
        try { source.disconnect(); } catch (e) {}
        self._audioPlaying = false;
        if (!self._audioQueue.length && self.buddy && !self.answer) {
          self.buddy.stopTalking();
          if (self._isGuiding) self._scheduleGuideRest();
        }
        self._drainAudioQueue();
      };
      self._startMouthSync();
      source.start(0);
    };

    var playClip = function (clip) {
      if (!clip || !clip.pcm || !clip.pcm.length || item.gen !== self._ttsGen || !self.voice) {
        self._audioPlaying = false;
        self._syncMobileCpuYield();
        self._drainAudioQueue();
        return;
      }
      item.clip = clip;
      if (self._mobileYieldPaused && self.buddy && self.isOpen) {
        self._mobileYieldPaused = false;
        try { self.buddy.resume(); } catch (e) {}
      }

      // Zero-decode direct Web Audio playback ONLY when AudioContext is ALREADY 'running' synchronously.
      // Never block on audioCtx.resume() here — on mobile Chrome/Safari, resume() without a live gesture hangs forever!
      if (self._audioCtx) {
        if (self._audioCtx.state === 'running') {
          try {
            playViaWebAudio(clip);
            return;
          } catch (e) {}
        } else if (self._audioCtx.state === 'suspended' && typeof self._audioCtx.resume === 'function') {
          // Kick resume non-blocking in the background while immediately attempting HTMLAudio playback
          try { self._audioCtx.resume().catch(function () {}); } catch (e) {}
        }
      }

      playViaHtmlAudio(clip);
    };

    if (item.clip) {
      playClip(item.clip);
    } else {
      item.promise.then(playClip).catch(function (err) {
        self._audioPlaying = false;
        self._syncMobileCpuYield();
        if (err && console && console.warn) {
          console.warn('[J Fenrir TTS]', err.message || err);
        }
        self._drainAudioQueue();
      });
    }
  };

  ChatPrompt.prototype.speak = function (text, speakOpts) {
    speakOpts = speakOpts || {};
    var clean = cleanSpeechText(text);
    if (!clean || !this.voice) return;
    var gen = this._ttsGen;
    var self = this;
    var mobile = this._isMobileDevice();
    var chunks = progressiveSpeechPieces(clean, mobile);
    chunks.forEach(function (piece) {
      var entry = { text: piece, promise: null, clip: null, gen: gen };
      entry.promise = self._synthKokoro(piece, gen).then(function (c) {
        if (c) entry.clip = c;
        return c;
      });
      self._audioQueue.push(entry);
    });
    this._drainAudioQueue();
  };

  ChatPrompt.prototype.hush = function () {
    this._ttsGen++;
    this._audioQueue = [];
    this._autoplayPaused = false;
    if (this._mobileYieldPaused) {
      this._mobileYieldPaused = false;
      if (this.buddy && this.isOpen) {
        try { this.buddy.resume(); } catch (e) {}
      }
    }
    if (this._mouthTimer) {
      clearInterval(this._mouthTimer);
      this._mouthTimer = null;
    }
    if (this._kokoroWorker) {
      try { this._kokoroWorker.postMessage({ type: 'cancel', gen: this._ttsGen }); } catch (e) {}
    }
    var keys = Object.keys(this._kokoroPending);
    for (var i = 0; i < keys.length; i++) {
      var p = this._kokoroPending[keys[i]];
      delete this._kokoroPending[keys[i]];
      if (p) p.resolve(null);
    }
    if (this._activeSource) {
      try { this._activeSource.onended = null; this._activeSource.stop(); this._activeSource.disconnect(); } catch (e) {}
      this._activeSource = null;
    }
    if (this._audioEl) {
      this._audioEl.onended = null;
      this._audioEl.onerror = null;
      try { this._audioEl.pause(); } catch (e) {}
    }
    if (this._audioUrl) {
      try { URL.revokeObjectURL(this._audioUrl); } catch (e) {}
      this._audioUrl = null;
    }
    this._audioPlaying = false;
  };

  ChatPrompt.prototype.prepare = function () {
    if (this.buddy || this.failed || this._dead) return this.buddy;
    if (!global.Companion3D) { this.failed = true; return null; }
    try {
      var isMobile = global.innerWidth <= 768 || /Android|iPhone|iPad|iPod|Mobile/i.test((global.navigator && global.navigator.userAgent) || '');
      this.buddy = global.Companion3D.create(this.el.buddy, {
        framing: 'half',
        look: this.opts.look,
        maxPixelRatio: isMobile ? 1.5 : 2,
        quality: isMobile ? 'medium' : 'auto',
        maxFps: isMobile ? 45 : 60,
        idleFps: isMobile ? 20 : 30,
      });
      if (!this.isOpen) this.buddy.pause();
    } catch (err) {
      this.failed = true;
      this.el.root.classList.add('cp-no3d');
    }
    return this.buddy;
  };

  ChatPrompt.prototype.say = function (text) {
    var s = this.el.status;
    s.textContent = '';
    setTimeout(function () { s.textContent = text; }, 30);
  };

  ChatPrompt.prototype.open = function (opts) {
    opts = opts || {};
    if (this.isOpen) return this;
    this.isOpen = true;
    clearTimeout(this._sleepTimer);
    var b = this.prepare();
    if (b) {
      b.stopTalking();
      b.setPose('rest', { instant: true });
      b.resume();
    }
    this.el.root.classList.add('is-open');
    this.el.talk.setAttribute('aria-pressed', 'true');
    this.el.talk.title = 'Hide AI companion';
    if (this.el.text.textContent) {
      this.el.bubble.hidden = false;
      this._updateHeadTrigger();
    }
    this.say('Your AI helper is here.');
    if (b && opts.greet !== false) {
      this._greetTimer = setTimeout(function () { b.wave(2.2); b.talk(1.4); }, 360);
    }
    if (b) b.liven(10);
    return this;
  };

  ChatPrompt.prototype.close = function () {
    if (!this.isOpen) return this;
    this.isOpen = false;
    clearTimeout(this._greetTimer);
    this.stopAnswer();
    this.clearGuide();
    this.setBubbleOpen(!this._isMobileViewport());
    this.el.root.classList.remove('is-open');
    this.el.bubble.hidden = true;
    if (this.el.headTrigger) this.el.headTrigger.hidden = true;
    this.el.talk.setAttribute('aria-pressed', 'false');
    this.el.talk.title = 'Open AI companion';
    this.say('Your AI helper went back down.');
    var b = this.buddy, self = this;
    this._sleepTimer = setTimeout(function () {
      if (self.isOpen || !b) return;
      b.stopTalking();
      b.setPose('rest', { instant: true });
      b.pause();
    }, 500);
    return this;
  };

  ChatPrompt.prototype.toggle = function () { return this.isOpen ? this.close() : this.open(); };

  ChatPrompt.prototype.send = function () {
    var text = this.el.input.value.trim();
    if (!text) { this.el.input.focus(); return this; }
    this.el.input.value = '';
    this.el.root.classList.remove('has-text');
    this.ask(text);
    return this;
  };

  ChatPrompt.prototype.ask = function (text, askOpts) {
    askOpts = askOpts || {};
    var self = this;
    this.stopAnswer();
    this.clearGuide();
    this._lastGuideAt = 0;
    this._autoplayPaused = false;
    var wasOpen = this.isOpen;
    this.open({ greet: false });
    var b = this.buddy;

    var isBrief = askOpts.mode === 'daily_brief';
    if (isBrief) {
      this._lastBriefText = '';
      this.el.briefTitle.textContent = askOpts.briefTitle || 'Daily Insights';
      this.el.briefRefresh.hidden = false;
    } else {
      this.el.briefTitle.textContent = this.name;
      this.el.briefRefresh.hidden = true;
    }

    var historyUserText = askOpts.historyLabel || text;
    this.history.push({ role: 'user', content: historyUserText });
    if (this.history.length > 20) this.history = this.history.slice(-20);

    var ans = this.answer = {
      ctl: global.AbortController ? new AbortController() : { abort: function () {}, signal: { aborted: false, addEventListener: function () {} } },
      userPrompt: text,
      isBrief: isBrief,
      onDone: typeof askOpts.onDone === 'function' ? askOpts.onDone : null,
      raw: '', queue: '', shown: '', full: '',
      streamClean: '', streamSpoken: 0,
      sawGotoTag: false, didGuide: false,
      ended: false, failed: null, pause: 0, started: false,
    };
    this.el.text.innerHTML = '';
    this.el.bubble.hidden = false;
    if (!this._isMobileViewport()) this.setBubbleOpen(true);
    this.el.root.classList.add('is-waiting');
    this._updateHeadTrigger(isBrief ? 'Daily Insights' : 'Thinking...');
    this.say(isBrief ? 'J is analyzing today\'s dashboard data.' : 'Your AI helper is thinking.');
    this._thinkTimer = setTimeout(function () { if (b && self.answer === ans && !ans.started) b.setPose('think'); }, wasOpen ? 0 : 420);

    var provider = this.el.model.value || 'gemini-3.5-flash-lite';
    var onText = function (t) { if (self.answer === ans) self.take(t, false); };
    var job = this.stream(provider, onText, ans.ctl.signal, {
      mode: askOpts.mode || 'chat',
      overrideLastMessage: text,
    });
    job.then(function () { if (self.answer === ans) { self.take('', true); ans.ended = true; } },
             function (err) { if (self.answer === ans && !ans.ctl.signal.aborted) { ans.failed = err.message || 'Something went wrong.'; ans.ended = true; } });
    this._tick = setInterval(function () { self.reveal(); }, 33);
    return this;
  };

  ChatPrompt.prototype.runBrief = function (promptText, opts) {
    opts = opts || {};
    return this.ask(promptText, {
      mode: 'daily_brief',
      briefTitle: opts.title || 'Daily Insights',
      historyLabel: opts.historyLabel || 'Give me today\'s daily dashboard analysis and insights.',
      onDone: opts.onDone,
    });
  };

  ChatPrompt.prototype.showSavedBrief = function (saved) {
    if (!saved || !saved.text) return this;
    this.stopAnswer();
    this.open({ greet: true });
    this._lastBriefText = saved.text;
    this.el.briefTitle.textContent = saved.title || 'Daily Insights';
    this.el.briefRefresh.hidden = false;
    this.el.text.innerHTML = format(saved.text);
    this.el.bubble.hidden = false;
    this.setBubbleOpen(!this._isMobileViewport());
    this._updateHeadTrigger('Daily Insights · Click to read');
    if (!this.history.length) {
      this.history.push(
        { role: 'user', content: 'Give me today\'s daily dashboard analysis and insights.' },
        { role: 'assistant', content: saved.text }
      );
    }
    if (this.voice) {
      this.speak(saved.text, { fastLead: true });
    }
    return this;
  };

  ChatPrompt.prototype.stream = function (provider, onText, signal, streamOpts) {
    streamOpts = streamOpts || {};
    var payloadMessages = this.history.slice();
    if (payloadMessages.length && streamOpts.overrideLastMessage) {
      var prevLast = payloadMessages[payloadMessages.length - 1];
      payloadMessages[payloadMessages.length - 1] = { role: prevLast.role, content: streamOpts.overrideLastMessage };
    }
    if (this.opts.contextProvider && payloadMessages.length) {
      var ctx = String(this.opts.contextProvider() || '').trim();
      if (ctx) {
        var last = payloadMessages[payloadMessages.length - 1];
        payloadMessages[payloadMessages.length - 1] = {
          role: last.role,
          content: last.content + '\n\n[Live BusTracker Console Snapshot]\n' + ctx
        };
      }
    }
    var reqBody = { provider: provider, messages: payloadMessages };
    if (streamOpts.mode) reqBody.mode = streamOpts.mode;
    return fetch(this.opts.endpoint + '/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(reqBody),
      signal: signal,
    }).then(function (res) {
      if (!res.ok) return res.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || ('The AI bridge answered with error ' + res.status + '.')); });
      var reader = res.body.getReader(), dec = new TextDecoder(), buf = '';
      function pump() {
        return reader.read().then(function (r) {
          if (r.done) {
            buf += dec.decode();
            if (buf.trim()) {
              var tail = JSON.parse(buf);
              if (tail.error) throw new Error(tail.error);
              if (tail.t) onText(tail.t);
            }
            return;
          }
          buf += dec.decode(r.value, { stream: true });
          var i;
          while ((i = buf.indexOf('\n')) >= 0) {
            var line = buf.slice(0, i); buf = buf.slice(i + 1);
            if (!line.trim()) continue;
            var j = JSON.parse(line);
            if (j.error) throw new Error(j.error);
            if (j.t) onText(j.t);
          }
          return pump();
        });
      }
      return pump();
    }, function (err) {
      if (signal.aborted) throw err;
      throw new Error('The AI bridge could not be reached. Check your connection.');
    });
  };

  // Progressive Streaming Speech: dispatches a tiny 2-5 word micro-lead immediately on mobile so Fenrir speaks in ~1.5s
  ChatPrompt.prototype.queueStreamSpeech = function (flushAll) {
    var a = this.answer;
    if (!this.voice || !a) return;
    var mobile = this._isMobileDevice();

    while (true) {
      var rest = a.streamClean.slice(a.streamSpoken);
      if (!rest.trim()) return;

      if (flushAll) {
        var tail = rest.trim();
        a.streamSpoken = a.streamClean.length;
        if (tail) this.speak(tail);
        return;
      }

      var cut = -1;
      var sentMatch = rest.search(/[.!?]\s|\n/);
      if (a.streamSpoken === 0) {
        // Opening micro-lead: cut at first punctuation/clause (>= 6 chars) or 4-5 word boundary (~26-34 chars on mobile)
        if (sentMatch >= 6 && (!mobile || sentMatch <= 36)) {
          cut = sentMatch + 1;
        } else {
          var clauseMatch = rest.search(/[,;:\u2014-]\s/);
          if (clauseMatch >= 8 && clauseMatch <= (mobile ? 38 : 65)) {
            cut = clauseMatch + 1;
          } else if (mobile && rest.length >= 30) {
            var sp = rest.slice(0, 32).lastIndexOf(' ');
            if (sp >= 14) cut = sp + 1;
          } else if (!mobile && sentMatch >= 0) {
            cut = sentMatch + 1;
          }
        }
      } else {
        if (sentMatch >= 0 && (!mobile || sentMatch <= 78)) {
          cut = sentMatch + 1;
        } else if (mobile && rest.length >= 56) {
          var cl2 = rest.slice(0, 64).search(/[,;:\u2014-]\s/);
          if (cl2 >= 16) {
            cut = cl2 + 1;
          } else {
            var sp2 = rest.slice(0, 58).lastIndexOf(' ');
            if (sp2 >= 24) cut = sp2 + 1;
          }
        }
      }

      if (cut > 0) {
        var chunk = rest.slice(0, cut).trim();
        a.streamSpoken += cut;
        if (chunk) this.speak(chunk);
        continue;
      }
      break;
    }
  };

  ChatPrompt.prototype.take = function (t, last) {
    var a = this.answer;
    a.raw += t;
    var out = '', cleanOut = '', s = a.raw, i = 0;
    while (i < s.length) {
      var c = s[i];
      if (c === '[') {
        var close = s.indexOf(']', i);
        if (close < 0) {
          if (!last && s.length - i < 36) break;
          out += c; cleanOut += c; i++; continue;
        }
        var name = s.slice(i + 1, close).trim().toLowerCase();
        var gotoMatch = /^goto:([a-z0-9_-]+)$/i.exec(name);
        if (gotoMatch) {
          out += MARK + 'goto:' + gotoMatch[1] + MARK;
          a.sawGotoTag = true;
          i = close + 1;
          continue;
        }
        if (ACTIONS[name]) { out += MARK + name + MARK; i = close + 1; continue; }
      }
      out += c; cleanOut += c; i++;
    }
    a.raw = s.slice(i);
    a.queue += out;
    if (cleanOut) a.streamClean += cleanOut;
    this.queueStreamSpeech(Boolean(last));
  };

  ChatPrompt.prototype.guideTo = function (sectionKey) {
    if (!this.guide || !this.opts.onGuide || !sectionKey) return;
    var self = this;
    var now = Date.now();
    var minGap = 2800;
    var elapsed = now - this._lastGuideAt;
    var delay = this._lastGuideAt > 0 && elapsed < minGap ? (minGap - elapsed) : 0;
    this._lastGuideAt = now + delay;

    var run = function () {
      if (!self.guide || self._dead || !self.isOpen) return;
      var ok = self.opts.onGuide(sectionKey, { companionName: self.name });
      if (ok) {
        self._isGuiding = true;
        clearTimeout(self._backTimer);
        self._backTimer = null;
        clearTimeout(self._guidePoseTimer);
        clearTimeout(self._guideClearTimer);
        if (self.buddy) {
          self.buddy.setPose('point');
          self.buddy.liven(6);
        }
        if (!self.answer && !self._isSpeaking()) {
          self._scheduleGuideRest();
        }
      }
    };

    if (delay > 0) {
      var timerId = setTimeout(function () {
        var idx = self._guideTimers.indexOf(timerId);
        if (idx >= 0) self._guideTimers.splice(idx, 1);
        run();
      }, delay);
      this._guideTimers.push(timerId);
    } else {
      run();
    }
  };

  ChatPrompt.prototype._scheduleGuideRest = function () {
    var self = this;
    clearTimeout(this._guidePoseTimer);
    clearTimeout(this._guideClearTimer);
    if (!this._isGuiding) return;

    this._guidePoseTimer = setTimeout(function () {
      if (self._dead || self.answer || self._isSpeaking()) return;
      if (self.buddy && self.buddy.motion && self.buddy.motion.pose === 'point') {
        self.buddy.setPose('rest');
      }
    }, 2400);

    this._guideClearTimer = setTimeout(function () {
      if (self._dead || self.answer || self._isSpeaking()) return;
      self._isGuiding = false;
      if (self.opts.onClearGuide) self.opts.onClearGuide();
    }, 7500);
  };

  ChatPrompt.prototype.clearGuide = function () {
    for (var i = 0; i < this._guideTimers.length; i++) {
      clearTimeout(this._guideTimers[i]);
    }
    this._guideTimers = [];
    clearTimeout(this._guidePoseTimer);
    this._guidePoseTimer = null;
    clearTimeout(this._guideClearTimer);
    this._guideClearTimer = null;
    this._isGuiding = false;
    if (this.opts.onClearGuide) this.opts.onClearGuide();
    if (this.buddy && this.buddy.motion && this.buddy.motion.pose === 'point') {
      this.buddy.setPose('rest');
    }
  };

  ChatPrompt.prototype.reveal = function () {
    var a = this.answer, b = this.buddy;
    if (!a) return;
    var speaking = this._isSpeaking();
    if (a.pause > 0) { a.pause -= 33; if (b && speaking) b.talk(0.2); return; }
    if (a.queue.length) {
      if (!a.started) {
        a.started = true;
        this.el.root.classList.remove('is-waiting');
        clearTimeout(this._thinkTimer);
        if (b && !this._isGuiding) b.setPose('rest');
        this._updateHeadTrigger(a.isBrief ? 'Daily Insights · Click to read' : 'Show chat');
      }
      var n = Math.min(a.queue.length, Math.max(2, Math.round(2.3 + a.queue.length / 32)));
      var piece = '';
      while (n > 0 && a.queue.length) {
        if (a.queue[0] === MARK) {
          var end = a.queue.indexOf(MARK, 1);
          this.act(a.queue.slice(1, end));
          a.queue = a.queue.slice(end + 1);
          continue;
        }
        var ch = a.queue[0];
        a.queue = a.queue.slice(1);
        piece += ch;
        n--;
        if (/[.,!?;:]/.test(ch) && (a.queue === '' || /\s/.test(a.queue[0]))) { a.pause = /[,;:]/.test(ch) ? 95 : 165; break; }
      }
      a.shown += piece;
      a.full += piece;
      if (this.guide && !a.didGuide && !a.sawGotoTag && this.opts.inferGuideTarget && (a.streamClean.length >= 24 || a.ended)) {
        a.didGuide = true;
        var inferred = this.opts.inferGuideTarget(a.userPrompt, a.streamClean);
        if (inferred) this.guideTo(inferred);
      }
      this.el.text.innerHTML = format(a.shown.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/^\s+/, ''));
      if (this.el.bubbleBody) this.el.bubbleBody.scrollTop = this.el.bubbleBody.scrollHeight;
      if (b) { if (a.pause > 0 && !speaking) b.stopTalking(); else if (/\S/.test(piece)) b.talk(0.25); }
      return;
    }
    if (a.ended) this.finish();
  };

  ChatPrompt.prototype.act = function (name) {
    if (name && name.indexOf('goto:') === 0) {
      if (this.answer) this.answer.didGuide = true;
      this.guideTo(name.slice(5));
      return;
    }
    var b = this.buddy;
    if (!b) return;
    clearTimeout(this._backTimer);
    var back = function (ms) { this._backTimer = setTimeout(function () { if (!this._isGuiding) b.setPose('rest'); }.bind(this), ms); }.bind(this);
    if (name === 'wave') b.wave(2);
    else if (name === 'nod') b.nod();
    else if (name === 'shake') b.shake();
    else if (name === 'happy') b.liven(3);
    else if (name === 'think') { b.setPose('think'); back(1800); }
    else if (name === 'point') { b.setPose('point'); back(2600); }
  };

  ChatPrompt.prototype.finish = function () {
    var a = this.answer, b = this.buddy;
    clearInterval(this._tick);
    this.answer = null;
    this.el.root.classList.remove('is-waiting');
    clearTimeout(this._thinkTimer);
    if (a.failed) {
      this.clearGuide();
      this.el.text.innerHTML = '<span class="cp-problem">' + escapeHtml(a.failed) + '</span>';
      if (b) { b.setPose('rest'); b.stopTalking(); setTimeout(function () { b.shake(); }, 250); }
      this.history.pop();
      this.say('There was a problem. ' + a.failed);
      return;
    }
    if (this.guide && !a.didGuide && !a.sawGotoTag && this.opts.inferGuideTarget) {
      var fallbackTarget = this.opts.inferGuideTarget(a.userPrompt, a.full);
      if (fallbackTarget) this.guideTo(fallbackTarget);
    }
    var text = a.full.replace(/[ \t]{2,}/g, ' ').trim();
    if (text) this.history.push({ role: 'assistant', content: text });
    if (a.isBrief && text) {
      this._lastBriefText = text;
      if (a.onDone) {
        try { a.onDone(text); } catch (e) {}
      }
    }
    if (b) {
      if (this._isSpeaking()) {
        this._startMouthSync();
      } else {
        b.stopTalking();
        if (this._isGuiding) this._scheduleGuideRest();
      }
      if (!this._backTimer && !this._isGuiding) b.setPose('rest');
      if (!this._isGuiding) setTimeout(function () { b.nod(); }, 200);
    } else if (this._isGuiding && !this._isSpeaking()) {
      this._scheduleGuideRest();
    }
    this.say(text || 'No answer came back.');
    if (!text) this.el.text.textContent = 'No answer came back. Please try again.';
  };

  ChatPrompt.prototype.stopAnswer = function () {
    clearInterval(this._tick);
    clearTimeout(this._thinkTimer);
    clearTimeout(this._backTimer);
    this._backTimer = null;
    for (var i = 0; i < this._guideTimers.length; i++) {
      clearTimeout(this._guideTimers[i]);
    }
    this._guideTimers = [];
    if (this.answer) {
      this.answer.ctl.abort();
      if (this.answer.full.trim()) this.history.push({ role: 'assistant', content: this.answer.full.trim() });
      else this.history.pop();
      this.answer = null;
    }
    this.el.root.classList.remove('is-waiting');
    this.hush();
    if (this.buddy) this.buddy.stopTalking();
  };

  ChatPrompt.prototype.destroy = function () {
    this._dead = true;
    this.stopAnswer();
    this.clearGuide();
    clearTimeout(this._greetTimer); clearTimeout(this._sleepTimer);
    document.removeEventListener('keydown', this._onKey);
    document.removeEventListener('visibilitychange', this._onVisibility);
    document.removeEventListener('touchend', this._onFirstGesture, true);
    document.removeEventListener('pointerdown', this._onFirstGesture, true);
    document.removeEventListener('keydown', this._onFirstGesture, true);
    document.removeEventListener('click', this._onFirstGesture, true);
    if (this._audioCtx && typeof this._audioCtx.close === 'function') {
      try { this._audioCtx.close(); } catch (e) {}
      this._audioCtx = null;
    }
    clearTimeout(this._kokoroNoteTimer);
    if (this._kokoroWorker) {
      try { this._kokoroWorker.terminate(); } catch (e) {}
      this._kokoroWorker = null;
    }
    if (this.buddy) this.buddy.destroy();
    if (this.el.root.parentNode) this.el.root.parentNode.removeChild(this.el.root);
  };

  global.CompanionChat = {
    create: function (container, options) { return new ChatPrompt(container, options); }
  };
})(window);
