import { button, Ctx, embed, Env, rest, RestError, row, send, Style, UserError, whisper } from "./discord";
import { NOTE_MAX, page } from "./page";

const DAY = 86400_000;
/** Discord OAuth 토큰 수명과 같다. */
const EXPIRES = 7 * DAY;
const REAPPLY = DAY;

interface Request_ {
  user: string;
  id: string;
  status: string;
  token: string | null;
  note: string;
  updated_at: number;
}

// ---------- 토큰 암호화 ----------

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function key(env: Env) {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`join:${env.DISCORD_CLIENT_SECRET}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function seal(env: Env, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const out = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(env), new TextEncoder().encode(text));
  return `${b64(iv)}.${b64(new Uint8Array(out))}`;
}
async function unseal(env: Env, sealed: string) {
  const [iv, data] = sealed.split(".");
  const out = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv!) }, await key(env), unb64(data!));
  return new TextDecoder().decode(out);
}

// ---------- 사이트 ----------

async function appId(env: Env): Promise<string> {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'app_id'").first<{ value: string }>();
  if (row) return row.value;
  const { id } = await rest<{ id: string }>(env, "GET", "/applications/@me");
  await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('app_id', ?)").bind(id).run();
  return id;
}

const redirect = (url: string, cookies: string[] = []) =>
  new Response(null, {
    status: 303,
    headers: [["location", url], ["cache-control", "no-store"], ...cookies.map((c) => ["set-cookie", c] as [string, string])],
  });
// 로그인하고 돌아올 때까지 state와 자기소개를 이 브라우저에만 보관한다.
const setCookie = (name: string, value: string, age: number) =>
  `__Host-${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const getCookie = (req: Request, name: string) => {
  const v = new RegExp(`(?:^|; )__Host-${name}=([^;]*)`).exec(req.headers.get("cookie") ?? "")?.[1];
  try {
    return v && decodeURIComponent(v);
  } catch {
    return undefined;
  }
};
const cleanNote = (s: unknown) =>
  typeof s === "string" ? [...s.replace(/\s+/g, " ").trim()].slice(0, NOTE_MAX).join("") : "";
/** 링크나 서식으로 승인자를 속이지 못하게 그대로 보이게 한다. */
const plain = (s: string) => s.replace(/[\\*_~`|[\]()<>#:-]/g, "\\$&");

export async function site(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  try {
    if (url.pathname === "/") return page("home");
    if (url.pathname === "/join") return await start(req, url, env);
    if (url.pathname === "/callback") return await callback(req, url, env);
    const id = /^\/status\/([\w-]{36})$/.exec(url.pathname)?.[1];
    if (id) {
      const r = await env.DB.prepare("SELECT status FROM join_requests WHERE id = ?").bind(id).first<{ status: string }>();
      if (r) return page(r.status === "working" ? "pending" : r.status, { guild: env.JOIN_GUILD });
    }
    return page("missing", {}, 404);
  } catch (e) {
    console.error(e);
    return page("error", {}, 500);
  }
}

async function start(req: Request, url: URL, env: Env) {
  if (req.method !== "POST") return redirect(`${url.origin}/`);
  if (req.headers.get("origin") !== url.origin) return page("retry", {}, 400);
  const note = cleanNote((await req.formData()).get("note"));
  if (!note) return page("home", {}, 400);
  const state = crypto.randomUUID();
  const q = new URLSearchParams({
    client_id: await appId(env),
    response_type: "code",
    redirect_uri: `${url.origin}/callback`,
    scope: "identify guilds.join",
    state,
  });
  return redirect(`https://discord.com/oauth2/authorize?${q}`, [setCookie("state", state, 600), setCookie("note", note, 600)]);
}

async function callback(req: Request, url: URL, env: Env) {
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const note = cleanNote(getCookie(req, "note"));
  // 인증 창에서 취소했거나, 이 브라우저가 시작한 요청이 아니다.
  if (!code || !state || !note || state !== getCookie(req, "state")) return page("retry", {}, 400);

  const res = await fetch("https://discord.com/api/v10/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: await appId(env),
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: "authorization_code",
      code,
      redirect_uri: `${url.origin}/callback`,
    }),
  });
  if (!res.ok) {
    console.error("OAuth 토큰 교환 실패", res.status, await res.text());
    return page("retry", {}, 400);
  }
  const token = (await res.json()) as { access_token: string; scope: string };
  if (!token.scope.split(" ").includes("guilds.join")) return page("retry", {}, 400);
  const me = await fetch("https://discord.com/api/v10/users/@me", {
    headers: { authorization: `Bearer ${token.access_token}` },
  });
  if (!me.ok) throw new Error(`users/@me ${me.status}`);
  const user = (await me.json()) as Applicant;
  const id = await apply(env, user, token.access_token, note);
  return redirect(`${url.origin}/status/${id}`, [setCookie("state", "", 0), setCookie("note", "", 0)]);
}

interface Applicant {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

const isMember = (env: Env, user: string) =>
  rest(env, "GET", `/guilds/${env.JOIN_GUILD}/members/${user}`).then(
    () => true,
    (e) => {
      if (e instanceof RestError && e.status === 404) return false;
      throw e;
    },
  );

/** 신청을 저장하고 승인 채널에 올린다. 이미 처리 중이거나 거절 직후면 기존 신청을 돌려준다. */
export async function apply(env: Env, user: Applicant, accessToken: string, note: string): Promise<string> {
  const now = Date.now();
  const db = env.DB;
  const member = await isMember(env, user.id);
  const sealed = await seal(env, accessToken);
  const id = crypto.randomUUID();
  const created = await db
    .prepare(
      `INSERT INTO join_requests (user, id, status, token, updated_at, note) VALUES (?1, ?2, 'pending', ?3, ?4, ?7)
       ON CONFLICT (user) DO UPDATE SET id = ?2, status = 'pending', token = ?3, updated_at = ?4, note = ?7
       WHERE status = 'expired' OR (status = 'approved' AND ?5 = 0) OR (status = 'rejected' AND updated_at < ?6)
       RETURNING id`,
    )
    .bind(user.id, id, sealed, now, member ? 1 : 0, now - REAPPLY, note)
    .first<{ id: string }>();
  if (!created) {
    const old = await db.prepare("SELECT id FROM join_requests WHERE user = ?").bind(user.id).first<{ id: string }>();
    return old!.id;
  }

  const birth = Math.floor((Number(BigInt(user.id) >> 22n) + 1420070400000) / 1000);
  const name = (s: string) => `\`${s.replaceAll("`", "'")}\``;
  try {
    await send(env, env.JOIN_CHANNEL, {
      embeds: [
        {
          ...embed(
            "서버 가입 신청",
            [
              `<@${user.id}>`,
              `누구인지: **${plain(note)}**`,
              `아이디 ${name(user.username)}${user.global_name ? ` / 이름 ${name(user.global_name)}` : ""}`,
              `계정 생성 <t:${birth}:D> (<t:${birth}:R>)`,
              ...(member ? ["이미 서버에 들어와 있음"] : []),
            ].join("\n"),
            `ID ${user.id}`,
          ),
          ...(user.avatar
            ? { thumbnail: { url: `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128` } }
            : {}),
        },
      ],
      components: [row(button(`join:yes:${id}`, "승인", Style.success), button(`join:no:${id}`, "거절", Style.danger))],
    });
  } catch (e) {
    // 채널에 못 올렸으면 다시 신청할 수 있어야 한다.
    await db.prepare("DELETE FROM join_requests WHERE id = ?").bind(id).run();
    throw e;
  }
  return id;
}

// ---------- 승인 / 거절 ----------

// 관리자, 서버 관리, 역할 관리, 멤버 추방, 멤버 타임아웃 중 하나
const STAFF = (1n << 3n) | (1n << 5n) | (1n << 28n) | (1n << 1n) | (1n << 40n);

export function joinButton(c: Ctx, [action, id]: string[]) {
  if (c.guild !== c.env.JOIN_GUILD || !(BigInt(c.i.member!.permissions ?? "0") & STAFF))
    return whisper("가입 신청은 운영진만 처리할 수 있습니다.");
  return c.deferUpdate(async () => {
    const r = await c.db
      .prepare("UPDATE join_requests SET status = 'working' WHERE id = ? AND status = 'pending' RETURNING *")
      .bind(id)
      .first<Request_>();
    if (!r) throw new UserError("이미 처리됐거나 만료된 신청입니다.");
    const close = (status: string) =>
      c.db
        .prepare("UPDATE join_requests SET status = ?, token = NULL, updated_at = ? WHERE id = ?")
        .bind(status, Date.now(), id)
        .run();
    const done = (title: string, text: string) => ({
      embeds: [embed(title, `<@${r.user}>\n${r.note ? `누구인지: **${plain(r.note)}**\n` : ""}${text}\n처리 <@${c.user}>`, `ID ${r.user}`)],
      components: [],
    });

    if (action === "no") {
      await close("rejected");
      return done("가입 거절", "24시간 뒤에 다시 신청할 수 있습니다.");
    }
    if (Date.now() - r.updated_at > EXPIRES) {
      await close("expired");
      return done("신청 만료", "7일이 지나 본인이 다시 신청해야 합니다.");
    }
    try {
      await rest(c.env, "PUT", `/guilds/${c.guild}/members/${r.user}`, { access_token: await unseal(c.env, r.token!) });
    } catch (e) {
      await c.db.prepare("UPDATE join_requests SET status = 'pending' WHERE id = ?").bind(id).run();
      console.error(e);
      throw new UserError(
        e instanceof RestError && e.status < 500
          ? "서버에 추가하지 못했습니다. 봇의 초대 만들기 권한, 차단 여부, 본인의 앱 연결 해제 여부를 확인해 주세요."
          : "Discord 오류로 추가하지 못했습니다. 다시 눌러 주세요.",
      );
    }
    await close("approved");
    const s = await c.db
      .prepare("SELECT verified_role FROM guild_settings WHERE guild = ?")
      .bind(c.guild)
      .first<{ verified_role: string | null }>();
    let text = "서버에 추가했습니다.";
    if (s?.verified_role) {
      text = await rest(c.env, "PUT", `/guilds/${c.guild}/members/${r.user}/roles/${s.verified_role}`).then(
        () => `서버에 추가하고 <@&${s.verified_role}> 역할을 줬습니다.`,
        (e) => {
          console.error(e);
          return "서버에 추가했지만 역할을 주지 못했습니다. 봇 역할이 인증 역할보다 위에 있어야 합니다.";
        },
      );
    }
    return done("가입 승인", text);
  });
}

/** 처리 도중 멈춘 신청(working)도 함께 정리한다. */
export const expireJoins = (env: Env, now: number) =>
  env.DB
    .prepare(
      `UPDATE join_requests SET status = 'expired', token = NULL, updated_at = ?1
       WHERE status IN ('pending', 'working') AND updated_at < ?2`,
    )
    .bind(now, now - EXPIRES)
    .run();
