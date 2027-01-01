import { Ctx, embed, Env, reply, send, UserError, whisper } from "./discord";
import { kstDate, pick, rand } from "./util";

const MENUS = ["김치찌개", "제육볶음", "돈까스", "국밥", "짜장면", "짬뽕", "쌀국수", "햄버거", "초밥", "냉면", "비빔밥", "떡볶이", "치킨", "피자", "라멘", "마라탕", "삼겹살", "칼국수", "카레", "김밥"];
const FORTUNES = ["끝내기 홈런급 하루", "멀티히트. 꾸준하면 된다", "볼넷으로 출루. 기다리면 온다", "희생플라이. 양보가 득이 된다", "내야안타. 일단 뛰어라", "병살 주의. 서두르지 말 것", "우천 취소. 쉬어 가는 날", "풀카운트. 결정은 신중하게"];

export const choose = (c: Ctx) => {
  const items = c.str("항목")!.split(",").map((s) => s.trim()).filter(Boolean);
  if (items.length < 2) throw new UserError("쉼표로 구분해 2개 이상 적어 주세요.");
  return reply({ embeds: [embed("골라", `${items.join(" / ")}\n\n**${pick(items)}**`)] });
};

export const dice = (c: Ctx) => {
  const max = c.int("최대") ?? 6;
  return reply({ content: `<@${c.user}> 주사위(1~${max}): **${rand(max) + 1}**` });
};

export const menu = () => reply({ content: `오늘은 **${pick(MENUS)}**` });

export async function fortune(c: Ctx) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(c.user + kstDate()));
  const text = FORTUNES[new DataView(hash).getUint32(0) % FORTUNES.length];
  return reply({ content: `<@${c.user}> 오늘의 운세: **${text}**` });
}

export function poll(c: Ctx) {
  const answers = c.str("항목")!.split(",").map((s) => s.trim()).filter(Boolean);
  if (answers.length < 2 || answers.length > 10 || answers.some((a) => a.length > 55))
    throw new UserError("항목은 쉼표로 구분해 2~10개, 각 55자 이하로 적어 주세요.");
  return reply({
    poll: {
      question: { text: c.str("질문")! },
      answers: answers.map((text) => ({ poll_media: { text } })),
      duration: c.int("시간") ?? 24,
      allow_multiselect: false,
    },
  });
}

export async function remind(c: Ctx) {
  const due = Date.now() + c.int("분")! * 60_000;
  const r = await c.db
    .prepare(
      `INSERT INTO reminders (channel, user, content, due_at)
       SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM reminders WHERE user = ?2) < 10`,
    )
    .bind(c.channel, c.user, c.str("내용")!, due)
    .run();
  if (!r.meta.changes) throw new UserError("알림은 한 사람당 10개까지입니다.");
  return whisper(`<t:${Math.floor(due / 1000)}:R> 이 채널에서 알려드립니다.`);
}

export async function sendReminders(env: Env, now: number) {
  const { results } = await env.DB
    .prepare("DELETE FROM reminders WHERE id IN (SELECT id FROM reminders WHERE due_at <= ? ORDER BY due_at LIMIT 15) RETURNING channel, user, content")
    .bind(now)
    .all<{ channel: string; user: string; content: string }>();
  for (const r of results)
    await send(env, r.channel, {
      content: `<@${r.user}> 알림: ${r.content}`,
      allowed_mentions: { parse: [], users: [r.user] },
    }).catch(console.error);
}
