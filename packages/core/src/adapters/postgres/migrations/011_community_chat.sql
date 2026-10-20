BEGIN;
CREATE TABLE IF NOT EXISTS community_posts (
  post_id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES users(user_id),
  category TEXT NOT NULL CHECK (category IN ('FREE','WORKOUT_PARTNER','QUESTION','INFORMATION')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS community_posts_created_idx ON community_posts(created_at DESC);
CREATE TABLE IF NOT EXISTS community_post_reactions (
  post_id TEXT NOT NULL REFERENCES community_posts(post_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  emoji TEXT NOT NULL CHECK (emoji IN ('❤️','👍','🔥','💪','😂','😮')),
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (post_id, user_id, emoji)
);
CREATE TABLE IF NOT EXISTS community_post_photos (
  post_id TEXT NOT NULL REFERENCES community_posts(post_id),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 9),
  photo_ref TEXT NOT NULL,
  PRIMARY KEY (post_id, position)
);
CREATE TABLE IF NOT EXISTS community_post_comments (
  comment_id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES community_posts(post_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 300),
  created_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS community_post_comments_post_idx ON community_post_comments(post_id, created_at);
CREATE TABLE IF NOT EXISTS chat_rooms (
  chat_id TEXT PRIMARY KEY,
  participant_a TEXT NOT NULL REFERENCES users(user_id),
  participant_b TEXT NOT NULL REFERENCES users(user_id),
  last_message TEXT NOT NULL DEFAULT '',
  last_message_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (participant_a, participant_b),
  CHECK (participant_a < participant_b)
);
CREATE TABLE IF NOT EXISTS chat_messages (
  message_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chat_rooms(chat_id),
  sender_id TEXT NOT NULL REFERENCES users(user_id),
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_room_idx ON chat_messages(chat_id, created_at);
CREATE TABLE IF NOT EXISTS chat_reads (
  chat_id TEXT NOT NULL REFERENCES chat_rooms(chat_id),
  user_id TEXT NOT NULL REFERENCES users(user_id),
  last_read_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
COMMIT;
