CREATE TABLE users (
  guild TEXT NOT NULL,
  user TEXT NOT NULL,
  balance INTEGER NOT NULL DEFAULT 3000 CHECK (balance >= 0),
  streak INTEGER NOT NULL DEFAULT 0,
  last_attend TEXT,
  team TEXT,
  PRIMARY KEY (guild, user)
);
CREATE INDEX users_rank ON users (guild, balance DESC);

CREATE TABLE jackpots (guild TEXT PRIMARY KEY, amount INTEGER NOT NULL);

-- 유저당 한 판. nonce는 버튼 중복 클릭을 막는 낙관적 잠금이다.
CREATE TABLE blackjack (
  guild TEXT NOT NULL,
  user TEXT NOT NULL,
  state TEXT NOT NULL,
  done INTEGER NOT NULL,
  nonce TEXT NOT NULL,
  PRIMARY KEY (guild, user)
);

CREATE TABLE duels (
  id TEXT PRIMARY KEY,
  guild TEXT NOT NULL,
  challenger TEXT NOT NULL,
  opponent TEXT NOT NULL,
  bet INTEGER NOT NULL,
  status TEXT NOT NULL,
  nonce TEXT,
  expires_at INTEGER NOT NULL
);

CREATE TABLE games (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  start_at INTEGER NOT NULL,
  stadium TEXT NOT NULL,
  away TEXT NOT NULL,
  home TEXT NOT NULL,
  away_score INTEGER,
  home_score INTEGER,
  inning TEXT,
  status TEXT NOT NULL, -- scheduled | live | final | cancelled | void
  note TEXT
);
CREATE INDEX games_date ON games (date);
CREATE INDEX games_status ON games (status, date);

CREATE TABLE picks (
  guild TEXT NOT NULL,
  game_id TEXT NOT NULL REFERENCES games (id),
  user TEXT NOT NULL,
  side TEXT NOT NULL, -- A(원정) | H(홈)
  stake INTEGER NOT NULL CHECK (stake > 0),
  status TEXT NOT NULL DEFAULT 'open', -- open | paying | done
  result TEXT, -- win | lose | refund
  payout INTEGER,
  PRIMARY KEY (guild, game_id, user)
);
CREATE INDEX picks_open ON picks (status, game_id);
CREATE INDEX picks_user ON picks (guild, user);

CREATE TABLE guild_settings (
  guild TEXT PRIMARY KEY,
  baseball_channel TEXT,
  last_board TEXT,
  staff_role TEXT
);

CREATE TABLE reminders (
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL,
  user TEXT NOT NULL,
  content TEXT NOT NULL,
  due_at INTEGER NOT NULL
);
CREATE INDEX reminders_due ON reminders (due_at);

CREATE TABLE warnings (
  id INTEGER PRIMARY KEY,
  guild TEXT NOT NULL,
  user TEXT NOT NULL,
  moderator TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX warnings_user ON warnings (guild, user);

CREATE TABLE tickets (
  guild TEXT NOT NULL,
  user TEXT NOT NULL,
  thread TEXT NOT NULL,
  PRIMARY KEY (guild, user)
);

CREATE TABLE ai_usage (
  user TEXT NOT NULL,
  date TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (user, date)
);

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
