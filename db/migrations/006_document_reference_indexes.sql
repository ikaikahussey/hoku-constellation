-- Foreign keys into document and edge that had no index: without them, deleting a document or edge scans
-- each of these tables once per row. Idempotent.
create index if not exists summary_document_id_idx on summary(document_id) where document_id is not null;
create index if not exists summary_edge_id_idx on summary(edge_id) where edge_id is not null;
create index if not exists ax_news_story_headline_document_idx on ax_news_story(headline_document_id);
create index if not exists ax_news_story_article_document_idx on ax_news_story_article(document_id);
create index if not exists alert_event_document_idx on app.alert_event(document_id);
create index if not exists alert_event_edge_idx on app.alert_event(edge_id);
create index if not exists note_document_idx on app.note(document_id);
create index if not exists correction_document_idx on app.correction(document_id);
create index if not exists correction_edge_idx on app.correction(edge_id);
