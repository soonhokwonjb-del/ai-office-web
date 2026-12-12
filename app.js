/* AI 비서실 — 피클 · 메타 뮤즈 · 클로드 듀엣
 * 대상: ai-office-relay (FastAPI)
 * 비밀값 없음: config.js 에는 구글 클라이언트 ID 와 릴레이 주소만 둡니다.
 */
(() => {
  "use strict";

  const CFG = window.AI_OFFICE_CONFIG || {};
  const RELAY = String(CFG.RELAY_URL || "").trim().replace(/\/+$/, "");
  const DEMO = location.hash.replace(/^#/, "").split(/[,&]/).includes("demo");

  const SESSION_KEY = "ai_office_session";
  const EMAIL_KEY = "ai_office_email";
  const EXPIRES_KEY = "ai_office_expires_at";
  const MODE_KEY = "ai_office_mode";
  const TURNS_KEY = "ai_office_turns";
  const CONTINUED_KEY = "ai_office_continued";
  const TURN_CHOICES = [4, 6, 8, 12, 16];
  const CONTINUE_TURNS = 8; // '이어서 +8턴' 은 항상 8턴 회의로 잇습니다.
  const SESSION_TTL_HOURS = 24; // 릴레이 기본값(SESSION_TTL_HOURS=24)과 맞춥니다.

  const SPEAKERS = {
    me: { name: "나", avatar: "나", role: "지시" },
    muse: { name: "메타 뮤즈", avatar: "🎵", role: "기획·카피·아이디어" },
    pickle: { name: "피클 AI", avatar: "🥒", role: "실행·브라우저·메일" },
    duet: { name: "클로드 듀엣", avatar: "🎻", role: "검토·비교·정리" },
  };

  const TARGET_LABELS = {
    all: "전체 회의",
    pickle: "피클 AI",
    muse: "메타 뮤즈",
    duet: "클로드 듀엣",
  };

  // 탭을 닫아도 24시간 로그인이 유지되도록 localStorage 를 씁니다.
  const storage = {
    get(key, fallback) {
      try {
        const value = localStorage.getItem(key);
        return value === null ? fallback : value;
      } catch (error) {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem(key, value);
      } catch (error) {
        /* 사파리 프라이빗 모드 등: 저장 실패는 무시 */
      }
    },
    remove(key) {
      try {
        localStorage.removeItem(key);
      } catch (error) {
        /* ignore */
      }
    },
  };

  // 서버의 expires_at 은 epoch 초. 밀리초로 와도 받아 줍니다.
  function readExpiresAt(raw) {
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.round(value > 1e12 ? value / 1000 : value);
  }

  // expires_at 이 없던 예전 세션은 서명된 토큰 안의 exp 로 만료 시각을 되살립니다.
  function tokenExpiry(token) {
    try {
      const payload = String(token || "").split(".")[0];
      if (!payload) return 0;
      const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
      const claims = JSON.parse(json);
      return readExpiresAt(claims && claims.exp);
    } catch (error) {
      return 0;
    }
  }

  // sessionStorage 시절 세션이 남아 있으면 한 번 옮겨 와 다시 로그인하지 않게 합니다.
  function migrateSession() {
    try {
      if (localStorage.getItem(SESSION_KEY)) return;
      const token = sessionStorage.getItem(SESSION_KEY);
      if (!token) return;
      const email = sessionStorage.getItem(EMAIL_KEY);
      const expires = tokenExpiry(token);
      localStorage.setItem(SESSION_KEY, token);
      if (email) localStorage.setItem(EMAIL_KEY, email);
      if (expires) localStorage.setItem(EXPIRES_KEY, String(expires));
    } catch (error) {
      /* ignore */
    }
  }

  migrateSession();

  // 이미 이어간 회의는 새로고침해도 버튼이 다시 나오지 않도록 회의 id 를 남깁니다.
  function readContinued() {
    try {
      const list = JSON.parse(storage.get(CONTINUED_KEY, "[]"));
      return new Set(Array.isArray(list) ? list.filter((id) => typeof id === "string" && id) : []);
    } catch (error) {
      return new Set();
    }
  }

  function saveContinued() {
    storage.set(CONTINUED_KEY, JSON.stringify(Array.from(state.continued).slice(-100)));
  }

  const savedSession = storage.get(SESSION_KEY, "");
  const savedExpires = readExpiresAt(storage.get(EXPIRES_KEY, "")) || tokenExpiry(savedSession);
  const savedTurns = Number(storage.get(TURNS_KEY, "4"));
  const state = {
    session: savedSession,
    email: storage.get(EMAIL_KEY, ""),
    expiresAt: savedExpires,
    mode: storage.get(MODE_KEY, "single") === "meeting" ? "meeting" : "single",
    turns: TURN_CHOICES.includes(savedTurns) ? savedTurns : 4,
    tab: "desk",
    awaiting: false,
    continuing: false,
    continued: readContinued(),
    deskSeen: new Set(),
    roomItems: [],
    clearedBefore: null,
    feedSig: "",
    timers: {},
  };

  class ApiError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function speakerForSource(source) {
    if (source === "pickle") return "pickle";
    if (source === "duet") return "duet";
    return "muse";
  }

  function stripHeader(text) {
    const value = String(text || "");
    const withoutHeader = value.replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제:\s*/, "");
    return withoutHeader.split("\n\n")[0].trim();
  }

  function fmtTime(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function autosize(node) {
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 132)}px`;
  }

  // ------------------------------------------------------------------ API
  async function api(path, { method = "GET", body = null } = {}) {
    if (!RELAY) throw new ApiError(0, "config.js 의 RELAY_URL 을 먼저 채워 주세요.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 70000);
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (state.session) headers.Authorization = `Bearer ${state.session}`;

    let response;
    try {
      response = await fetch(`${RELAY}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      throw new ApiError(0, "서버에 닿지 않았어요. Render가 잠들어 있으면 첫 요청에 1분쯤 걸려요.");
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 401) {
      logout("세션이 만료됐어요. 다시 로그인해 주세요.");
      throw new ApiError(401, "로그인이 필요해요.");
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = data && data.detail;
      const message =
        typeof detail === "string" ? detail : (detail && detail.message) || `요청이 실패했어요 (${response.status})`;
      throw new ApiError(response.status, message);
    }
    return data;
  }

  // -------------------------------------------------------------- 화면 상태
  function setStatus(root, text, kind = "") {
    const node = root.querySelector("[data-status]");
    if (!node) return;
    node.textContent = text || "";
    node.dataset.kind = kind;
  }

  function setDeskStatus(text, kind = "") {
    const panel = $("#panel-desk");
    if (panel) setStatus(panel.querySelector("[data-composer]"), text, kind);
  }

  function setRoomStatus(text, kind = "") {
    const node = $("#room-status");
    if (!node) return;
    node.textContent = text || "";
    node.dataset.kind = kind;
  }

  function setAllStatuses(text, kind = "") {
    $$("[data-composer]").forEach((root) => setStatus(root, text, kind));
  }

  function applyMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    storage.set(MODE_KEY, state.mode);
    $$("[data-composer]").forEach((root) => {
      $$("[data-mode]", root).forEach((button) => {
        const on = button.dataset.mode === state.mode;
        button.classList.toggle("is-on", on);
        button.setAttribute("aria-pressed", on ? "true" : "false");
      });
      const pills = $("[data-turns-group]", root);
      if (pills) pills.classList.toggle("hidden", state.mode !== "meeting");
      const target = $("[data-target]", root);
      const hint = $("[data-target-hint]", root);
      if (state.mode === "meeting") {
        target.value = "all";
        target.disabled = true;
        target.setAttribute("aria-disabled", "true");
        if (hint) hint.textContent = "메타 뮤즈부터 시작해요";
      } else {
        target.disabled = false;
        target.removeAttribute("aria-disabled");
        if (target.value === "all") target.value = "pickle";
        if (hint) hint.textContent = "";
      }
      $$("[data-turns]", root).forEach((pill) => {
        pill.classList.toggle("is-on", Number(pill.dataset.turns) === state.turns);
      });
      const input = $("[data-input]", root);
      if (input) {
        input.placeholder =
          state.mode === "meeting"
            ? `회의 주제를 적어 주세요 · ${state.turns}턴`
            : "지시할 내용을 적어 주세요";
      }
    });
  }

  function applyTurns(turns) {
    state.turns = TURN_CHOICES.includes(Number(turns)) ? Number(turns) : 4;
    storage.set(TURNS_KEY, String(state.turns));
    $$("[data-composer]").forEach((root) => {
      $$("[data-turns]", root).forEach((pill) => {
        pill.classList.toggle("is-on", Number(pill.dataset.turns) === state.turns);
      });
      const input = $("[data-input]", root);
      if (input && state.mode === "meeting") input.placeholder = `회의 주제를 적어 주세요 · ${state.turns}턴`;
    });
  }

  // --------------------------------------------------------------- 말풍선
  function bubble(speakerKey, text, { time = null, badge = null } = {}) {
    const speaker = SPEAKERS[speakerKey] || SPEAKERS.me;
    const wrap = el("div", `msg ${speakerKey === "me" ? "msg-me" : "msg-left"}`);
    wrap.dataset.speaker = speakerKey;

    const avatar = el("div", "avatar", speaker.avatar);
    avatar.setAttribute("aria-hidden", "true");

    const body = el("div", "msg-body");
    const head = el("div", "msg-head");
    head.append(el("span", "msg-name", speaker.name));
    if (badge) head.append(el("span", "msg-badge", badge));
    if (time) head.append(el("span", "msg-time", fmtTime(time)));

    const content = el("div", "bubble", text);
    body.append(head, content);

    if (speakerKey === "me") wrap.append(body, avatar);
    else wrap.append(avatar, body);
    return wrap;
  }

  function relayBadge(turn, max, speakerKey, done) {
    const speaker = SPEAKERS[speakerKey];
    const label = done ? `${speaker.name} 답변` : `${speaker.name}에게 전달 중`;
    const badge = el("div", "relay-badge", `🤝 회의 ${turn}/${max} · ${label}`);
    badge.dataset.speaker = speakerKey;
    return badge;
  }

  // -------------------------------------------------- 이어서 회의(+8턴)
  // 마지막 턴(turns_left === 0)이 답변 완료된 회의만 이어갈 수 있습니다.
  function meetingFinished(item) {
    return Boolean(item && item.meeting_id && item.status === "done" && Number(item.turns_left) === 0);
  }

  function canContinue(item) {
    return meetingFinished(item) && !state.continued.has(item.meeting_id);
  }

  // 직전 결론은 앞부분 300~500자를 다듬어 다음 회의의 컨텍스트로 넣습니다.
  function conclusionExcerpt(item, limit = 480) {
    const compact = String(item.reply || "").replace(/\s+/g, " ").trim();
    if (compact.length <= limit) return compact;
    return `${compact.slice(0, limit - 1).trimEnd()}…`;
  }

  function continuationMessage(item) {
    const topic = String(item.topic || stripHeader(item.message) || "앞선 회의").trim();
    const speaker = SPEAKERS[speakerForSource(item.source)] || SPEAKERS.muse;
    const excerpt = conclusionExcerpt(item) || "정리된 결론 없음";
    return [
      `${topic} — 이어서 +${CONTINUE_TURNS}턴`,
      "",
      `앞선 ${item.max_turns}턴 회의의 마지막 결론(${speaker.name}): "${excerpt}"`,
      "",
      `이 결론을 출발점으로 ${CONTINUE_TURNS}턴을 더 논의해 주세요. 이미 정한 것은 되풀이하지 말고 남은 쟁점과 실행 항목에 집중해 주세요.`,
    ].join("\n");
  }

  function composerFor(tab = state.tab) {
    return $(`[data-composer="${tab === "room" ? "room" : "desk"}"]`);
  }

  function continueRow(item) {
    const row = el("div", "continue-row");
    const button = el("button", "continue-btn", `이어서 +${CONTINUE_TURNS}턴`);
    button.type = "button";
    button.dataset.continue = item.meeting_id;
    button.setAttribute("aria-label", `${item.topic || "이 회의"} 회의를 이어서 ${CONTINUE_TURNS}턴 더 진행`);
    button.addEventListener("click", () => continueMeeting(button, item));
    row.append(button, el("span", "continue-hint", `${item.max_turns}턴 회의가 끝났어요`));
    return row;
  }

  // 주제 + 직전 결론을 컨텍스트로 담아 8턴 회의를 바로 시작합니다.
  async function continueMeeting(button, item) {
    const meetingId = item.meeting_id;
    if (state.continuing || !meetingId || state.continued.has(meetingId)) return;
    const root = composerFor();

    if (DEMO) {
      button.disabled = true;
      button.textContent = "데모에서는 이어갈 수 없어요";
      return;
    }

    state.continuing = true;
    const buttons = $$("[data-continue]");
    buttons.forEach((node) => {
      node.disabled = true;
    });
    button.textContent = "이어서 시작하는 중…";
    if (root) setStatus(root, "이어서 8턴 회의를 시작하는 중…", "wait");

    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: { message: continuationMessage(item), target: "all", meeting_turns: CONTINUE_TURNS },
      });
      state.continued.add(meetingId);
      saveContinued();
      state.awaiting = true;
      buttons.forEach((node) => {
        if (node.dataset.continue !== meetingId) {
          node.disabled = false;
          return;
        }
        node.textContent = `이어서 ${CONTINUE_TURNS}턴 시작됨`;
        node.classList.add("is-done");
      });
      if (root) setStatus(root, `이어서 ${CONTINUE_TURNS}턴 회의를 시작했어요 · 다음 답변을 기다려요`, "wait");
      if (state.tab === "room") await loadFeed(true);
      else await pollReplies(true);
    } catch (error) {
      buttons.forEach((node) => {
        node.disabled = false;
        node.textContent = `이어서 +${CONTINUE_TURNS}턴`;
        node.classList.remove("is-done");
      });
      if (root) setStatus(root, error.message, "error");
    } finally {
      state.continuing = false;
    }
  }

  // -------------------------------------------------------------- 지시 탭
  function deskCard(item) {
    const meeting = Boolean(item.meeting_id);
    const speakerKey = speakerForSource(item.source);
    const card = el("article", `reply-card speaker-${speakerKey}`);

    const top = el("div", "reply-top");
    const chip = el("span", `chip chip-${speakerKey}`);
    chip.append(el("span", "chip-dot", ""));
    chip.append(el("span", "chip-name", SPEAKERS[speakerKey].name));
    top.append(chip);
    if (meeting) top.append(el("span", "chip chip-plain", `회의 ${item.turn_index}/${item.max_turns}`));
    top.append(el("span", "reply-time", fmtTime(item.replied_at || item.created_at)));
    card.append(top);

    const question = meeting && item.turn_index > 1 ? "" : meeting ? stripHeader(item.message) : item.message;
    if (question) card.append(el("p", "reply-question", question));
    card.append(el("p", "reply-text", item.reply || ""));
    if (canContinue(item)) card.append(continueRow(item));

    return card;
  }

  function appendDesk(items, { replace = false } = {}) {
    const list = $("#desk-replies");
    if (!list) return;
    if (replace) list.replaceChildren();
    const empty = $("#desk-empty");
    if (empty) empty.remove();
    if (!items.length) {
      list.append(el("p", "empty", "아직 받은 답변이 없어요."));
      return;
    }
    items.forEach((item) => list.append(deskCard(item)));
    const scroll = $("#desk-scroll");
    if (scroll) scroll.scrollTop = scroll.scrollHeight;
  }

  async function pollReplies(force = false) {
    if (DEMO) {
      if (force) appendDesk(demoReplies(), { replace: true });
      return;
    }
    if (!state.session) return;
    try {
      const data = await api("/api/muse-chat/replies?limit=50");
      const fresh = (data.items || []).filter((item) => !state.deskSeen.has(item.id));
      if (fresh.length) {
        fresh.forEach((item) => state.deskSeen.add(item.id));
        appendDesk(fresh);
        state.awaiting = false;
        setAllStatuses("답변이 도착했어요", "done");
        setTimeout(() => {
          if (!state.awaiting) setAllStatuses("");
        }, 5000);
        // 화면에 표시한 즉시 확인 처리
        api("/api/muse-chat/ack", { method: "POST", body: { ids: fresh.map((item) => item.id) } }).catch(() => {});
      } else if (!state.awaiting) {
        setAllStatuses("");
      }
    } catch (error) {
      if (error.status !== 401) setAllStatuses(error.message, "error");
    }
  }

  // -------------------------------------------------------------- 채팅방 탭
  function renderRoom(items) {
    const chat = $("#chat");
    if (!chat) return;
    const nearBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 90;
    const visible = items.filter((item) => !state.clearedBefore || item.created_at > state.clearedBefore);
    chat.replaceChildren();

    if (!visible.length) {
      chat.append(
        el(
          "p",
          "empty",
          state.clearedBefore ? "화면에서 정리했어요. '되돌리기'로 다시 볼 수 있어요." : "아직 대화가 없어요. 아래에서 말을 걸어 보세요."
        )
      );
    }

    visible.forEach((item) => {
      const meeting = Boolean(item.meeting_id);
      const max = item.max_turns || 0;
      const speakerKey = speakerForSource(item.source);

      if (meeting && item.turn_index > 1) {
        chat.append(relayBadge(item.turn_index, max, speakerKey, item.status === "done"));
      } else {
        const text = meeting ? stripHeader(item.message) : item.message;
        if (text) {
          chat.append(bubble("me", text, { time: item.created_at, badge: meeting ? `회의 1/${max}` : null }));
        }
      }
      if (item.reply) {
        chat.append(
          bubble(speakerKey, item.reply, {
            time: item.replied_at,
            badge: meeting ? `회의 ${item.turn_index}/${max}` : null,
          })
        );
      }
      if (canContinue(item)) chat.append(continueRow(item));
    });

    const pending = items.find((item) => item.status === "pending");
    if (pending) {
      const who = SPEAKERS[speakerForSource(pending.source)].name;
      setRoomStatus(`다음 답변을 기다려요 · ${who} 차례`, "wait");
    } else {
      setRoomStatus("28초마다 새로 확인해요", "");
    }

    if (nearBottom) chat.scrollTop = chat.scrollHeight;
  }

  async function loadFeed(force = false) {
    if (DEMO) {
      state.roomItems = demoFeed();
      renderRoom(state.roomItems);
      return;
    }
    if (!state.session) return;
    try {
      const data = await api("/api/agent-chat/feed?limit=200");
      const items = data.items || [];
      const signature = items.map((item) => `${item.id}:${item.status}:${item.replied_at || ""}`).join("|");
      if (!force && signature === state.feedSig) return;
      state.feedSig = signature;
      state.roomItems = items;
      renderRoom(items);
    } catch (error) {
      if (error.status !== 401) setRoomStatus(error.message, "error");
    }
  }

  // ---------------------------------------------------------------- 보내기
  function selectedTarget(root) {
    const select = $("[data-target]", root);
    return select ? select.value : "pickle";
  }

  async function sendMessage(root) {
    const input = $("[data-input]", root);
    const button = $("[data-send]", root);
    const text = input.value.trim();
    if (!text) {
      setStatus(root, "보낼 내용을 먼저 적어 주세요", "warn");
      input.focus();
      return;
    }

    if (DEMO) {
      input.value = "";
      autosize(input);
      setStatus(root, "데모 화면이라 실제로 보내지지는 않아요", "warn");
      return;
    }

    const meeting = state.mode === "meeting";
    const target = meeting ? "all" : selectedTarget(root);
    const payload = { message: text, target, meeting_turns: meeting ? state.turns : 1 };
    const who = meeting ? "메타 뮤즈" : TARGET_LABELS[target] || "담당";

    button.disabled = true;
    input.disabled = true;
    setStatus(root, "보내는 중…", "wait");

    try {
      await api("/api/muse-chat/send", { method: "POST", body: payload });
      input.value = "";
      autosize(input);
      state.awaiting = true;
      setStatus(root, meeting ? `${state.turns}턴 회의를 시작했어요 · 다음 답변을 기다려요 (${who})` : `보냈어요 · 다음 답변을 기다려요 (${who})`, "wait");
      if (state.tab === "room") await loadFeed(true);
      else await pollReplies(true);
    } catch (error) {
      setStatus(root, error.message, "error");
    } finally {
      button.disabled = false;
      input.disabled = false;
      input.focus();
    }
  }

  // ------------------------------------------------------------------ 탭
  function setTab(tab) {
    state.tab = tab === "room" ? "room" : "desk";
    const desk = state.tab === "desk";
    $("#tab-btn-desk").classList.toggle("is-active", desk);
    $("#tab-btn-room").classList.toggle("is-active", !desk);
    $("#tab-btn-desk").setAttribute("aria-selected", desk ? "true" : "false");
    $("#tab-btn-room").setAttribute("aria-selected", desk ? "false" : "true");
    $("#panel-desk").classList.toggle("hidden", !desk);
    $("#panel-room").classList.toggle("hidden", desk);
    if (desk) pollReplies(true);
    else loadFeed(true);
  }

  function startPolling() {
    clearInterval(state.timers.desk);
    clearInterval(state.timers.room);
    state.timers.desk = setInterval(() => {
      if (state.tab === "desk" && document.visibilityState === "visible") pollReplies();
    }, 25000);
    state.timers.room = setInterval(() => {
      if (state.tab === "room" && document.visibilityState === "visible") loadFeed();
    }, 28000);
  }

  // --------------------------------------------------------------- 로그인
  function loginNote(text) {
    const node = $("#login-note");
    if (node) node.textContent = text || "";
  }

  function showLogin(note = "") {
    clearInterval(state.timers.desk);
    clearInterval(state.timers.room);
    $("#app-view").classList.add("hidden");
    $("#login-view").classList.remove("hidden");
    loginNote(note);
    if (!DEMO) {
      initGoogle();
    }
  }

  function showApp() {
    $("#login-view").classList.add("hidden");
    $("#app-view").classList.remove("hidden");
    $("#me-email").textContent = DEMO ? "데모 모드" : state.email || "";
    $("#demo-banner").classList.toggle("hidden", !DEMO);
    startPolling();
    setTab("desk");
  }

  function sessionExpired() {
    return Boolean(state.session && state.expiresAt && state.expiresAt * 1000 <= Date.now());
  }

  // 만료·401·로그아웃 어느 길로도 세션 흔적은 localStorage 에서 깨끗이 지웁니다.
  function clearSession() {
    state.session = "";
    state.email = "";
    state.expiresAt = 0;
    storage.remove(SESSION_KEY);
    storage.remove(EMAIL_KEY);
    storage.remove(EXPIRES_KEY);
  }

  function logout(note = "") {
    state.awaiting = false;
    state.deskSeen = new Set();
    state.feedSig = "";
    clearSession();
    showLogin(note);
  }

  async function onCredential(response) {
    loginNote("확인 중…");
    try {
      const result = await fetch(`${RELAY}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: response.credential }),
      });
      const data = await result.json().catch(() => ({}));
      if (!result.ok) {
        const detail = data && data.detail;
        loginNote(typeof detail === "string" ? detail : (detail && detail.message) || "로그인에 실패했어요.");
        return;
      }
      const expiresAt =
        readExpiresAt(data.expires_at) || Math.round(Date.now() / 1000) + SESSION_TTL_HOURS * 3600;
      state.session = data.session_token || "";
      state.email = data.email || "";
      state.expiresAt = expiresAt;
      storage.set(SESSION_KEY, state.session);
      storage.set(EMAIL_KEY, state.email);
      storage.set(EXPIRES_KEY, String(expiresAt));
      loginNote("");
      showApp();
    } catch (error) {
      loginNote("서버에 닿지 않았어요. Render가 잠들어 있으면 잠시 뒤 다시 시도해 주세요.");
    }
  }

  function initGoogle(attempt = 0) {
    const clientId = String(CFG.GOOGLE_CLIENT_ID || "").trim();
    if (!clientId || clientId.startsWith("YOUR_")) {
      loginNote("config.js 의 GOOGLE_CLIENT_ID 를 먼저 채워 주세요.");
      return;
    }
    if (!RELAY) {
      loginNote("config.js 의 RELAY_URL 을 먼저 채워 주세요.");
      return;
    }
    const google = window.google;
    if (!google || !google.accounts || !google.accounts.id) {
      if (attempt < 40) {
        setTimeout(() => initGoogle(attempt + 1), 250);
      } else {
        loginNote("구글 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.");
      }
      return;
    }
    google.accounts.id.initialize({
      client_id: clientId,
      callback: onCredential,
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    const slot = $("#gsi-button");
    if (slot) {
      slot.replaceChildren();
      const width = Math.max(200, Math.min(300, slot.clientWidth || 300));
      google.accounts.id.renderButton(slot, {
        type: "standard",
        theme: "filled_black",
        size: "large",
        shape: "pill",
        text: "signin_with",
        logo_alignment: "left",
        locale: "ko",
        width,
      });
    }
  }

  async function validateSession() {
    try {
      await api("/api/muse-chat/signal");
    } catch (error) {
      if (error.status === 401) return;
      setDeskStatus(error.message, "error");
    }
  }

  // ------------------------------------------------------------- 데모 데이타
  function demoFeed() {
    const now = Date.now();
    const at = (minutesAgo) => new Date(now - minutesAgo * 60000).toISOString();
    const topic = "12월 첫 주 비서실 운영안";
    const meetingId = "demo-meeting-1";
    const relay = (turn, max, prev) => `[자동 회의 ${turn}/${max}] 주제: ${topic}\n\n직전 답변(${prev}): "…"\n\n이어서 발언해 주세요.`;
    return [
      {
        id: "demo-1",
        message: "이번 주 일정 요약해 줘",
        source: "pickle",
        status: "done",
        reply: "화요일 09:00 OJK 검사 Exit Meeting, 수요일 17:00 정산 마감, 금요일 15:30 동욱 진도면담 — 세 건입니다.",
        created_at: at(52),
        replied_at: at(51),
        acked: true,
        meeting_id: null,
        topic: null,
        turn_index: null,
        max_turns: null,
        turns_left: null,
      },
      {
        id: "demo-2",
        message: `[자동 회의 1/4] 주제: ${topic}`,
        source: "agent-room",
        status: "done",
        reply: "이번 주는 ① 검사 마무리 ② 연말 정산 ③ 자녀 학교 일정, 세 축으로 나누는 게 좋겠습니다. 실행 순서부터 정리해 볼게요.",
        created_at: at(38),
        replied_at: at(37),
        acked: false,
        meeting_id: meetingId,
        topic,
        turn_index: 1,
        max_turns: 4,
        turns_left: 3,
      },
      {
        id: "demo-3",
        message: relay(2, 4, "메타 뮤즈"),
        source: "pickle",
        status: "done",
        reply: "화요일 09:00 검사, 수요일 17:00 정산 마감으로 잡고 캘린더에 넣었습니다. 검사 자료는 월요일 오후에 공유해 둘게요.",
        created_at: at(36),
        replied_at: at(35),
        acked: false,
        meeting_id: meetingId,
        topic,
        turn_index: 2,
        max_turns: 4,
        turns_left: 2,
      },
      {
        id: "demo-4",
        message: relay(3, 4, "피클 AI"),
        source: "duet",
        status: "done",
        reply: "이틀 연속 마감은 리스크가 있습니다. 정산 마감을 목요일로 미루고, 검사 자료는 월요일 오전 공유를 추천합니다.",
        created_at: at(34),
        replied_at: at(33),
        acked: false,
        meeting_id: meetingId,
        topic,
        turn_index: 3,
        max_turns: 4,
        turns_left: 1,
      },
      {
        id: "demo-5",
        message: relay(4, 4, "클로드 듀엣"),
        source: "agent-room",
        status: "done",
        reply: "정리했습니다. ① 검사 자료는 월요일 오전 공유 ② 정산 마감은 목요일 17:00 ③ 동욱 진도면담은 그대로 금요일 15:30. 이 세 줄로 이번 주를 마무리하면 됩니다.",
        created_at: at(31),
        replied_at: at(30),
        acked: false,
        meeting_id: meetingId,
        topic,
        turn_index: 4,
        max_turns: 4,
        turns_left: 0,
      },
    ];
  }

  function demoReplies() {
    return demoFeed().filter((item) => item.reply);
  }

  // ------------------------------------------------------------------ 부트
  function bindComposer(root) {
    const input = $("[data-input]", root);
    const send = $("[data-send]", root);
    $$("[data-mode]", root).forEach((button) => {
      button.addEventListener("click", () => applyMode(button.dataset.mode));
    });
    $$("[data-turns]", root).forEach((pill) => {
      pill.addEventListener("click", () => applyTurns(Number(pill.dataset.turns)));
    });
    if (send) send.addEventListener("click", () => sendMessage(root));
    if (input) {
      input.addEventListener("input", () => autosize(input));
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          sendMessage(root);
        }
      });
    }
  }

  function bindGlobal() {
    $$("[data-composer]").forEach(bindComposer);
    $$(".tab").forEach((tab) => tab.addEventListener("click", () => setTab(tab.dataset.tab)));
    $("#logout").addEventListener("click", () => logout("로그아웃했어요."));
    $("#room-clear").addEventListener("click", () => {
      if (!state.roomItems.length) return;
      state.clearedBefore = state.roomItems[state.roomItems.length - 1].created_at;
      $("#room-undo").classList.remove("hidden");
      renderRoom(state.roomItems);
    });
    $("#room-undo").addEventListener("click", () => {
      state.clearedBefore = null;
      $("#room-undo").classList.add("hidden");
      renderRoom(state.roomItems);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (sessionExpired()) {
        logout("로그인 유지 기간(24시간)이 지났어요. 다시 로그인해 주세요.");
        return;
      }
      if (state.tab === "desk") pollReplies();
      else loadFeed();
    });
  }

  function boot() {
    bindGlobal();
    applyMode(state.mode);
    applyTurns(state.turns);

    if (DEMO) {
      showApp();
      state.roomItems = demoFeed();
      renderRoom(state.roomItems);
      appendDesk(demoReplies(), { replace: true });
      setStatus($("#panel-desk").querySelector("[data-composer]"), "데모 화면이에요 · 실제 릴레이에 연결되지 않습니다", "warn");
      return;
    }

    if (!RELAY) {
      showLogin("config.js 의 RELAY_URL 을 먼저 채워 주세요.");
      return;
    }

    if (state.session) {
      if (sessionExpired()) {
        clearSession();
        showLogin("로그인 유지 기간(24시간)이 지났어요. 다시 로그인해 주세요.");
        return;
      }
      showApp();
      validateSession();
    } else {
      showLogin();
    }
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
