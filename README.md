# AI Office Web — AI 비서실 대시보드

피클 · 메타 뮤즈 · 클로드 듀엣이 한 방에서 말하는 화면입니다.
`ai-office-relay` (Render) 하나를 바라보는 정적 페이지라, GitHub Pages 에 그대로 올릴 수 있습니다.

- 로그인: Google 계정 (릴레이가 ID 토큰을 검증)
- 세션: `localStorage` 에 저장해 탭을 닫아도 24시간 유지. 만료·`401`·로그아웃이면 지우고 로그인 화면으로 돌아갑니다.
- 비밀값 없음: `config.js` 에는 **구글 클라이언트 ID**와 **릴레이 주소**만 둡니다.

## 1. 설정

`config.js` 두 줄만 채우면 됩니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abc.apps.googleusercontent.com", // 릴레이의 GOOGLE_CLIENT_ID 와 같은 값
  RELAY_URL: "https://ai-office-relay.onrender.com",              // 끝에 / 없이
};
```

Google Cloud Console → **API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션)**:

- **승인된 JavaScript 원본** 에 대시보드 주소를 넣습니다.
  - GitHub Pages: `https://<아이디>.github.io`
  - 로컬 테스트: `http://localhost:8000`
- 리디렉션 URI 는 필요 없습니다(Google Identity Services 팝업 방식).

릴레이 쪽 `ALLOWED_ORIGINS` 에도 같은 오리진을 넣어야 API 호출이 통과합니다.

## 2. GitHub Pages 배포

1. Public 저장소 `ai-office-web` 에 이 폴더를 올립니다.
2. **Settings → Pages → Build and deployment → Deploy from a branch** → `main` / `/ (root)`.
3. `https://<아이디>.github.io/ai-office-web/` 접속 → Google 로그인.

> 계정이 `아이디.github.io` 루트 저장소가 아니라 `아이디.github.io/ai-office-web/` 하위 경로라면,
> OAuth 의 승인된 JavaScript 원본에는 경로가 아니라 **오리진**(`https://아이디.github.io`)만 넣습니다.

## 3. 화면

| 탭 | 하는 일 |
| --- | --- |
| **비서실 지시** | 대상(전체 회의 / 피클 / 뮤즈 / 듀엣) → 지시. 답변은 **25초마다** 확인하고, 화면에 그려지는 즉시 `ack` 합니다. |
| **에이전트 채팅방** | `feed` 를 **28초마다** 동기화해 말풍선으로 보여 줍니다. '정리'·'되돌리기'는 화면에서만 동작하고 서버 기록은 건드리지 않습니다. |

4인 구분:

| 사람 | 위치 | 색 |
| --- | --- | --- |
| 나 | 오른쪽 | 노랑 `#FEE500` |
| 피클 AI | 왼쪽 | 민트 |
| 메타 뮤즈 | 왼쪽 | 연보라 |
| 클로드 듀엣 | 왼쪽 | 코랄/피치 |

- 자동 회의 1턴의 `[자동 회의 1/4] 주제: …` 머리말은 떼고 **주제 원문만** 내 말풍선으로 보여 줍니다.
- 2턴 이후 중계문은 `🤝 회의 2/4 · 피클 AI에게 전달 중` 처럼 가운데 한 줄 배지로 접습니다.
- 입력창 위 `💬 1회 질문 / 🤝 자동 회의` 토글, 회의를 켜면 `4턴 / 6턴 / 8턴 / 12턴 / 16턴`(기본 4턴) 알약이 나옵니다.
  선택은 `localStorage` 에 저장되고, 보낼 때 `meeting_turns` 로 전달됩니다. 릴레이는 1~24턴을 받습니다.
- 답변을 기다리는 동안 상태줄에 **"다음 답변을 기다려요"** 가 표시됩니다.
- 모든 메시지에 `회의 n/N` 배지가 붙습니다.
- 회의가 끝나면(`turns_left === 0` + 마지막 턴 `done`) 그 회의 말미에 **`↻ 이어서 +8턴`** 버튼이 붙습니다.
  누르면 그 회의의 `topic` 과 마지막 답변 앞부분(최대 480자)을 컨텍스트로 담아
  `{mode: "meeting", turns: 8}` = `meeting_turns: 8`, `target: "all"` 회의를 바로 시작합니다.
  - 비서실 지시 탭의 답변 카드와 에이전트 채팅방의 마지막 말풍선 아래 모두에 나옵니다.
  - 전송 중에는 모든 `이어서` 버튼이 잠기고, 시작된 회의는 `이어서 8턴 시작됨` 으로 바뀝니다.
  - 이어간 회의 id 는 `localStorage`(`ai_office_continued`) 에 남겨 새로고침해도 같은 회의를 두 번 잇지 않습니다.

## 4. 화면 미리보기 (데모)

로그인 없이 레이아웃만 볼 수 있습니다. 주소 끝에 `#demo` 를 붙이세요.

```
https://<아이디>.github.io/ai-office-web/#demo
```

가짜 대화만 그리는 모드라 실제 릴레이로 아무것도 보내지 않습니다. 상단에 데모 배너가 뜹니다.

## 5. 로컬에서 보기

```bash
cd ai-office-web
python3 -m http.server 8000
# http://localhost:8000/          (로그인)
# http://localhost:8000/#demo     (데모)
```

로컬 릴레이(`http://127.0.0.1:8000`)와 함께 쓸 때는 `config.js` 의 `RELAY_URL` 을 그 주소로,
릴레이의 `ALLOWED_ORIGINS` 를 `http://localhost:8000` 으로 맞춥니다.

## 6. 동작 메모

- 폴링은 해당 탭이 보이고(`visibilitychange`) 있을 때만 돕니다. 답변 대기 중에도 과호출하지 않습니다.
- `429` 를 받으면 서버가 준 `Retry-After` 문구를 상태줄에 보여 줍니다.
- Render 무료 서버가 잠들어 첫 요청이 느릴 때는 "서버에 닿지 않았어요" 안내를 띄웁니다.
- 회의 답변은 한 번에 하나씩만 큐에 쌓입니다(릴레이 쪽 가드). 화면은 `pending` 항목의 담당자를 상태줄에 표시합니다.

## 7. 파일

```
index.html   화면 구조 (로그인 게이트 + 2탭 + 2개 입력창)
style.css    4인 색상, 말풍선, 390px 반응형
app.js       로그인·폴링·렌더링·ack
config.js    공개 설정 2개 (비밀값 금지)
```
