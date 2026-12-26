import {SCHEMA_SQL} from './schema.js'
import {postgresSchemaFrom as convert} from '@sislexa/identity/storage-sql/schema'
export {postgresColumnUpgradePlan} from '@sislexa/identity/storage-sql/schema'
export type {PostgresColumn,PostgresSchema} from '@sislexa/identity/storage-sql/schema'
export const PG_EXTRA_SQL = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_environment_compose_project ON environments(compose_project) WHERE compose_project IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_conversations_owner_archive ON conversations(tenant_id, user_id, archived_at, updated_at);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS text_tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', text)) STORED;
CREATE INDEX IF NOT EXISTS idx_messages_text_tsv ON messages USING GIN (text_tsv);
DO $studio$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_studio_knowledge_owner' AND conrelid = 'studio_knowledge'::regclass) THEN
    ALTER TABLE studio_knowledge DROP CONSTRAINT fk_studio_knowledge_owner;
  END IF;
  ALTER TABLE studio_skills DROP CONSTRAINT IF EXISTS fk_studio_skills_owner;
  ALTER TABLE studio_skills DROP CONSTRAINT IF EXISTS studio_skills_owner_fkey;
END $studio$;
CREATE OR REPLACE FUNCTION delete_studio_knowledge_owner() RETURNS trigger AS $studio$
BEGIN
  DELETE FROM studio_knowledge WHERE owner = OLD.name;
  DELETE FROM studio_variables WHERE scope = 'personal' AND owner = OLD.name;
  DELETE FROM studio_skills WHERE owner = OLD.name;
  RETURN OLD;
END $studio$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_studio_knowledge_owner ON users;
CREATE TRIGGER trg_studio_knowledge_owner AFTER DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION delete_studio_knowledge_owner();
CREATE OR REPLACE FUNCTION messages_cost_dirty() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE conversations SET cost_dirty = 1 WHERE id = OLD.conversation_id;
  ELSE
    UPDATE conversations SET cost_dirty = 1 WHERE id = NEW.conversation_id;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_messages_cost_dirty ON messages;
CREATE TRIGGER trg_messages_cost_dirty AFTER INSERT OR UPDATE OR DELETE ON messages
  FOR EACH ROW EXECUTE FUNCTION messages_cost_dirty();
`
export const postgresSchemaFrom = (sql: string) => convert(sql,PG_EXTRA_SQL)
export const PG_SCHEMA = postgresSchemaFrom(SCHEMA_SQL)
