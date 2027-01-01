import { button, Ctx, embed, reply, rest, RestError, row, send, Style, UserError, whisper, whisperMsg } from "./discord";

export async function settings(c: Ctx) {
  const sub = c.i.data?.options?.[0]?.name;
  const [col, value, label] =
    sub === "야구채널"
      ? ["baseball_channel", c.str("채널") ?? null, "야구 알림 채널"]
      : sub === "인증역할"
        ? ["verified_role", c.str("역할") ?? null, "인증 역할"]
        : ["staff_role", c.str("역할") ?? null, "티켓 담당 역할"];
  await c.db
    .prepare(`INSERT INTO guild_settings (guild, ${col}) VALUES (?1, ?2) ON CONFLICT (guild) DO UPDATE SET ${col} = ?2`)
    .bind(c.guild, value)
    .run();
  const shown = value && (col === "baseball_channel" ? `<#${value}>` : `<@&${value}>`);
  return whisper(`${label}: ${shown ?? "해제"}`);
}

export async function roleButtons(c: Ctx) {
  const roles = [1, 2, 3, 4, 5].map((n) => c.str(`역할${n}`)).filter((r): r is string => !!r);
  if (roles.includes(c.guild)) throw new UserError("everyone은 쓸 수 없습니다.");
  const all = await rest<{ id: string; name: string }[]>(c.env, "GET", `/guilds/${c.guild}/roles`);
  const name = new Map(all.map((r) => [r.id, r.name]));
  return reply({
    embeds: [embed(c.str("제목") ?? "역할 선택", "버튼을 누르면 역할을 받거나 해제합니다.")],
    components: [row(...[...new Set(roles)].map((r) => button(`role:${r}`, name.get(r) ?? "역할", Style.secondary)))],
  });
}

export async function roleButton(c: Ctx, [role]: string[]) {
  const has = c.i.member!.roles.includes(role!);
  await rest(c.env, has ? "DELETE" : "PUT", `/guilds/${c.guild}/members/${c.user}/roles/${role}`);
  return whisper(`<@&${role}> ${has ? "해제" : "부여"}`);
}

export const ticketPanel = (c: Ctx) =>
  reply({
    embeds: [embed(c.str("제목") ?? "문의", "버튼을 누르면 운영진과 대화하는 비공개 스레드가 열립니다.")],
    components: [row(button("ticket:open", "문의 열기", Style.primary))],
  });

export async function ticketButton(c: Ctx, [action]: string[]) {
  if (action === "close") {
    return c.defer(async () => {
      await c.db.prepare("DELETE FROM tickets WHERE guild = ? AND thread = ?").bind(c.guild, c.channel).run();
      // 응답이 먼저 올라간 뒤 스레드를 닫는다.
      c.exec.waitUntil(
        new Promise((r) => setTimeout(r, 1500)).then(() =>
          rest(c.env, "PATCH", `/channels/${c.channel}`, { archived: true, locked: true }).catch(console.error),
        ),
      );
      return { content: `<@${c.user}> 님이 문의를 닫았습니다.` };
    });
  }
  return c.defer(async () => {
    const old = await c.db
      .prepare("SELECT thread FROM tickets WHERE guild = ? AND user = ?")
      .bind(c.guild, c.user)
      .first<{ thread: string }>();
    if (old) {
      const t = await rest<{ thread_metadata?: { archived: boolean } }>(c.env, "GET", `/channels/${old.thread}`).catch((e) => {
        if (e instanceof RestError && e.status === 404) return null;
        throw e;
      });
      if (t && !t.thread_metadata?.archived) return { content: `이미 열린 문의가 있습니다: <#${old.thread}>` };
    }
    const thread = await rest<{ id: string }>(c.env, "POST", `/channels/${c.channel}/threads`, {
      name: `문의-${c.i.member!.user.username}`.slice(0, 100),
      type: 12,
      invitable: false,
    });
    await c.db
      .prepare("INSERT INTO tickets (guild, user, thread) VALUES (?1, ?2, ?3) ON CONFLICT (guild, user) DO UPDATE SET thread = ?3")
      .bind(c.guild, c.user, thread.id)
      .run();
    const s = await c.db.prepare("SELECT staff_role FROM guild_settings WHERE guild = ?").bind(c.guild).first<{ staff_role: string | null }>();
    const staff = s?.staff_role;
    // 비공개 스레드는 멘션된 사람과 역할이 참여자로 추가된다.
    await send(c.env, thread.id, {
      content: `<@${c.user}>${staff ? ` <@&${staff}>` : ""} 문의 내용을 남겨 주세요.`,
      components: [row(button("ticket:close", "문의 닫기", Style.danger))],
      allowed_mentions: { parse: [], users: [c.user], roles: staff ? [staff] : [] },
    });
    return { content: `문의를 열었습니다: <#${thread.id}>` };
  }, true);
}

export async function warn(c: Ctx) {
  const user = c.str("유저")!;
  const reason = c.str("사유")!;
  const [, n] = await c.db.batch<{ n: number }>([
    c.db
      .prepare("INSERT INTO warnings (guild, user, moderator, reason, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(c.guild, user, c.user, reason, Date.now()),
    c.db.prepare("SELECT COUNT(*) AS n FROM warnings WHERE guild = ? AND user = ?").bind(c.guild, user),
  ]);
  return reply({
    embeds: [embed("경고", `<@${user}> 누적 ${n!.results[0]!.n}회\n사유: ${reason}`)],
    allowed_mentions: { parse: [], users: [user] },
  });
}

export async function warnings(c: Ctx) {
  const user = c.str("유저")!;
  const { results } = await c.db
    .prepare("SELECT id, moderator, reason, created_at FROM warnings WHERE guild = ? AND user = ? ORDER BY id DESC LIMIT 15")
    .bind(c.guild, user)
    .all<{ id: number; moderator: string; reason: string; created_at: number }>();
  const lines = results.map((w) => `#${w.id} <t:${Math.floor(w.created_at / 1000)}:d> ${w.reason.slice(0, 200)} (<@${w.moderator}>)`);
  return whisperMsg({ embeds: [embed("경고 목록", `<@${user}>\n${lines.join("\n") || "없음"}`)] });
}

export async function unwarn(c: Ctx) {
  const r = await c.db.prepare("DELETE FROM warnings WHERE id = ? AND guild = ?").bind(c.int("번호")!, c.guild).run();
  return whisper(r.meta.changes ? "경고를 취소했습니다." : "그 번호의 경고가 없습니다.");
}

export const purge = (c: Ctx) =>
  c.defer(async () => {
    const list = await rest<{ id: string; timestamp: string; pinned: boolean }[]>(
      c.env,
      "GET",
      `/channels/${c.channel}/messages?limit=${c.int("개수")!}`,
    );
    // 일괄 삭제는 14일 이내 메시지만 가능하다. 고정 메시지는 남긴다.
    const ids = list.filter((m) => !m.pinned && Date.now() - Date.parse(m.timestamp) < 13.9 * 86400_000).map((m) => m.id);
    if (ids.length === 1) await rest(c.env, "DELETE", `/channels/${c.channel}/messages/${ids[0]}`);
    else if (ids.length) await rest(c.env, "POST", `/channels/${c.channel}/messages/bulk-delete`, { messages: ids });
    return { content: `${ids.length}개 삭제했습니다.` };
  }, true);
