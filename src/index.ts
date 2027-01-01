import { COMMANDS, COMPONENTS, registerCommands } from "./commands";
import { Ctx, Env, errorText, Interaction, Response_, verify, whisper } from "./discord";
import { expireJoins, site } from "./join";
import { sendReminders } from "./misc";
import { syncKbo } from "./predict";

const commands = new Map(COMMANDS.map((c) => [c.name, c.run]));

export async function dispatch(env: Env, exec: Pick<ExecutionContext, "waitUntil">, i: Interaction): Promise<Response_> {
  if (i.type === 1) return { type: 1 };
  if (!i.guild_id || !i.member) return whisper("서버에서만 사용할 수 있습니다.");
  const c = new Ctx(env, exec, i, i.guild_id, i.member.user.id);
  const [prefix = "", ...args] = i.data?.custom_id?.split(":") ?? [];
  const run = i.type === 2 ? commands.get(i.data?.name ?? "") : COMPONENTS[prefix];
  if (!run) return whisper("더 이상 지원하지 않는 기능입니다.");
  try {
    return await run(c, args);
  } catch (e) {
    return whisper(errorText(e));
  }
}

export default {
  async fetch(req, env, exec) {
    if (req.method === "GET" || new URL(req.url).pathname === "/join") return site(req, env);
    if (req.method !== "POST") return new Response(null, { status: 405 });
    const raw = await req.text();
    if (!(await verify(env, req, raw))) return new Response("invalid signature", { status: 401 });
    return Response.json(await dispatch(env, exec, JSON.parse(raw)));
  },

  async scheduled(event, env) {
    const now = event.scheduledTime;
    // 하나가 실패해도 나머지는 진행한다.
    for (const job of [() => registerCommands(env), () => sendReminders(env, now), () => expireJoins(env, now), () => syncKbo(env, now)]) {
      try {
        await job();
      } catch (e) {
        console.error(e);
      }
    }
  },
} satisfies ExportedHandler<Env>;
