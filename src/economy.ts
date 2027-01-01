import { Ctx, embed, reply, UserError, whisper } from "./discord";
import { kstDate, p } from "./util";

export const TEAMS = ["KIA", "삼성", "LG", "두산", "KT", "SSG", "롯데", "한화", "NC", "키움"];
export const JACKPOT_SEED = 10_000;

export const ensureUser = (db: D1Database, guild: string, user: string) =>
  db.prepare("INSERT OR IGNORE INTO users (guild, user) VALUES (?, ?)").bind(guild, user);

/** 잔액이 음수가 되면 CHECK 제약으로 batch 전체가 롤백된다. */
export const addBalance = (db: D1Database, guild: string, user: string, delta: number) =>
  db.prepare("UPDATE users SET balance = balance + ? WHERE guild = ? AND user = ?").bind(delta, guild, user);

export const ensureJackpot = (db: D1Database, guild: string) =>
  db.prepare("INSERT OR IGNORE INTO jackpots (guild, amount) VALUES (?, ?)").bind(guild, JACKPOT_SEED);

export async function attend(c: Ctx) {
  const today = kstDate();
  const [, res] = await c.db.batch<{ balance: number; streak: number }>([
    ensureUser(c.db, c.guild, c.user),
    c.db
      .prepare(
        `UPDATE users SET
           streak = CASE WHEN last_attend = ?2 THEN streak + 1 ELSE 1 END,
           balance = balance + 1000 + 100 * MIN(CASE WHEN last_attend = ?2 THEN streak ELSE 0 END, 10),
           last_attend = ?1
         WHERE guild = ?3 AND user = ?4 AND last_attend IS NOT ?1
         RETURNING balance, streak`,
      )
      .bind(today, kstDate(Date.now(), -1), c.guild, c.user),
  ]);
  const r = res!.results[0];
  if (!r) return whisper("오늘은 이미 출석했습니다. 자정(KST)에 초기화됩니다.");
  const gain = 1000 + 100 * Math.min(r.streak - 1, 10);
  return reply({
    embeds: [embed("출석 완료", `<@${c.user}> +${p(gain)}\n연속 ${r.streak}일 / 잔액 **${p(r.balance)}**`)],
  });
}

export async function wallet(c: Ctx) {
  const target = c.str("유저") ?? c.user;
  if (c.isBot(target)) throw new UserError("봇은 지갑이 없습니다.");
  const [, u, s] = await c.db.batch<Record<string, never>>([
    ensureUser(c.db, c.guild, target),
    c.db.prepare("SELECT balance, streak, team FROM users WHERE guild = ? AND user = ?").bind(c.guild, target),
    c.db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN status = 'open' THEN stake END), 0) AS locked,
                COUNT(CASE WHEN result = 'win' THEN 1 END) AS win,
                COUNT(CASE WHEN result = 'lose' THEN 1 END) AS lose
         FROM picks WHERE guild = ? AND user = ?`,
      )
      .bind(c.guild, target),
  ]);
  const user = u!.results[0] as unknown as { balance: number; streak: number; team: string | null };
  const st = s!.results[0] as unknown as { locked: number; win: number; lose: number };
  const total = st.win + st.lose;
  return reply({
    embeds: [
      embed(
        "지갑",
        [
          `<@${target}>${user.team ? ` (${user.team} 팬)` : ""}`,
          `잔액 **${p(user.balance)}**`,
          `예측에 건 포인트 ${p(st.locked)}`,
          `예측 전적 ${st.win}승 ${st.lose}패${total ? ` (${Math.round((st.win / total) * 100)}%)` : ""}`,
        ].join("\n"),
      ),
    ],
  });
}

export async function transfer(c: Ctx) {
  const to = c.str("유저")!;
  const amount = c.int("금액")!;
  if (to === c.user || c.isBot(to)) throw new UserError("본인이나 봇에게는 보낼 수 없습니다.");
  await c.db.batch([
    ensureUser(c.db, c.guild, c.user),
    ensureUser(c.db, c.guild, to),
    addBalance(c.db, c.guild, c.user, -amount),
    addBalance(c.db, c.guild, to, amount),
  ]);
  return reply({
    content: `<@${c.user}> → <@${to}> **${p(amount)}** 송금`,
    allowed_mentions: { parse: [], users: [to] },
  });
}

export async function ranking(c: Ctx) {
  if (c.str("종류") === "적중률") {
    const year = kstDate().slice(0, 4);
    const { results } = await c.db
      .prepare(
        `SELECT p.user, SUM(p.result = 'win') AS win, COUNT(*) AS total
         FROM picks p JOIN games g ON g.id = p.game_id
         WHERE p.guild = ? AND p.result IN ('win', 'lose') AND g.date BETWEEN ? AND ?
         GROUP BY p.user HAVING total >= 5
         ORDER BY 1.0 * win / total DESC, total DESC LIMIT 10`,
      )
      .bind(c.guild, `${year}0101`, `${year}1231`)
      .all<{ user: string; win: number; total: number }>();
    const lines = results.map(
      (r, i) => `${i + 1}. <@${r.user}> **${((r.win / r.total) * 100).toFixed(1)}%** (${r.win}/${r.total})`,
    );
    return reply({
      embeds: [embed(`${year} 승부예측 랭킹`, lines.join("\n") || "아직 기록이 없습니다.", "5경기 이상 예측한 사람만 집계")],
    });
  }
  const { results } = await c.db
    .prepare("SELECT user, balance, team FROM users WHERE guild = ? ORDER BY balance DESC LIMIT 10")
    .bind(c.guild)
    .all<{ user: string; balance: number; team: string | null }>();
  const lines = results.map(
    (r, i) => `${i + 1}. <@${r.user}> **${p(r.balance)}**${r.team ? ` · ${r.team}` : ""}`,
  );
  return reply({ embeds: [embed("포인트 랭킹", lines.join("\n") || "아직 기록이 없습니다.")] });
}

export async function setTeam(c: Ctx) {
  const team = c.str("팀")!;
  await c.db.batch([
    ensureUser(c.db, c.guild, c.user),
    c.db.prepare("UPDATE users SET team = ? WHERE guild = ? AND user = ?").bind(team, c.guild, c.user),
  ]);
  return reply({ content: `<@${c.user}> 응원팀: **${team}**` });
}

export async function grant(c: Ctx) {
  const to = c.str("유저")!;
  const amount = c.int("금액")!;
  if (c.isBot(to)) throw new UserError("봇에게는 지급할 수 없습니다.");
  await c.db.batch([ensureUser(c.db, c.guild, to), addBalance(c.db, c.guild, to, amount)]);
  return reply({ content: `<@${to}> ${amount >= 0 ? "지급" : "회수"} **${p(Math.abs(amount))}** (관리자 <@${c.user}>)` });
}
