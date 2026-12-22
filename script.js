import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getDatabase,
  ref,
  get,
  set,
  push,
  update,
  remove,
  onValue
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";

const ENV = window.ENV || {};

const firebaseConfig = {
  apiKey: ENV.FIREBASE_API_KEY,
  authDomain: ENV.FIREBASE_AUTH_DOMAIN,
  databaseURL: ENV.FIREBASE_DATABASE_URL,
  projectId: ENV.FIREBASE_PROJECT_ID,
  storageBucket: ENV.FIREBASE_STORAGE_BUCKET,
  messagingSenderId: ENV.FIREBASE_MESSAGING_SENDER_ID,
  appId: ENV.FIREBASE_APP_ID,
  measurementId: ENV.FIREBASE_MEASUREMENT_ID
};

if (!firebaseConfig.apiKey || !firebaseConfig.databaseURL) {
  console.error("缺少 Firebase 設定：請確認 config.js 已正確載入並設定 window.ENV。");
}

// ★ Gemini API 改由後端 /api/summarize 代理呼叫（金鑰只放在伺服器環境變數）
const GEMINI_MODEL = ENV.GEMINI_MODEL || "gemini-helium";

function parseDataUrl(dataUrl) {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl || "");
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

async function summarizeSlideWithGemini(slide, mode = "summary") {
  const parsed = parseDataUrl(slide.imageUrl);
  if (!parsed) {
    throw new Error("這張照片不是可辨識的 Base64 格式");
  }

  const res = await fetch("/api/summarize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mimeType: parsed.mimeType,
      data: parsed.data,
      topic: slide.topic || "",
      mode,
      model: GEMINI_MODEL
    })
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `HTTP ${res.status}`);
  }
  return payload.summary;
}


const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);
const provider = new GoogleAuthProvider();

const emailToKey = (email) => email.trim().toLowerCase().replace(/\./g, ",");
const keyToEmail = (key) => key.replace(/,/g, ".");

let currentUser = null;
let coursesMap = {};
let activeCourseId = null;
let unsubscribeCourses = null;
let pendingInviteHandled = false;
let pendingRenderAfterBlur = false; // ★ 新增：打字期間暫緩重繪，離開輸入框後再補畫
let activeTextModalState = null;
let toastTimer = null;
const noteTimers = {};
const editingAiSlides = new Set();
const LEGACY_AI_MARKER = /(?:^|\n\n)【AI 重點整理】\n?/;
const COURSE_DOT_COLORS = [
  "#c1dbe8",
  "#f2b8b5",
  "#f6d97e",
  "#b9d8c2",
  "#d5c1e8",
  "#f0c49a"
];

const appHeader = document.getElementById("appHeader");
const syncBadge = document.getElementById("syncBadge");
const userEmailLabel = document.getElementById("userEmailLabel");
const gateLoginBtn = document.getElementById("gateLoginBtn");
const logoutBtn = document.getElementById("logoutBtn");
const inviteBtn = document.getElementById("inviteBtn");
const authGate = document.getElementById("authGate");
const appLayout = document.getElementById("appLayout");

const emailLoginForm = document.getElementById("emailLoginForm");
const loginEmailInput = document.getElementById("loginEmailInput");
const loginPasswordInput = document.getElementById("loginPasswordInput");
const emailSubmitBtn = document.getElementById("emailSubmitBtn");
const authMessage = document.getElementById("authMessage");

const courseListEl = document.getElementById("courseList");
const currentCourseTitleEl = document.getElementById("currentCourseTitle");
const membersRowEl = document.getElementById("membersRow");
const topicFilterEl = document.getElementById("topicFilter");
const markFilterEl = document.getElementById("markFilter");
const searchInputEl = document.getElementById("searchInput");
const sortSelectEl = document.getElementById("sortSelect");
const slidesGridEl = document.getElementById("slidesGrid");
const copyNotesBtn = document.getElementById("copyNotesBtn");
const exportNotesBtn = document.getElementById("exportNotesBtn");

const textModal = document.getElementById("textModal");
const textModalTitle = document.getElementById("textModalTitle");
const textModalMeta = document.getElementById("textModalMeta");
const textModalPreview = document.getElementById("textModalPreview");
const textModalInput = document.getElementById("textModalInput");
const textModalStatus = document.getElementById("textModalStatus");
const toggleTextModalModeBtn = document.getElementById("toggleTextModalModeBtn");
const closeTextModalBtn = document.getElementById("closeTextModalBtn");
const toastBanner = document.getElementById("toastBanner");

function showToast(message) {
  if (!toastBanner) return;
  toastBanner.textContent = message;
  toastBanner.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastBanner.classList.remove("show");
  }, 2100);
}

function getCourseDotColor(courseId) {
  let hash = 0;
  for (let i = 0; i < String(courseId).length; i++) {
    hash = (hash * 31 + String(courseId).charCodeAt(i)) >>> 0;
  }
  return COURSE_DOT_COLORS[hash % COURSE_DOT_COLORS.length];
}

function renderHighlightedMarkdown(text) {
  const escaped = escapeHtml(text || "");
  let count = 0;
  return escaped.replace(/\*\*(.+?)\*\*/g, (_, content) => {
    const cls = count++ % 2 === 1 ? "hl-mark alt" : "hl-mark";
    return `<mark class="${cls}">${content}</mark>`;
  });
}

function rotateDataUrl90(dataUrl, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.height;
      canvas.height = img.width;
      const ctx = canvas.getContext("2d");
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => reject(new Error("圖片讀取失敗，無法旋轉"));
    img.src = dataUrl;
  });
}

function showAuthMessage(text, isError = false) {
  authMessage.textContent = text;
  authMessage.className = isError ? "auth-msg error" : "auth-msg";
  authMessage.style.display = "block";
}

function createInviteCode() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  }
  return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 8);
}

emailLoginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = loginEmailInput.value.trim().toLowerCase();
  const password = loginPasswordInput.value;
  if (!email || !password) return;

  emailSubmitBtn.disabled = true;
  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    if (err.code === "auth/user-not-found" || err.code === "auth/invalid-credential") {
      try {
        await createUserWithEmailAndPassword(auth, email, password);
        showAuthMessage(`已為 ${email} 建立新帳號並登入。`);
      } catch (regErr) {
        showAuthMessage("登入／註冊失敗：" + regErr.message, true);
      }
    } else {
      showAuthMessage("登入失敗：" + err.message, true);
    }
  } finally {
    emailSubmitBtn.disabled = false;
  }
});

gateLoginBtn.onclick = () =>
  signInWithPopup(auth, provider).catch((err) => showAuthMessage("Google 登入失敗：" + err.message, true));

logoutBtn.onclick = () => signOut(auth);

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  if (user && user.email) {
    authGate.style.display = "none";
    appHeader.style.display = "flex";
    appLayout.style.display = "grid";
    userEmailLabel.textContent = user.email;
    syncBadge.textContent = "雲端同步中";

    if (!pendingInviteHandled) {
      pendingInviteHandled = true;
      await joinCourseByInviteLink();
    }

    listenCourses();
  } else {
    pendingInviteHandled = false;
    pendingRenderAfterBlur = false;
    if (unsubscribeCourses) unsubscribeCourses();
    coursesMap = {};
    activeCourseId = null;
    authGate.style.display = "flex";
    appHeader.style.display = "none";
    appLayout.style.display = "none";
    userEmailLabel.textContent = "";
    render();
  }
});

async function ensureInviteCode(course) {
  if (course.inviteCode) return course.inviteCode;
  const code = createInviteCode();
  await update(ref(db, `courses/${course.id}`), { inviteCode: code });
  return code;
}

function buildInviteUrl(courseId, inviteCode) {
  const url = new URL(window.location.href);
  url.search = "";
  url.searchParams.set("course", courseId);
  url.searchParams.set("invite", inviteCode);
  return url.toString();
}

async function joinCourseByInviteLink() {
  const params = new URLSearchParams(window.location.search);
  const courseId = params.get("course");
  const inviteCode = params.get("invite");
  if (!courseId || !inviteCode || !currentUser?.email) return;

  try {
    const snap = await get(ref(db, `courses/${courseId}`));
    if (!snap.exists()) return;
    const course = snap.val();
    if (course.inviteCode && course.inviteCode === inviteCode) {
      const myKey = emailToKey(currentUser.email);
      await update(ref(db, `courses/${courseId}/members`), { [myKey]: true });
      activeCourseId = courseId;
    }
  } finally {
    window.history.replaceState({}, document.title, window.location.pathname);
  }
}

function listenCourses() {
  if (unsubscribeCourses) unsubscribeCourses();
  const myEmail = currentUser.email.trim().toLowerCase();
  const myKey = emailToKey(myEmail);
  const coursesRef = ref(db, "courses");

  unsubscribeCourses = onValue(
    coursesRef,
    (snapshot) => {
      const all = snapshot.val() || {};
      const filtered = {};

      Object.entries(all).forEach(([id, course]) => {
        const isOwner = (course.owner || "").toLowerCase() === myEmail;
        const isInvitedMember = Boolean(course.members && course.members[myKey] === true);
        if (isOwner || isInvitedMember) {
          filtered[id] = { id, ...course };
        }
      });

      coursesMap = filtered;
      const ids = Object.keys(coursesMap);
      if (!activeCourseId || !coursesMap[activeCourseId]) {
        activeCourseId = ids[0] || null;
      }

      // ★ 改變：正在註記框／AI 框／放大視窗輸入時不重繪 DOM，避免游標跳掉或關閉視窗
      const isEditingText =
        (document.activeElement &&
          (document.activeElement.classList.contains("note-box") ||
            document.activeElement.classList.contains("ai-box") ||
            document.activeElement.id === "textModalInput")) ||
        textModal.classList.contains("open");

      if (isEditingText) {
        pendingRenderAfterBlur = true;
      } else {
        pendingRenderAfterBlur = false;
        render();
      }
    },
    (err) => {
      console.error(err);
      syncBadge.textContent = "權限錯誤";
      alert("讀取課程失敗：" + err.message);
    }
  );
}

function compressImageToDataUrl(file, maxWidth = 800, quality = 0.68) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function splitSlideContent(slide) {
  const rawNote = slide.note || "";
  if (slide.aiSummary !== undefined) {
    return { note: rawNote, aiSummary: slide.aiSummary || "", isLegacyMerged: false };
  }
  const match = LEGACY_AI_MARKER.exec(rawNote);
  if (!match) {
    return { note: rawNote, aiSummary: "", isLegacyMerged: false };
  }
  const note = rawNote.slice(0, match.index).trim();
  const aiSummary = rawNote.slice(match.index + match[0].length).trim();
  return { note, aiSummary, isLegacyMerged: true };
}

function buildSlideUpdatePayload(slide, field, value, otherValue) {
  const { isLegacyMerged } = splitSlideContent(slide);
  if (isLegacyMerged) {
    return field === "note"
      ? { note: value, aiSummary: otherValue }
      : { note: otherValue, aiSummary: value };
  }
  return { [field]: value };
}

function saveSlideFields(courseId, slideId, fields, onDoneBadge = "已儲存", toastMsg = "") {
  syncBadge.textContent = "儲存中...";
  return update(ref(db, `courses/${courseId}/slides/${slideId}`), fields)
    .then(() => {
      syncBadge.textContent = onDoneBadge;
      if (toastMsg) showToast(toastMsg);
      return true;
    })
    .catch((err) => {
      console.error(err);
      syncBadge.textContent = "儲存失敗";
      alert("儲存失敗：" + err.message);
      return false;
    });
}

function setTextModalMode(mode) {
  const isPreview = mode === "preview";
  if (activeTextModalState) {
    activeTextModalState.mode = mode;
  }
  if (isPreview) {
    textModalPreview.innerHTML = textModalInput.value.trim()
      ? renderHighlightedMarkdown(textModalInput.value)
      : `<span class="ai-preview-empty">尚未產生 AI 重點整理，點右上角「編輯文字」可手動輸入，或回到卡片點擊「AI 幫我整理重點」。</span>`;
    textModalPreview.style.display = "block";
    textModalInput.style.display = "none";
    toggleTextModalModeBtn.textContent = "編輯文字";
    textModalStatus.textContent = "螢光筆預覽模式（點擊「編輯文字」可修改）";
  } else {
    textModalPreview.style.display = "none";
    textModalInput.style.display = "block";
    toggleTextModalModeBtn.textContent = "預覽標記";
    textModalStatus.textContent = "修改會自動儲存至雲端";
  }
}

function openTextModal({ courseId, slide, field, cardTextarea, otherTextarea, previewEl, metaLabel }) {
  const isAi = field === "aiSummary";
  activeTextModalState = {
    courseId,
    slide,
    field,
    cardTextarea,
    otherTextarea,
    previewEl,
    dirty: false,
    mode: "edit"
  };
  textModalTitle.textContent = isAi ? "✨ AI 重點整理" : "我的註記";
  textModalMeta.textContent = metaLabel;
  textModalInput.value = cardTextarea.value;
  textModalInput.placeholder = isAi
    ? "點擊卡片上的「AI 幫我整理重點」產生摘要，或在此手動輸入編輯..."
    : "在這裡輸入即時註記（自動儲存）...";
  textModalInput.classList.toggle("is-ai", isAi);
  toggleTextModalModeBtn.style.display = isAi ? "inline-flex" : "none";

  if (isAi && cardTextarea.value.trim()) {
    setTextModalMode("preview");
  } else {
    setTextModalMode("edit");
  }
  textModal.classList.add("open");
}

function closeTextModal() {
  if (!textModal.classList.contains("open")) return;
  const state = activeTextModalState;
  activeTextModalState = null;
  textModal.classList.remove("open");

  if (state && state.dirty) {
    const val = textModalInput.value;
    const otherVal = state.otherTextarea.value;
    const timerKey = `${state.slide.id}:${state.field}`;
    clearTimeout(noteTimers[timerKey]);
    state.cardTextarea.value = val;
    if (state.previewEl) {
      state.previewEl.innerHTML = val.trim()
        ? renderHighlightedMarkdown(val)
        : `<span class="ai-preview-empty">點擊下方「AI 幫我整理重點」產生摘要（也可點「編輯」手動輸入）</span>`;
    }
    const payload = buildSlideUpdatePayload(state.slide, state.field, val, otherVal);
    Object.assign(state.slide, payload);
    saveSlideFields(state.courseId, state.slide.id, payload, "雲端同步中", "已貼上膠帶 ✓").finally(() => {
      if (pendingRenderAfterBlur) {
        pendingRenderAfterBlur = false;
        render();
      }
    });
  } else if (pendingRenderAfterBlur) {
    pendingRenderAfterBlur = false;
    render();
  }
}

function buildCourseNotesText(course) {
  const slidesArr = course.slides
    ? Object.entries(course.slides).map(([id, s]) => ({ id, ...s }))
    : [];
  const sortDir = sortSelectEl.value;
  slidesArr.sort((a, b) => (sortDir === "asc" ? a.timestamp - b.timestamp : b.timestamp - a.timestamp));

  const lines = [`# ${course.name}｜課堂筆記`, `匯出時間：${new Date().toLocaleString("zh-TW")}`, ""];
  if (slidesArr.length === 0) {
    lines.push("（目前尚無任何簡報或筆記）");
    return lines.join("\n");
  }

  slidesArr.forEach((slide, idx) => {
    const { note, aiSummary } = splitSlideContent(slide);
    const timeStr = new Date(slide.timestamp).toLocaleString("zh-TW", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
    const badgeText = slide.starred ? " (★ 重點)" : "";

    lines.push(`## #${idx + 1} [${slide.topic || "未分類"}]${badgeText}`);
    lines.push(`時間：${timeStr}｜上傳者：${slide.uploadedBy || "未知"}`);
    if (note.trim()) {
      lines.push("", "### 我的註記", note.trim());
    }
    if (aiSummary.trim()) {
      lines.push("", "### AI 重點整理", aiSummary.trim());
    }
    lines.push("", "---", "");
  });

  return lines.join("\n");
}

function render() {
  if (!currentUser) return;

  const courseList = Object.values(coursesMap);
  courseListEl.innerHTML = "";

  courseList.forEach((course) => {
    const slidesCount = course.slides ? Object.keys(course.slides).length : 0;
    const dotColor = getCourseDotColor(course.id);
    const li = document.createElement("li");
    li.className = "course-item" + (course.id === activeCourseId ? " active" : "");
    li.innerHTML = `
      <span class="course-item-label">
        <span class="course-dot" style="background: ${dotColor};"></span>
        <span>${escapeHtml(course.name)}</span>
      </span>
      <span class="course-count">${slidesCount}</span>
    `;
    li.onclick = () => {
      activeCourseId = course.id;
      topicFilterEl.value = "ALL";
      markFilterEl.value = "ALL";
      searchInputEl.value = "";
      editingAiSlides.clear();
      render();
    };
    courseListEl.appendChild(li);
  });

  const activeCourse = coursesMap[activeCourseId];
  if (!activeCourse) {
    currentCourseTitleEl.textContent = "請先在左側新增一門課程";
    membersRowEl.innerHTML = "";
    slidesGridEl.innerHTML = `
      <div class="empty-state">
        <p style="font-weight: 700; margin-bottom: 6px;">書包還是空的 📚</p>
        <p style="font-size: 0.9rem;">先在左側新增一門課程，或請同學用邀請連結邀你一起整理筆記！</p>
      </div>
    `;
    return;
  }

  currentCourseTitleEl.textContent = activeCourse.name;
  const memberEmails = Object.keys(activeCourse.members || {}).map(keyToEmail);
  membersRowEl.innerHTML =
    `<span>共編成員：</span>` +
    memberEmails.map((email) => `<span class="member-chip">${escapeHtml(email)}</span>`).join("");

  const slidesArr = activeCourse.slides
    ? Object.entries(activeCourse.slides).map(([id, s]) => ({ id, ...s }))
    : [];

  const currentFilter = topicFilterEl.value;
  const topics = [...new Set(slidesArr.map((s) => s.topic).filter(Boolean))];
  topicFilterEl.innerHTML =
    `<option value="ALL">全部主題</option>` +
    topics.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");
  if (topics.includes(currentFilter)) topicFilterEl.value = currentFilter;

  const query = searchInputEl.value.trim().toLowerCase();
  const markFilter = markFilterEl.value;

  let filteredSlides = [...slidesArr];
  if (topicFilterEl.value !== "ALL") {
    filteredSlides = filteredSlides.filter((s) => s.topic === topicFilterEl.value);
  }
  if (markFilter === "STAR") {
    filteredSlides = filteredSlides.filter((s) => Boolean(s.starred));
  }
  if (query) {
    filteredSlides = filteredSlides.filter((s) => {
      const { note, aiSummary } = splitSlideContent(s);
      return (
        (s.topic || "").toLowerCase().includes(query) ||
        note.toLowerCase().includes(query) ||
        aiSummary.toLowerCase().includes(query)
      );
    });
  }

  const sortDir = sortSelectEl.value;
  filteredSlides.sort((a, b) => (sortDir === "asc" ? a.timestamp - b.timestamp : b.timestamp - a.timestamp));

  slidesGridEl.innerHTML = "";
  if (filteredSlides.length === 0) {
    if (slidesArr.length === 0) {
      slidesGridEl.innerHTML = `
        <div class="empty-state">
          <p style="font-weight: 700; margin-bottom: 6px;">這堂課還沒有戰利品 🎒</p>
          <p style="font-size: 0.9rem;">快丟一張簡報、黑板或考卷照片吧，受邀的同學就會即時看到！</p>
        </div>
      `;
    } else {
      slidesGridEl.innerHTML = `
        <div class="empty-state">
          <p style="font-weight: 700; margin-bottom: 6px;">翻遍這本手帳都找不到 🧐</p>
          <p style="font-size: 0.9rem;">試著清除搜尋關鍵字，或把篩選條件調回「全部主題／全部標記」吧！</p>
        </div>
      `;
    }
    return;
  }

  filteredSlides.forEach((slide, idx) => {
    const card = document.createElement("article");
    card.className = "slide-card";
    const timeStr = new Date(slide.timestamp).toLocaleString("zh-TW", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });

    const { note: personalNote, aiSummary } = splitSlideContent(slide);
    const metaLabel = `${slide.topic || "未分類"} · #${idx + 1} · ${timeStr}`;
    const hasAi = Boolean(aiSummary.trim());
    const showAiTextarea = editingAiSlides.has(slide.id) || !hasAi;

    card.innerHTML = `
      <div class="slide-img-wrap" title="點擊放大檢視">
        <img src="${slide.imageUrl}" alt="${escapeHtml(slide.topic || "上課照片")}" />
        <button class="btn-rotate" type="button" data-rotate="${slide.id}" title="順時針旋轉 90°">↻ 旋轉</button>
      </div>
      <div class="slide-body">
        <div class="slide-meta">
          <div class="slide-meta-left">
            <span class="topic-tag">${escapeHtml(slide.topic || "未分類")}</span>
            <span>#${idx + 1} · ${timeStr}</span>
          </div>
          <div class="mark-row">
            <button class="tag-toggle star ${slide.starred ? "active" : ""}" type="button" data-mark="starred" title="標記考前重點">★ 重點</button>
          </div>
        </div>
        <div class="note-section">
          <div class="box-label-row">
            <span class="box-label" data-expand="note" title="點擊放大檢視與編輯">我的註記</span>
            <button class="btn-expand" type="button" data-expand="note" title="放大註記欄">⤢ 放大</button>
          </div>
          <textarea class="note-box" placeholder="在這裡輸入即時註記（自動儲存）...">${escapeHtml(personalNote)}</textarea>
        </div>
        <div class="note-section">
          <div class="box-label-row">
            <span class="box-label ai-label" data-expand="aiSummary" title="點擊放大檢視與編輯">✨ AI 重點整理</span>
            <div class="box-label-actions">
              <button class="btn-expand btn-edit-toggle" type="button" data-toggle-ai-edit>${showAiTextarea && hasAi ? "預覽" : "編輯"}</button>
              <button class="btn-expand" type="button" data-expand="aiSummary" title="放大 AI 重點整理欄">⤢ 放大</button>
            </div>
          </div>
          <div class="ai-preview" title="點擊放大查看螢光筆標記" style="display: ${showAiTextarea ? "none" : "block"};">${hasAi ? renderHighlightedMarkdown(aiSummary) : `<span class="ai-preview-empty">點擊下方「AI 幫我整理重點」後，重點摘要會顯示在這裡</span>`}</div>
          <textarea class="ai-box" style="display: ${showAiTextarea ? "block" : "none"};" placeholder="點擊下方「AI 幫我整理重點」後，重點摘要會顯示在這裡（也可手動編輯）...">${escapeHtml(aiSummary)}</textarea>
        </div>
        <div class="ai-action-row">
          <select class="ai-mode-select" aria-label="AI 整理模式">
            <option value="summary">重點摘要</option>
            <option value="bullets">條列重點</option>
            <option value="quiz">考前 3 題快問快答</option>
          </select>
          <button class="btn-ai" type="button" data-ai="${slide.id}">
            <span class="ai-sparkle">✨</span>
            <span class="ai-btn-label">AI 幫我整理重點</span>
          </button>
        </div>
        <div class="slide-footer">
          <span class="slide-uploader">上傳者：${escapeHtml(slide.uploadedBy || "")}</span>
          <button class="btn-danger" type="button" data-delete="${slide.id}">刪除</button>
        </div>
      </div>
    `;

    card.querySelector(".slide-img-wrap").onclick = () => {
      document.getElementById("lightboxImg").src = slide.imageUrl;
      document.getElementById("lightboxModal").classList.add("open");
    };

    const rotateBtn = card.querySelector("[data-rotate]");
    rotateBtn.onclick = async (e) => {
      e.stopPropagation();
      rotateBtn.disabled = true;
      rotateBtn.textContent = "旋轉中...";
      try {
        const rotatedUrl = await rotateDataUrl90(slide.imageUrl);
        slide.imageUrl = rotatedUrl;
        const ok = await saveSlideFields(activeCourse.id, slide.id, { imageUrl: rotatedUrl }, "雲端同步中", "↻ 照片已旋轉 90°");
        if (ok) {
          card.querySelector(".slide-img-wrap img").src = rotatedUrl;
        }
      } catch (err) {
        console.error(err);
        alert("旋轉失敗：" + err.message);
      } finally {
        rotateBtn.disabled = false;
        rotateBtn.textContent = "↻ 旋轉";
      }
    };

    const starBtn = card.querySelector("[data-mark='starred']");
    starBtn.onclick = () => {
      const nextVal = !slide.starred;
      slide.starred = nextVal;
      starBtn.classList.toggle("active", nextVal);
      const msg = nextVal ? "★ 已標記重點" : "已取消重點標記";
      saveSlideFields(activeCourse.id, slide.id, { starred: nextVal }, "雲端同步中", msg);
    };

    const noteTextarea = card.querySelector(".note-box");
    const aiTextarea = card.querySelector(".ai-box");
    const aiPreview = card.querySelector(".ai-preview");
    const aiToggleBtn = card.querySelector("[data-toggle-ai-edit]");
    const aiModeSelect = card.querySelector(".ai-mode-select");

    const topicEl = card.querySelector(".topic-tag");
    topicEl.style.cursor = "pointer";
    topicEl.title = "點擊修改主題分類";
    topicEl.onclick = async () => {
      const nextTopic = prompt("輸入新的主題分類（留空則為未分類）：", slide.topic || "");
      if (nextTopic === null) return;
      const trimmed = nextTopic.trim();
      slide.topic = trimmed;
      const ok = await saveSlideFields(
        activeCourse.id,
        slide.id,
        { topic: trimmed },
        "雲端同步中",
        trimmed ? `已改為「${trimmed}」` : "已設為未分類"
      );
      if (ok) render();
    };


    const syncAiPreview = () => {
      const val = aiTextarea.value;
      aiPreview.innerHTML = val.trim()
        ? renderHighlightedMarkdown(val)
        : `<span class="ai-preview-empty">點擊下方「AI 幫我整理重點」後，重點摘要會顯示在這裡</span>`;
    };

    const bindAutoSave = (textarea, otherTextarea, field) => {
      const timerKey = `${slide.id}:${field}`;
      let dirty = false;

      textarea.addEventListener("input", (e) => {
        dirty = true;
        const val = e.target.value;
        const otherVal = otherTextarea.value;
        if (field === "aiSummary") syncAiPreview();
        syncBadge.textContent = "儲存中...";
        clearTimeout(noteTimers[timerKey]);
        noteTimers[timerKey] = setTimeout(() => {
          dirty = false;
          const payload = buildSlideUpdatePayload(slide, field, val, otherVal);
          Object.assign(slide, payload);
          saveSlideFields(activeCourse.id, slide.id, payload, "已儲存", "已貼上膠帶 ✓");
        }, 500);
      });

      textarea.addEventListener("blur", (e) => {
        const val = e.target.value;
        const otherVal = otherTextarea.value;
        clearTimeout(noteTimers[timerKey]);
        if (dirty || splitSlideContent(slide).isLegacyMerged) {
          dirty = false;
          const payload = buildSlideUpdatePayload(slide, field, val, otherVal);
          Object.assign(slide, payload);
          saveSlideFields(activeCourse.id, slide.id, payload, "雲端同步中", "已貼上膠帶 ✓").finally(() => {
            if (pendingRenderAfterBlur && !textModal.classList.contains("open")) {
              pendingRenderAfterBlur = false;
              render();
            }
          });
        } else if (pendingRenderAfterBlur && !textModal.classList.contains("open")) {
          pendingRenderAfterBlur = false;
          render();
        }
      });
    };

    bindAutoSave(noteTextarea, aiTextarea, "note");
    bindAutoSave(aiTextarea, noteTextarea, "aiSummary");

    aiToggleBtn.onclick = () => {
      const isCurrentlyEditing = aiTextarea.style.display !== "none";
      if (isCurrentlyEditing) {
        editingAiSlides.delete(slide.id);
        syncAiPreview();
        aiTextarea.style.display = "none";
        aiPreview.style.display = "block";
        aiToggleBtn.textContent = "編輯";
      } else {
        editingAiSlides.add(slide.id);
        aiPreview.style.display = "none";
        aiTextarea.style.display = "block";
        aiToggleBtn.textContent = "預覽";
        aiTextarea.focus();
      }
    };

    aiPreview.onclick = () =>
      openTextModal({
        courseId: activeCourse.id,
        slide,
        field: "aiSummary",
        cardTextarea: aiTextarea,
        otherTextarea: noteTextarea,
        previewEl: aiPreview,
        metaLabel
      });

    card.querySelectorAll("[data-expand='note']").forEach((el) => {
      el.onclick = () =>
        openTextModal({
          courseId: activeCourse.id,
          slide,
          field: "note",
          cardTextarea: noteTextarea,
          otherTextarea: aiTextarea,
          previewEl: null,
          metaLabel
        });
    });

    card.querySelectorAll("[data-expand='aiSummary']").forEach((el) => {
      el.onclick = () =>
        openTextModal({
          courseId: activeCourse.id,
          slide,
          field: "aiSummary",
          cardTextarea: aiTextarea,
          otherTextarea: noteTextarea,
          previewEl: aiPreview,
          metaLabel
        });
    });

    const aiBtn = card.querySelector("[data-ai]");
    const aiBtnLabel = aiBtn.querySelector(".ai-btn-label");
    aiBtn.onclick = async () => {
      const mode = aiModeSelect.value;
      const originalLabel = aiBtnLabel.textContent;
      aiBtn.disabled = true;
      aiBtn.classList.add("is-loading");
      aiBtnLabel.textContent = "AI 整理中...";
      try {
        const summary = await summarizeSlideWithGemini(slide, mode);
        const currentNote = noteTextarea.value;
        aiTextarea.value = summary;
        syncAiPreview();
        editingAiSlides.delete(slide.id);
        aiTextarea.style.display = "none";
        aiPreview.style.display = "block";
        aiToggleBtn.textContent = "編輯";
        const payload = buildSlideUpdatePayload(slide, "aiSummary", summary, currentNote);
        Object.assign(slide, payload);
        await saveSlideFields(activeCourse.id, slide.id, payload, "AI 摘要已儲存", "✨ AI 重點已貼上！");
      } catch (err) {
        console.error(err);
        alert("AI 整理失敗：" + err.message);
      } finally {
        aiBtn.disabled = false;
        aiBtn.classList.remove("is-loading");
        aiBtnLabel.textContent = originalLabel;
      }
    };

    card.querySelector("[data-delete]").onclick = () => {
      if (confirm("確定要從雲端刪除這張照片與註記嗎？（所有共編成員都會看不到）")) {
        remove(ref(db, `courses/${activeCourse.id}/slides/${slide.id}`)).catch((err) =>
          alert("刪除失敗：" + err.message)
        );
      }
    };

    slidesGridEl.appendChild(card);
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

document.getElementById("addCourseBtn").onclick = async () => {
  if (!currentUser) return alert("請先登入");
  const input = document.getElementById("newCourseInput");
  const name = input.value.trim();
  if (!name) return;

  const btn = document.getElementById("addCourseBtn");
  btn.disabled = true;
  try {
    const newCourseRef = push(ref(db, "courses"));
    const myEmail = currentUser.email.trim().toLowerCase();
    const myKey = emailToKey(myEmail);
    const inviteCode = createInviteCode();

    await set(newCourseRef, {
      name,
      owner: myEmail,
      inviteCode,
      members: { [myKey]: true }
    });
    activeCourseId = newCourseRef.key;
    input.value = "";
    render();
  } catch (err) {
    console.error(err);
    alert("新增課程失敗：" + err.message);
  } finally {
    btn.disabled = false;
  }
};

document.getElementById("deleteCourseBtn").onclick = () => {
  const active = coursesMap[activeCourseId];
  if (!active) return;
  if (confirm(`確定要刪除「${active.name}」以及裡面所有雲端照片嗎？`)) {
    remove(ref(db, `courses/${active.id}`)).catch((err) => alert("刪除課程失敗：" + err.message));
  }
};

document.getElementById("imageUpload").addEventListener("change", async (e) => {
  const files = Array.from(e.target.files);
  const active = coursesMap[activeCourseId];
  if (!files.length) return;
  if (!currentUser) return alert("請先登入");
  if (!active) return alert("請先在左側建立或選擇一門課程");

  const topic = document.getElementById("topicInput").value.trim() || "未分類";
  syncBadge.textContent = "上傳中...";

  try {
    for (const file of files) {
      const imageUrl = await compressImageToDataUrl(file);
      if (!imageUrl) throw new Error("圖片壓縮失敗");

      const slideRef = push(ref(db, `courses/${active.id}/slides`));
      await set(slideRef, {
        imageUrl,
        topic,
        note: "",
        aiSummary: "",
        starred: false,
        timestamp: file.lastModified || Date.now(),
        uploadedBy: currentUser.email.toLowerCase()
      });
    }
    showToast(`已上傳 ${files.length} 張照片！`);
  } catch (err) {
    console.error(err);
    alert("上傳失敗：" + err.message);
  } finally {
    syncBadge.textContent = "雲端同步中";
    e.target.value = "";
  }
});

topicFilterEl.addEventListener("change", render);
markFilterEl.addEventListener("change", render);
searchInputEl.addEventListener("input", render);
sortSelectEl.addEventListener("change", render);

copyNotesBtn.onclick = async () => {
  const active = coursesMap[activeCourseId];
  if (!active) return alert("請先選擇一門課程");
  const text = buildCourseNotesText(active);
  try {
    await navigator.clipboard.writeText(text);
    showToast("📋 已複製整堂課筆記！");
  } catch (err) {
    alert("複製失敗，請改用「匯出 .txt」下載。");
  }
};

exportNotesBtn.onclick = () => {
  const active = coursesMap[activeCourseId];
  if (!active) return alert("請先選擇一門課程");
  const text = buildCourseNotesText(active);
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${active.name.replace(/[\\/:*?"<>|]/g, "_")}-課堂筆記.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast("⬇ 已匯出 .txt 筆記！");
};

const inviteModal = document.getElementById("inviteModal");
const inviteLinkInput = document.getElementById("inviteLinkInput");
const copyInviteLinkBtn = document.getElementById("copyInviteLinkBtn");

inviteBtn.onclick = async () => {
  const active = coursesMap[activeCourseId];
  if (!active) return alert("請先建立或選擇一門課程");
  try {
    document.getElementById("inviteCourseName").textContent = active.name;
    const code = await ensureInviteCode(active);
    inviteLinkInput.value = buildInviteUrl(active.id, code);
    copyInviteLinkBtn.textContent = "複製";
    inviteModal.classList.add("open");
  } catch (err) {
    alert("產生邀請連結失敗：" + err.message);
  }
};

copyInviteLinkBtn.onclick = async () => {
  if (!inviteLinkInput.value) return;
  await navigator.clipboard.writeText(inviteLinkInput.value);
  copyInviteLinkBtn.textContent = "已複製";
};

document.getElementById("closeInviteBtn").onclick = () => inviteModal.classList.remove("open");
document.getElementById("confirmInviteBtn").onclick = async () => {
  const emailInput = document.getElementById("inviteEmailInput");
  const email = emailInput.value.trim().toLowerCase();
  const active = coursesMap[activeCourseId];
  if (!active) return;
  if (!email || !email.includes("@")) {
    alert("請輸入有效的電子郵件地址。");
    return;
  }
  try {
    const key = emailToKey(email);
    await update(ref(db, `courses/${active.id}/members`), { [key]: true });
    emailInput.value = "";
    inviteModal.classList.remove("open");
  } catch (err) {
    alert("加入成員失敗：" + err.message);
  }
};

document.getElementById("lightboxModal").onclick = (e) => e.currentTarget.classList.remove("open");
inviteModal.onclick = (e) => {
  if (e.target === inviteModal) inviteModal.classList.remove("open");
};

textModalInput.addEventListener("input", () => {
  if (!activeTextModalState) return;
  const state = activeTextModalState;
  const val = textModalInput.value;
  const otherVal = state.otherTextarea.value;
  const timerKey = `${state.slide.id}:${state.field}`;
  state.dirty = true;
  state.cardTextarea.value = val;
  if (state.previewEl) {
    state.previewEl.innerHTML = val.trim()
      ? renderHighlightedMarkdown(val)
      : `<span class="ai-preview-empty">點擊下方「AI 幫我整理重點」產生摘要，或點「編輯」手動輸入</span>`;
  }
  textModalStatus.textContent = "儲存中...";
  syncBadge.textContent = "儲存中...";
  clearTimeout(noteTimers[timerKey]);
  noteTimers[timerKey] = setTimeout(() => {
    const payload = buildSlideUpdatePayload(state.slide, state.field, val, otherVal);
    Object.assign(state.slide, payload);
    state.dirty = false;
    saveSlideFields(state.courseId, state.slide.id, payload, "已儲存", "已貼上膠帶 ✓").then((ok) => {
      if (activeTextModalState === state && !state.dirty) {
        textModalStatus.textContent = ok ? "已儲存至雲端" : "儲存失敗";
      }
    });
  }, 500);
});

toggleTextModalModeBtn.onclick = () => {
  if (!activeTextModalState) return;
  setTextModalMode(activeTextModalState.mode === "preview" ? "edit" : "preview");
};

closeTextModalBtn.onclick = closeTextModal;
textModal.onclick = (e) => {
  if (e.target === textModal) closeTextModal();
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeTextModal();
    document.getElementById("lightboxModal").classList.remove("open");
  }
});
