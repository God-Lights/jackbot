import { button, Ctx, embed, Message, reply, row, Style, update, UserError, whisper } from "./discord";
import { addBalance, ensureJackpot, ensureUser, JACKPOT_SEED } from "./economy";
import { nonce, p, rand } from "./util";

// ---------- 블랙잭 ----------

export interface Hand {
  deck: number[];
  player: number[];
  dealer: number[];
  bet: number;
}
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const card = (c: number) => `${"♠♥♦♣"[Math.floor(c / 13)]}${RANKS[c % 13]}`;

export function score(cards: number[]): number {
  let sum = 0;
  let aces = 0;
  for (const c of cards) {
    const r = c % 13;
    sum += r === 0 ? 11 : Math.min(r + 1, 10);
    if (r === 0) aces++;
  }
  while (sum > 21 && aces-- > 0) sum -= 10;
  return sum;
}
const natural = (cards: number[]) => cards.length === 2 && score(cards) === 21;

function shuffled(): number[] {
  const d = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 51; i > 0; i--) {
    const j = rand(i + 1);
    [d[i], d[j]] = [d[j]!, d[i]!];
  }
  return d;
}

/** 딜러가 마저 뽑고 지급액(원금 포함)을 정한다. */
export function finish(h: Hand): { payout: number; text: string } {
  const me = score(h.player);
  if (me > 21) return { payout: 0, text: "버스트. 패배" };
  if (natural(h.player))
    return natural(h.dealer)
      ? { payout: h.bet, text: "둘 다 블랙잭. 무승부" }
      : { payout: Math.floor(h.bet * 2.5), text: "블랙잭!" };
  if (natural(h.dealer)) return { payout: 0, text: "딜러 블랙잭. 패배" };
  while (score(h.dealer) < 17) h.dealer.push(h.deck.pop()!);
  const you = score(h.dealer);
  if (you > 21) return { payout: h.bet * 2, text: "딜러 버스트. 승리" };
  if (me > you) return { payout: h.bet * 2, text: "승리" };
  if (me === you) return { payout: h.bet, text: "무승부" };
  return { payout: 0, text: "패배" };
}

function bjView(user: string, h: Hand, n: string, end?: { payout: number; text: string }): Message {
  const dealer = end ? `${h.dealer.map(card).join(" ")}  (${score(h.dealer)})` : `${card(h.dealer[0]!)} ??`;
  const table = `\`\`\`\n딜러  ${dealer}\n나    ${h.player.map(card).join(" ")}  (${score(h.player)})\n\`\`\``;
  const net = end ? end.payout - h.bet : 0;
  const result = end ? `\n**${end.text}** (${net >= 0 ? "+" : "-"}${p(Math.abs(net))})` : "";
  return {
    embeds: [embed("블랙잭", `<@${user}> 베팅 ${p(h.bet)}\n${table}${result}`)],
    components: end
      ? []
      : [
          row(
            button(`bj:hit:${user}:${n}`, "히트", Style.primary),
            button(`bj:stand:${user}:${n}`, "스탠드", Style.secondary),
            ...(h.player.length === 2 ? [button(`bj:double:${user}:${n}`, "더블", Style.danger)] : []),
          ),
        ],
  };
}

const ifNonce = "AND EXISTS (SELECT 1 FROM blackjack b WHERE b.guild = users.guild AND b.user = users.user AND b.nonce = ?)";
const bjMoney = (c: Ctx, delta: number, n: string) =>
  c.db
    .prepare(`UPDATE users SET balance = balance + ? WHERE guild = ? AND user = ? ${ifNonce}`)
    .bind(delta, c.guild, c.user, n);

export async function blackjack(c: Ctx) {
  const deck = shuffled();
  const h: Hand = {
    deck,
    player: [deck.pop()!, deck.pop()!],
    dealer: [deck.pop()!, deck.pop()!],
    bet: c.int("금액")!,
  };
  const end = natural(h.player) || natural(h.dealer) ? finish(h) : undefined;
  const n = nonce();
  const res = await c.db.batch([
    ensureUser(c.db, c.guild, c.user),
    c.db
      .prepare(
        `INSERT INTO blackjack (guild, user, state, done, nonce) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (guild, user) DO UPDATE
         SET state = excluded.state, done = excluded.done, nonce = excluded.nonce WHERE blackjack.done = 1`,
      )
      .bind(c.guild, c.user, JSON.stringify(h), end ? 1 : 0, n),
    bjMoney(c, -h.bet, n),
    bjMoney(c, end?.payout ?? 0, n),
  ]);
  if (!res[1]!.meta.changes) {
    const old = await c.db
      .prepare("SELECT state, nonce FROM blackjack WHERE guild = ? AND user = ?")
      .bind(c.guild, c.user)
      .first<{ state: string; nonce: string }>();
    return reply({
      content: "진행 중인 판을 이어서 합니다. 새 베팅은 차감되지 않았습니다.",
      ...bjView(c.user, JSON.parse(old!.state), old!.nonce),
    });
  }
  return reply(bjView(c.user, h, n, end));
}

export async function blackjackButton(c: Ctx, [action, owner, old]: string[]) {
  if (owner !== c.user) return whisper("다른 사람의 판입니다.");
  const r = await c.db
    .prepare("SELECT state FROM blackjack WHERE guild = ? AND user = ? AND nonce = ? AND done = 0")
    .bind(c.guild, c.user, old)
    .first<{ state: string }>();
  if (!r) return whisper("이미 지나간 차례입니다.");
  const h: Hand = JSON.parse(r.state);
  let extra = 0;
  if (action !== "stand") h.player.push(h.deck.pop()!);
  if (action === "double") {
    extra = h.bet;
    h.bet *= 2;
  }
  const end = action !== "hit" || score(h.player) >= 21 ? finish(h) : undefined;
  const n = nonce();
  const res = await c.db.batch([
    c.db
      .prepare("UPDATE blackjack SET state = ?, done = ?, nonce = ? WHERE guild = ? AND user = ? AND nonce = ? AND done = 0")
      .bind(JSON.stringify(h), end ? 1 : 0, n, c.guild, c.user, old),
    bjMoney(c, -extra, n),
    bjMoney(c, end?.payout ?? 0, n),
  ]);
  if (!res[0]!.meta.changes) return whisper("이미 지나간 차례입니다.");
  return update(bjView(c.user, h, n, end));
}

// ---------- 슬롯 / 잭팟 ----------

export const REELS = [
  { name: "잭팟", weight: 1, triple: 0 },
  { name: "홈런", weight: 2, triple: 120 },
  { name: "3루타", weight: 3, triple: 40 },
  { name: "2루타", weight: 4, triple: 20 },
  { name: "안타", weight: 5, triple: 10 },
  { name: "삼진", weight: 5, triple: 0 },
];
const STRIP = REELS.flatMap((r, i) => Array<number>(r.weight).fill(i));

/** 배당 배수. 잭팟 3개는 별도 처리한다. */
export function slotMultiplier(s: number[]): number {
  if (s[0] === s[1] && s[1] === s[2]) return REELS[s[0]!]!.triple;
  return s.filter((x) => REELS[x]!.name === "안타").length === 2 ? 2 : 0;
}

export async function slots(c: Ctx, spin = () => STRIP[rand(STRIP.length)]!) {
  const bet = c.int("금액")!;
  const s = [spin(), spin(), spin()];
  const jackpot = s.every((x) => x === 0);
  const win = bet * slotMultiplier(s);
  // 베팅 1,000P 이상이면 잭팟 전액, 미만이면 비율만큼.
  const share = Math.min(bet, 1000);
  const jp = "SELECT amount * ? / 1000 FROM jackpots WHERE guild = ?";
  const res = await c.db.batch<{ amount: number; balance: number }>([
    ensureUser(c.db, c.guild, c.user),
    ensureJackpot(c.db, c.guild),
    addBalance(c.db, c.guild, c.user, -bet),
    addBalance(c.db, c.guild, c.user, win),
    c.db.prepare("SELECT amount FROM jackpots WHERE guild = ?").bind(c.guild),
    ...(jackpot
      ? [
          c.db
            .prepare(`UPDATE users SET balance = balance + (${jp}) WHERE guild = ? AND user = ?`)
            .bind(share, c.guild, c.guild, c.user),
          c.db
            .prepare("UPDATE jackpots SET amount = MAX(?, amount - amount * ? / 1000) WHERE guild = ?")
            .bind(JACKPOT_SEED, share, c.guild),
        ]
      : [
          c.db
            .prepare("UPDATE jackpots SET amount = amount + ? WHERE guild = ?")
            .bind(Math.floor(bet / 20), c.guild),
        ]),
    c.db.prepare("SELECT balance FROM users WHERE guild = ? AND user = ?").bind(c.guild, c.user),
  ]);
  const prize = jackpot ? Math.floor((res[4]!.results[0]!.amount * share) / 1000) : win;
  const balance = res.at(-1)!.results[0]!.balance;
  const line = s.map((x) => `[ ${REELS[x]!.name} ]`).join(" ");
  return reply({
    embeds: [
      embed(
        jackpot ? "잭팟!" : "슬롯",
        `<@${c.user}> 베팅 ${p(bet)}\n\`\`\`\n${line}\n\`\`\`\n${prize ? `**+${p(prize)}**` : "꽝"} / 잔액 ${p(balance)}`,
      ),
    ],
  });
}

export async function jackpotInfo(c: Ctx) {
  const r = await c.db.prepare("SELECT amount FROM jackpots WHERE guild = ?").bind(c.guild).first<{ amount: number }>();
  const pays = REELS.filter((r) => r.triple).map((r) => `${r.name} 3개 x${r.triple}`);
  return reply({
    embeds: [
      embed(
        `현재 잭팟 ${p(r?.amount ?? JACKPOT_SEED)}`,
        `${pays.join("\n")}\n안타 2개 x2\n잭팟 3개: 누적 전액 (1,000P 미만 베팅은 비율 지급)`,
        "슬롯 베팅의 5%와 전원 실패한 승부예측 포인트가 쌓입니다",
      ),
    ],
  });
}

// ---------- 홀짝 / 대결 ----------

export async function oddEven(c: Ctx) {
  const bet = c.int("금액")!;
  const guess = c.str("선택")!;
  const n = rand(100) + 1;
  const actual = n % 2 ? "홀" : "짝";
  const win = guess === actual ? Math.floor(bet * 1.95) : 0;
  await c.db.batch([
    ensureUser(c.db, c.guild, c.user),
    addBalance(c.db, c.guild, c.user, -bet),
    addBalance(c.db, c.guild, c.user, win),
  ]);
  return reply({
    embeds: [embed("홀짝", `<@${c.user}> ${guess}에 ${p(bet)}\n결과 **${n} (${actual})**\n${win ? `적중 +${p(win - bet)}` : `실패 -${p(bet)}`}`)],
  });
}

export async function duel(c: Ctx) {
  const to = c.str("상대")!;
  const bet = c.int("금액")!;
  if (to === c.user || c.isBot(to)) throw new UserError("본인이나 봇과는 대결할 수 없습니다.");
  const id = nonce();
  await c.db
    .prepare("INSERT INTO duels (id, guild, challenger, opponent, bet, status, expires_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)")
    .bind(id, c.guild, c.user, to, bet, Date.now() + 600_000)
    .run();
  return reply({
    content: `<@${to}> 님, <@${c.user}> 님이 **${p(bet)}** 주사위 대결을 신청했습니다. (10분 내 수락)`,
    components: [row(button(`duel:yes:${id}`, "수락", Style.success), button(`duel:no:${id}`, "거절", Style.secondary))],
    allowed_mentions: { parse: [], users: [to] },
  });
}

export async function duelButton(c: Ctx, [action, id]: string[]) {
  const d = await c.db
    .prepare("SELECT * FROM duels WHERE id = ? AND guild = ?")
    .bind(id, c.guild)
    .first<{ challenger: string; opponent: string; bet: number; status: string; expires_at: number }>();
  if (!d || d.status !== "pending" || d.expires_at < Date.now()) return update({ content: "만료된 대결입니다.", components: [] });
  if (action === "no") {
    if (c.user !== d.opponent && c.user !== d.challenger) return whisper("대결 당사자만 누를 수 있습니다.");
    await c.db.prepare("UPDATE duels SET status = 'declined' WHERE id = ? AND status = 'pending'").bind(id).run();
    return update({ content: "대결이 취소되었습니다.", components: [] });
  }
  if (c.user !== d.opponent) return whisper("상대로 지목된 사람만 수락할 수 있습니다.");
  let a: number, b: number;
  do {
    a = rand(100) + 1;
    b = rand(100) + 1;
  } while (a === b);
  const [winner, loser] = a > b ? [d.challenger, d.opponent] : [d.opponent, d.challenger];
  const n = nonce();
  const money = (user: string, delta: number) =>
    c.db
      .prepare("UPDATE users SET balance = balance + ? WHERE guild = ? AND user = ? AND EXISTS (SELECT 1 FROM duels WHERE id = ? AND nonce = ?)")
      .bind(delta, c.guild, user, id, n);
  const res = await c.db.batch([
    c.db.prepare("UPDATE duels SET status = 'done', nonce = ? WHERE id = ? AND status = 'pending'").bind(n, id),
    ensureUser(c.db, c.guild, d.challenger),
    ensureUser(c.db, c.guild, d.opponent),
    // 둘 다 낼 수 있는지 먼저 확인된다.
    money(d.challenger, -d.bet),
    money(d.opponent, -d.bet),
    money(winner, d.bet * 2),
  ]).catch((e: unknown) => {
    if (e instanceof Error && e.message.includes("CHECK")) throw new UserError("둘 중 한 명의 포인트가 부족합니다.");
    throw e;
  });
  if (!res[0]!.meta.changes) return whisper("이미 끝난 대결입니다.");
  return update({
    content: "",
    embeds: [
      embed("주사위 대결", `<@${d.challenger}> **${a}** vs **${b}** <@${d.opponent}>\n승자 <@${winner}> +${p(d.bet)} / <@${loser}> -${p(d.bet)}`),
    ],
    components: [],
  });
}
