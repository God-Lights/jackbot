export interface Env {
  DB: D1Database;
  AI: Ai;
  DISCORD_PUBLIC_KEY: string;
  DISCORD_TOKEN: string;
  /** "on"일 때만 KBO 사이트에 요청한다. */
  KBO_CRAWL?: string;
  DISCORD_CLIENT_SECRET: string;
  /** 가입 인증을 받는 서버와 신청이 올라갈 채널. */
  JOIN_GUILD: string;
  JOIN_CHANNEL: string;
}

export interface Option {
  name: string;
  value?: string | number | boolean;
  options?: Option[];
}

export interface Interaction {
  id: string;
  token: string;
  type: number;
  application_id: string;
  guild_id?: string;
  channel_id?: string;
  member?: { user: { id: string; username: string }; roles: string[]; permissions?: string };
  data?: {
    name?: string;
    options?: Option[];
    resolved?: { users?: Record<string, { bot?: boolean }> };
    custom_id?: string;
    components?: { components?: { custom_id: string; value: string }[] }[];
  };
}

export interface Message {
  content?: string;
  embeds?: unknown[];
  components?: unknown[];
  flags?: number;
  poll?: unknown;
  allowed_mentions?: { parse: string[]; users?: string[]; roles?: string[] };
}

export interface Response_ {
  type: number;
  data?: unknown;
}

/** 사용자에게 그대로 보여줄 수 있는 오류. 본인에게만 보인다. */
export class UserError extends Error {}

const COLOR = 0x1f6f54;
const EPHEMERAL = 64;

export const Style = { primary: 1, secondary: 2, success: 3, danger: 4 } as const;

export class Ctx {
  constructor(
    readonly env: Env,
    readonly exec: Pick<ExecutionContext, "waitUntil">,
    readonly i: Interaction,
    readonly guild: string,
    readonly user: string,
  ) {}

  get db() {
    return this.env.DB;
  }

  get channel(): string {
    if (!this.i.channel_id) throw new UserError("채널에서 사용해 주세요.");
    return this.i.channel_id;
  }

  private find(name: string) {
    const top = this.i.data?.options ?? [];
    return (top[0]?.options ?? top).find((o) => o.name === name)?.value;
  }
  str(name: string): string | undefined {
    const v = this.find(name);
    return v === undefined ? undefined : String(v);
  }
  int(name: string): number | undefined {
    const v = this.find(name);
    return v === undefined ? undefined : Number(v);
  }
  isBot(user: string): boolean {
    return this.i.data?.resolved?.users?.[user]?.bot ?? false;
  }

  /** 3초 안에 못 끝나는 작업: 먼저 응답을 미루고 결과로 원본을 수정한다. */
  defer(work: () => Promise<Message>, ephemeral = false): Response_ {
    const run = async () => {
      let msg: Message;
      try {
        msg = await work();
      } catch (e) {
        msg = { content: errorText(e) };
      }
      const { flags: _, ...body } = msg;
      await rest(
        this.env,
        "PATCH",
        `/webhooks/${this.i.application_id}/${this.i.token}/messages/@original`,
        { allowed_mentions: { parse: [] }, ...body },
      );
    };
    this.exec.waitUntil(run());
    return { type: 5, data: ephemeral ? { flags: EPHEMERAL } : {} };
  }

  /** 버튼이 달린 메시지를 나중에 수정한다. 실패하면 메시지는 두고 누른 사람에게만 알린다. */
  deferUpdate(work: () => Promise<Message>): Response_ {
    const hook = `/webhooks/${this.i.application_id}/${this.i.token}`;
    const run = async () => {
      let msg: Message;
      try {
        msg = await work();
      } catch (e) {
        await rest(this.env, "POST", hook, { content: errorText(e), flags: EPHEMERAL });
        return;
      }
      await rest(this.env, "PATCH", `${hook}/messages/@original`, { allowed_mentions: { parse: [] }, ...msg });
    };
    this.exec.waitUntil(run());
    return { type: 6 };
  }
}

export function errorText(e: unknown): string {
  if (e instanceof UserError) return e.message;
  if (e instanceof Error && e.message.includes("CHECK constraint failed: balance"))
    return "포인트가 부족합니다. `/출석`으로 받을 수 있습니다.";
  if (e instanceof RestError && e.status === 403)
    return "봇 권한이 부족합니다. 봇 역할의 권한과 순서를 확인해 주세요.";
  console.error(e);
  return "처리 중 오류가 났습니다. 잠시 후 다시 시도해 주세요.";
}

export const embed = (title: string, description: string, footer?: string) => ({
  title,
  description: description.slice(0, 4000),
  color: COLOR,
  ...(footer ? { footer: { text: footer } } : {}),
});

const body = (m: Message): Message => ({ allowed_mentions: { parse: [] }, ...m });
export const reply = (m: Message): Response_ => ({ type: 4, data: body(m) });
export const whisper = (content: string): Response_ =>
  reply({ content, flags: EPHEMERAL });
export const whisperMsg = (m: Message): Response_ => reply({ ...m, flags: EPHEMERAL });
export const update = (m: Message): Response_ => ({ type: 7, data: body(m) });

export const button = (custom_id: string, label: string, style: number, disabled = false) => ({
  type: 2,
  custom_id,
  label: label.slice(0, 80),
  style,
  disabled,
});
export const row = (...components: unknown[]) => ({ type: 1, components });

const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (b) => parseInt(b, 16));

export async function verify(env: Env, req: Request, raw: string): Promise<boolean> {
  const sig = req.headers.get("x-signature-ed25519");
  const ts = req.headers.get("x-signature-timestamp");
  if (!sig || !ts || !/^[0-9a-f]{128}$/i.test(sig)) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    hex(env.DISCORD_PUBLIC_KEY),
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify("Ed25519", key, hex(sig), new TextEncoder().encode(ts + raw));
}

export class RestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function rest<T = unknown>(
  env: Env,
  method: string,
  path: string,
  json?: unknown,
): Promise<T> {
  const res = await fetch(`https://discord.com/api/v10${path}`, {
    method,
    headers: {
      authorization: `Bot ${env.DISCORD_TOKEN}`,
      "content-type": "application/json",
      "user-agent": "DiscordBot (jackbot, 1.0)",
    },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  if (!res.ok) {
    const route = path.replace(/\/webhooks\/.*/, "/webhooks/…");
    throw new RestError(res.status, `Discord ${method} ${route} ${res.status}: ${await res.text()}`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const send = (env: Env, channel: string, m: Message) =>
  rest<{ id: string }>(env, "POST", `/channels/${channel}/messages`, body(m));
