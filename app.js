'use strict';

/* ---------- Rules ---------- */

const STATS = ['STR', 'END', 'VIT', 'INT', 'WIL', 'CHA'];
const FOCUS_MIN = 25;
const STREAK_QUESTS = 3; // quests needed for a day to count
const KEY = 'life-rpg-v1';

// hp / mp: energy restored per logged step
const POOL = [
  { id: 'workout', stat: 'STR', name: 'Strength workout', target: 1, step: 1, xp: 60 },
  { id: 'pushups', stat: 'STR', name: 'Push-ups', target: 30, step: 10, xp: 40 },
  { id: 'steps', stat: 'END', name: 'Walk steps', target: 8000, step: 1000, xp: 50, mp: 2 },
  { id: 'cardio', stat: 'END', name: 'Cardio minutes', target: 20, step: 5, xp: 50, mp: 3 },
  { id: 'water', stat: 'VIT', name: 'Drink water', target: 8, step: 1, xp: 30, hp: 2 },
  { id: 'meals', stat: 'VIT', name: 'Protein meals', target: 3, step: 1, xp: 30, hp: 3 },
  { id: 'deepwork', stat: 'INT', name: 'Deep work min', target: 90, step: 15, xp: 60 },
  { id: 'read', stat: 'INT', name: 'Read pages', target: 20, step: 5, xp: 40 },
  { id: 'meditate', stat: 'WIL', name: 'Meditate min', target: 10, step: 5, xp: 40, mp: 6 },
  { id: 'journal', stat: 'WIL', name: 'Journal entry', target: 1, step: 1, xp: 30, mp: 4 },
  { id: 'reach', stat: 'CHA', name: 'Reach out to someone', target: 1, step: 1, xp: 40 },
  { id: 'talk', stat: 'CHA', name: 'Real conversation', target: 1, step: 1, xp: 40, mp: 3 },
];
const RECOVERY = { id: 'recover', stat: 'VIT', name: '10 min walk + water', target: 1, step: 1, xp: 30, hp: 8, mp: 8 };

const SLEEP = [
  { label: 'Under 5 h', hp: 30 },
  { label: '5 to 6 h', hp: 50 },
  { label: '6 to 7 h', hp: 72 },
  { label: '7 h or more', hp: 90 },
];
const LOW_HP = 50; // at or below this, the day's quests get lighter

const SCREENS = ['hud', 'status', 'quests', 'week', 'main'];

/* ---------- State ---------- */

function freshState() {
  return {
    level: 1, xp: 0,
    stats: Object.fromEntries(STATS.map(s => [s, 10])),
    gains: {},
    day: null, sleep: null, hpBase: 70, hpAdj: 0, mpAdj: 0, checkinAt: 0,
    quests: [], low: false,
    streak: 0, streakDay: null,
    main: { title: 'Set your main quest', done: 0, total: 5 },
    week: { id: null, prev: null },
    focusEnd: 0,
  };
}

let memory = null; // fallback when storage is unavailable
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return Object.assign(freshState(), JSON.parse(raw));
  } catch (e) { /* storage blocked or corrupt: start fresh */ }
  return memory || freshState();
}
function save() {
  memory = S;
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* keep in memory */ }
}

let S = load();
let screenIx = 0;
let overlays = [];
let editing = false;

/* ---------- Helpers ---------- */

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const fmt = n => n.toLocaleString('en-US');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');

function dayStr(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function dayNum(str) { const [y, m, d] = str.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); }
function weekId(d = new Date()) { const n = dayNum(dayStr(d)); return n - ((new Date(d).getDay() + 6) % 7); } // Monday

const xpNeed = level => 100 + 50 * (level - 1);
const hp = () => Math.round(clamp(S.hpBase + S.hpAdj, 5, 100));
function mp() {
  const hours = S.checkinAt ? (Date.now() - S.checkinAt) / 36e5 : 0;
  return Math.round(clamp(Math.min(100, S.hpBase + 10) - 3 * hours + S.mpAdj, 5, 100));
}
function lowestStat() { return STATS.reduce((a, b) => (S.stats[b] < S.stats[a] ? b : a)); }
function rank() {
  const avg = STATS.reduce((t, s) => t + S.stats[s], 0) / STATS.length;
  return avg < 15 ? 'E' : avg < 25 ? 'D' : avg < 40 ? 'C' : avg < 60 ? 'B' : avg < 80 ? 'A' : 'S';
}

/* ---------- Day cycle ---------- */

function pickQuests(low) {
  const seed = dayNum(dayStr());
  const of = s => POOL.filter(q => q.stat === s);
  const pick = (s, n) => of(s)[(seed + n) % of(s).length];
  const weakest = lowestStat();
  const chosen = [pick(weakest, 0)];
  const water = POOL.find(q => q.id === 'water');
  if (!chosen.includes(water)) chosen.push(water);
  const others = STATS.filter(s => s !== weakest && s !== 'VIT');
  for (const n of [0, 2]) {
    if (chosen.length < 4) chosen.push(pick(others[(seed + n) % others.length], 1));
  }
  let list = chosen.map(q => ({ ...q, progress: 0, done: false }));
  if (low) {
    // Lighter day: halve targets, swap the hardest physical quest for recovery.
    list = list.map(q => ({ ...q, target: Math.max(q.step, Math.round(q.target / 2 / q.step) * q.step) }));
    const ix = list.findIndex(q => q.stat === 'STR');
    list[ix === -1 ? list.length - 1 : ix] = { ...RECOVERY, progress: 0, done: false };
  }
  return list;
}

function rollDay() {
  const today = dayStr();
  if (S.day === today) return;
  const gap = S.day ? dayNum(today) - dayNum(S.day) : 0;
  let back = null;
  if (gap >= 2) {
    // One missed day is forgiven; longer breaks halve the streak, never reset it.
    const before = S.streak;
    if (gap > 2) S.streak = Math.floor(S.streak / 2);
    // Slow decay with a floor after long absences.
    if (gap >= 14) {
      for (const s of STATS) S.stats[s] = Math.max(10, Math.ceil(S.stats[s] * 0.8), S.stats[s] - Math.floor(gap / 7));
    }
    back = { type: 'back', days: gap - 1, kept: S.streak === before };
  }
  const wk = weekId();
  if (S.week.id !== wk) S.week = { id: wk, prev: S.week.id === null ? null : { ...S.stats } };
  S.day = today;
  S.sleep = null;
  S.gains = {};
  S.quests = [];
  S.hpAdj = 0; S.mpAdj = 0; S.checkinAt = 0; S.focusEnd = 0;
  save();
  overlays = [];
  if (back) overlays.push(back);
  overlays.push({ type: 'checkin' });
}

function checkin(ix) {
  const opt = SLEEP[ix];
  S.sleep = ix;
  S.hpBase = opt.hp;
  S.checkinAt = Date.now();
  S.low = opt.hp <= LOW_HP;
  S.quests = pickQuests(S.low);
  save();
  if (S.low) overlays.push({ type: 'recovery' });
}

/* ---------- Progress ---------- */

function addXp(n) {
  S.xp += n;
  let levelled = false;
  while (S.xp >= xpNeed(S.level)) { S.xp -= xpNeed(S.level); S.level++; levelled = true; }
  return levelled;
}

function logQuest(ix, amount) {
  const q = S.quests[ix];
  if (!q || q.done) return;
  const add = amount || q.step;
  q.progress = Math.min(q.target, q.progress + add);
  const steps = add / q.step;
  S.hpAdj += (q.hp || 0) * steps;
  S.mpAdj += (q.mp || 0) * steps;
  if (q.progress >= q.target) {
    q.done = true;
    const before = { ...S.stats };
    const levelled = addXp(q.xp);
    S.stats[q.stat] += 1;
    S.gains[q.stat] = (S.gains[q.stat] || 0) + 1;
    overlays.push({ type: 'quest', name: q.name, xp: q.xp, stat: q.stat });
    if (S.quests.filter(x => x.done).length >= STREAK_QUESTS && S.streakDay !== S.day) {
      S.streak += 1; S.streakDay = S.day;
    }
    if (levelled) overlays.push({ type: 'level', gains: STATS.filter(s => S.stats[s] > before[s]) });
  }
  save();
}

function startFocus() { S.focusEnd = Date.now() + FOCUS_MIN * 60000; save(); }
function stopFocus() { S.focusEnd = 0; save(); }
function finishFocus() {
  S.focusEnd = 0;
  S.mpAdj -= 10;
  const ix = S.quests.findIndex(q => q.id === 'deepwork' && !q.done);
  if (ix !== -1) {
    logQuest(ix, FOCUS_MIN);
    if (!S.quests[ix].done) overlays.push({ type: 'focus', text: `Deep work +${FOCUS_MIN} min` });
  } else {
    const levelled = addXp(20);
    overlays.push({ type: 'focus', text: '+20 XP' });
    if (levelled) overlays.push({ type: 'level', gains: [] });
  }
  save();
}

/* ---------- Views ---------- */

const bar = (pct, cls = '') => `<div class="bar ${cls}"><i style="width:${clamp(pct, 0, 100)}%"></i></div>`;

function vital(label, value, cls) {
  const low = value < 35;
  return `<div class="vital"><div class="row"><span class="label ${low ? 'amber' : ''}">${label}</span><span class="pct">${value}%</span></div>${bar(value, low ? 'amber' : cls)}</div>`;
}

function viewHud() {
  const focusing = S.focusEnd > Date.now();
  if (focusing) {
    const left = Math.max(0, S.focusEnd - Date.now());
    const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
    return `
      <div class="label violet">Focus mode</div>
      <div class="spacer"></div>
      <div class="huge center" id="timer">${pad(m)}:${pad(s)}</div>
      ${vital('MP', mp(), 'violet')}
      <div class="spacer"></div>
      <button data-act="stopfocus" data-fid="focus" class="label">End focus</button>`;
  }
  const ix = S.quests.findIndex(q => !q.done);
  const q = S.quests[ix];
  const current = q
    ? `<button data-act="log" data-ix="${ix}" data-fid="current" class="quest">
         <span class="label clip">${esc(q.name)}</span>
         <span class="prog">${bar(q.progress / q.target * 100)}<span>${fmt(q.progress)} / ${fmt(q.target)}</span></span>
       </button>`
    : `<div class="label green">All quests clear. Rest counts too.</div>`;
  return `
    <div class="vital">
      <div class="row"><span class="lv">LV ${S.level}</span><span class="pct violet" style="color:var(--violet)">${Math.round(S.xp / xpNeed(S.level) * 100)}%</span></div>
      ${bar(S.xp / xpNeed(S.level) * 100, 'violet')}
    </div>
    ${vital('HP', hp(), '')}
    ${vital('MP', mp(), '')}
    <div class="spacer"></div>
    ${current}
    <button data-act="focus" data-fid="focus" class="label violet">Start focus ${FOCUS_MIN} min</button>`;
}

function viewStatus() {
  const low = lowestStat();
  const cells = STATS.map(s => `
    <div class="stat ${s === low ? 'low' : ''}">
      <span class="label">${s}</span>
      <span class="num"><span class="big">${S.stats[s]}</span><span class="gain">${S.gains[s] ? '↑' + S.gains[s] : ''}</span></span>
    </div>`).join('');
  return `<div class="frame">
    <div class="row"><span class="title">Status</span><span class="badge violet">Rank ${rank()}</span></div>
    <div class="row rule"><span class="label white">Player</span><span class="label">LV ${S.level}</span></div>
    <div class="stats">${cells}</div>
  </div>`;
}

function viewQuests() {
  const rows = S.quests.map((q, i) => `
    <button data-act="log" data-ix="${i}" data-fid="q${i}" class="quest ${q.done ? 'done' : ''}" ${q.done ? 'aria-disabled="true"' : ''}>
      <span class="row"><span class="label clip grow"><i class="check"></i>${esc(q.name)}</span><span class="label xp">+${q.xp} XP</span></span>
      <span class="prog">${bar(q.progress / q.target * 100, q.done ? 'green' : '')}<span>${fmt(q.progress)} / ${fmt(q.target)}</span></span>
    </button>`).join('');
  return `<div class="frame">
    <div class="row rule"><span class="title">Daily quests</span>${S.low ? '<span class="label amber">Light day</span>' : ''}</div>
    ${rows || '<div class="label">Check in to receive quests.</div>'}
    <div class="spacer"></div>
    <div class="row"><span class="label">Streak</span><span class="label white">${S.streak} ${S.streak === 1 ? 'day' : 'days'}</span></div>
  </div>`;
}

function radar() {
  const cx = 200, cy = 170, R = 120;
  const max = Math.max(40, Math.ceil(Math.max(...STATS.map(s => S.stats[s])) / 20) * 20);
  const pt = (i, v) => {
    const a = -Math.PI / 2 + i * Math.PI / 3;
    const r = R * v / max;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  };
  const poly = vals => vals.map((v, i) => pt(i, v).map(n => n.toFixed(1)).join(',')).join(' ');
  const grid = [0.5, 1].map(f => `<polygon points="${poly(STATS.map(() => max * f))}" fill="none" stroke="rgba(61,216,255,0.3)" stroke-width="1"/>`).join('');
  const prev = S.week.prev ? `<polygon points="${poly(STATS.map(s => S.week.prev[s]))}" fill="none" stroke="#8b7cff" stroke-width="2" stroke-dasharray="6 6"/>` : '';
  const labels = STATS.map((s, i) => {
    const [x, y] = pt(i, max * 1.28);
    return `<text x="${x.toFixed(1)}" y="${(y + 8).toFixed(1)}" text-anchor="middle">${s}</text>`;
  }).join('');
  return `<svg viewBox="0 0 400 340" style="flex:1;min-height:0" role="img" aria-label="Stat radar">
    ${grid}${prev}
    <polygon points="${poly(STATS.map(s => S.stats[s]))}" fill="none" stroke="#3dd8ff" stroke-width="3"/>
    ${labels}</svg>`;
}

function viewWeek() {
  return `<div class="frame">
    <div class="title rule">Weekly review</div>
    ${radar()}
    <div class="row"><span class="label violet">Rank ${rank()}</span><span class="label white">Focus this week: ${lowestStat()}</span></div>
  </div>`;
}

function viewMain() {
  const m = S.main;
  const pct = Math.round(m.done / m.total * 100);
  const segs = Array.from({ length: m.total }, (_, i) => `<i class="${i < m.done ? 'on' : ''}"></i>`).join('');
  const done = m.done >= m.total;
  return `<div class="frame">
    <div class="title rule">Main quest</div>
    ${editing
      ? `<input id="goal" data-fid="goal" class="label" type="text" maxlength="40" value="${esc(m.title)}" aria-label="Main quest">`
      : `<div class="label white">${esc(m.title)}</div>`}
    <div class="big">${pct}%</div>
    <div class="segs">${segs}</div>
    <div class="small">${done ? 'Complete' : `Milestone ${m.done + 1} of ${m.total}`}</div>
    <div class="spacer"></div>
    <button data-act="milestone" data-fid="ms" class="label">${done ? 'Start a new main quest' : 'Milestone done  +100 XP'}</button>
    <button data-act="edit" data-fid="edit" class="label">Rename quest</button>
  </div>`;
}

const VIEWS = { hud: viewHud, status: viewStatus, quests: viewQuests, week: viewWeek, main: viewMain };

function viewOverlay(o) {
  if (o.type === 'checkin') {
    return `<div class="frame"><div class="title rule">Morning check-in</div>
      <div class="label white">Sleep last night?</div>
      ${SLEEP.map((s, i) => `<button data-act="checkin" data-ix="${i}" class="label">${s.label}</button>`).join('')}</div>`;
  }
  if (o.type === 'recovery') {
    return `<div class="frame amber"><div class="title amber rule" style="text-shadow:none">Low energy</div>
      <div class="label white">HP ${hp()}%. Slept ${SLEEP[S.sleep].label}.</div>
      <div class="label amber">Today's quests are lighter. Recovery quest added.</div>
      <button data-act="ok" class="label amber">Understood</button></div>`;
  }
  if (o.type === 'quest') {
    return `<div class="frame green notice"><div class="label green">Quest complete</div>
      <div class="big">${esc(o.name)}</div>
      <div class="label"><span class="violet">+${o.xp} XP</span> &nbsp; ${o.stat} +1</div>
      ${bar(S.xp / xpNeed(S.level) * 100, 'violet')}
      <button data-act="ok" class="label">Continue</button></div>`;
  }
  if (o.type === 'level') {
    return `<div class="frame notice"><div class="label violet">Level up</div>
      <div class="rays"><div class="huge">LEVEL ${S.level}</div></div>
      ${o.gains.length ? `<div class="label green">${o.gains.map(s => s + ' +1').join(' &nbsp; ')}</div>` : ''}
      <div class="label violet">Rank ${rank()}</div>
      <button data-act="ok" class="label">Continue</button></div>`;
  }
  if (o.type === 'focus') {
    return `<div class="frame violet notice"><div class="label violet">Focus complete</div>
      <div class="big">${FOCUS_MIN} min</div>
      <div class="label green">${esc(o.text)}</div>
      <div class="label white">Take a short break.</div>
      <button data-act="ok" class="label">Continue</button></div>`;
  }
  if (o.type === 'back') {
    return `<div class="frame"><div class="title rule">Welcome back</div>
      <div class="label white">${o.days} ${o.days === 1 ? 'day' : 'days'} away. No penalty.</div>
      <div class="label">${o.kept ? 'Streak kept' : 'Streak eased'}: ${S.streak} ${S.streak === 1 ? 'day' : 'days'}</div>
      <button data-act="ok" class="label">Continue</button></div>`;
  }
  return '';
}

/* ---------- Render ---------- */

const $screen = document.getElementById('screen');
const $overlay = document.getElementById('overlay');
const $dots = document.getElementById('dots');

function render(focusId) {
  const keep = focusId || lastFid;
  $screen.innerHTML = VIEWS[SCREENS[screenIx]]();
  $dots.innerHTML = SCREENS.map((_, i) => `<i class="${i === screenIx ? 'on' : ''}"></i>`).join('');
  const o = overlays[0];
  if (o) {
    $overlay.innerHTML = viewOverlay(o);
    $overlay.hidden = false;
    $screen.inert = true;
    const first = $overlay.querySelector('button');
    if (first) first.focus();
  } else {
    $overlay.hidden = true;
    $overlay.innerHTML = '';
    $screen.inert = false;
    const target = (keep && $screen.querySelector(`[data-fid="${keep}"]`)) || $screen.querySelector('button, input');
    if (target) target.focus();
  }
}

// Remember which control had focus so it survives re-renders and overlays.
let lastFid = null;
document.addEventListener('focusin', e => {
  if (e.target.dataset && e.target.dataset.fid) lastFid = e.target.dataset.fid;
});

function go(delta) {
  editing = false;
  lastFid = null;
  screenIx = (screenIx + delta + SCREENS.length) % SCREENS.length;
  render();
}

/* ---------- Input ---------- */

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const ix = Number(el.dataset.ix);
  switch (el.dataset.act) {
    case 'log': logQuest(ix); break;
    case 'focus': startFocus(); break;
    case 'stopfocus': stopFocus(); break;
    case 'checkin': overlays.shift(); checkin(ix); break;
    case 'ok': overlays.shift(); break;
    case 'edit': editing = true; render('goal'); return;
    case 'milestone': {
      const m = S.main;
      if (m.done >= m.total) { S.main = { title: 'Set your main quest', done: 0, total: 5 }; }
      else { m.done += 1; if (addXp(100)) overlays.push({ type: 'level', gains: [] }); }
      save();
      break;
    }
  }
  render();
});

document.addEventListener('change', e => {
  if (e.target.id !== 'goal') return;
  const v = e.target.value.trim();
  if (v) S.main.title = v;
  editing = false;
  save();
  render('edit');
});

document.addEventListener('keydown', e => {
  const typing = e.target.matches && e.target.matches('input, textarea');
  if (typing) {
    if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } // or Enter re-activates the next focused button
    return; // let the caret keys work
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault(); // every screen stacks vertically, so left/right always turn the page
    if (!overlays.length) go(e.key === 'ArrowRight' ? 1 : -1);
    return;
  }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    // The glasses move focus themselves (spatial navigation). This only steps in
    // when the browser did not, e.g. desktop Chrome without that feature.
    const controls = () => [...(overlays.length ? $overlay : $screen).querySelectorAll('button, input')];
    const i = controls().indexOf(document.activeElement);
    const dir = e.key === 'ArrowDown' ? 1 : -1;
    setTimeout(() => {
      const list = controls();
      if (list.indexOf(document.activeElement) !== i) return; // the browser already moved it
      const next = i === -1 ? list[0] : list[i + dir];
      if (next) next.focus();
    }, 0);
  }
});

document.addEventListener('focusout', e => {
  if (e.target.id === 'goal' && editing) { editing = false; setTimeout(() => render('edit'), 0); }
});

/* ---------- Clock ---------- */

function tick() {
  const before = S.day;
  rollDay();
  if (S.focusEnd && Date.now() >= S.focusEnd) { finishFocus(); render(); return; }
  if (S.day !== before) { render(); return; }
  if (overlays.length || editing) return;
  if (S.focusEnd && SCREENS[screenIx] === 'hud') {
    const t = document.getElementById('timer');
    const left = Math.max(0, S.focusEnd - Date.now());
    if (t) t.textContent = `${pad(Math.floor(left / 60000))}:${pad(Math.floor((left % 60000) / 1000))}`;
  }
}

rollDay();
if (S.sleep === null && !overlays.some(o => o.type === 'checkin')) overlays.push({ type: 'checkin' });
render();
setInterval(tick, 1000);
setInterval(() => { if (!overlays.length && !editing && !S.focusEnd) render(); }, 60000); // refresh MP drain
document.addEventListener('visibilitychange', () => { if (!document.hidden) { tick(); if (!editing) render(); } });
