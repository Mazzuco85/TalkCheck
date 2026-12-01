// TalkCheck — UI logic.
// Findings live only in memory: nothing is saved or sent anywhere.

import { normalize, parseFinding, PRIORITY } from './parser.js';
import { AIRCRAFT, DEFAULT_AIRCRAFT } from './aircraft.js';

const state = {
  aircraft: DEFAULT_AIRCRAFT,
  items: [],
  nextId: 1,
  filter: 'all', // all | open
};

const $ = (sel) => document.querySelector(sel);
const els = {
  form: $('#entry-form'),
  input: $('#entry-input'),
  aircraft: $('#aircraft'),
  list: $('#list'),
  map: $('#map-dots'),
  counts: $('#counts'),
  filter: $('#filter-open'),
  copy: $('#btn-copy'),
  reset: $('#btn-reset'),
  toast: $('#toast'),
  mic: $('#btn-mic'),
  micLabel: $('#btn-mic span'),
  lang: $('#btn-lang'),
  micLive: $('#mic-live'),
  micDebug: $('#mic-debug'),
  micHint: $('#mic-hint'),
  autoAdd: $('#auto-add'),
};

// Time without new text before a dictated finding is added automatically.
const AUTO_ADD_DELAY_MS = 2000;
// A dictation restart may repeat the previous finding. Within this window, a
// new finding that starts with the previous text replaces it.
const DUPLICATE_WINDOW_MS = 10000;
// How long the keyboard-dictation hint stays visible after tapping the mic.
const MIC_HINT_MS = 4000;

const PRIORITY_ORDER = { [PRIORITY.CRITICAL]: 0, [PRIORITY.NORMAL]: 1, [PRIORITY.COSMETIC]: 2 };
const PRIORITY_LABEL = { critical: 'CRIT', normal: 'NORM', cosmetic: 'COSM' };

const time = (d) => d.toTimeString().slice(0, 5);

let lastAdded = null; // { id, text, time } of the most recently added finding

function addFinding(text) {
  const clean = text.trim();
  if (!clean) return;

  const now = new Date();
  const previous = lastAdded && state.items.find((it) => it.id === lastAdded.id);
  const isRepeat =
    previous &&
    now - lastAdded.time <= DUPLICATE_WINDOW_MS &&
    normalize(clean).startsWith(normalize(previous.text));

  if (isRepeat) {
    Object.assign(previous, {
      text: clean,
      time: now,
      ...parseFinding(clean, state.aircraft),
    });
    lastAdded = { id: previous.id, text: clean, time: now };
    render();
    return;
  }

  const item = {
    id: state.nextId++,
    text: clean,
    time: now,
    done: false,
    ...parseFinding(clean, state.aircraft),
  };
  state.items.push(item);
  lastAdded = { id: item.id, text: clean, time: now };
  render();
}

function reparseAll() {
  state.items = state.items.map((it) => ({ ...it, ...parseFinding(it.text, state.aircraft) }));
}

/** Return order: critical first, then front-to-back by cabin position, then by number. */
export function returnOrder(items) {
  return [...items].sort((a, b) => {
    const p = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
    if (p) return p;
    const pa = a.zone?.pos ?? 2;
    const pb = b.zone?.pos ?? 2;
    return pa - pb || a.id - b.id;
  });
}

function itemLine(it) {
  const zone = it.zone ? it.zone.label : '—';
  const ata = it.ata ? `ATA ${it.ata.chapter}` : 'ATA ?';
  return `#${it.id} ${time(it.time)} [${it.done ? 'X' : ' '}] ${PRIORITY_LABEL[it.priority]} | ${zone} | ${ata} | ${it.text}`;
}

function exportText() {
  const ac = AIRCRAFT[state.aircraft].name;
  const open = state.items.filter((i) => !i.done).length;
  const header = `TalkCheck — ${ac} — ${new Date().toLocaleString()}\nItems: ${state.items.length} | Open: ${open}\n`;
  return header + '\n' + returnOrder(state.items).map(itemLine).join('\n');
}

function toast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (els.toast.hidden = true), 1800);
}

function render() {
  const visible = returnOrder(state.items).filter((i) => state.filter === 'all' || !i.done);

  els.list.replaceChildren(
    ...visible.map((it) => {
      const li = document.createElement('li');
      li.className = `item ${it.priority}${it.done ? ' done' : ''}`;
      li.dataset.id = it.id;
      li.innerHTML = `
        <button class="check" aria-label="Toggle resolved">${it.done ? '✓' : ''}</button>
        <button class="delete" aria-label="Delete item">✕</button>
        <div class="body">
          <div class="meta">
            <span class="num">#${it.id}</span>
            <span>${time(it.time)}</span>
            <span class="badge">${PRIORITY_LABEL[it.priority]}</span>
            <span>${it.zone ? it.zone.label : '—'}</span>
            <span>${it.ata ? `ATA ${it.ata.chapter} · ${it.ata.title}` : 'ATA ?'}</span>
          </div>
          <div class="text" contenteditable="true" spellcheck="false"></div>
        </div>`;
      li.querySelector('.text').textContent = it.text;
      return li;
    }),
  );

  // Cabin map: one dot per finding with a known position.
  els.map.replaceChildren(
    ...state.items
      .filter((it) => it.zone?.pos != null)
      .map((it) => {
        const dot = document.createElement('span');
        dot.className = `dot ${it.priority}${it.done ? ' done' : ''}`;
        dot.style.left = `${it.zone.pos * 100}%`;
        dot.style.top = it.zone.side === 'L' ? '28%' : it.zone.side === 'R' ? '72%' : '50%';
        dot.title = `#${it.id} ${it.text}`;
        dot.textContent = it.id;
        return dot;
      }),
  );

  const open = state.items.filter((i) => !i.done).length;
  const crit = state.items.filter((i) => !i.done && i.priority === PRIORITY.CRITICAL).length;
  els.counts.textContent = `${state.items.length} items · ${open} open · ${crit} critical`;
}

// --- Events ---------------------------------------------------------------

let autoAddTimer;

function submitInput({ auto = false } = {}) {
  clearTimeout(autoAddTimer);
  addFinding(els.input.value);
  els.input.value = '';
  // Blurring an auto-added entry closes the iOS keyboard and stops dictation,
  // which would otherwise keep writing the same text into the input again.
  if (auto) els.input.blur();
  else els.input.focus();
}

els.form.addEventListener('submit', (e) => {
  e.preventDefault();
  submitInput();
});

// Auto-add: keyboard dictation has no "finished" event, so we wait for a pause
// in text changes. Each new word restarts the countdown.
els.input.addEventListener('input', () => {
  clearTimeout(autoAddTimer);
  if (!els.autoAdd.checked || !els.input.value.trim()) return;
  autoAddTimer = setTimeout(() => submitInput({ auto: true }), AUTO_ADD_DELAY_MS);
});

// --- In-app mic (Web Speech API) ------------------------------------------
// One tap starts ONE continuous listening session for the whole walkaround;
// every pause in speech becomes a finding. Restarting a session for each
// finding is what made iPhone Safari go "deaf" after the first use, so the
// session is kept open until the user taps again or Safari ends it.
// Browser speech recognition needs internet. Without support, the button
// falls back to the keyboard's own dictation (works offline).

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const DEBUG = new URLSearchParams(location.search).has('debug'); // open with ?debug
const PAUSE_COMMIT_MS = 1500; // silence after words → the finding is added
const DEAF_TIMEOUT_MS = 8000; // no words at all after starting → reset
const STOP_FALLBACK_MS = 1500; // Safari may never fire "end" after stop()
const CORRECTION_WINDOW_MS = 4000; // late corrections update the same item
const LANGS = { 'pt-BR': 'PT', 'en-US': 'EN' };

const mic = {
  rec: null, // current SpeechRecognition session
  lang: 'pt-BR', // not saved: resets to PT on reload
  committed: [], // words already turned into findings, per result index
  items: [], // per result index: { id, from, at } of the finding it created
  pending: null, // { index, text } heard but not yet added
  heardAnything: false,
  userStopped: false,
  timers: {},
  attempt: 0,
  events: [],
};

function micLog(name) {
  if (!DEBUG) return;
  mic.events = [...mic.events, `${time(new Date())} #${mic.attempt} ${name}`].slice(-20);
  els.micDebug.textContent = mic.events.join(' · ');
}

function clearMicTimers() {
  Object.values(mic.timers).forEach(clearTimeout);
  mic.timers = {};
}

function setListening(on) {
  els.mic.classList.toggle('listening', on);
  els.mic.setAttribute('aria-pressed', String(on));
  els.micLabel.textContent = on ? 'Listening… tap to stop' : 'Tap and speak';
  if (!on) els.micLive.textContent = '';
}

/**
 * Turns result `index` into a finding. If this result was already added a
 * moment ago (pause commit) and Safari now sends a corrected/longer version,
 * the same item is updated instead of creating a second one.
 */
function commit(index, text, isFinal = false) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const done = mic.committed[index] || 0;
  const prev = mic.items[index];
  const item = prev && state.items.find((it) => it.id === prev.id);
  mic.pending = null;
  els.micLive.textContent = '';

  // Only a *final* result can be a correction; new interim words after a pause
  // are the next finding.
  if (isFinal && item && Date.now() - prev.at < CORRECTION_WINDOW_MS) {
    const full = words.slice(prev.from).join(' ');
    if (full && full !== item.text) {
      Object.assign(item, { text: full }, parseFinding(full, state.aircraft));
      render();
    }
    prev.at = Date.now();
  } else {
    const part = words.slice(done).join(' ');
    if (part) {
      addFinding(part);
      mic.items[index] = { id: lastAdded.id, from: done, at: Date.now() };
    }
  }
  mic.committed[index] = Math.max(done, words.length);
}

function flushPending() {
  clearTimeout(mic.timers.pause);
  if (mic.pending) commit(mic.pending.index, mic.pending.text);
}

/** Ends the session on our side, whatever Safari does. */
function teardownMic() {
  clearMicTimers();
  const rec = mic.rec;
  mic.rec = null;
  if (rec) {
    rec.onresult = rec.onerror = rec.onend = rec.onaudiostart = rec.onspeechstart = null;
    try { rec.abort(); } catch { /* already stopped */ }
  }
  setListening(false);
}

function startMic() {
  teardownMic();
  const rec = new Recognition();
  rec.lang = mic.lang;
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  mic.rec = rec;
  mic.attempt += 1;
  mic.committed = [];
  mic.items = [];
  mic.pending = null;
  mic.heardAnything = false;
  mic.userStopped = false;

  rec.onstart = () => micLog('start');
  rec.onaudiostart = () => micLog('audiostart');
  rec.onspeechstart = () => micLog('speechstart');

  rec.onresult = (e) => {
    mic.heardAnything = true;
    clearTimeout(mic.timers.deaf);
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const text = e.results[i][0].transcript;
      if (e.results[i].isFinal) {
        micLog('final');
        clearTimeout(mic.timers.pause);
        commit(i, text, true);
      } else {
        micLog('result');
        const fresh = text.trim().split(/\s+/).slice(mic.committed[i] || 0).join(' ');
        els.micLive.textContent = fresh ? `🎙️ ${fresh}` : '';
        mic.pending = { index: i, text };
        clearTimeout(mic.timers.pause);
        mic.timers.pause = setTimeout(flushPending, PAUSE_COMMIT_MS);
      }
    }
  };

  rec.onerror = (e) => {
    micLog(`error ${e.error}`);
    if (e.error === 'network') toast('Mic needs internet — use the keyboard mic');
    else if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('Microphone permission denied');
  };

  rec.onend = () => {
    micLog('end');
    if (mic.rec !== rec) return; // a newer session already replaced this one
    flushPending();
    const byUser = mic.userStopped;
    teardownMic();
    if (!byUser) toast('Mic stopped — tap to continue');
  };

  // A session that opens the mic but never hears words is "deaf": reset it so
  // the next tap starts clean instead of leaving the button stuck in red.
  mic.timers.deaf = setTimeout(() => {
    if (mic.rec !== rec || mic.heardAnything) return;
    micLog('deaf-timeout');
    teardownMic();
    toast("Didn't hear anything — tap again");
  }, DEAF_TIMEOUT_MS);

  setListening(true);
  try {
    rec.start(); // must run inside the tap itself, or iOS blocks the mic
  } catch {
    micLog('start-failed');
    teardownMic();
    toast('Mic busy — tap again');
  }
}

function stopMic() {
  const rec = mic.rec;
  if (!rec) return;
  mic.userStopped = true;
  flushPending();
  try { rec.stop(); } catch { /* ignore */ }
  mic.timers.stop = setTimeout(() => {
    if (mic.rec === rec) teardownMic();
  }, STOP_FALLBACK_MS);
}

function renderLang() {
  els.lang.textContent = LANGS[mic.lang];
  els.lang.setAttribute('aria-label', `Speech language: ${mic.lang === 'pt-BR' ? 'Portuguese' : 'English'}`);
}

let micHintTimer;

if (Recognition) {
  els.mic.addEventListener('click', () => (mic.rec ? stopMic() : startMic()));
  els.lang.addEventListener('click', () => {
    mic.lang = mic.lang === 'pt-BR' ? 'en-US' : 'pt-BR';
    renderLang();
    toast(mic.lang === 'pt-BR' ? 'Português' : 'English');
    if (mic.rec) startMic(); // apply the new language right away
  });
  renderLang();
  els.micDebug.hidden = !DEBUG;
} else {
  // No speech recognition in this browser: use the keyboard's own dictation.
  els.lang.hidden = true;
  els.mic.addEventListener('click', () => {
    els.input.focus();
    els.micHint.hidden = false;
    clearTimeout(micHintTimer);
    micHintTimer = setTimeout(() => (els.micHint.hidden = true), MIC_HINT_MS);
  });
}

els.list.addEventListener('click', (e) => {
  const btn = e.target.closest('.check, .delete');
  if (!btn) return;
  const id = Number(btn.closest('.item').dataset.id);
  const it = state.items.find((i) => i.id === id);

  if (btn.classList.contains('check')) {
    it.done = !it.done;
  } else {
    if (!confirm(`Delete #${id}?\n"${it.text}"`)) return;
    state.items = state.items.filter((i) => i.id !== id);
    // Deleting the most recent item (a wrong dictation) frees its number,
    // so the next finding reuses it and numbering stays continuous.
    if (id === state.nextId - 1) state.nextId = id;
  }
  render();
});

// Editing the text re-runs the parser (fixes dictation mistakes).
els.list.addEventListener('focusout', (e) => {
  if (!e.target.classList.contains('text')) return;
  const it = state.items.find((i) => i.id === Number(e.target.closest('.item').dataset.id));
  const text = e.target.textContent.trim();
  if (it && text && text !== it.text) {
    Object.assign(it, { text }, parseFinding(text, state.aircraft));
    render();
  }
});

els.aircraft.addEventListener('change', () => {
  state.aircraft = els.aircraft.value;
  reparseAll();
  render();
});

els.filter.addEventListener('change', () => {
  state.filter = els.filter.checked ? 'open' : 'all';
  render();
});

els.copy.addEventListener('click', async () => {
  if (!state.items.length) return toast('Nothing to copy');
  try {
    await navigator.clipboard.writeText(exportText());
    toast('Copied');
  } catch {
    toast('Copy failed');
  }
});

els.reset.addEventListener('click', () => {
  if (state.items.length && !confirm('Start a new check? The current list will be cleared.')) return;
  state.items = [];
  state.nextId = 1;
  lastAdded = null;
  render();
  els.input.focus();
});

// Warn before leaving with open items (data is not saved anywhere).
window.addEventListener('beforeunload', (e) => {
  if (state.items.length) e.preventDefault();
});

// Populate aircraft selector.
els.aircraft.replaceChildren(
  ...Object.entries(AIRCRAFT).map(([key, ac]) => new Option(ac.name, key, false, key === state.aircraft)),
);

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

render();
