import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where, onSnapshot, arrayUnion
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const configMissing = Object.values(firebaseConfig).some(v => String(v).includes("PASTE"));
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

/* ================= helpers ================= */
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = p => "₹" + (Math.abs(p) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const toEmail = username => username + "@billsplitter.app"; // usernames become fake emails for Firebase Auth
const COLORS = ["#14213d", "#0b8a5f", "#cf3f2e", "#6a4c93", "#1982c4", "#b36b00", "#8a5a44", "#2a9d8f"];
const colorFor = s => COLORS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const avatar = (name, cls = "") => `<span class="avatar ${cls}" style="background:${colorFor(name)}">${esc(name.slice(0, 2).toUpperCase())}</span>`;
const nameOf = (g, uid) => (g.memberNames && g.memberNames[uid]) || "Someone";
const empty = (icon, title, text) => `<div class="empty"><div class="big">${icon}</div><b>${title}</b>${text}</div>`;

// personal expense categories: [key, icon, label, colour]
const CATS = [
  ["food", "🍽️", "Food", "#f5a524"],
  ["travel", "🚌", "Travel", "#1982c4"],
  ["shopping", "🛍️", "Shopping", "#6a4c93"],
  ["bills", "💡", "Bills", "#14213d"],
  ["fun", "🎬", "Fun", "#cf3f2e"],
  ["health", "💊", "Health", "#0b8a5f"],
  ["other", "📦", "Other", "#667085"]
];
const catOf = k => CATS.find(c => c[0] === k) || CATS[CATS.length - 1];
const todayStr = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const thisMonth = () => todayStr().slice(0, 7);
const monthLabel = m => new Date(m + "-01T00:00:00").toLocaleDateString("en-IN", { month: "long", year: "numeric" });
const shiftMonth = (m, n) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(y, mo - 1 + n, 1);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
};

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return [...crypto.getRandomValues(new Uint8Array(6))].map(b => chars[b % chars.length]).join("");
}

function toast(msg, type = "") {
  const t = $("toast");
  t.textContent = msg;
  t.className = "show " + type;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.className = ""; }, 2600);
}

function authError(code) {
  return ({
    "auth/email-already-in-use": "That username is taken. Try another one.",
    "auth/invalid-credential": "Wrong username or password.",
    "auth/invalid-login-credentials": "Wrong username or password.",
    "auth/wrong-password": "Wrong username or password.",
    "auth/user-not-found": "Wrong username or password.",
    "auth/weak-password": "Password must be at least 6 characters.",
    "auth/too-many-requests": "Too many attempts. Wait a minute and try again.",
    "auth/network-request-failed": "No internet connection.",
    "auth/operation-not-allowed": "Turn on Email/Password sign-in in the Firebase console (Authentication)."
  })[code] || "Something went wrong. Try again.";
}

/* ================= state ================= */
let ready = false;
let me = null;               // { uid, username }
let groups = [];             // groups I belong to
let expenses = [];           // expenses of the open group
let currentGroupId = null;
let authMode = "login";
let tab = "balances";
let unsubGroups = null;
let unsubExp = null;
let unsubPersonal = null;
let personal = [];           // my private expenses
let homeTab = "groups";      // "groups", "personal" or "chat"
let groupMessages = [];
let dmChats = [];
let currentChatId = null;
let currentChatUser = null;
let unsubGroupMessages = null;
let unsubDmChats = null;
let unsubDmMessages = null;
let dmMessages = [];
let month = thisMonth();     // month shown in Personal, "YYYY-MM"

/* ================= MONEY MATH (amounts are whole paise) ================= */
function calcBalances(g) {
  const bal = {};
  g.members.forEach(u => { bal[u] = 0; });
  for (const e of expenses) {
    bal[e.payer] = (bal[e.payer] || 0) + e.paise;
    const people = [...e.participants].sort();
    const share = Math.floor(e.paise / people.length);
    let rem = e.paise - share * people.length;
    for (const p of people) bal[p] = (bal[p] || 0) - share - (rem-- > 0 ? 1 : 0);
  }
  return bal; // positive = gets back, negative = owes
}

function calcSettlements(bal) {
  const creditors = [], debtors = [];
  for (const [u, v] of Object.entries(bal)) {
    if (v > 0) creditors.push({ u, v });
    else if (v < 0) debtors.push({ u, v: -v });
  }
  const order = (a, b) => b.v - a.v || a.u.localeCompare(b.u);
  creditors.sort(order);
  debtors.sort(order);
  const out = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].v, creditors[j].v);
    out.push({ from: debtors[i].u, to: creditors[j].u, paise: pay });
    debtors[i].v -= pay;
    creditors[j].v -= pay;
    if (debtors[i].v === 0) i++;
    if (creditors[j].v === 0) j++;
  }
  return out;
}
/* END MONEY MATH */

/* ================= screens ================= */
const $app = $("app");
const currentGroup = () => groups.find(g => g.id === currentGroupId);

function render() {
  if (!ready) return;
  if (!me) return renderAuth();
  const g = currentGroup();
  if (currentGroupId && g) return renderGroup(g);
  if (currentChatId) return renderDirectChat();
  renderHome();
}

function renderAuth() {
  const login = authMode === "login";
  $app.innerHTML = `
    <div class="brand">
      <div class="logo">₹</div>
      <h1>SplitEase</h1>
      <p>Split bills with your friends and see who owes what.</p>
    </div>
    <div class="panel">
      <div class="seg">
        <button class="${login ? "on" : ""}" data-act="authMode" data-mode="login">Log in</button>
        <button class="${login ? "" : "on"}" data-act="authMode" data-mode="signup">Sign up</button>
      </div>
      <form id="authForm">
        <label for="un">Username</label>
        <input id="un" name="username" autocomplete="username" autocapitalize="none" placeholder="for example aman_21" required>
        <label for="pw">Password</label>
        <input id="pw" name="password" type="password" autocomplete="${login ? "current-password" : "new-password"}" placeholder="At least 6 characters" required>
        <div class="err"></div>
        <button class="btn primary" type="submit">${login ? "Log in" : "Create account"}</button>
      </form>
      ${login ? "" : `<p class="note">Remember your password. There is no email, so it cannot be reset.</p>`}
    </div>`;
}

function groupRow(g) {
  const n = g.members.length;
  return `
    <button class="item" data-act="openGroup" data-id="${esc(g.id)}">
      <span class="l">
        <span class="stack">${g.members.slice(0, 3).map(u => avatar(nameOf(g, u), "sm")).join("")}</span>
        <span class="txt"><b>${esc(g.name)}</b><small>${n} ${n === 1 ? "member" : "members"}</small></span>
      </span>
      <span class="chev">›</span>
    </button>`;
}

function groupsView() {
  return `
    <div class="actions">
      <button class="btn primary" data-act="openCreate">Create group</button>
      <button class="btn ghost" data-act="openJoin">Join group</button>
    </div>
    <h2 class="section">Your groups</h2>
    ${groups.length
      ? `<div class="list">${groups.map(groupRow).join("")}</div>`
      : `<div class="list">${empty("👥", "No groups yet", "Create a group, or join one with the code your friend shares.")}</div>`}`;
}

function personalView() {
  const list = personal
    .filter(p => p.date.startsWith(month))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  const total = list.reduce((sum, p) => sum + p.paise, 0);
  const byCat = {};
  list.forEach(p => { byCat[p.category] = (byCat[p.category] || 0) + p.paise; });
  const catRows = Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([k, v]) => {
    const c = catOf(k);
    return `
      <div class="cat">
        <div class="cat-top"><span>${c[1]} ${c[2]}</span><b>${money(v)}</b></div>
        <div class="bar"><span style="width:${Math.max(4, Math.round(v * 100 / total))}%;background:${c[3]}"></span></div>
      </div>`;
  }).join("");
  const rows = list.map(p => {
    const c = catOf(p.category);
    const d = new Date(p.date + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" });
    return `
      <div class="item">
        <span class="l"><span class="ico" style="background:${c[3]}22">${c[1]}</span>
          <span class="txt"><b>${esc(p.desc)}</b><small>${c[2]}, ${d}</small></span></span>
        <span class="right"><span class="amt">${money(p.paise)}</span><br>
          <button class="mini" data-act="delPersonal" data-id="${esc(p.id)}">Delete</button></span>
      </div>`;
  }).join("");
  return `
    <div class="monthbar">
      <button class="link-btn" data-act="monthPrev" aria-label="Previous month">‹</button>
      <b>${monthLabel(month)}</b>
      <button class="link-btn" data-act="monthNext" aria-label="Next month" ${month >= thisMonth() ? "disabled" : ""}>›</button>
    </div>
    <section class="ticket">
      <small>You spent</small>
      <strong>${money(total)}</strong>
      <div class="dash">Private. Only you can see these. ${list.length} ${list.length === 1 ? "entry" : "entries"} this month.</div>
    </section>
    ${total ? `<h3 class="sub">By category</h3><div class="panel cats">${catRows}</div>` : ""}
    <h3 class="sub">Your expenses</h3>
    <div class="list">${rows || empty("👛", "Nothing logged this month", "Tap Add expense to record what you spend.")}</div>
    <button class="fab" data-act="openAddPersonal">＋ Add expense</button>`;
}

function chatListView() {
  const peers = new Map();
  groups.forEach(g => g.members.forEach(uid => {
    if (uid !== me.uid && !peers.has(uid)) peers.set(uid, nameOf(g, uid));
  }));
  const recent = dmChats.map(c => {
    const other = (c.participants || []).find(uid => uid !== me.uid);
    return { ...c, other, otherName: c.participantNames?.[other] || peers.get(other) || "Friend" };
  }).filter(c => c.other);
  const rows = recent.map(c => `
    <button class="item" data-act="openDm" data-uid="${esc(c.other)}" data-name="${esc(c.otherName)}">
      <span class="l">${avatar(c.otherName)}<span class="txt"><b>${esc(c.otherName)}</b><small>${esc(c.lastMessage || "Start a conversation")}</small></span></span>
      <span class="chev">›</span>
    </button>`).join("");
  const starters = [...peers.entries()].filter(([uid]) => !recent.some(c => c.other === uid));
  return `
    <div class="chat-intro"><div><h2 class="section">Messages</h2><p>Catch up with your group and friends.</p></div><span class="chat-icon">✉</span></div>
    <h3 class="sub">Recent conversations</h3>
    <div class="list">${rows || empty("💬", "No conversations yet", "Choose someone below to send your first message.")}</div>
    <h3 class="sub">People from your groups</h3>
    <div class="list">${starters.map(([uid, name]) => `
      <button class="item" data-act="openDm" data-uid="${esc(uid)}" data-name="${esc(name)}">
        <span class="l">${avatar(name)}<span class="txt"><b>${esc(name)}</b><small>Start a private chat</small></span></span><span class="chev">›</span>
      </button>`).join("") || `<div class="empty">Join a group to discover people to message.</div>`}</div>`;
}

function messageRows(messages) {
  if (!messages.length) return `<div class="chat-empty">👋<b>Say hello!</b><span>Your conversation starts here.</span></div>`;
  return messages.map(m => {
    const mine = m.senderId === me.uid;
    const time = m.createdAt ? new Date(m.createdAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "";
    return `<div class="message-row ${mine ? "mine" : ""}"><div class="message-bubble">${mine ? "" : `<small>${esc(m.senderName || "Friend")}</small>`}<p>${esc(m.text || "")}</p><time>${time}</time></div></div>`;
  }).join("");
}

function renderDirectChat() {
  $app.innerHTML = `
    <header class="top"><button class="link-btn" data-act="backDmList">‹ Messages</button><div class="title"><b>${esc(currentChatUser?.name || "Chat")}</b><small>Private conversation</small></div><span class="spacer"></span></header>
    <section class="chat-panel"><div class="chat-stream" id="dmStream">${messageRows(dmMessages)}</div>
      <form id="dmMessageForm" class="message-composer"><input name="text" maxlength="1000" placeholder="Write a message…" autocomplete="off" required aria-label="Message"><button type="submit" aria-label="Send message">➤</button></form>
    </section>`;
  requestAnimationFrame(() => { const stream = $("dmStream"); if (stream) stream.scrollTop = stream.scrollHeight; });
}

function renderGroupChat(g) {
  return `<section class="chat-panel"><div class="chat-stream" id="groupStream">${messageRows(groupMessages)}</div>
    <form id="groupMessageForm" class="message-composer"><input name="text" maxlength="1000" placeholder="Message the group…" autocomplete="off" required aria-label="Message"><button type="submit" aria-label="Send message">➤</button></form>
    <p class="chat-note">Messages are visible to members of this group.</p></section>`;
}

function renderHome() {
  $app.innerHTML = `
    <header class="top">
      <div class="who">${avatar(me.username)}<div><small>Logged in as</small><b>${esc(me.username)}</b></div></div>
      <button class="link-btn" data-act="logout">Log out</button>
    </header>
    <nav class="tabs home-tabs">
      <button class="${homeTab === "groups" ? "on" : ""}" data-act="homeTab" data-tab="groups">Groups</button>
      <button class="${homeTab === "personal" ? "on" : ""}" data-act="homeTab" data-tab="personal">Personal</button>
      <button class="${homeTab === "chat" ? "on" : ""}" data-act="homeTab" data-tab="chat">Messages</button>
    </nav>
    ${homeTab === "personal" ? personalView() : homeTab === "chat" ? chatListView() : groupsView()}`;
}

function amtHtml(v) {
  if (v > 0) return `<span class="amt pos">gets ${money(v)}</span>`;
  if (v < 0) return `<span class="amt neg">owes ${money(v)}</span>`;
  return `<span class="amt zero">settled</span>`;
}

function balancesTab(g, bal) {
  const sets = calcSettlements(bal);
  const setRows = sets.map(s => {
    const iPay = s.from === me.uid, iGet = s.to === me.uid;
    const from = iPay ? "You" : nameOf(g, s.from);
    const to = iGet ? "you" : nameOf(g, s.to);
    return `
      <div class="item ${iPay ? "pay" : iGet ? "recv" : ""}">
        <span class="l">${avatar(nameOf(g, s.from), "sm")}<span class="txt"><b>${esc(from)} ${iPay ? "pay" : "pays"} ${esc(to)}</b></span></span>
        <span class="amt">${money(s.paise)}</span>
      </div>`;
  }).join("");
  const memberRows = Object.entries(bal).sort((a, b) => b[1] - a[1]).map(([u, v]) => `
      <div class="item">
        <span class="l">${avatar(nameOf(g, u), "sm")}<span class="txt"><b>${esc(nameOf(g, u))}${u === me.uid ? " (you)" : ""}</b></span></span>
        ${amtHtml(v)}
      </div>`).join("");
  return `
    <h3 class="sub">Who pays whom</h3>
    <div class="list">${setRows || empty("✅", "All settled up", expenses.length ? "Nobody owes anyone." : "Add the first expense to start splitting.")}</div>
    <h3 class="sub">Everyone's balance</h3>
    <div class="list">${memberRows}</div>`;
}

function expensesTab(g) {
  if (!expenses.length) {
    return `<div class="list">${empty("🧾", "No expenses yet", "Tap Add expense to record the first one.")}</div>`;
  }
  return `<div class="list">${expenses.map(e => {
    const date = new Date(e.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
    const n = e.participants.length;
    return `
      <div class="item">
        <span class="txt"><b>${esc(e.desc)}</b><small>${esc(nameOf(g, e.payer))} paid, split ${n} ${n === 1 ? "way" : "ways"}</small><small>${date}</small></span>
        <span class="right"><span class="amt">${money(e.paise)}</span>
          ${e.createdBy === me.uid ? `<br><button class="mini" data-act="delExp" data-id="${esc(e.id)}">Delete</button>` : ""}
        </span>
      </div>`;
  }).join("")}</div>`;
}

function membersTab(g) {
  return `
    <div class="invite">
      <small>Group code. Only people who have it can join.</small>
      <div class="code">${esc(g.id)}</div>
      <div class="row-btns">
        <button class="btn ghost" data-act="copyCode">Copy code</button>
        <button class="btn wa" data-act="shareWA">Send on WhatsApp</button>
      </div>
    </div>
    <div class="list">${g.members.map(u => `
      <div class="item">
        <span class="l">${avatar(nameOf(g, u))}<span class="txt"><b>${esc(nameOf(g, u))}${u === me.uid ? " (you)" : ""}</b></span></span>
      </div>`).join("")}</div>`;
}

function renderGroup(g) {
  const bal = calcBalances(g);
  const mine = bal[me.uid] || 0;
  const tabs = [["balances", "Balances"], ["expenses", "Expenses"], ["members", "Members"], ["chat", "Chat"]];
  const body = tab === "expenses" ? expensesTab(g) : tab === "members" ? membersTab(g) : tab === "chat" ? renderGroupChat(g) : balancesTab(g, bal);
  $app.innerHTML = `
    <header class="top">
      <button class="link-btn" data-act="back">‹ Groups</button>
      <div class="title"><b>${esc(g.name)}</b><small>${g.members.length} ${g.members.length === 1 ? "member" : "members"}</small></div>
      <span class="spacer"></span>
    </header>
    <section class="ticket ${mine > 0 ? "pos" : mine < 0 ? "neg" : ""}">
      <small>${mine > 0 ? "You are owed" : mine < 0 ? "You owe" : "You are all settled up"}</small>
      <strong>${money(mine)}</strong>
      <div class="dash">${expenses.length} ${expenses.length === 1 ? "expense" : "expenses"} in this group</div>
    </section>
    <nav class="tabs">${tabs.map(([k, label]) =>
      `<button class="${tab === k ? "on" : ""}" data-act="tab" data-tab="${k}">${label}${k === "expenses" && expenses.length ? `<i>${expenses.length}</i>` : ""}</button>`).join("")}</nav>
    ${body}
    ${tab === "chat" ? "" : `<button class="fab" data-act="openAdd">＋ Add expense</button>`}`;
  if (tab === "chat") requestAnimationFrame(() => { const stream = $("groupStream"); if (stream) stream.scrollTop = stream.scrollHeight; });
}

/* ================= modals ================= */
function openModal(html) {
  const m = $("modal");
  m.innerHTML = `<div class="sheet">${html}</div>`;
  m.classList.remove("hidden");
  setTimeout(() => { const f = m.querySelector("input"); if (f) f.focus(); }, 60);
}
function closeModal() {
  const m = $("modal");
  m.classList.add("hidden");
  m.innerHTML = "";
}

function openCreate() {
  openModal(`
    <h3>Create a group</h3>
    <p class="help">You get a private code to share with friends.</p>
    <form id="createForm">
      <label for="gn">Group name</label>
      <input id="gn" name="name" maxlength="40" placeholder="Goa trip, Flat 302, Office lunch" required>
      <div class="err"></div>
      <div class="row-btns">
        <button type="button" class="btn ghost" data-act="closeModal">Cancel</button>
        <button type="submit" class="btn primary">Create group</button>
      </div>
    </form>`);
}

function openJoin() {
  openModal(`
    <h3>Join a group</h3>
    <p class="help">Enter the 6-character code your friend shared.</p>
    <form id="joinForm">
      <label for="gc">Group code</label>
      <input id="gc" name="code" maxlength="6" autocapitalize="characters" autocomplete="off" placeholder="K7P2QX" required>
      <div class="err"></div>
      <div class="row-btns">
        <button type="button" class="btn ghost" data-act="closeModal">Cancel</button>
        <button type="submit" class="btn primary">Join group</button>
      </div>
    </form>`);
}

function openAdd() {
  const g = currentGroup();
  if (!g) return;
  openModal(`
    <h3>Add expense</h3>
    <form id="expForm">
      <label for="ed">What was it for?</label>
      <input id="ed" name="desc" maxlength="60" placeholder="Dinner, cab, groceries" required>
      <label for="ea">Amount in ₹</label>
      <input id="ea" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" placeholder="0.00" required>
      <label for="ep">Paid by</label>
      <select id="ep" name="payer">${g.members.map(u =>
        `<option value="${esc(u)}" ${u === me.uid ? "selected" : ""}>${esc(nameOf(g, u))}${u === me.uid ? " (you)" : ""}</option>`).join("")}</select>
      <div class="splitlabel" style="margin-top:14px">
        <span class="lbl" style="margin:0">Split equally between</span>
        <button type="button" class="link-btn" data-act="toggleAll">Clear all</button>
      </div>
      <div class="chips" style="margin-top:8px">${g.members.map(u =>
        `<label class="chip"><input type="checkbox" value="${esc(u)}" checked><span>${avatar(nameOf(g, u), "sm")}${esc(nameOf(g, u))}</span></label>`).join("")}</div>
      <div class="hint" id="perPerson"></div>
      <div class="err"></div>
      <div class="row-btns">
        <button type="button" class="btn ghost" data-act="closeModal">Cancel</button>
        <button type="submit" class="btn primary">Save expense</button>
      </div>
    </form>`);
}

function openAddPersonal() {
  openModal(`
    <h3>Add personal expense</h3>
    <p class="help">Only you can see this.</p>
    <form id="personalForm">
      <label for="pd">What was it for?</label>
      <input id="pd" name="desc" maxlength="60" placeholder="Lunch, auto fare, recharge" required>
      <label for="pa">Amount in ₹</label>
      <input id="pa" name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" placeholder="0.00" required>
      <span class="lbl">Category</span>
      <div class="chips">${CATS.map((c, i) =>
        `<label class="chip plain"><input type="radio" name="category" value="${c[0]}" ${i === 0 ? "checked" : ""}><span>${c[1]} ${c[2]}</span></label>`).join("")}</div>
      <label for="pt">Date</label>
      <input id="pt" name="date" type="date" value="${todayStr()}" max="${todayStr()}" required>
      <div class="err"></div>
      <div class="row-btns">
        <button type="button" class="btn ghost" data-act="closeModal">Cancel</button>
        <button type="submit" class="btn primary">Save expense</button>
      </div>
    </form>`);
}

async function doAddPersonal(form, fail) {
  const desc = form.elements.desc.value.trim();
  const paise = Math.round(parseFloat(form.elements.amount.value) * 100);
  const category = form.elements.category.value;
  const date = form.elements.date.value;
  if (!desc) return fail("Write what the expense was for.");
  if (!(paise > 0)) return fail("Enter an amount above ₹0.");
  if (paise > 1e9) return fail("That amount is too large.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail("Pick a date.");
  try {
    await addDoc(collection(db, "users", me.uid, "personal"), { desc, paise, category, date, createdAt: Date.now() });
    month = date.slice(0, 7);
    closeModal();
    toast("Expense saved.");
    render();
  } catch (err) {
    console.error(err);
    fail("Could not save. Check your internet and Firestore rules.");
  }
}

function updatePreview() {
  const f = $("expForm"), el = $("perPerson");
  if (!f || !el) return;
  const paise = Math.round(parseFloat(f.elements.amount.value || 0) * 100);
  const n = f.querySelectorAll(".chip input:checked").length;
  el.textContent = paise > 0 && n ? `About ${money(Math.round(paise / n))} each` : "";
}

/* ================= actions ================= */
function openGroup(id) {
  if (unsubExp) unsubExp();
  if (unsubGroupMessages) unsubGroupMessages();
  if (unsubDmMessages) unsubDmMessages();
  unsubDmMessages = null;
  currentChatId = null;
  currentChatUser = null;
  currentGroupId = id;
  groupMessages = [];
  tab = "balances";
  expenses = [];
  unsubExp = onSnapshot(
    collection(db, "groups", id, "expenses"),
    snap => {
      expenses = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => b.createdAt - a.createdAt);
      render();
    },
    err => { console.error(err); toast("Could not load expenses.", "bad"); }
  );
  unsubGroupMessages = onSnapshot(collection(db, "groups", id, "messages"), snap => {
    groupMessages = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.createdAt - b.createdAt);
    if (currentGroupId === id && tab === "chat") render();
  }, err => { console.error(err); toast("Could not load group messages.", "bad"); });
  render();
}

async function openDm(uid, name) {
  if (!uid || uid === me.uid) return;
  if (unsubExp) unsubExp();
  if (unsubGroupMessages) unsubGroupMessages();
  if (unsubDmMessages) unsubDmMessages();
  currentGroupId = null;
  const participants = [me.uid, uid].sort();
  currentChatId = participants.join("_");
  currentChatUser = { uid, name: name || "Friend" };
  dmMessages = [];
  try {
    await setDoc(doc(db, "chats", currentChatId), {
      participants,
      participantNames: { [me.uid]: me.username, [uid]: name || "Friend" },
      updatedAt: Date.now()
    }, { merge: true });
    const chatId = currentChatId;
    unsubDmMessages = onSnapshot(collection(db, "chats", chatId, "messages"), snap => {
      dmMessages = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.createdAt - b.createdAt);
      if (currentChatId === chatId) render();
    }, err => { console.error(err); toast("Could not load private messages.", "bad"); });
    render();
  } catch (err) {
    console.error(err); currentChatId = null; toast("Could not open this chat. Check Firestore rules.", "bad"); render();
  }
}

function backToDmList() {
  if (unsubDmMessages) unsubDmMessages();
  unsubDmMessages = null;
  currentChatId = null;
  currentChatUser = null;
  dmMessages = [];
  render();
}

async function sendMessage(form, path) {
  const text = form.elements.text.value.trim();
  if (!text) return;
  if (text.length > 1000) return toast("Message is too long.", "bad");
  form.reset();
  try {
    await addDoc(collection(db, ...path, "messages"), {
      senderId: me.uid, senderName: me.username, text, createdAt: Date.now()
    });
    if (path[0] === "chats") {
      await updateDoc(doc(db, "chats", path[1]), { lastMessage: text.slice(0, 100), updatedAt: Date.now() });
    }
  } catch (err) { console.error(err); toast("Message could not be sent.", "bad"); }
}

function closeGroup() {
  if (unsubExp) unsubExp();
  if (unsubGroupMessages) unsubGroupMessages();
  unsubGroupMessages = null;
  unsubExp = null;
  currentGroupId = null;
  expenses = [];
  render();
}

async function doAuth(form, fail) {
  const username = form.elements.username.value.trim().toLowerCase();
  const pass = form.elements.password.value;
  if (!/^[a-z0-9_]{3,20}$/.test(username)) return fail("Username: 3 to 20 letters, numbers or underscores.");
  if (pass.length < 6) return fail("Password must be at least 6 characters.");
  try {
    if (authMode === "signup") await createUserWithEmailAndPassword(auth, toEmail(username), pass);
    else await signInWithEmailAndPassword(auth, toEmail(username), pass);
  } catch (err) {
    console.error(err);
    fail(authError(err.code));
  }
}

async function doCreate(form, fail) {
  const name = form.elements.name.value.trim();
  if (name.length < 2) return fail("Group name needs at least 2 letters.");
  const code = makeCode();
  try {
    await setDoc(doc(db, "groups", code), {
      name, members: [me.uid], memberNames: { [me.uid]: me.username }, createdBy: me.uid, createdAt: Date.now()
    });
    closeModal();
    openGroup(code);
    tab = "members";
    render();
    toast("Group created. Share the code with your friends.");
  } catch (err) {
    console.error(err);
    fail("Could not create the group. Check your Firestore rules.");
  }
}

async function doJoin(form, fail) {
  const code = form.elements.code.value.trim().toUpperCase();
  if (code.length !== 6) return fail("A group code has 6 characters.");
  if (groups.some(g => g.id === code)) { closeModal(); openGroup(code); return; }
  try {
    await updateDoc(doc(db, "groups", code), {
      members: arrayUnion(me.uid),
      ["memberNames." + me.uid]: me.username
    });
    closeModal();
    openGroup(code);
    toast("You joined the group.");
  } catch (err) {
    console.error(err);
    fail("That code did not work. Check it and try again.");
  }
}

async function doAddExpense(form, fail) {
  const desc = form.elements.desc.value.trim();
  const amount = parseFloat(form.elements.amount.value);
  const paise = Math.round(amount * 100);
  const payer = form.elements.payer.value;
  const participants = [...form.querySelectorAll(".chip input:checked")].map(c => c.value);
  if (!desc) return fail("Write what the expense was for.");
  if (!(paise > 0)) return fail("Enter an amount above ₹0.");
  if (paise > 1e9) return fail("That amount is too large.");
  if (!participants.length) return fail("Pick at least one person to split with.");
  try {
    await addDoc(collection(db, "groups", currentGroupId, "expenses"), {
      desc, paise, payer, participants, createdBy: me.uid, createdAt: Date.now()
    });
    closeModal();
    toast("Expense added.");
  } catch (err) {
    console.error(err);
    fail("Could not save. Check your internet and Firestore rules.");
  }
}

/* ================= events ================= */
document.addEventListener("submit", async e => {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector("button[type=submit]");
  const fail = msg => { const el = form.querySelector(".err"); if (el) el.textContent = msg; };
  btn.disabled = true;
  try {
    if (form.id === "authForm") await doAuth(form, fail);
    else if (form.id === "createForm") await doCreate(form, fail);
    else if (form.id === "joinForm") await doJoin(form, fail);
    else if (form.id === "expForm") await doAddExpense(form, fail);
    else if (form.id === "personalForm") await doAddPersonal(form, fail);
    else if (form.id === "groupMessageForm") await sendMessage(form, ["groups", currentGroupId]);
    else if (form.id === "dmMessageForm") await sendMessage(form, ["chats", currentChatId]);
  } finally {
    btn.disabled = false;
  }
});

document.addEventListener("input", e => {
  if (e.target.closest && e.target.closest("#expForm")) updatePreview();
});

document.addEventListener("click", async e => {
  if (e.target.id === "modal") return closeModal();
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const g = currentGroup();
  switch (el.dataset.act) {
    case "authMode": authMode = el.dataset.mode; render(); break;
    case "logout": await signOut(auth); break;
    case "openCreate": openCreate(); break;
    case "openJoin": openJoin(); break;
    case "closeModal": closeModal(); break;
    case "openGroup": openGroup(el.dataset.id); break;
    case "back": closeGroup(); break;
    case "tab": tab = el.dataset.tab; render(); break;
    case "openAdd": openAdd(); break;
    case "homeTab": homeTab = el.dataset.tab; render(); break;
    case "openDm": await openDm(el.dataset.uid, el.dataset.name); break;
    case "backDmList": backToDmList(); break;
    case "openGroupChat": tab = "chat"; render(); break;
    case "monthPrev": month = shiftMonth(month, -1); render(); break;
    case "monthNext": if (month < thisMonth()) { month = shiftMonth(month, 1); render(); } break;
    case "openAddPersonal": openAddPersonal(); break;
    case "delPersonal":
      if (confirm("Delete this expense?")) {
        try { await deleteDoc(doc(db, "users", me.uid, "personal", el.dataset.id)); toast("Expense deleted."); }
        catch (err) { console.error(err); toast("Could not delete the expense.", "bad"); }
      }
      break;
    case "toggleAll": {
      const boxes = [...document.querySelectorAll("#expForm .chip input")];
      const all = boxes.every(b => b.checked);
      boxes.forEach(b => { b.checked = !all; });
      el.textContent = all ? "Select all" : "Clear all";
      updatePreview();
      break;
    }
    case "delExp":
      if (confirm("Delete this expense?")) {
        try { await deleteDoc(doc(db, "groups", currentGroupId, "expenses", el.dataset.id)); toast("Expense deleted."); }
        catch (err) { console.error(err); toast("Could not delete the expense.", "bad"); }
      }
      break;
    case "copyCode":
      try { await navigator.clipboard.writeText(g.id); toast("Code copied."); }
      catch { toast("Your code is " + g.id); }
      break;
    case "shareWA": {
      const text = `Join my group "${g.name}" on SplitEase.\nGroup code: ${g.id}\n${location.origin}${location.pathname}`;
      window.open("https://wa.me/?text=" + encodeURIComponent(text), "_blank");
      break;
    }
  }
});

/* ================= start ================= */
if (configMissing) {
  $app.innerHTML = `
    <div class="brand"><div class="logo">₹</div><h1>One step left</h1></div>
    <div class="panel">
      <p>Open <b>firebase-config.js</b> and paste your Firebase settings into it, then reload this page.</p>
    </div>`;
} else {
  onAuthStateChanged(auth, user => {
    if (unsubGroups) unsubGroups();
    if (unsubExp) unsubExp();
    unsubGroups = unsubExp = null;
    if (unsubPersonal) unsubPersonal();
    if (unsubGroupMessages) unsubGroupMessages();
    if (unsubDmMessages) unsubDmMessages();
    if (unsubDmChats) unsubDmChats();
    unsubPersonal = unsubGroupMessages = unsubDmMessages = unsubDmChats = null;
    currentChatId = null; currentChatUser = null; dmChats = []; groupMessages = []; dmMessages = [];
    personal = [];
    homeTab = "groups";
    month = thisMonth();
    groups = [];
    expenses = [];
    currentGroupId = null;
    closeModal();
    me = user ? { uid: user.uid, username: user.email.split("@")[0] } : null;
    ready = true;
    if (me) {
      unsubGroups = onSnapshot(
        query(collection(db, "groups"), where("members", "array-contains", me.uid)),
        snap => {
          groups = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => b.createdAt - a.createdAt);
          render();
        },
        err => { console.error(err); toast("Could not load your groups. Check your Firestore rules.", "bad"); }
      );
      unsubDmChats = onSnapshot(query(collection(db, "chats"), where("participants", "array-contains", me.uid)), snap => {
        dmChats = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        if (homeTab === "chat" && !currentChatId) render();
      }, err => { console.error(err); toast("Could not load your chats.", "bad"); });
      unsubPersonal = onSnapshot(
        collection(db, "users", me.uid, "personal"),
        snap => {
          personal = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          render();
        },
        err => { console.error(err); toast("Could not load personal expenses. Check your Firestore rules.", "bad"); }
      );
    }
    render();
  });
}
