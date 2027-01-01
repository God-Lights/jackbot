import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env as raw } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Env } from "../src/discord";
import { dispatch } from "../src/index";
import { expireJoins, site } from "../src/join";

const base = raw as unknown as Env & { TEST_MIGRATIONS: D1Migration[] };
const env: Env = { ...base, DB: base.DB, DISCORD_CLIENT_SECRET: "s", JOIN_GUILD: "g", JOIN_CHANNEL: "jc" };
const db = env.DB;
const USER = "175928847299117063";
let calls: { method: string; path: string; body: string }[];
let member: boolean;
let failAdd: number;

beforeEach(async () => {
  await applyD1Migrations(db, base.TEST_MIGRATIONS);
  await db.batch(["join_requests", "meta", "guild_settings"].map((t) => db.prepare(`DELETE FROM ${t}`)));
  calls = [];
  member = false;
  failAdd = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) => {
    const path = String(u).replace("https://discord.com/api/v10", "");
    const method = init?.method ?? "GET";
    calls.push({ method, path, body: String(init?.body ?? "") });
    if (path === "/oauth2/token") return Response.json({ access_token: "secret-token", scope: "identify guilds.join" });
    if (path === "/users/@me") return Response.json({ id: USER, username: "fan", avatar: null });
    if (path === `/guilds/g/members/${USER}` && method === "GET") return member ? Response.json({}) : new Response("{}", { status: 404 });
    if (path === `/guilds/g/members/${USER}` && method === "PUT" && failAdd) return new Response("{}", { status: failAdd });
    return path.includes("/roles/") ? new Response(null, { status: 204 }) : Response.json({ id: "app" });
  });
});
afterEach(() => vi.restoreAllMocks());

const get = (path: string, cookie = "") => site(new Request(`https://x${path}`, { headers: { cookie } }), env);
const submit = (note: string, origin = "https://x") =>
  site(new Request("https://x/join", { method: "POST", headers: { origin }, body: new URLSearchParams({ note }) }), env);
const applyOnce = async (note = "민수 친구") => {
  const s = await submit(note);
  const state = new URL(s.headers.get("location")!).searchParams.get("state")!;
  const r = await get(`/callback?code=c&state=${state}`, s.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "));
  return new URL(r.headers.get("location")!).pathname.split("/").pop()!;
};
const press = async (custom_id: string, permissions = String(1 << 5), guild_id = "g") => {
  const waits: Promise<unknown>[] = [];
  const r = await dispatch(env, { waitUntil: (p) => void waits.push(p) }, {
    id: "1", token: "t", application_id: "app", guild_id, channel_id: "jc", type: 3,
    member: { user: { id: "mod", username: "mod" }, roles: [], permissions }, data: { custom_id },
  });
  await Promise.all(waits);
  return r as any;
};
const posts = () => calls.filter((c) => c.path === "/channels/jc/messages");
const adds = () => calls.filter((c) => c.method === "PUT" && c.path === `/guilds/g/members/${USER}`);
const row = () => db.prepare("SELECT * FROM join_requests").first<any>();

it("신청하면 승인 채널에 버튼이 올라가고 승인하면 추가된다", async () => {
  const id = await applyOnce();
  expect(posts()[0]!.body).toContain(`join:yes:${id}`);
  expect((await row()).token).not.toContain("secret-token");
  expect(await (await get(`/status/${id}`)).text()).toContain("승인 대기");
  await db.prepare("INSERT INTO guild_settings (guild, verified_role) VALUES ('g', 'vr')").run();
  await Promise.all([press(`join:yes:${id}`), press(`join:yes:${id}`)]);
  expect(adds().length).toBe(1);
  expect(adds()[0]!.body).toContain("secret-token");
  expect(calls.some((c) => c.path.endsWith("/roles/vr"))).toBe(true);
  expect(await row()).toMatchObject({ status: "approved", token: null });
  expect(await (await get(`/status/${id}`)).text()).toContain("가입 완료");
});
it("거절하면 추가되지 않고 24시간 동안 다시 올라가지 않는다", async () => {
  const id = await applyOnce();
  await press(`join:no:${id}`);
  expect(adds().length).toBe(0);
  expect(await row()).toMatchObject({ status: "rejected", token: null });
  expect(await applyOnce()).toBe(id);
  await db.prepare("UPDATE join_requests SET updated_at = updated_at - 90000000").run();
  expect(await applyOnce()).not.toBe(id);
  expect(posts().length).toBe(2);
});
it("권한이 없거나 다른 서버에서는 처리할 수 없다", async () => {
  const id = await applyOnce();
  expect((await press(`join:yes:${id}`, "2048")).data.content).toContain("운영진");
  expect((await press(`join:yes:${id}`, "8", "other")).data.content).toContain("운영진");
  expect((await row()).status).toBe("pending");
});
it("대기 중 재신청은 중복으로 올라가지 않고, 나갔던 사람은 다시 신청된다", async () => {
  const id = await applyOnce();
  expect(await applyOnce()).toBe(id);
  expect(posts().length).toBe(1);
  await press(`join:yes:${id}`);
  member = true;
  expect(await applyOnce()).toBe(id);
  member = false;
  expect(await applyOnce()).not.toBe(id);
});
it("추가에 실패하면 다시 누를 수 있다", async () => {
  const id = await applyOnce();
  failAdd = 403;
  await press(`join:yes:${id}`);
  expect((await row()).status).toBe("pending");
  failAdd = 0;
  await press(`join:yes:${id}`);
  expect((await row()).status).toBe("approved");
});
it("누구인지가 신청과 처리 메시지에 남고 서식은 무력화된다", async () => {
  const id = await applyOnce("  민수   친구 [여기](https://evil.example) ");
  const text = JSON.parse(posts()[0]!.body).embeds[0].description;
  expect(text).toContain("민수 친구");
  expect(text).not.toContain("[여기](");
  await press(`join:yes:${id}`);
  expect(calls.find((c) => c.method === "PATCH")!.body).toContain("민수 친구");
});
it("빈 입력과 다른 사이트에서 온 전송을 거부한다", async () => {
  expect((await submit("   ")).status).toBe(400);
  expect((await submit("a", "https://evil.example")).status).toBe(400);
  expect((await get("/join")).headers.get("location")).toBe("https://x/");
  const s = await submit("가".repeat(300));
  expect(decodeURIComponent(s.headers.getSetCookie()[1]!.split(";")[0]!.split("=")[1]!).length).toBe(100);
  expect((await get("/callback?code=c&state=a", "__Host-state=a")).status).toBe(400);
});
it("state가 다르면 거부하고 7일이 지나면 만료한다", async () => {
  expect((await get("/callback?code=c&state=a", "__Host-state=b")).status).toBe(400);
  expect((await get("/callback?code=c&state=a")).status).toBe(400);
  expect(calls.length).toBe(0);
  await applyOnce();
  await expireJoins(env, Date.now() + 8 * 86400_000);
  expect(await row()).toMatchObject({ status: "expired", token: null });
});
