ALTER TABLE guild_settings ADD COLUMN verified_role TEXT;

CREATE TABLE join_requests (
  user TEXT PRIMARY KEY,
  id TEXT NOT NULL UNIQUE, -- 상태 페이지 주소에도 쓰므로 추측할 수 없는 값
  status TEXT NOT NULL, -- pending | working | approved | rejected | expired
  token TEXT, -- 암호화한 OAuth 토큰. 처리가 끝나면 지운다.
  updated_at INTEGER NOT NULL
);
CREATE INDEX join_requests_status ON join_requests (status, updated_at);
