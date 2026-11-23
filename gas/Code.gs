/* ============================================================
   Restie 백엔드 — Google Apps Script + 구글 시트
   회원(가입·로그인)과 개선 제안을 구글 시트에 저장합니다.

   ■ 처음 설정하는 방법
   1) 구글 드라이브에서 새 구글 시트를 만듭니다. (이름 예: Restie DB)
   2) 메뉴 [확장 프로그램] → [Apps Script]를 열고, 이 파일 내용을 전부 붙여 넣고 저장합니다.
   3) 위쪽 함수 목록에서 setup 을 고르고 [실행]합니다.
      처음 실행하면 권한 승인 창이 뜹니다 → 내 구글 계정으로 승인.
      시트에 users · sessions · proposals 탭과 제목 줄이 만들어집니다.
   4) [배포] → [새 배포] → 유형 '웹 앱'
        - 다음 사용자로 실행: 나
        - 액세스 권한: 모든 사용자
      [배포]를 누르면 나오는 '웹 앱 URL'(…/exec)을 복사합니다.
   5) 프로젝트의 js/config.js 에서 window.SHEET_API_URL = "" 따옴표 안에 붙여 넣습니다.
   6) Restie에서 회원가입한 뒤, 시트 users 탭에서 그 사람의 role 칸을 admin 으로 바꾸면 관리자가 됩니다.
   7) (선택) 샘플 제안 107건 넣기: 관리자로 로그인한 상태에서 브라우저 콘솔에
        App.Proposals.seedSamplesToSheet()
      를 실행합니다.

   ■ 코드를 고친 뒤에는 [배포] → [배포 관리] → 연필 → 버전 '새 버전'으로 다시 배포해야 반영됩니다.
   ■ 시트 users 탭은 비밀번호 해시가 들어 있으니 다른 사람과 공유하지 마세요.
   ============================================================ */

const SHEETS = {
  users: ["id", "email", "nickname", "salt", "hash", "role", "createdAt"],
  sessions: ["token", "userId", "createdAt", "expiresAt"],
  proposals: ["id", "userId", "author", "createdAt", "status", "kind", "toiletId", "toiletName", "area",
              "title", "body", "persona", "ideas", "item", "current", "actual", "checkedDate",
              "hasPhoto", "photoCount", "reviewedAt", "memo", "facility", "sample"],
};
const SESSION_DAYS = 30;          // 로그인 유지 기간
const HASH_ROUNDS = 200;          // 비밀번호 해시 반복 횟수

/* ---------- 처음 한 번 실행: 탭과 제목 줄 만들기 ---------- */
function setup() {
  const ss = SpreadsheetApp.getActive();
  Object.entries(SHEETS).forEach(([name, cols]) => {
    const sh = ss.getSheetByName(name) || ss.insertSheet(name);
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight("bold");
    sh.setFrozenRows(1);
  });
}

/* ---------- 요청 받기 ----------
   GET  ?action=list           → 개선 제안 전체 (누구나)
   POST {action, token, ...}   → 회원가입·로그인·로그아웃·내 정보·제안 쓰기/고치기/지우기 */
function doGet(e) {
  return handle_(() => {
    const action = (e.parameter && e.parameter.action) || "list";
    if (action === "list") return { ok: true, proposals: listProposals_() };
    throw new Error("알 수 없는 요청입니다");
  });
}

function doPost(e) {
  return handle_(() => {
    const req = JSON.parse((e.postData && e.postData.contents) || "{}");
    const lock = LockService.getScriptLock();       // 여러 명이 동시에 써도 줄이 꼬이지 않게
    lock.waitLock(20000);
    try {
      switch (req.action) {
        case "signup": return signup_(req);
        case "login": return login_(req);
        case "logout": return logout_(req);
        case "me": return { ok: true, user: publicUser_(requireUser_(req.token)) };
        case "addProposal": return addProposal_(req);
        case "updateProposal": return updateProposal_(req);
        case "removeProposal": return removeProposal_(req);
        case "seedSamples": return seedSamples_(req);
        default: throw new Error("알 수 없는 요청입니다");
      }
    } finally {
      lock.releaseLock();
    }
  });
}

function handle_(fn) {
  let out;
  try { out = fn(); } catch (err) { out = { ok: false, error: String(err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- 시트 읽기/쓰기 도우미 ---------- */
function sheet_(name) { return SpreadsheetApp.getActive().getSheetByName(name); }
function rows_(name) {
  const values = sheet_(name).getDataRange().getValues();
  const head = values.shift();
  return values.map((r, i) => {
    const o = { _row: i + 2 };
    head.forEach((h, k) => (o[h] = r[k]));
    return o;
  });
}
/* 셀에 넣을 값: 빈 값은 "", '=' '+' '-' '@'로 시작하는 글자는 수식으로 실행되지 않게 앞에 ' 를 붙임 */
function cell_(v) {
  if (v === undefined || v === null) return "";
  if (typeof v === "string" && /^[=+\-@]/.test(v)) return "'" + v;
  return v;
}
function append_(name, obj) {
  sheet_(name).appendRow(SHEETS[name].map((c) => cell_(obj[c])));
}
function writeRow_(name, obj) {
  const cols = SHEETS[name];
  sheet_(name).getRange(obj._row, 1, 1, cols.length).setValues([cols.map((c) => cell_(obj[c]))]);
}

/* ---------- 회원 ---------- */
function hash_(pw, salt) {
  let h = salt + ":" + pw;
  for (let i = 0; i < HASH_ROUNDS; i++) {
    h = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h, Utilities.Charset.UTF_8)
      .map((b) => ((b + 256) % 256).toString(16).padStart(2, "0")).join("");
  }
  return h;
}
const norm_ = (e) => String(e || "").trim().toLowerCase();
const publicUser_ = (u) => ({ id: u.id, email: u.email, nickname: u.nickname, role: u.role || "user" });

function signup_(req) {
  const nickname = String(req.nickname || "").trim();
  const email = norm_(req.email);
  const pw = String(req.password || "");
  if (nickname.length < 2 || nickname.length > 12) throw new Error("닉네임은 2~12자로 입력해 주세요");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("올바른 이메일 형식이 아닙니다");
  if (pw.length < 8 || pw.length > 16 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw) || !/[^A-Za-z0-9]/.test(pw))
    throw new Error("비밀번호는 영문, 숫자, 특수문자를 조합해 8~16자로 입력해 주세요");
  if (rows_("users").some((u) => norm_(u.email) === email)) throw new Error("이미 가입된 이메일입니다");
  const salt = Utilities.getUuid();
  append_("users", { id: "u" + Utilities.getUuid().slice(0, 8), email, nickname, salt, hash: hash_(pw, salt), role: "user", createdAt: new Date().toISOString() });
  return { ok: true };
}

function login_(req) {
  const email = norm_(req.email);
  const u = rows_("users").find((x) => norm_(x.email) === email);
  if (!u || hash_(String(req.password || ""), u.salt) !== u.hash) throw new Error("이메일 또는 비밀번호가 올바르지 않습니다");
  const now = new Date();
  const token = Utilities.getUuid() + Utilities.getUuid();
  append_("sessions", { token, userId: u.id, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + SESSION_DAYS * 86400000).toISOString() });
  return { ok: true, token, user: publicUser_(u) };
}

function logout_(req) {
  const s = rows_("sessions").find((x) => x.token === req.token);
  if (s) sheet_("sessions").deleteRow(s._row);
  return { ok: true };
}

/* 토큰으로 로그인한 사람 찾기 (없거나 만료면 null) */
function userOf_(token) {
  if (!token) return null;
  const s = rows_("sessions").find((x) => x.token === token);
  if (!s || new Date(s.expiresAt) < new Date()) return null;
  return rows_("users").find((u) => u.id === s.userId) || null;
}
function requireUser_(token) {
  const u = userOf_(token);
  if (!u) throw new Error("로그인이 필요해요. 다시 로그인해 주세요");
  return u;
}
function requireAdmin_(token) {
  const u = requireUser_(token);
  if (u.role !== "admin") throw new Error("관리자만 할 수 있어요");
  return u;
}

/* ---------- 개선 제안 ---------- */
const STATUSES = ["pending", "done", "rejected"];
const KINDS = ["comfort", "info"];
const cut_ = (v, n) => String(v === undefined || v === null ? "" : v).slice(0, n);

function toClient_(p) {
  const o = {};
  SHEETS.proposals.forEach((c) => { if (p[c] !== "" && p[c] !== undefined) o[c] = p[c]; });
  o.createdAt = Number(p.createdAt) || 0;
  o.photoCount = Number(p.photoCount) || 0;
  o.hasPhoto = p.hasPhoto === true || p.hasPhoto === "TRUE" || p.hasPhoto === "true";
  o.sample = p.sample === true || p.sample === "TRUE" || p.sample === "true";
  if (p.ideas) { try { o.ideas = JSON.parse(p.ideas); } catch (e) { o.ideas = []; } }
  ["checkedDate", "reviewedAt"].forEach((k) => {   // 시트가 날짜로 바꿔 버린 값은 YYYY-MM-DD 글자로
    if (p[k] instanceof Date) o[k] = Utilities.formatDate(p[k], "Asia/Seoul", "yyyy-MM-dd");
  });
  return o;
}
function listProposals_() {
  return rows_("proposals").map(toClient_).sort((a, b) => b.createdAt - a.createdAt);
}

function addProposal_(req) {
  const user = userOf_(req.token);            // 로그인하지 않아도 제안은 쓸 수 있음 (작성자 없음)
  const p = req.proposal || {};
  if (KINDS.indexOf(p.kind) < 0) throw new Error("제안 종류가 올바르지 않습니다");
  if (!p.toiletId || !p.title) throw new Error("화장실과 제목이 필요합니다");
  const item = {
    id: "p" + Utilities.getUuid().slice(0, 12),
    userId: user ? user.id : "", author: user ? user.nickname : "",
    createdAt: Date.now(), status: "pending", kind: p.kind,
    toiletId: cut_(p.toiletId, 40), toiletName: cut_(p.toiletName, 100), area: cut_(p.area, 20),
    title: cut_(p.title, 150), body: cut_(p.body, 2000), persona: cut_(p.persona, 30),
    ideas: p.ideas ? JSON.stringify(p.ideas).slice(0, 1000) : "",
    item: cut_(p.item, 30), current: cut_(p.current, 200), actual: cut_(p.actual, 200), checkedDate: cut_(p.checkedDate, 10),
    hasPhoto: !!p.hasPhoto, photoCount: Number(p.photoCount) || 0, facility: cut_(p.facility, 30), sample: false,
  };
  append_("proposals", item);
  return { ok: true, proposal: toClient_(item) };
}

/* 검토 상태·메모 변경: 관리자만 */
function updateProposal_(req) {
  requireAdmin_(req.token);
  const p = rows_("proposals").find((x) => x.id === req.id);
  if (!p) throw new Error("제안을 찾지 못했어요");
  const patch = req.patch || {};
  if (patch.status !== undefined) {
    if (STATUSES.indexOf(patch.status) < 0) throw new Error("상태 값이 올바르지 않습니다");
    p.status = patch.status;
  }
  if ("reviewedAt" in patch) p.reviewedAt = cut_(patch.reviewedAt, 20);
  if ("memo" in patch) p.memo = cut_(patch.memo, 200);
  writeRow_("proposals", p);
  return { ok: true, proposal: toClient_(p) };
}

/* 제안 지우기: 내가 쓴 '검토 대기' 제안, 또는 관리자 */
function removeProposal_(req) {
  const u = requireUser_(req.token);
  const p = rows_("proposals").find((x) => x.id === req.id);
  if (!p) return { ok: true };
  const mine = p.userId && p.userId === u.id && p.status === "pending";
  if (!mine && u.role !== "admin") throw new Error("내가 쓴 검토 대기 제안만 취소할 수 있어요");
  sheet_("proposals").deleteRow(p._row);
  return { ok: true };
}

/* 샘플 제안 넣기 (관리자): 기존 샘플을 지우고 새로 넣음. 사용자가 쓴 제안은 그대로 */
function seedSamples_(req) {
  requireAdmin_(req.token);
  const sh = sheet_("proposals");
  rows_("proposals").filter((p) => p.sample === true || p.sample === "TRUE" || p.sample === "true")
    .map((p) => p._row).sort((a, b) => b - a).forEach((r) => sh.deleteRow(r));
  const list = (req.samples || []).slice(0, 500).map((s) => SHEETS.proposals.map((c) => {
    if (c === "ideas") return s.ideas ? JSON.stringify(s.ideas) : "";
    if (c === "sample") return true;
    if (c === "userId") return "";
    return cell_(s[c]);
  }));
  if (list.length) sh.getRange(sh.getLastRow() + 1, 1, list.length, SHEETS.proposals.length).setValues(list);
  return { ok: true, count: list.length };
}
