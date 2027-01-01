import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env as raw } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commandPayload, registerCommands } from "../src/commands";
import type { Env, Interaction, Option } from "../src/discord";
import { Ctx } from "../src/discord";
import { finish, REELS, score, slotMultiplier, slots } from "../src/games";
import worker, { dispatch } from "../src/index";
import { type Game, parseGame } from "../src/kbo";
import { saveGames, settle, settleAll, syncKbo } from "../src/predict";
import { kstDate, kstMs } from "../src/util";

const env = raw as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
const db = env.DB;
const waits: Promise<unknown>[] = [];
const exec = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };

const act = async (user: string, x: Partial<Interaction>): Promise<any> =>
  dispatch(env, exec, {
    id: "1", token: "t", application_id: "app", guild_id: "g", channel_id: "c", type: 2,
    member: { user: { id: user, username: user }, roles: [] },
    ...x,
  });
const cmd = (user: string, name: string, opts: Record<string, string | number> = {}) =>
  act(user, { data: { name, options: Object.entries(opts).map(([name, value]): Option => ({ name, value })) } });
const click = (user: string, custom_id: string) => act(user, { type: 3, data: { custom_id } });
const bet = (user: string, game: string, side: string, amount: string) =>
  act(user, { type: 5, data: { custom_id: `stake:${game}:${side}`, components: [{ components: [{ custom_id: "amount", value: amount }] }] } });
const bal = async (user: string) =>
  (await db.prepare("SELECT balance FROM users WHERE guild='g' AND user=?").bind(user).first<{ balance: number }>())?.balance;
const buttons = (r: any): string[] => r.data.components.flatMap((x: any) => x.components.map((b: any) => b.custom_id));

const game = (x: Partial<Game> = {}): Game => ({
  id: "G1", date: kstDate(), start_at: Date.now() + 3600_000, stadium: "잠실", away: "KT", home: "LG",
  away_score: null, home_score: null, inning: null, status: "scheduled", note: null, ...x,
});
const final = (a: number, h: number) => game({ status: "final", away_score: a, home_score: h });

beforeEach(async () => {
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
  const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf%' AND name NOT LIKE 'd1_%'").all<{ name: string }>();
  await db.batch([...results.filter((r) => r.name !== "games"), { name: "games" }].map((r) => db.prepare(`DELETE FROM ${r.name}`)));
});
afterEach(() => vi.restoreAllMocks());

describe("요청 검증", () => {
  const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
  it("서명이 맞을 때만 응답한다", async () => {
    const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const e = { ...env, DB: db, DISCORD_PUBLIC_KEY: hex((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };
    const body = '{"type":1}';
    const sig = hex(await crypto.subtle.sign("Ed25519", kp.privateKey, new TextEncoder().encode("123" + body)));
    const call = (b: string, headers: Record<string, string>) =>
      worker.fetch!(new Request("https://x/", { method: "POST", body: b, headers }) as any, e, exec as any);
    const h = { "x-signature-ed25519": sig, "x-signature-timestamp": "123" };
    expect(await (await call(body, h)).json()).toEqual({ type: 1 });
    expect((await call('{"type":2}', h)).status).toBe(401);
    expect((await call(body, {})).status).toBe(401);
  });
});

describe("명령어 정의", () => {
  it("Discord 제약을 지킨다", () => {
    const names = commandPayload().map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    const check = (o: any) => {
      expect(o.name).toMatch(/^[-_\p{L}\p{N}]{1,32}$/u);
      expect(o.description.length).toBeGreaterThan(0);
      expect(o.description.length).toBeLessThanOrEqual(100);
      const req = (o.options ?? []).map((x: any) => x.required);
      expect(req.lastIndexOf(true) < (req.indexOf(false) === -1 ? 99 : req.indexOf(false))).toBe(true);
      o.options?.forEach(check);
    };
    commandPayload().forEach(check);
  });
  it("바뀌었을 때만 등록한다", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ id: "app" }));
    await registerCommands(env);
    await registerCommands(env);
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe("포인트", () => {
  it("출석은 하루 한 번", async () => {
    await cmd("a", "출석");
    await cmd("a", "출석");
    expect(await bal("a")).toBe(4000);
  });
  it("연속 출석 보너스", async () => {
    await cmd("a", "출석");
    await db.prepare("UPDATE users SET last_attend = ?").bind(kstDate(Date.now(), -1)).run();
    await cmd("a", "출석");
    expect(await bal("a")).toBe(5100);
  });
  it("잔액보다 많이 보내면 아무것도 바뀌지 않는다", async () => {
    await cmd("a", "송금", { 유저: "b", 금액: 1000 });
    expect([await bal("a"), await bal("b")]).toEqual([2000, 4000]);
    const r = await cmd("a", "송금", { 유저: "b", 금액: 2001 });
    expect(r.data.content).toContain("부족");
    expect([await bal("a"), await bal("b")]).toEqual([2000, 4000]);
  });
  it("조회 명령이 오류 없이 돈다", async () => {
    for (const [n, o] of [["지갑"], ["랭킹"], ["랭킹", { 종류: "적중률" }], ["잭팟"], ["도움말"], ["내예측"], ["운세"], ["메뉴추천"], ["주사위"], ["응원팀", { 팀: "LG" }], ["골라", { 항목: "a,b" }], ["홀짝", { 선택: "홀", 금액: 100 }], ["투표", { 질문: "q", 항목: "a,b" }], ["알림", { 분: 1, 내용: "x" }]] as [string, any][])
      expect(JSON.stringify(await cmd("a", n, o)), n).not.toContain("오류");
  });
});

describe("게임", () => {
  it("블랙잭 점수와 배당", () => {
    expect(score([0, 13])).toBe(12);
    expect(score([0, 12])).toBe(21);
    const h = (player: number[], dealer: number[], deck: number[] = []) => finish({ player, dealer, deck, bet: 100 }).payout;
    expect(h([0, 12], [9, 8])).toBe(250);
    expect(h([0, 12], [13, 25])).toBe(100);
    expect(h([9, 8], [9, 7])).toBe(200);
    expect(h([9, 7], [9, 8])).toBe(0);
    expect(h([9, 8, 7], [9, 8])).toBe(0);
    expect(h([9, 5], [9, 5], [9])).toBe(200);
  });
  it("같은 버튼을 동시에 눌러도 한 번만 처리된다", async () => {
    for (let n = 0; n < 15; n++) {
      await db.batch([db.prepare("DELETE FROM blackjack"), db.prepare("DELETE FROM users")]);
      const r = await cmd("a", "블랙잭", { 금액: 1000 });
      const id = buttons(r).find((b) => b.startsWith("bj:stand"));
      if (!id) continue;
      expect(await bal("a")).toBe(2000);
      expect((await click("b", id)).data.content).toContain("다른 사람");
      const rs = await Promise.all([click("a", id), click("a", id), click("a", id)]);
      expect(rs.filter((x) => x.type === 7).length).toBe(1);
      expect([2000, 3000, 4000]).toContain(await bal("a"));
    }
  });
  it("진행 중인 판이 있으면 새로 차감하지 않고, 돈이 없으면 더블이 막힌다", async () => {
    let id: string | undefined;
    while (!id) {
      await db.batch([db.prepare("DELETE FROM blackjack"), db.prepare("DELETE FROM users")]);
      id = buttons(await cmd("a", "블랙잭", { 금액: 2000 })).find((b) => b.startsWith("bj:double"));
    }
    await cmd("a", "블랙잭", { 금액: 500 });
    expect(await bal("a")).toBe(1000);
    expect((await click("a", id)).data.content).toContain("부족");
    expect(await bal("a")).toBe(1000);
    expect((await click("a", id.replace("double", "stand"))).type).toBe(7);
  });
  it("슬롯 기대 환수율은 잭팟 제외 80~90%", () => {
    const w = REELS.map((r) => r.weight);
    const total = w.reduce((a, b) => a + b);
    let ev = 0;
    for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) for (let c = 0; c < 6; c++)
      ev += (w[a]! * w[b]! * w[c]! * slotMultiplier([a, b, c])) / total ** 3;
    expect(ev).toBeGreaterThan(0.8);
    expect(ev).toBeLessThan(0.9);
  });
  it("잭팟은 누적되고 베팅 비율만큼 지급된다", async () => {
    const c = (amount: number) =>
      new Ctx(env, exec, { type: 2, data: { options: [{ name: "금액", value: amount }] } } as any, "g", "a");
    await slots(c(1000), () => 5);
    expect(await bal("a")).toBe(2000);
    await slots(c(500), () => 0);
    expect(await bal("a")).toBe(1500 + 5025);
    const pot = await db.prepare("SELECT amount FROM jackpots").first<{ amount: number }>();
    expect(pot!.amount).toBe(10000);
  });
  it("대결은 상대만 수락하고 총액이 보존된다", async () => {
    const r = await cmd("a", "대결", { 상대: "b", 금액: 1000 });
    const yes = buttons(r)[0]!;
    expect((await click("a", yes)).type).toBe(4);
    await Promise.all([click("b", yes), click("b", yes)]);
    expect([await bal("a"), await bal("b")].sort()).toEqual([2000, 4000]);
  });
});

describe("승부예측", () => {
  it("예측판, 변경, 비례 배당 정산, 중복 정산 방지", async () => {
    await saveGames(db, [game()]);
    expect(buttons(await cmd("a", "예측"))).toEqual(["pick:G1:A", "pick:G1:H"]);
    expect((await click("a", "pick:G1:A")).type).toBe(9);
    await bet("a", "G1", "H", "3000");
    await bet("a", "G1", "A", "1,000");
    expect(await bal("a")).toBe(2000);
    await bet("b", "G1", "A", "500");
    await bet("c", "G1", "H", "1500");
    const g = final(5, 3);
    await saveGames(db, [g]);
    const r = await Promise.all([settle(db, g), settle(db, g)]);
    expect(r.filter(Boolean).length).toBe(1);
    // 판돈 3000, 적중 측 1500 → 2배 + 보너스 200
    expect([await bal("a"), await bal("b"), await bal("c")]).toEqual([4200, 3700, 1500]);
  });
  it("무승부와 취소는 환불, 전원 실패는 잭팟으로", async () => {
    await saveGames(db, [game(), game({ id: "G2" }), game({ id: "G3" })]);
    for (const id of ["G1", "G2", "G3"]) await bet("a", id, "A", "1000");
    expect(await bal("a")).toBe(0);
    await saveGames(db, [final(3, 3), { ...game({ status: "cancelled" }), id: "G2" }, { ...final(0, 1), id: "G3" }]);
    await settleAll(env, Date.now());
    expect(await bal("a")).toBe(2000);
    expect((await db.prepare("SELECT amount FROM jackpots").first<{ amount: number }>())!.amount).toBe(11000);
  });
  it("다른 서버의 판돈과 섞이지 않는다", async () => {
    await saveGames(db, [game()]);
    await bet("a", "G1", "A", "1000");
    await act("z", { guild_id: "other", type: 5, data: { custom_id: "stake:G1:H", components: [{ components: [{ custom_id: "amount", value: "3000" }] }] } });
    await settle(db, final(1, 0));
    expect(await bal("a")).toBe(3200);
  });
  it("마감, 잘못된 금액, 잔액 초과를 거부한다", async () => {
    await saveGames(db, [game({ start_at: Date.now() - 1 }), game({ id: "G2" })]);
    expect((await bet("a", "G1", "A", "500")).data.content).toContain("마감");
    for (const bad of ["-5", "1e3", "99", "50001", ""]) expect((await bet("a", "G2", "A", bad)).data.content).toContain("숫자");
    expect((await bet("a", "G2", "A", "3001")).data.content).toContain("부족");
    expect(await db.prepare("SELECT COUNT(*) n FROM picks").first("n")).toBe(0);
  });
  it("더블헤더 10경기도 버튼 줄 제한을 지킨다", async () => {
    await saveGames(db, Array.from({ length: 10 }, (_, i) => game({ id: `G${i}` })));
    const r = await cmd("a", "예측");
    expect(r.data.components.length).toBe(5);
    expect(buttons(r).length).toBe(20);
  });
  it("3일 넘게 결과가 없으면 환불한다", async () => {
    await saveGames(db, [game()]);
    await bet("a", "G1", "A", "1000");
    await settleAll(env, Date.now() + 5 * 86400_000);
    expect(await bal("a")).toBe(3000);
  });
});

describe("KBO 수집", () => {
  const rawGame = (x: object = {}) => ({
    G_ID: "20260401KTLG0", G_DT: "20260401", G_TM: "18:30", S_NM: "잠실", AWAY_NM: "KT", HOME_NM: "LG",
    GAME_STATE_SC: "1", CANCEL_SC_ID: "0", CANCEL_SC_NM: "정상경기", T_SCORE_CN: "0", B_SCORE_CN: "0", ...x,
  });
  it("상태를 해석하고 불완전한 응답은 거부한다", () => {
    expect(parseGame(rawGame())).toMatchObject({ status: "scheduled", away_score: null, start_at: Date.parse("2026-04-01T09:30:00Z") });
    expect(parseGame(rawGame({ GAME_STATE_SC: "2", GAME_INN_NO: 7, GAME_TB_SC: "B" }))).toMatchObject({ status: "live", inning: "7회말" });
    expect(parseGame(rawGame({ GAME_STATE_SC: "3", T_SCORE_CN: "5", B_SCORE_CN: "3" }))).toMatchObject({ status: "final", away_score: 5, home_score: 3 });
    expect(parseGame(rawGame({ GAME_STATE_SC: "4", CANCEL_SC_ID: "1", CANCEL_SC_NM: "우천취소" }))).toMatchObject({ status: "cancelled", note: "우천취소" });
    // 2026년 실제 응답: 11회 무승부(5/5), 폭염취소(8/8), 개막 전 예정(2027/3/28)
    expect(parseGame(rawGame({ GAME_STATE_SC: "3", T_SCORE_CN: "7", B_SCORE_CN: "7", GAME_INN_NO: 11, GAME_TB_SC: "B" }))).toMatchObject({ status: "final", away_score: 7, home_score: 7 });
    expect(parseGame(rawGame({ GAME_STATE_SC: "4", CANCEL_SC_ID: "9", CANCEL_SC_NM: "폭염취소" }))).toMatchObject({ status: "cancelled", away_score: null });
    expect(parseGame(rawGame({ GAME_INN_NO: null, GAME_TB_SC: null }))).toMatchObject({ status: "scheduled", inning: null });
    expect(() => parseGame(rawGame({ GAME_STATE_SC: "3", T_SCORE_CN: "" }))).toThrow();
    expect(() => parseGame(rawGame({ GAME_STATE_SC: undefined }))).toThrow();
  });
  it("켰을 때만 수집하고 예측판을 하루 한 번만 올린다", async () => {
    await act("a", { data: { name: "설정", options: [{ name: "야구채널", options: [{ name: "채널", value: "ch" }] }] } });
    const now = kstMs("20260401", "11:00");
    const f = vi.spyOn(globalThis, "fetch").mockImplementation(async (u) =>
      String(u).includes("koreabaseball") ? Response.json({ game: [rawGame()] }) : Response.json({ id: "m" }));
    await syncKbo(env, now);
    expect(f).not.toHaveBeenCalled();
    const on = { ...env, DB: db, KBO_CRAWL: "on" };
    await syncKbo(on, now);
    await syncKbo(on, now + 300_000);
    const posts = f.mock.calls.filter(([u]) => String(u).includes("/channels/ch/messages"));
    expect(posts.length).toBe(1);
  });
  it("확정된 결과는 되돌아가지 않는다", async () => {
    await saveGames(db, [final(1, 0)]);
    await saveGames(db, [game()]);
    expect(await db.prepare("SELECT status FROM games").first("status")).toBe("final");
  });
});

describe("관리와 AI", () => {
  it("경고 추가와 취소", async () => {
    await cmd("m", "경고", { 유저: "a", 사유: "도배" });
    const id = await db.prepare("SELECT id FROM warnings").first<number>("id");
    expect(JSON.stringify(await cmd("m", "경고목록", { 유저: "a" }))).toContain("도배");
    expect((await cmd("m", "경고취소", { 번호: id! })).data.content).toContain("취소");
  });
  it("티켓 스레드를 만들고 중복을 막는다", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ id: "th", thread_metadata: { archived: false } }));
    await click("a", "ticket:open");
    await Promise.all(waits.splice(0));
    await click("a", "ticket:open");
    await Promise.all(waits.splice(0));
    expect(f.mock.calls.filter(([u]) => String(u).endsWith("/threads")).length).toBe(1);
  });
  it("AI 답변으로 원본 응답을 수정한다", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({}));
    const e = { ...env, DB: db, AI: { run: async () => ({ choices: [{ message: { content: "답" } }] }) } } as unknown as Env;
    const r = await dispatch(e, exec, { id: "1", token: "t", application_id: "app", guild_id: "g", channel_id: "c", type: 2, member: { user: { id: "a", username: "a" }, roles: [] }, data: { name: "질문", options: [{ name: "내용", value: "q" }] } });
    expect(r.type).toBe(5);
    await Promise.all(waits.splice(0));
    expect(String(f.mock.calls[0]![1]!.body)).toContain("답");
  });
});
