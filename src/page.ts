const svg = (d: string) =>
  `<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  shield: svg('<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.500-7-10V6z"/><path d="M9 12l2 2 4-4"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  check: svg('<circle cx="12" cy="12" r="9"/><path d="M8 12.500l2.500 2.500L16 9.500"/>'),
  cross: svg('<circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/>'),
};

interface View {
  icon: keyof typeof ICON;
  title: string;
  text: string;
  link?: [href: string, label: string];
  refresh?: boolean;
}

const views: Record<string, (o: { guild?: string }) => View> = {
  home: () => ({ icon: "shield", title: "서버 가입 인증", text: "디스코드 계정으로 신청하면 운영진이 확인합니다. 승인되면 서버에 자동으로 들어갑니다.", link: ["/join", "디스코드로 신청"] }),
  pending: () => ({ icon: "clock", title: "승인 대기 중", text: "신청이 접수됐습니다. 운영진이 처리하면 이 화면이 바뀝니다. 창을 닫아도 신청은 유지됩니다.", refresh: true }),
  approved: (o) => ({ icon: "check", title: "가입 완료", text: "승인됐습니다. 디스코드에서 바로 이용할 수 있습니다.", link: [`https://discord.com/channels/${o.guild}`, "서버 열기"] }),
  rejected: () => ({ icon: "cross", title: "가입 거절", text: "운영진이 신청을 거절했습니다. 24시간 뒤에 다시 신청할 수 있습니다." }),
  expired: () => ({ icon: "clock", title: "신청 만료", text: "7일 동안 처리되지 않아 만료됐습니다.", link: ["/join", "다시 신청"] }),
  retry: () => ({ icon: "cross", title: "인증이 끝나지 않았습니다", text: "인증을 취소했거나 시간이 지났습니다. 처음부터 다시 진행해 주세요.", link: ["/join", "다시 시도"] }),
  missing: () => ({ icon: "cross", title: "없는 페이지", text: "주소를 확인해 주세요.", link: ["/", "처음으로"] }),
  error: () => ({ icon: "cross", title: "오류가 났습니다", text: "잠시 후 다시 시도해 주세요. 계속되면 운영진에게 알려 주세요.", link: ["/", "처음으로"] }),
};

const CSS = `
:root{color-scheme:light dark;--bg:#f3f5f2;--card:#fff;--ink:#17211c;--sub:#55635b;--line:#dbe1dc;--accent:#1f6f54;--on:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#101613;--card:#18201c;--ink:#eaf0ec;--sub:#a3b1a9;--line:#2a352f;--accent:#62c19c;--on:#0c1511}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--ink);font:16px/1.65 system-ui,-apple-system,"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",sans-serif;word-break:keep-all}
main{width:100%;max-width:400px;padding:36px 28px;background:var(--card);border:1px solid var(--line);border-radius:12px}
svg{color:var(--accent);display:block}
h1{margin:20px 0 8px;font-size:24px;line-height:1.3}
p{margin:0;color:var(--sub)}
a{display:block;margin-top:28px;padding:13px;border-radius:8px;background:var(--accent);color:var(--on);font-weight:600;text-align:center;text-decoration:none}
a:focus-visible{outline:3px solid var(--ink);outline-offset:2px}`;

export function page(name: string, o: { guild?: string } = {}, status = 200): Response {
  const v = (views[name] ?? views.missing!)(o);
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${v.title}</title>${v.refresh ? '<meta http-equiv="refresh" content="10">' : ""}<style>${CSS}</style></head><body><main>${ICON[v.icon]}<h1>${v.title}</h1><p>${v.text}</p>${v.link ? `<a href="${v.link[0]}">${v.link[1]}</a>` : ""}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}
