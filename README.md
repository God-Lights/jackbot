# jackbot

야구방용 디스코드 봇. Cloudflare Workers + D1 + Workers AI에서 돌아가며 별도 서버가 필요 없다.

| 분류 | 명령어 |
|---|---|
| 포인트 | `/출석` `/지갑` `/송금` `/랭킹` |
| 야구 | `/예측` `/내예측` `/응원팀` |
| 게임 | `/블랙잭` `/슬롯` `/잭팟` `/홀짝` `/대결` |
| 잡다 | `/골라` `/주사위` `/메뉴추천` `/운세` `/투표` `/알림` |
| AI | `/질문` `/요약` |
| 관리 | `/설정` `/포인트지급` `/역할버튼` `/티켓패널` `/경고` `/경고목록` `/경고취소` `/청소` |

포인트는 가상이다. 충전, 환전, 경품 교환 기능은 넣지 않는다.

## 승부예측 규칙

- 경기 시작 전까지 100~50,000P를 걸고, 다시 입력하면 바뀐다.
- 적중자는 판돈을 건 비율대로 나눠 갖고 200P를 더 받는다.
- 적중자가 없으면 판돈은 서버 잭팟에 쌓인다.
- 무승부, 취소, 3일 넘게 결과가 없는 경기는 환불한다.

## 가입 인증

배포 주소에 접속해 누구인지 적고 디스코드로 신청하면 `JOIN_CHANNEL`에 승인과 거절 버튼이 달린 메시지가 올라온다. 승인하면 `JOIN_GUILD`에 바로 추가되고, `/설정 인증역할`을 정해 두면 역할도 준다.

- 버튼은 관리자, 서버 관리, 역할 관리, 멤버 추방, 멤버 타임아웃 권한 중 하나가 있어야 누를 수 있다.
- 거절되면 24시간 뒤, 7일 동안 처리되지 않으면 바로 다시 신청할 수 있다.
- 공개 초대 링크로 들어온 사람은 승인을 거치지 않는다. 승인을 필수로 하려면 초대 링크를 없애거나, 인증 역할이 있어야 채널이 보이게 설정한다.

## 설치

1. [Discord 개발자 포털](https://discord.com/developers/applications)에서 앱을 만들고 Public Key, Bot Token, Client Secret(OAuth2 탭)을 확인한다. `/요약`을 쓰려면 Bot 탭에서 Message Content Intent를 켠다.
2. GitHub 저장소의 Settings > Secrets and variables > Actions에 시크릿을 등록한다.

   | 이름 | 값 |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | Cloudflare API 토큰. "Edit Cloudflare Workers" 템플릿에 Account > D1 > Edit 권한을 추가해 만든다 |
   | `CLOUDFLARE_ACCOUNT_ID` | 배포할 Cloudflare 계정 ID |
   | `DISCORD_PUBLIC_KEY` | Public Key |
   | `DISCORD_TOKEN` | Bot Token |
   | `DISCORD_CLIENT_SECRET` | Client Secret |

   `main`에 푸시하면 테스트 후 자동 배포된다. Actions 탭에서 "배포"를 수동 실행해도 된다. D1은 첫 배포 때 자동으로 만들어지고, 시크릿은 배포할 때마다 Worker에 반영된다.
3. 개발자 포털의 Interactions Endpoint URL에 배포된 주소(`https://jackbot.<계정>.workers.dev`)를 넣는다. OAuth2 탭의 Redirects에는 같은 주소 뒤에 `/callback`을 붙여 넣는다.
4. 앱의 Installation 탭에서 `bot`, `applications.commands` 범위로 서버에 초대한다. 필요한 권한: View Channels, Create Invite, Send Messages, Embed Links, Read Message History, Manage Messages, Manage Roles, Create Private Threads, Send Messages in Threads, Manage Threads.
5. 1분 안에 명령어가 자동 등록된다. 서버에서 `/설정 야구채널`을 실행하면 경기일 오전 10시 이후 예측판이, 경기 후 결과가 올라온다.

## 개발

```bash
npm test
npm run typecheck
```

KBO 수집은 `wrangler.jsonc`의 `KBO_CRAWL`로 켜고 끈다. 사이트의 robots.txt는 사전 승인 없는 자동 수집을 금지하고 있으므로, 요청이 오면 `off`로 바꿔 멈춘다.

KBO 데이터는 `src/kbo.ts`에서 공식 사이트의 경기 목록 요청으로 가져온다. 경기가 있는 날은 5분, 없는 날은 1시간 간격이다. 응답 형식이 바뀌면 정산하지 않고 로그에 오류를 남긴다.
