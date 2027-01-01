import { kstMs } from "./util";

export type Status = "scheduled" | "live" | "final" | "cancelled" | "void";
export interface Game {
  id: string;
  date: string;
  start_at: number;
  stadium: string;
  away: string;
  home: string;
  away_score: number | null;
  home_score: number | null;
  inning: string | null;
  status: Status;
  note: string | null;
}

const ORIGIN = "https://www.koreabaseball.com";

type Raw = Record<string, unknown>;
const text = (r: Raw, k: string) => (r[k] === null || r[k] === undefined ? "" : String(r[k]).trim());

/**
 * 모르는 값이 오면 추측하지 않는다. 결과 확정은 상태와 점수가 모두 있을 때만 하며,
 * 형식이 바뀐 경우에는 예외를 던져 정산이 진행되지 않게 한다.
 */
export function parseGame(r: Raw): Game {
  const need = (k: string) => {
    const v = text(r, k);
    if (!v) throw new Error(`KBO 응답에 ${k} 없음`);
    return v;
  };
  const date = need("G_DT").replaceAll("-", "");
  const start_at = kstMs(date, need("G_TM"));
  if (!Number.isFinite(start_at)) throw new Error("KBO 경기 시각 형식 오류");

  const state = need("GAME_STATE_SC");
  const cancel = text(r, "CANCEL_SC_ID");
  const note = text(r, "CANCEL_SC_NM");
  const num = (k: string) => (/^\d+$/.test(text(r, k)) ? Number(text(r, k)) : null);
  const away_score = num("T_SCORE_CN");
  const home_score = num("B_SCORE_CN");

  let status: Status = "scheduled";
  if (note.includes("서스펜디드")) status = "live";
  else if ((cancel && cancel !== "0") || state === "4") status = "cancelled";
  else if (state === "3") {
    if (away_score === null || home_score === null) throw new Error("KBO 종료 경기에 점수 없음");
    status = "final";
  } else if (state !== "1") status = "live";

  const inn = text(r, "GAME_INN_NO");
  const half = text(r, "GAME_TB_SC") === "B" ? "말" : "초";
  const started = status === "live" || status === "final";
  return {
    id: need("G_ID"),
    date,
    start_at,
    stadium: text(r, "S_NM"),
    away: need("AWAY_NM"),
    home: need("HOME_NM"),
    away_score: started ? away_score : null,
    home_score: started ? home_score : null,
    inning: status === "live" && inn ? `${inn}회${half}` : null,
    status,
    note: status === "cancelled" ? note || "경기 취소" : null,
  };
}

export async function fetchGames(date: string): Promise<Game[]> {
  const res = await fetch(`${ORIGIN}/ws/Main.asmx/GetKboGameList`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      "x-requested-with": "XMLHttpRequest",
      referer: `${ORIGIN}/Schedule/GameCenter/Main.aspx`,
      "user-agent": "Mozilla/5.0 (compatible; jackbot/1.0)",
    },
    body: new URLSearchParams({ leId: "1", srId: "0,1,3,4,5,7,9", date }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`KBO ${res.status}`);
  const data = (await res.json()) as { game?: Raw[] };
  if (!Array.isArray(data.game)) throw new Error("KBO 응답 형식 변경");
  return data.game.map(parseGame);
}
