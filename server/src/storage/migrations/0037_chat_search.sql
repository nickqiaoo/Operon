CREATE VIRTUAL TABLE chat_search USING fts5(
  text, chat_id UNINDEXED, message_id UNINDEXED, role UNINDEXED, kind UNINDEXED,
  tokenize = 'trigram'
);
