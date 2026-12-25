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
};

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
         endAt: performance.now() + ROUND_MS, timer: null, pause: null };
  const pad = !!GAMES[key].keypad;
  $("keypad").hidden = !pad;
  $("answer").hidden = pad;
  $("typeHint").hidden = pad;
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
    feedback(`${st.q.text} = ${st.q.answer}`, "bad");   // costs time and teaches
    st.pause = setTimeout(nextQuestion, game.wrongMs ?? 1500);
  }
  $("streakInfo").textContent = st.streak >= 2 ? `Streak ×${st.streak}` : "";
}

function stopRound() {
  st.ended = true;
  clearInterval(st.timer); clearTimeout(st.pause);
  $("answer").blur();
}

async function endGame() {
  if (st.ended) return;
  stopRound();
  const r = st;
  show("result");
  $("finalScore").textContent = r.score;
  $("finalStats").textContent = `${GAMES[r.key].name}: ${r.correct} correct out of ${r.total}`;
  if (r.total === 0) { $("saveStatus").textContent = "Nothing to save."; return; }
  $("saveStatus").textContent = "Saving…";
  try {
    await addDoc(collection(db, "players", player.id, "results"), {
      game: r.key, score: r.score, correct: r.correct, total: r.total,
      durationMs: ROUND_MS, createdAt: serverTimestamp(),
    });
    $("saveStatus").textContent = "Saved.";
  } catch (err) { $("saveStatus").textContent = "Couldn't save: " + dbError(err); }
}

$("againBtn").addEventListener("click", () => startGame(st.key));
$("menuBtn").addEventListener("click", openMenu);
