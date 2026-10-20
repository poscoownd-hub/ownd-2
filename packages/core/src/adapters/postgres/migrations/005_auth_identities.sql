-- v5 실제 인증 연결 테이블(추가형). 여러 번 실행해도 안전(IF NOT EXISTS). 기존 users·operator_accounts·데이터를 바꾸거나 지우지 않는다.
-- 시드 계정에 자동 연결하지 않는다: 연결 행은 인증된 첫 로그인/가입 때 서버가 새 사용자·사업자와 함께 만든다.
BEGIN;
-- ── v5 실제 인증 연결(Firebase uid ↔ 오운디 사용자/사업자) ─────────
CREATE TABLE IF NOT EXISTS auth_identities (
  provider TEXT NOT NULL CHECK (provider IN ('FIREBASE')),
  subject TEXT NOT NULL,
  principal_type TEXT NOT NULL CHECK (principal_type IN ('USER','OPERATOR')),
  principal_id TEXT NOT NULL,
  email_verified BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  last_login_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (provider, subject, principal_type)
);
CREATE UNIQUE INDEX IF NOT EXISTS auth_identities_principal_uq ON auth_identities(principal_type, principal_id);
COMMIT;
