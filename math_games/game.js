// Math Sprint – game logic and Firebase storage.
// Firebase SDK pinned to one version so the page never changes unexpectedly.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut }
  from "https://www.gstatic.com/firebasejs/13.5.0/firebase-auth.js";
import { getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc,
         query, orderBy, limit, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/13.5.0/firebase-firestore.js";

// 1) Paste the config from Firebase console → Project settings → Your apps → Web app.
//    This config is meant to be public. Security comes from firestore.rules.


const firebaseConfig = {
  apiKey: "AIzaSyCmFn5NarPjJmss9YoqxfPhToqabBlt8x4",
  authDomain: "math-6-game.firebaseapp.com",
  projectId: "math-6-game",
  storageBucket: "math-6-game.firebasestorage.app",
  messagingSenderId: "586742333575",
  appId: "1:586742333575:web:212b41afb0e0c961d7f822"
};

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);
const SCREENS = ["login", "players", "menu", "game", "result"];
function show(name) { for (const s of SCREENS) $("screen-" + s).hidden = s !== name; }
function say(text, isError = false) { $("msg").textContent = text; $("msg").className = isError ? "error" : ""; }

function dbError(err) {
  console.error(err);
  if (err?.code === "permission-denied") return "The database refused this request. Try logging out and in again.";
  if (err?.code === "unavailable") return "No connection to the database. Check your internet.";
  return "Something went wrong. Please try again.";
}

function fmtDate(ts) {
  return ts?.toDate ? ts.toDate().toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
}

// Builds a table with textContent only, so nicknames can never inject HTML.
function fillTable(table, headers, rows) {
  table.replaceChildren();
  if (!rows.length) {
    const td = table.insertRow().insertCell();
    td.textContent = "No games yet.";
    td.className = "hint";
    return;
  }
  const head = table.createTHead().insertRow();
  for (const h of headers) { const th = document.createElement("th"); th.textContent = h; head.append(th); }
  const body = table.createTBody();
  for (const r of rows) { const tr = body.insertRow(); for (const c of r) tr.insertCell().textContent = String(c); }
}

if (firebaseConfig.apiKey.startsWith("PASTE")) {
  say("Setup needed: paste your Firebase config into game.js.", true);
  throw new Error("Firebase config missing");
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// ---------- games and scoring ----------
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

// difficulty = point multiplier; fast = seconds for full speed bonus; limit = seconds where bonus reaches 0
const GAMES = {
  add: { name: "Addition", make() {
    const a = rnd(2, 99), b = rnd(2, 99);
    return { text: `${a} + ${b}`, answer: a + b, difficulty: (a % 10) + (b % 10) >= 10 ? 1.3 : 1.0, fast: 3, limit: 10 };
  } },
  sub: { name: "Subtraction", make() {
    const a = rnd(11, 99), b = rnd(2, a - 1);
    return { text: `${a} − ${b}`, answer: a - b, difficulty: (a % 10) < (b % 10) ? 1.3 : 1.0, fast: 3, limit: 10 };
  } },
  mul: { name: "Multiplication", make() {
    const a = rnd(2, 12), b = rnd(2, 12);
    return { text: `${a} × ${b}`, answer: a * b, difficulty: a > 9 || b > 9 ? 1.5 : 1.2, fast: 2.5, limit: 9 };
  } },
  div: { name: "Division", make() {
    const b = rnd(2, 12), q = rnd(2, 12);
    return { text: `${b * q} ÷ ${b}`, answer: q, difficulty: b > 9 || q > 9 ? 1.6 : 1.3, fast: 3, limit: 10 };
  } },
  mix: { name: "Mixed", make() { return GAMES[["add", "sub", "mul", "div"][rnd(0, 3)]].make(); } },
  // The multiplication table as division. Answered with a 1–10 keypad.
  // Divisors 2–9 (no : 1, no : 10); answers 2–10 (answer 1 would be a number divided by itself).
  div_2: { name: "Division - 6 klasse", keypad: true, wrongMs: 3000, make() {
    const b = rnd(2, 9), q = rnd(2, 10);
    return { text: `${b * q} : ${b}`, answer: q, difficulty: b > 5 || q > 5 ? 1.3 : 1.1, fast: 3, limit: 10 };
  } },
  // Matching board: 8 tiles = 4 pairs with equal value (fraction, decimal, percent).
  frac: { name: "Fractions", board: true, wrongMs: 600, makeBoard() {
    return pick(FRAC_VALUES, 4).map(makePair);   // 4 different values, so every tile has exactly one partner
  } },
};

// ---------- fractions game ----------
// Values that convert cleanly, plus thirds (0.333 / 0.667). Stored reduced as [numerator, denominator].
const FRAC_VALUES = [
  [1, 2], [1, 4], [3, 4], [1, 5], [2, 5], [3, 5], [4, 5],
  [1, 10], [3, 10], [7, 10], [9, 10], [1, 8], [3, 8], [5, 8], [7, 8],
  [1, 20], [3, 20], [1, 25], [1, 100], [1, 3], [2, 3],
];
// Harder denominators give more points.
const FRAC_DIFF = { 2: 1.0, 4: 1.0, 10: 1.0, 5: 1.1, 100: 1.1, 20: 1.2, 25: 1.2, 3: 1.3, 8: 1.4 };

function pick(list, k) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = rnd(0, i); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, k);
}

const decStr = (n, d) => String(Number((n / d).toFixed(3)));          // 0.75, 0.375, 0.333, 0.667
const pctStr = (n, d) => `${Number((100 * n / d).toFixed(1))} %`;     // 75 %, 37.5 %, 5 %

// A tile is { kind: "frac", n, d } or { kind: "dec" | "pct", s }. Every tile also knows its value [n, d].
function tileText(t) { return t.kind === "frac" ? `${t.n}/${t.d}` : t.s; }

function makePair([n, d]) {
  const fr = { kind: "frac", n, d }, dec = { kind: "dec", s: decStr(n, d) }, pct = { kind: "pct", s: pctStr(n, d) };
  const thirds = d === 3;
  // Equivalent fraction: 3/4 ↔ 6/8, 1/20 ↔ 5/100
  const ks = [2, 3, 4].filter((k) => d * k <= 24);
  if (100 % d === 0 && d >= 10 && d < 100) ks.push(100 / d);
  const types = ["dec", "dec", "pct", "pct", "eq", "decpct"]
    .filter((t) => !(thirds && (t === "pct" || t === "decpct")))   // 33.3 % isn't exact, so thirds use decimals
    .filter((t) => t !== "eq" || ks.length);
  const type = types[rnd(0, types.length - 1)];
  let a = fr, b;
  if (type === "dec") b = dec;
  else if (type === "pct") b = pct;
  else if (type === "decpct") { a = dec; b = pct; }
  else { const k = ks[rnd(0, ks.length - 1)]; b = { kind: "frac", n: n * k, d: d * k }; }
  const value = [n, d];
  return { tiles: [{ ...a, value }, { ...b, value }],
           difficulty: (FRAC_DIFF[d] ?? 1.2) + (type === "eq" ? 0.1 : 0), fast: 3, limit: 12 };
}

// "3/4 = 0.75" or "40 % = 2/5": used to explain a wrong pair.
function explainTile(t) {
  const [n, d] = t.value;
  return t.kind === "frac" ? `${tileText(t)} = ${decStr(n, d)}` : `${t.s} = ${n}/${d}`;
}

function points(q, seconds, streak) {
  const speed = Math.min(1, Math.max(0, (q.limit - seconds) / (q.limit - q.fast)));
  const combo = 1 + 0.1 * Math.min(streak, 5); // up to 1.5x for 5 correct in a row
  return Math.round(100 * q.difficulty * (0.5 + 0.5 * speed) * combo);
}

// ---------- login ----------
let player = null;   // { id, nickname }
let st = null;       // state of the running round

onAuthStateChanged(auth, (user) => {
  $("logoutBtn").hidden = !user;
  if (user) loadPlayers();
  else { player = null; $("who").textContent = ""; show("login"); }
});

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  say("");
  const btn = e.submitter ?? e.target.querySelector("button"); btn.disabled = true;
  try {
    await signInWithEmailAndPassword(auth, $("email").value.trim(), $("password").value);
    $("password").value = "";
  } catch {
    say("Login failed. Check the password.", true);
  } finally { btn.disabled = false; }
});

$("logoutBtn").addEventListener("click", () => { if (st && !st.ended) stopRound(); signOut(auth); });

// ---------- players ----------
const NICK_RE = /^[\p{L}\p{N}_ -]{2,20}$/u;

async function loadPlayers() {
  show("players"); say("");
  player = null; $("who").textContent = "";
  const list = $("playerList");
  list.replaceChildren();
  try {
    const snap = await getDocs(collection(db, "players"));
    const names = snap.docs.map((d) => d.data().nickname)
      .filter((n) => typeof n === "string")
      .sort((a, b) => a.localeCompare(b));
    if (!names.length) list.textContent = "No players yet. Add the first one below.";
    for (const n of names) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "chip"; b.textContent = n;
      b.addEventListener("click", () => choosePlayer(n));
      list.append(b);
    }
  } catch (err) { say(dbError(err), true); }
  $("nick").focus();
}

$("nickForm").addEventListener("submit", (e) => { e.preventDefault(); choosePlayer($("nick").value); });

async function choosePlayer(raw) {
  const nickname = raw.trim().replace(/\s+/g, " ");
  if (!NICK_RE.test(nickname) || /^__.*__$/.test(nickname)) {
    say("Nickname: 2–20 letters, digits, spaces, - or _.", true);
    return;
  }
  const id = nickname.toLowerCase();   // "Anna" and "anna" are the same player
  const ref = doc(db, "players", id);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      player = { id, nickname: snap.data().nickname };
    } else {
      await setDoc(ref, { nickname, createdAt: serverTimestamp() });
      player = { id, nickname };
    }
    $("nick").value = "";
    openMenu();
  } catch (err) { say(dbError(err), true); }
}

$("switchPlayer").addEventListener("click", loadPlayers);

// ---------- menu and history ----------
for (const [key, g] of Object.entries(GAMES)) {
  const b = document.createElement("button");
  b.type = "button"; b.textContent = g.name;
  b.addEventListener("click", () => startGame(key));
  $("gameButtons").append(b);
}

function openMenu() {
  show("menu"); say("");
  $("menuNick").textContent = player.nickname;
  $("who").textContent = player.nickname;
  loadHistory();
}

async function loadHistory() {
  try {
    const q = query(collection(db, "players", player.id, "results"), orderBy("createdAt", "desc"), limit(200));
    const rows = (await getDocs(q)).docs.map((d) => d.data());
    const best = {};
    for (const r of rows) if (!best[r.game] || r.score > best[r.game].score) best[r.game] = r;
    fillTable($("bestTable"), ["Game", "Best", "Date"],
      Object.keys(GAMES).filter((g) => best[g]).map((g) => [GAMES[g].name, best[g].score, fmtDate(best[g].createdAt)]));
    fillTable($("recentTable"), ["Date", "Game", "Score", "Correct"],
      rows.slice(0, 10).map((r) => [fmtDate(r.createdAt), GAMES[r.game]?.name ?? r.game, r.score, `${r.correct}/${r.total}`]));
  } catch (err) { say(dbError(err), true); }
}

// ---------- the round ----------
const ROUND_MS = 60_000;

// Keypad 1–10 (3 columns, 10 alone in the last row). One tap = one answer.
for (let n = 1; n <= 10; n++) {
  const b = document.createElement("button");
  b.type = "button"; b.textContent = n; b.dataset.n = n;
  if (n === 10) b.className = "ten";
  b.addEventListener("click", () => { if (st && !st.locked && !st.ended) submit(n); });
  $("keypad").append(b);
}

function setKeypadLocked(locked, right = null) {
  $("keypad").classList.toggle("locked", locked);
  for (const b of $("keypad").children) b.classList.toggle("right", Number(b.dataset.n) === right);
}

function startGame(key) {
  st = { key, score: 0, correct: 0, total: 0, streak: 0, q: null, qStart: 0, locked: true, ended: false,
         endAt: performance.now() + ROUND_MS, timer: null, pause: null, mistakes: [] };
  const g = GAMES[key];
  $("keypad").hidden = !g.keypad;
  $("board").hidden = !g.board;
  $("question").hidden = !!g.board;
  $("answer").hidden = !!(g.keypad || g.board);
  $("typeHint").hidden = !!(g.keypad || g.board);
  show("game"); say("");
  $("score").textContent = "0"; $("streakInfo").textContent = "";
  nextQuestion();
  st.timer = setInterval(tick, 200);
  tick();
}

function tick() {
  const left = Math.max(0, st.endAt - performance.now());
  $("timeLeft").textContent = Math.ceil(left / 1000);
  if (left <= 0) endGame();
}

function nextQuestion() {
  if (!st || st.ended) return;
  if (GAMES[st.key].board) { newBoard(); return; }
  st.q = GAMES[st.key].make();
  st.qStart = performance.now();
  st.locked = false;
  $("question").textContent = `${st.q.text} = ?`;
  if (GAMES[st.key].keypad) {
    setKeypadLocked(false);
  } else {
    const a = $("answer");
    a.value = ""; a.readOnly = false; a.focus();
  }
  $("feedback").textContent = ""; $("feedback").className = "";
}

function feedback(text, cls) { $("feedback").textContent = text; $("feedback").className = cls; }

$("answer").addEventListener("input", () => {
  const a = $("answer");
  a.value = a.value.replace(/\D/g, "").slice(0, 6);   // digits only
  if (st && !st.locked && a.value !== "" && Number(a.value) === st.q.answer) submit();
});

$("answer").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  if (st && !st.locked && $("answer").value !== "") submit();
});

function submit(given = Number($("answer").value)) {
  const seconds = (performance.now() - st.qStart) / 1000;
  const game = GAMES[st.key];
  st.locked = true; st.total++;
  $("answer").readOnly = true;
  if (game.keypad) setKeypadLocked(true, given === st.q.answer ? null : st.q.answer);
  if (given === st.q.answer) {
    const p = points(st.q, seconds, st.streak);
    st.score += p; st.correct++; st.streak++;
    $("score").textContent = st.score;
    feedback(`+${p}`, "good");
    st.pause = setTimeout(nextQuestion, 200);
  } else {
    st.streak = 0;
    st.mistakes.push({ text: st.q.text, answer: st.q.answer, given });
    feedback(`${st.q.text} = ${st.q.answer}`, "bad");   // costs time and teaches
    st.pause = setTimeout(nextQuestion, game.wrongMs ?? 1500);
  }
  $("streakInfo").textContent = st.streak >= 2 ? `Streak ×${st.streak}` : "";
}

// ---------- matching board (fractions) ----------
function tileNode(t) {
  if (t.kind !== "frac") return document.createTextNode(t.s);
  const f = document.createElement("span"); f.className = "fr";
  const top = document.createElement("span"); top.textContent = t.n;
  const bot = document.createElement("span"); bot.textContent = t.d;
  f.append(top, bot);
  return f;
}

function newBoard() {
  st.pairs = GAMES[st.key].makeBoard();
  st.tiles = pick(st.pairs.flatMap((p, i) => p.tiles.map((t) => ({ ...t, pair: i, done: false }))), 8);
  st.sel = null; st.left = st.pairs.length;
  const board = $("board"); board.replaceChildren();
  for (const t of st.tiles) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "tile"; b.setAttribute("aria-label", tileText(t));
    b.append(tileNode(t));
    b.addEventListener("click", () => tapTile(t));
    t.el = b;
    board.append(b);
  }
  st.qStart = performance.now();
  st.locked = false;
  feedback("", "");
}

function tapTile(t) {
  if (!st || st.ended || st.locked || t.done) return;
  if (st.sel === t) { t.el.classList.remove("sel"); st.sel = null; return; }   // tap again = unselect
  if (!st.sel) { st.sel = t; t.el.classList.add("sel"); return; }
  const a = st.sel;
  st.sel = null; a.el.classList.remove("sel");
  st.total++;
  if (a.pair === t.pair) {
    const now = performance.now();
    const p = points(st.pairs[t.pair], (now - st.qStart) / 1000, st.streak);
    st.score += p; st.correct++; st.streak++;
    st.qStart = now;                      // time for the next pair starts now
    $("score").textContent = st.score;
    feedback(`+${p}`, "good");
    for (const x of [a, t]) { x.done = true; x.el.classList.add("ok"); x.el.disabled = true; }
    if (--st.left === 0) { st.locked = true; st.pause = setTimeout(nextQuestion, 450); }
  } else {
    st.streak = 0;
    const note = `${tileText(a)} ≠ ${tileText(t)}  (${explainTile(a)}, ${explainTile(t)})`;
    st.mistakes.push({ text: note, note });
    feedback(`${tileText(a)} ≠ ${tileText(t)}`, "bad");
    for (const x of [a, t]) x.el.classList.add("bad");
    st.locked = true;
    st.pause = setTimeout(() => {
      for (const x of [a, t]) x.el.classList.remove("bad");
      if (!st.ended) st.locked = false;
    }, GAMES[st.key].wrongMs);
  }
  $("streakInfo").textContent = st.streak >= 2 ? `Streak ×${st.streak}` : "";
}

function stopRound() {
  st.ended = true;
  clearInterval(st.timer); clearTimeout(st.pause);
  $("answer").blur();
}

// ---------- result screen ----------
const fmt = (n) => n.toLocaleString();
function ordinal(n) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th");
  return n + s;
}
const rankName = (n) => (n === 1 ? "Best" : ordinal(n));
const rankColor = (n) => ["#b7791f", "#667085", "#a0522d"][n - 1] ?? "#98a2b3";   // gold, silver, bronze

let countTok = 0;
function countUp(el, target, ms = 1000) {
  const tok = ++countTok, t0 = performance.now();
  const step = (t) => {
    if (tok !== countTok) return;
    const k = Math.min(1, (t - t0) / ms);
    el.textContent = fmt(Math.round(target * (1 - (1 - k) ** 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function showRating(r) {
  const pct = r.total ? r.correct / r.total : 0;
  const [stars, word] = pct >= 0.9 ? [3, "Excellent!"] : pct >= 0.75 ? [2, "Great!"] : pct >= 0.5 ? [1, "Good!"] : [0, "Keep practising!"];
  const el = $("rating"); el.replaceChildren();
  for (let i = 0; i < 3; i++) {
    const s = document.createElement("span");
    s.className = i < stars ? "s" : "s off"; s.textContent = "★";
    s.style.animationDelay = `${1 + i * 0.25}s`;
    el.append(s);
  }
  const w = document.createElement("span");
  w.className = "word"; w.textContent = word; w.style.animationDelay = "1.8s";
  el.append(w);
}

function showReview(mistakes) {
  const box = $("review"); box.replaceChildren();
  const seen = new Set();
  const list = mistakes.filter((m) => !seen.has(m.text) && seen.add(m.text)).slice(0, 10);
  if (!list.length) return;
  const head = document.createElement("p"); head.innerHTML = "<b>Review mistakes:</b>";
  box.append(head);
  for (const m of list) {
    const p = document.createElement("p");
    p.textContent = m.note ?? `${m.text} = ${m.answer}  (you wrote ${m.given})`;
    box.append(p);
  }
}

function starBurst() {
  const box = $("stars"); box.replaceChildren();
  for (let i = 0; i < 28; i++) {
    const s = document.createElement("span");
    const angle = Math.random() * 2 * Math.PI, dist = 120 + Math.random() * 220;
    s.textContent = "★";
    s.style.fontSize = `${18 + Math.random() * 26}px`;
    s.style.setProperty("--dx", `${Math.cos(angle) * dist}px`);
    s.style.setProperty("--dy", `${Math.sin(angle) * dist}px`);
    s.style.setProperty("--r", `${Math.round(Math.random() * 720 - 360)}deg`);
    s.style.animationDelay = `${Math.random() * 0.4}s`;
    box.append(s);
  }
  setTimeout(() => box.replaceChildren(), 2600);
}

// Previous results of this player in one game, oldest first.
async function loadPast(game) {
  const q = query(collection(db, "players", player.id, "results"), orderBy("createdAt", "desc"), limit(200));
  return (await getDocs(q)).docs.map((d) => d.data()).filter((r) => r.game === game).reverse();
}

const SVG = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs, parent) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.append(e);
  return e;
}
function svgText(x, y, str, attrs, parent) {
  const t = svgEl("text", { x, y, "text-anchor": "middle", ...attrs }, parent);
  t.textContent = str;
  return t;
}

// Bar chart of up to 10 games; every bar is labelled with its rank among ALL results in that game.
function drawChart(bars, allScores) {
  const W = 500, H = 230, base = 170, top = 30, slot = 48;
  const max = Math.max(1, ...bars.map((b) => b.score));
  const x0 = (W - slot * bars.length) / 2;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Your last games" });
  svgEl("line", { x1: 10, x2: W - 10, y1: base, y2: base, stroke: "#cfd4dc" }, svg);
  bars.forEach((b, i) => {
    const rank = 1 + allScores.filter((s) => s > b.score).length;
    const h = Math.max(2, (b.score / max) * (base - top));
    const cx = x0 + slot * i + slot / 2, d = 0.15 + i * 0.08;
    const bar = svgEl("rect", { x: cx - 15, y: base - h, width: 30, height: h, rx: 4,
      fill: b.current ? "#3b5bdb" : "#b8c2e0", class: b.current ? "bar now" : "bar" }, svg);
    bar.style.animationDelay = b.current ? `${d}s, ${d + 0.8}s` : `${d}s`;
    const lbls = [
      svgText(cx, base - h - 6, fmt(b.score), { "font-size": 11, fill: "#1d2433" }, svg),
      svgText(cx, base + 18, rankName(rank), { "font-size": 13, "font-weight": 700, fill: rankColor(rank) }, svg),
      svgText(cx, base + 34, b.current ? "now" : (b.createdAt?.toDate?.().toLocaleDateString(undefined, { day: "numeric", month: "short" }) ?? ""),
        { "font-size": 10, fill: b.current ? "#3b5bdb" : "#667085", "font-weight": b.current ? 700 : 400 }, svg),
    ];
    for (const l of lbls) { l.classList.add("lbl"); l.style.animationDelay = `${d + 0.5}s`; }
  });
  $("chart").replaceChildren(svg);
}

function showComparison(r, past) {
  const scores = past.map((p) => p.score).filter((s) => typeof s === "number");
  const all = [...scores, r.score];
  const prevBest = scores.length ? Math.max(...scores) : null;
  const rank = 1 + scores.filter((s) => s > r.score).length;
  const msg = $("bestMsg");
  const isBest = prevBest === null || r.score > prevBest;
  msg.className = isBest ? "best new" : "best";
  msg.textContent = prevBest === null ? "🏆 Your first result in this game!"
    : isBest ? `🏆 New personal best! (was ${fmt(prevBest)})`
    : `Your ${ordinal(rank)} best result. Personal best: ${fmt(prevBest)}`;

  const bars = [...past.slice(-9), { score: r.score, current: true }];
  drawChart(bars, all);
  $("chartNote").textContent = `Rank among all your ${all.length} ${GAMES[r.key].name} games.`;
  $("chartBox").hidden = false;
  if (isBest) setTimeout(() => { if (st === r && !$("screen-result").hidden) starBurst(); }, 1100);
}

async function endGame() {
  if (st.ended) return;
  stopRound();
  const r = st;
  show("result");
  $("finalScore").textContent = "0";
  countUp($("finalScore"), r.score);
  showRating(r);
  $("perAnswer").textContent = r.correct ? `${r.correct} × ~${fmt(Math.round(r.score / r.correct))}` : "0";
  $("correctPoints").textContent = fmt(r.score);
  $("finalStats").textContent = `${r.correct} correct of ${r.total}` + (r.total ? ` · ${Math.round(100 * r.correct / r.total)} %` : "");
  $("bestMsg").textContent = ""; $("bestMsg").className = "best";
  showReview(r.mistakes);
  $("chartBox").hidden = true;
  if (r.total === 0) { $("saveStatus").textContent = "Nothing to save."; return; }

  $("saveStatus").textContent = "Saving…";
  let past = null;
  try { past = await loadPast(r.key); }      // read before saving, so the list doesn't contain this game
  catch (err) { console.error(err); }
  try {
    await addDoc(collection(db, "players", player.id, "results"), {
      game: r.key, score: r.score, correct: r.correct, total: r.total,
      durationMs: ROUND_MS, createdAt: serverTimestamp(),
    });
    $("saveStatus").textContent = "Saved.";
  } catch (err) { $("saveStatus").textContent = "Couldn't save: " + dbError(err); }
  if (past && st === r) showComparison(r, past);
}

function leaveResult() { countTok++; $("stars").replaceChildren(); }
$("againBtn").addEventListener("click", () => { leaveResult(); startGame(st.key); });
$("menuBtn").addEventListener("click", () => { leaveResult(); openMenu(); });
