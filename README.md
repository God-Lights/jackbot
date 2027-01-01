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

## 설치

1. [Discord 개발자 포털](https://discord.com/developers/applications)에서 앱을 만들고 Public Key와 Bot Token을 확인한다. `/요약`을 쓰려면 Bot 탭에서 Message Content Intent를 켠다.
2. 배포하고 시크릿을 넣는다. D1은 첫 배포 때 자동으로 만들어진다.

   ```bash
   npm ci
   npx wrangler login
   npm run deploy
   npx wrangler secret put DISCORD_PUBLIC_KEY
   npx wrangler secret put DISCORD_TOKEN
   ```

3. 개발자 포털의 Interactions Endpoint URL에 배포된 주소(`https://jackbot.<계정>.workers.dev`)를 넣는다.
4. 앱의 Installation 탭에서 `bot`, `applications.commands` 범위로 서버에 초대한다. 필요한 권한: View Channels, Send Messages, Embed Links, Read Message History, Manage Messages, Manage Roles, Create Private Threads, Send Messages in Threads, Manage Threads.
5. 1분 안에 명령어가 자동 등록된다. 서버에서 `/설정 야구채널`을 실행하면 경기일 오전 10시 이후 예측판이, 경기 후 결과가 올라온다.

## 개발

```bash
npm test
npm run typecheck
```

KBO 수집은 기본으로 꺼져 있다. 사이트의 robots.txt가 전체 경로의 자동 수집을 막고 "사전 승인 없이 자동 수집·크롤링·복제하는 행위를 금지"한다고 밝히고 있어서다. 승인을 받으면 `wrangler.jsonc`의 `KBO_CRAWL`을 `on`으로 바꾼다. 꺼져 있으면 `/예측`에 경기가 나오지 않는다. 필드 해석은 실제 응답으로 검증하지 않았다.

KBO 데이터는 `src/kbo.ts`에서 공식 사이트의 경기 목록 요청으로 가져온다. 경기가 있는 날은 5분, 없는 날은 1시간 간격이다. 응답 형식이 바뀌면 정산하지 않고 로그에 오류를 남긴다.
