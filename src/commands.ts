import { Ctx, embed, Env, Response_, rest, whisperMsg } from "./discord";
import * as admin from "./admin";
import * as ai from "./ai";
import * as eco from "./economy";
import * as games from "./games";
import { joinButton } from "./join";
import * as misc from "./misc";
import * as predict from "./predict";

type Handler = (c: Ctx, args: string[]) => Response_ | Promise<Response_>;
interface Command {
  name: string;
  description: string;
  group: string;
  run: Handler;
  options?: unknown[];
  perm?: bigint;
}

const ADMIN = 1n << 3n;
const MANAGE_GUILD = 1n << 5n;
const MANAGE_MESSAGES = 1n << 13n;
const MODERATE = 1n << 40n;

const opt = (type: number, name: string, description: string, extra: object = {}) => ({
  type, name, description, required: true, ...extra,
});
const optional = { required: false };
const str = (n: string, d: string, max: number, e: object = {}) => opt(3, n, d, { max_length: max, ...e });
const int = (n: string, d: string, min: number, max: number, e: object = {}) =>
  opt(4, n, d, { min_value: min, max_value: max, ...e });
const user = (n: string, d: string, e: object = {}) => opt(6, n, d, e);
const role = (n: string, d: string, e: object = {}) => opt(8, n, d, e);
const choices = (n: string, d: string, xs: string[], e: object = {}) =>
  opt(3, n, d, { choices: xs.map((x) => ({ name: x, value: x })), ...e });
const textChannel = (n: string, d: string, e: object = {}) => opt(7, n, d, { channel_types: [0, 5], ...e });

const day = choices("날짜", "기본값 오늘", ["오늘", "내일", "어제"], optional);

export const COMMANDS: Command[] = [
  { group: "포인트", name: "출석", description: "하루 한 번 포인트 받기 (연속 보너스)", run: eco.attend },
  { group: "포인트", name: "지갑", description: "잔액과 예측 전적", run: eco.wallet, options: [user("유저", "볼 사람", optional)] },
  { group: "포인트", name: "송금", description: "포인트 보내기", run: eco.transfer, options: [user("유저", "받을 사람"), int("금액", "보낼 포인트", 1, 10_000_000)] },
  { group: "포인트", name: "랭킹", description: "서버 순위", run: eco.ranking, options: [choices("종류", "기본값 포인트", ["포인트", "적중률"], optional)] },
  { group: "야구", name: "예측", description: "KBO 경기 일정, 점수, 승부예측", run: predict.boardCommand, options: [day] },
  { group: "야구", name: "내예측", description: "최근 내 예측 10개", run: predict.myPicks },
  { group: "야구", name: "응원팀", description: "응원팀 설정", run: eco.setTeam, options: [choices("팀", "응원팀", eco.TEAMS)] },
  { group: "게임", name: "블랙잭", description: "딜러와 블랙잭", run: games.blackjack, options: [int("금액", "베팅", 100, 50_000)] },
  { group: "게임", name: "슬롯", description: "야구 슬롯머신", run: (c) => games.slots(c), options: [int("금액", "베팅", 20, 10_000)] },
  { group: "게임", name: "잭팟", description: "누적 잭팟과 슬롯 배당표", run: games.jackpotInfo },
  { group: "게임", name: "홀짝", description: "홀짝 맞히기 (1.95배)", run: games.oddEven, options: [choices("선택", "홀 또는 짝", ["홀", "짝"]), int("금액", "베팅", 10, 50_000)] },
  { group: "게임", name: "대결", description: "다른 사람과 주사위 대결", run: games.duel, options: [user("상대", "대결할 사람"), int("금액", "각자 거는 포인트", 10, 100_000)] },
  { group: "잡다", name: "골라", description: "대신 골라 주기", run: misc.choose, options: [str("항목", "쉼표로 구분", 500)] },
  { group: "잡다", name: "주사위", description: "주사위 굴리기", run: misc.dice, options: [int("최대", "기본값 6", 2, 1_000_000, optional)] },
  { group: "잡다", name: "메뉴추천", description: "밥 메뉴 추천", run: misc.menu },
  { group: "잡다", name: "운세", description: "오늘의 야구 운세", run: misc.fortune },
  { group: "잡다", name: "투표", description: "투표 만들기", run: misc.poll, options: [str("질문", "질문", 300), str("항목", "쉼표로 구분, 2~10개", 600), int("시간", "진행 시간, 기본값 24", 1, 168, optional)] },
  { group: "잡다", name: "알림", description: "지정한 시간 뒤에 알려주기", run: misc.remind, options: [int("분", "몇 분 뒤", 1, 43_200), str("내용", "알림 내용", 500)] },
  { group: "AI", name: "질문", description: "AI에게 질문", run: ai.question, options: [str("내용", "질문", 1000)] },
  { group: "AI", name: "요약", description: "이 채널의 최근 대화 요약 (나에게만 보임)", run: ai.summarize, options: [int("개수", "메시지 수, 기본값 50", 10, 100, optional)] },
  {
    group: "관리", name: "설정", description: "봇 설정", perm: MANAGE_GUILD, run: admin.settings,
    options: [
      { type: 1, name: "야구채널", description: "예측판과 결과를 올릴 채널 (비우면 해제)", options: [textChannel("채널", "채널", optional)] },
      { type: 1, name: "인증역할", description: "가입 승인 때 줄 역할 (비우면 해제)", options: [role("역할", "역할", optional)] },
      { type: 1, name: "티켓담당", description: "문의에 호출할 역할 (비우면 해제)", options: [role("역할", "역할", optional)] },
    ],
  },
  { group: "관리", name: "포인트지급", description: "포인트 지급 또는 회수(음수)", perm: ADMIN, run: eco.grant, options: [user("유저", "대상"), int("금액", "음수면 회수", -10_000_000, 10_000_000)] },
  { group: "관리", name: "역할버튼", description: "누르면 역할을 받는 버튼", perm: ADMIN, run: admin.roleButtons, options: [role("역할1", "역할"), ...[2, 3, 4, 5].map((n) => role(`역할${n}`, "역할", optional)), str("제목", "제목", 100, optional)] },
  { group: "관리", name: "티켓패널", description: "문의 버튼 만들기", perm: MANAGE_GUILD, run: admin.ticketPanel, options: [str("제목", "제목", 100, optional)] },
  { group: "관리", name: "경고", description: "경고 주기", perm: MODERATE, run: admin.warn, options: [user("유저", "대상"), str("사유", "사유", 500)] },
  { group: "관리", name: "경고목록", description: "경고 기록 보기", perm: MODERATE, run: admin.warnings, options: [user("유저", "대상")] },
  { group: "관리", name: "경고취소", description: "경고 삭제", perm: MODERATE, run: admin.unwarn, options: [int("번호", "경고목록의 번호", 1, 2_000_000_000)] },
  { group: "관리", name: "청소", description: "최근 메시지 삭제", perm: MANAGE_MESSAGES, run: admin.purge, options: [int("개수", "삭제할 개수", 1, 100)] },
  { group: "기타", name: "도움말", description: "명령어 목록", run: help },
];

function help(): Response_ {
  const groups = Map.groupBy(COMMANDS, (c) => c.group);
  const text = [...groups].map(([g, cs]) => `**${g}**\n${cs.map((c) => `\`/${c.name}\` ${c.description}`).join("\n")}`);
  return whisperMsg({ embeds: [embed("도움말", text.join("\n\n"), "포인트는 가상이며 현금 가치가 없습니다")] });
}

/** custom_id 접두어별 버튼과 모달 처리. */
export const COMPONENTS: Record<string, Handler> = {
  bj: games.blackjackButton,
  duel: games.duelButton,
  pick: predict.pickButton,
  stake: predict.stakeModal,
  role: admin.roleButton,
  ticket: admin.ticketButton,
  join: joinButton,
};

export const commandPayload = () =>
  COMMANDS.map(({ name, description, options, perm }) => ({
    name,
    description,
    type: 1,
    options: options ?? [],
    contexts: [0],
    integration_types: [0],
    default_member_permissions: perm === undefined ? null : String(perm),
  }));

/** 명령어 정의가 바뀌었을 때만 Discord에 등록한다. cron에서 호출되어 별도 등록 작업이 필요 없다. */
export async function registerCommands(env: Env) {
  const json = JSON.stringify(commandPayload());
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json));
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const old = await env.DB.prepare("SELECT value FROM meta WHERE key = 'commands'").first<{ value: string }>();
  if (old?.value === hash) return;
  const app = await rest<{ id: string }>(env, "GET", "/applications/@me");
  await rest(env, "PUT", `/applications/${app.id}/commands`, commandPayload());
  await env.DB.prepare("INSERT INTO meta (key, value) VALUES ('commands', ?1) ON CONFLICT (key) DO UPDATE SET value = ?1").bind(hash).run();
}
