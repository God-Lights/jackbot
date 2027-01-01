import { button, Ctx, embed, Env, Message, reply, row, send, Style, UserError, whisper, whisperMsg } from "./discord";
import { ensureUser, JACKPOT_SEED } from "./economy";
import { fetchGames, Game } from "./kbo";
import { kstDate, kstHour, kstMinute, p, pretty } from "./util";

const MIN = 100;
const MAX = 50_000;
/** 적중하면 배당과 별도로 받는 포인트. */
export const BONUS = 200;
/** 이 일수가 지나도 결과가 없으면 환불한다. */
const STALE_DAYS = 3;

const gamesOn = async (db: D1Database, date: string) =>
  (await db.prepare("SELECT * FROM games WHERE date = ? ORDER BY start_at, id").bind(date).all<Game>()).results;

const open = (g: Game, now = Date.now()) => g.status === "scheduled" && g.start_at > now;

function line(g: Game): string {
  const time = `<t:${Math.floor(g.start_at / 1000)}:t>`;
  const vs = `${g.away} vs ${g.home}`;
  if (g.status === "cancelled") return `~~${vs}~~ ${g.note}`;
  if (g.status === "void") return `${vs} 결과 미확정`;
  if (g.status === "scheduled") return `${time} **${vs}** ${g.stadium}`;
  const score = `**${g.away} ${g.away_score ?? "-"} : ${g.home_score ?? "-"} ${g.home}**`;
  return `${score} ${g.status === "final" ? "종료" : (g.inning ?? "진행 중")}`;
}

async function board(db: D1Database, guild: string, date: string): Promise<Message | null> {
  const games = await gamesOn(db, date);
  if (!games.length) return null;
  const { results } = await db
    .prepare(
      `SELECT p.game_id, p.side, SUM(p.stake) AS total, COUNT(*) AS n FROM picks p JOIN games g ON g.id = p.game_id
       WHERE p.guild = ? AND g.date = ? GROUP BY p.game_id, p.side`,
    )
    .bind(guild, date)
    .all<{ game_id: string; side: string; total: number; n: number }>();
  const lines = games.map((g) => {
    const a = results.find((r) => r.game_id === g.id && r.side === "A");
    const h = results.find((r) => r.game_id === g.id && r.side === "H");
    const pool = (a?.total ?? 0) + (h?.total ?? 0);
    const odds = (s?: { total: number; n: number }) => (s ? `x${(pool / s.total).toFixed(2)} (${s.n}명)` : "0명");
    return pool ? `${line(g)}\n-# ${g.away} ${odds(a)} / ${g.home} ${odds(h)}` : line(g);
  });
  // 한 줄에 버튼 5개, 최대 5줄. 더블헤더가 많으면 한 줄에 두 경기씩 넣는다.
  const pairs = games
    .filter((g) => open(g))
    .slice(0, 10)
    .map((g) => [
      button(`pick:${g.id}:A`, `${g.away} 승`, Style.secondary),
      button(`pick:${g.id}:H`, `${g.home} 승`, Style.primary),
    ]);
  const per = pairs.length > 5 ? 2 : 1;
  const components = [];
  for (let i = 0; i < pairs.length; i += per) components.push(row(...pairs.slice(i, i + per).flat()));
  return {
    embeds: [embed(`KBO ${pretty(date)}`, lines.join("\n"), components.length ? "경기 시작 전까지 선택과 변경 가능" : undefined)],
    components,
  };
}

const dateOption = (c: Ctx) => kstDate(Date.now(), { 내일: 1, 어제: -1 }[c.str("날짜") ?? ""] ?? 0);

export async function boardCommand(c: Ctx) {
  const date = dateOption(c);
  const msg = await board(c.db, c.guild, date);
  return msg ? reply(msg) : whisper(`${pretty(date)} 경기가 없거나 아직 수집 전입니다.`);
}

export async function myPicks(c: Ctx) {
  const { results } = await c.db
    .prepare(
      `SELECT g.*, p.side, p.stake, p.result, p.payout FROM picks p JOIN games g ON g.id = p.game_id
       WHERE p.guild = ? AND p.user = ? ORDER BY g.start_at DESC LIMIT 10`,
    )
    .bind(c.guild, c.user)
    .all<Game & { side: string; stake: number; result: string | null; payout: number | null }>();
  const lines = results.map((r) => {
    const end = !r.result
      ? "대기"
      : r.result === "win"
        ? `적중 +${p(r.payout! - r.stake)}`
        : r.result === "lose"
          ? `실패 -${p(r.stake)}`
          : "환불";
    return `${pretty(r.date)} ${r.away} vs ${r.home}: **${r.side === "A" ? r.away : r.home}** ${p(r.stake)} (${end})`;
  });
  return whisperMsg({ embeds: [embed("내 예측", lines.join("\n") || "아직 예측이 없습니다. `/예측`으로 시작하세요.")] });
}

export function pickButton(_c: Ctx, [gameId, side]: string[]) {
  return {
    type: 9,
    data: {
      custom_id: `stake:${gameId}:${side}`,
      title: "걸 포인트",
      components: [
        row({
          type: 4,
          custom_id: "amount",
          label: `${MIN}~${MAX.toLocaleString("ko-KR")}P (다시 입력하면 변경)`,
          style: 1,
          value: "500",
          max_length: 6,
          required: true,
        }),
      ],
    },
  };
}

export async function stakeModal(c: Ctx, [gameId, side]: string[]) {
  const raw = c.i.data?.components?.[0]?.components?.[0]?.value.replaceAll(",", "").trim() ?? "";
  const stake = Number(raw);
  if (!/^\d+$/.test(raw) || stake < MIN || stake > MAX) throw new UserError(`${MIN}~${MAX.toLocaleString("ko-KR")} 사이 숫자를 입력해 주세요.`);
  const g = await c.db.prepare("SELECT * FROM games WHERE id = ?").bind(gameId).first<Game>();
  if (!g || !open(g) || (side !== "A" && side !== "H")) throw new UserError("예측이 마감된 경기입니다.");
  const mine = "SELECT stake FROM picks WHERE guild = ?1 AND game_id = ?2 AND user = ?3";
  // 조회와 저장 사이에 취소 처리될 수 있어 트랜잭션 안에서 다시 확인한다.
  const still = "EXISTS (SELECT 1 FROM games WHERE id = ?2 AND status = 'scheduled')";
  const res = await c.db.batch<{ balance: number }>([
    ensureUser(c.db, c.guild, c.user),
    // 이전에 건 포인트를 돌려받고 새로 건다.
    c.db
      .prepare(`UPDATE users SET balance = balance + COALESCE((${mine}), 0) - ?4
         WHERE guild = ?1 AND user = ?3 AND ${still} RETURNING balance`)
      .bind(c.guild, gameId, c.user, stake),
    c.db
      .prepare(
        `INSERT INTO picks (guild, game_id, user, side, stake) SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${still}
         ON CONFLICT (guild, game_id, user) DO UPDATE SET side = excluded.side, stake = excluded.stake`,
      )
      .bind(c.guild, gameId, c.user, side, stake),
  ]);
  const balance = res[1]!.results[0]?.balance;
  if (balance === undefined) throw new UserError("예측이 마감된 경기입니다.");
  return whisper(
    `${g.away} vs ${g.home}: **${side === "A" ? g.away : g.home} 승**에 ${p(stake)}\n잔액 ${p(balance)}`,
  );
}

// ---------- 수집과 정산 ----------

export async function saveGames(db: D1Database, games: Game[]) {
  if (!games.length) return;
  // 이미 확정된 경기는 되돌리지 않는다.
  const st = db.prepare(
    `INSERT INTO games (id, date, start_at, stadium, away, home, away_score, home_score, inning, status, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET date = excluded.date, start_at = excluded.start_at, stadium = excluded.stadium,
       away_score = excluded.away_score, home_score = excluded.home_score, inning = excluded.inning,
       status = excluded.status, note = excluded.note
     WHERE games.status IN ('scheduled', 'live')`,
  );
  await db.batch(
    games.map((g) =>
      st.bind(g.id, g.date, g.start_at, g.stadium, g.away, g.home, g.away_score, g.home_score, g.inning, g.status, g.note),
    ),
  );
}

/** 한 경기를 정산한다. batch가 한 트랜잭션이라 겹쳐 실행돼도 한 번만 지급된다. */
export async function settle(db: D1Database, g: Game): Promise<boolean> {
  const winner =
    g.status === "final" && g.away_score !== g.home_score ? (g.away_score! > g.home_score! ? "A" : "H") : null;
  const sum = (extra: string) =>
    `(SELECT SUM(q.stake) FROM picks q WHERE q.guild = picks.guild AND q.game_id = picks.game_id AND q.status IN ('open', 'paying')${extra})`;
  const first = winner
    ? db
        .prepare(
          `UPDATE picks SET status = 'paying',
             result = CASE WHEN side = ?2 THEN 'win' ELSE 'lose' END,
             payout = CASE WHEN side = ?2 THEN stake * ${sum("")} / ${sum(" AND q.side = ?2")} + ${BONUS} ELSE 0 END
           WHERE game_id = ?1 AND status = 'open'`,
        )
        .bind(g.id, winner)
    : db
        .prepare("UPDATE picks SET status = 'paying', result = 'refund', payout = stake WHERE game_id = ? AND status = 'open'")
        .bind(g.id);
  const paying = "FROM picks k WHERE k.guild = users.guild AND k.user = users.user AND k.game_id = ?1 AND k.status = 'paying'";
  const res = await db.batch([
    first,
    db.prepare(`UPDATE users SET balance = balance + (SELECT k.payout ${paying}) WHERE EXISTS (SELECT 1 ${paying})`).bind(g.id),
    // 맞힌 사람이 없으면 판돈은 서버 잭팟으로.
    db
      .prepare(
        `INSERT INTO jackpots (guild, amount)
         SELECT guild, ${JACKPOT_SEED} + SUM(stake) FROM picks WHERE game_id = ? AND status = 'paying'
         GROUP BY guild HAVING SUM(payout) = 0
         ON CONFLICT (guild) DO UPDATE SET amount = jackpots.amount + excluded.amount - ${JACKPOT_SEED}`,
      )
      .bind(g.id),
    db.prepare("UPDATE picks SET status = 'done' WHERE game_id = ? AND status = 'paying'").bind(g.id),
  ]);
  return res[0]!.meta.changes > 0;
}

async function announce(env: Env, g: Game) {
  const { results } = await env.DB
    .prepare(
      `SELECT s.baseball_channel AS channel, p.user, p.stake, p.payout, p.result FROM picks p
       JOIN guild_settings s ON s.guild = p.guild WHERE p.game_id = ? AND s.baseball_channel IS NOT NULL`,
    )
    .bind(g.id)
    .all<{ channel: string; user: string; stake: number; payout: number; result: string }>();
  for (const [channel, picks] of Map.groupBy(results, (r) => r.channel)) {
    const wins = picks.filter((x) => x.result === "win").sort((a, b) => b.payout - a.payout);
    const text =
      picks[0]!.result === "refund"
        ? "건 포인트를 모두 환불했습니다."
        : wins.length
          ? wins.slice(0, 20).map((w) => `<@${w.user}> +${p(w.payout - w.stake)}`).join("\n")
          : "적중자가 없어 판돈이 잭팟에 쌓였습니다.";
    await send(env, channel, {
      embeds: [embed("예측 결과", `${line(g)}\n\n${text}`, `${picks.length}명 참여 / 적중 ${wins.length}명`)],
    }).catch(console.error);
  }
}

export async function settleAll(env: Env, now: number) {
  const db = env.DB;
  await db
    .prepare("UPDATE games SET status = 'void' WHERE status IN ('scheduled', 'live') AND date < ?")
    .bind(kstDate(now, -STALE_DAYS))
    .run();
  const { results } = await db
    .prepare(
      `SELECT * FROM games WHERE id IN (SELECT game_id FROM picks WHERE status = 'open')
       AND status IN ('final', 'cancelled', 'void')`,
    )
    .all<Game>();
  for (const g of results) if (await settle(db, g)) await announce(env, g);
}

/** KBO 요청을 줄이려고 경기가 있는 날만 5분 간격, 그 외에는 매시 정각에만 수집한다. */
export async function syncKbo(env: Env, now: number) {
  const db = env.DB;
  const hour = kstHour(now);
  const minute = kstMinute(now);
  if (minute % 5 || (hour >= 2 && hour < 8)) return;
  const today = kstDate(now);
  const { results } = await db
    .prepare("SELECT DISTINCT date FROM games WHERE status IN ('scheduled', 'live') AND date <= ?")
    .bind(today)
    .all<{ date: string }>();
  const dates = new Set(results.map((r) => r.date));
  if (minute === 0) dates.add(today).add(kstDate(now, 1));
  for (const d of env.KBO_CRAWL === "on" ? dates : []) {
    try {
      await saveGames(db, await fetchGames(d));
    } catch (e) {
      console.error("KBO 수집 실패", d, e);
    }
  }
  await settleAll(env, now);
  if (hour >= 10) await postBoards(env, today);
}

async function postBoards(env: Env, today: string) {
  const db = env.DB;
  if (!(await gamesOn(db, today)).length) return;
  const { results } = await db
    .prepare(
      `UPDATE guild_settings SET last_board = ?1
       WHERE baseball_channel IS NOT NULL AND last_board IS NOT ?1 RETURNING guild, baseball_channel`,
    )
    .bind(today)
    .all<{ guild: string; baseball_channel: string }>();
  for (const s of results) {
    const msg = await board(db, s.guild, today);
    if (msg) await send(env, s.baseball_channel, msg).catch(console.error);
  }
}
