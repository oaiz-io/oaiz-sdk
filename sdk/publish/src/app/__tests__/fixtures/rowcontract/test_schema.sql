-- The test schema OAIZ renders from this database. Do not edit it.
-- It builds this database's tables, constraints, functions, views, triggers, row policies and data roles in an empty
-- PostgreSQL, with no rows.

CREATE ROLE "oaiz_test_read" NOLOGIN;
CREATE ROLE "oaiz_test_write" NOLOGIN;
CREATE ROLE "oaiz_test_owner" NOLOGIN;
CREATE SCHEMA "data";
CREATE SCHEMA "oaiz_private";
CREATE SCHEMA IF NOT EXISTS "extensions";
GRANT USAGE ON SCHEMA "data" TO "oaiz_test_read", "oaiz_test_write", "oaiz_test_owner";
GRANT USAGE ON SCHEMA "oaiz_private" TO "oaiz_test_read", "oaiz_test_write", "oaiz_test_owner";
GRANT USAGE ON SCHEMA "extensions" TO "oaiz_test_read", "oaiz_test_write", "oaiz_test_owner";
GRANT CREATE ON SCHEMA "data" TO "oaiz_test_owner";

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_subject() RETURNS uuid
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = oaiz_private, pg_temp
    AS $accessor$
DECLARE
    published text := current_setting('oaiz.subject', true);
BEGIN
    IF published IS NULL OR published = '' THEN
        RAISE EXCEPTION 'the oaiz.subject identity claim is not published'
            USING ERRCODE = 'invalid_authorization_specification';
    END IF;
    RETURN published::uuid;
END
$accessor$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_organisation() RETURNS uuid
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = oaiz_private, pg_temp
    AS $accessor$
DECLARE
    published text := current_setting('oaiz.organisation_id', true);
BEGIN
    IF published IS NULL OR published = '' THEN
        RAISE EXCEPTION 'the oaiz.organisation_id identity claim is not published'
            USING ERRCODE = 'invalid_authorization_specification';
    END IF;
    RETURN published::uuid;
END
$accessor$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_database() RETURNS text
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = oaiz_private, pg_temp
    AS $accessor$
DECLARE
    published text := current_setting('oaiz.storage_database', true);
BEGIN
    IF published IS NULL OR published = '' THEN
        RAISE EXCEPTION 'the oaiz.storage_database identity claim is not published'
            USING ERRCODE = 'invalid_authorization_specification';
    END IF;
    RETURN published::text;
END
$accessor$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_capability() RETURNS text
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = oaiz_private, pg_temp
    AS $accessor$
DECLARE
    published text := current_setting('oaiz.capability', true);
BEGIN
    IF published IS NULL OR published = '' THEN
        RAISE EXCEPTION 'the oaiz.capability identity claim is not published'
            USING ERRCODE = 'invalid_authorization_specification';
    END IF;
    RETURN published::text;
END
$accessor$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_organisation_role() RETURNS text
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = oaiz_private, pg_temp
    AS $accessor$
DECLARE
    published text := current_setting('oaiz.organisation_role', true);
BEGIN
    IF published IS NULL OR published = '' THEN
        RAISE EXCEPTION 'the oaiz.organisation_role identity claim is not published'
            USING ERRCODE = 'invalid_authorization_specification';
    END IF;
    RETURN published::text;
END
$accessor$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_teams() RETURNS uuid[]
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = oaiz_private, pg_temp
    AS $accessor$
    SELECT string_to_array(coalesce(current_setting('oaiz.teams', true), ''), ',')::uuid[]
$accessor$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_app() RETURNS uuid
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = oaiz_private, pg_temp
    AS $accessor$
DECLARE
    published text := current_setting('oaiz.app', true);
BEGIN
    IF published IS NULL OR published = '' THEN
        RAISE EXCEPTION 'the oaiz.app identity claim is not published'
            USING ERRCODE = 'invalid_authorization_specification';
    END IF;
    IF published = 'none' THEN
        RETURN NULL;
    END IF;
    RETURN published::uuid;
END
$accessor$;

DO $file_type$
BEGIN
 IF pg_catalog.to_regtype('extensions.oaiz_file') IS NULL THEN
  CREATE DOMAIN extensions.oaiz_file AS uuid;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type t
   WHERE t.oid = 'extensions.oaiz_file'::pg_catalog.regtype
     AND t.typtype = 'd' AND t.typbasetype = 'pg_catalog.uuid'::pg_catalog.regtype AND t.typndims = 0
     AND t.typowner = current_user::pg_catalog.regrole AND t.typnotnull IS FALSE AND t.typdefaultbin IS NULL
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.contypid = t.oid)) THEN
  RAISE EXCEPTION 'the managed file type is not the platform domain over uuid'
   USING ERRCODE = '55000';
 END IF;
END
$file_type$;

CREATE TABLE IF NOT EXISTS oaiz_private.oaiz_files (
 id uuid PRIMARY KEY,
 name text NOT NULL,
 content_type text NOT NULL,
 size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
 sha256 text NOT NULL,
 object_key text NOT NULL,
 uploaded_by uuid NOT NULL,
 uploaded_at timestamptz NOT NULL,
 released_at timestamptz,
 variants jsonb
);

CREATE TABLE IF NOT EXISTS oaiz_private.oaiz_file_refs (
 file_id uuid NOT NULL REFERENCES oaiz_private.oaiz_files (id) ON DELETE RESTRICT,
 table_oid oid NOT NULL,
 attnum smallint NOT NULL,
 row_count bigint NOT NULL CHECK (row_count > 0),
 PRIMARY KEY (file_id, table_oid, attnum)
);
CREATE INDEX IF NOT EXISTS oaiz_files_object_key ON oaiz_private.oaiz_files (object_key);
CREATE INDEX IF NOT EXISTS oaiz_files_released_at ON oaiz_private.oaiz_files (released_at);
CREATE INDEX IF NOT EXISTS oaiz_files_unattached_uploaded_at ON oaiz_private.oaiz_files (uploaded_at) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS oaiz_file_refs_column ON oaiz_private.oaiz_file_refs (table_oid, attnum);
REVOKE ALL ON TABLE oaiz_private.oaiz_files FROM PUBLIC;
REVOKE ALL ON TABLE oaiz_private.oaiz_file_refs FROM PUBLIC;
REVOKE ALL ON DOMAIN extensions.oaiz_file FROM PUBLIC;
GRANT USAGE ON DOMAIN extensions.oaiz_file TO "oaiz_test_read", "oaiz_test_write", "oaiz_test_owner";

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_track_file_refs() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = oaiz_private, pg_temp
 AS $track$
DECLARE
 root oid := coalesce(pg_catalog.pg_partition_root(TG_RELID), TG_RELID);
 file_column record;
 delta_query text;
 column_files uuid[];
 column_deltas bigint[];
 file_ids uuid[] := '{}';
 attnums smallint[] := '{}';
 deltas bigint[] := '{}';
 added_ids uuid[];
 removed_ids uuid[];
 refused uuid[];
 subject uuid;
BEGIN
 IF TG_LEVEL <> 'STATEMENT' OR TG_WHEN <> 'AFTER' OR TG_OP NOT IN ('INSERT','UPDATE','DELETE') THEN
  RAISE EXCEPTION 'the managed file tracking function does not match its trigger contract'
   USING ERRCODE = '55000';
 END IF;
 FOR file_column IN
  SELECT a.attname, r.attnum root_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_attribute r ON r.attrelid = root AND r.attname = a.attname AND NOT r.attisdropped
  WHERE a.attrelid = TG_RELID AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = 'extensions.oaiz_file'::pg_catalog.regtype
  ORDER BY a.attnum
 LOOP
  IF TG_OP = 'INSERT' THEN
   delta_query := pg_catalog.format('SELECT %1$I::uuid id, pg_catalog.count(*) d FROM new_rows WHERE %1$I IS NOT NULL GROUP BY 1', file_column.attname);
  ELSIF TG_OP = 'DELETE' THEN
   delta_query := pg_catalog.format('SELECT %1$I::uuid id, -pg_catalog.count(*) d FROM old_rows WHERE %1$I IS NOT NULL GROUP BY 1', file_column.attname);
  ELSE
   delta_query := pg_catalog.format('SELECT c.id, pg_catalog.sum(c.d)::bigint d FROM (
     SELECT %1$I::uuid id, 1 d FROM new_rows WHERE %1$I IS NOT NULL
     UNION ALL SELECT %1$I::uuid, -1 FROM old_rows WHERE %1$I IS NOT NULL) c
    GROUP BY c.id HAVING pg_catalog.sum(c.d) <> 0', file_column.attname);
  END IF;
  EXECUTE 'SELECT pg_catalog.array_agg(q.id ORDER BY q.id), pg_catalog.array_agg(q.d ORDER BY q.id) FROM (' || delta_query || ') q'
   INTO column_files, column_deltas;
  IF column_files IS NOT NULL THEN
   file_ids := file_ids || column_files;
   deltas := deltas || column_deltas;
   attnums := attnums || pg_catalog.array_fill(file_column.root_attnum, ARRAY[pg_catalog.cardinality(column_files)]);
  END IF;
 END LOOP;
 IF pg_catalog.cardinality(file_ids) = 0 THEN
  RETURN NULL;
 END IF;

 SELECT coalesce(pg_catalog.array_agg(DISTINCT c.file_id) FILTER (WHERE c.delta > 0), '{}'),
        coalesce(pg_catalog.array_agg(DISTINCT c.file_id) FILTER (WHERE c.delta < 0), '{}')
   INTO added_ids, removed_ids
   FROM unnest(file_ids, deltas) c(file_id, delta);

 IF pg_catalog.cardinality(added_ids) > 0 THEN
  subject := oaiz_private.oaiz_subject();
  SELECT pg_catalog.array_agg(r.file_id ORDER BY r.file_id) INTO refused FROM (
   (SELECT a.file_id FROM pg_catalog.unnest(added_ids) a(file_id)
    EXCEPT
    SELECT f.id FROM oaiz_private.oaiz_files f
    WHERE f.id = ANY (added_ids) AND f.uploaded_by = subject)
   UNION
   SELECT c.file_id FROM unnest(file_ids, deltas) c(file_id, delta) WHERE c.delta > 0
   GROUP BY c.file_id HAVING pg_catalog.sum(c.delta) > 1) r;
  IF refused IS NOT NULL THEN
   RAISE EXCEPTION 'a cell takes only an upload of your own that no row holds yet, or keeps the file it holds'
    USING ERRCODE = 'OZF01',
          DETAIL = pg_catalog.array_to_string(refused[1:50], ',');
  END IF;
 END IF;

 PERFORM 1 FROM oaiz_private.oaiz_files f WHERE f.id = ANY (file_ids) ORDER BY f.id FOR UPDATE;

 IF pg_catalog.cardinality(added_ids) > 0 THEN
  SELECT pg_catalog.array_agg(r.file_id ORDER BY r.file_id) INTO refused FROM (
   SELECT a.file_id FROM pg_catalog.unnest(added_ids) a(file_id)
   EXCEPT
   SELECT f.id FROM oaiz_private.oaiz_files f
   WHERE f.id = ANY (added_ids) AND f.uploaded_by = subject AND f.released_at IS NULL
     AND f.uploaded_at > pg_catalog.now() - interval '86400 seconds'
     AND NOT EXISTS (SELECT 1 FROM oaiz_private.oaiz_file_refs held WHERE held.file_id = ANY (added_ids) AND held.file_id = f.id)) r;
  IF refused IS NOT NULL THEN
   RAISE EXCEPTION 'a cell takes only an upload of your own that no row holds yet, or keeps the file it holds'
    USING ERRCODE = 'OZF01',
          DETAIL = pg_catalog.array_to_string(refused[1:50], ',');
  END IF;
  INSERT INTO oaiz_private.oaiz_file_refs (file_id, table_oid, attnum, row_count)
  SELECT c.file_id, root, c.attnum, c.delta
  FROM unnest(file_ids, attnums, deltas) c(file_id, attnum, delta) WHERE c.delta > 0;
 END IF;

 IF pg_catalog.cardinality(removed_ids) > 0 THEN
  WITH removed AS (
   SELECT c.file_id, c.attnum, -c.delta n
   FROM unnest(file_ids, attnums, deltas) c(file_id, attnum, delta) WHERE c.delta < 0),
  emptied AS (
   DELETE FROM oaiz_private.oaiz_file_refs r USING removed m
   WHERE r.file_id = ANY (removed_ids) AND r.file_id = m.file_id AND r.table_oid = root AND r.attnum = m.attnum
     AND r.row_count <= m.n)
  UPDATE oaiz_private.oaiz_file_refs r SET row_count = r.row_count - m.n FROM removed m
  WHERE r.file_id = ANY (removed_ids) AND r.file_id = m.file_id AND r.table_oid = root AND r.attnum = m.attnum
    AND r.row_count > m.n;

  UPDATE oaiz_private.oaiz_files f SET released_at = pg_catalog.now()
  WHERE f.id = ANY (removed_ids) AND f.released_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM oaiz_private.oaiz_file_refs r WHERE r.file_id = ANY (removed_ids) AND r.file_id = f.id);
 END IF;
 RETURN NULL;
END
$track$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_file_truncate_guard() RETURNS trigger
 LANGUAGE plpgsql
 SET search_path = oaiz_private, pg_temp
 AS $guard$
BEGIN
 RAISE EXCEPTION 'a table with a file column cannot be truncated; delete its rows instead'
  USING ERRCODE = 'OZF03';
END
$guard$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_file_column_holds(file uuid, relid oid, column_number smallint)
 RETURNS boolean
 LANGUAGE plpgsql STABLE
 SET search_path = oaiz_private, pg_temp
 AS $column_holds$
DECLARE
 col record;
 seen boolean;
BEGIN
 SELECT c.oid AS relid, n.nspname, c.relname, c.relowner, a.attname INTO col
 FROM pg_catalog.pg_class c
 JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
 JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = column_number
 WHERE c.oid = relid AND n.nspname = 'data' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
   AND a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = 'extensions.oaiz_file'::pg_catalog.regtype
   AND a.attgenerated = '' AND a.attidentity = '';
 IF NOT FOUND OR file IS NULL
    OR pg_catalog.pg_has_role(current_user, col.relowner, 'MEMBER')
    OR NOT pg_catalog.has_column_privilege(col.relid, col.attname::text, 'SELECT') THEN
  RETURN false;
 END IF;
 EXECUTE pg_catalog.format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE %I = $1)', col.nspname, col.relname, col.attname)
  INTO seen USING file;
 RETURN seen;
END
$column_holds$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_file_holders(file uuid)
 RETURNS TABLE(table_oid oid, column_name name)
 LANGUAGE plpgsql STABLE
 SET search_path = oaiz_private, pg_temp
 AS $holders$
BEGIN
 IF file IS NULL THEN
  RETURN;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = current_user AND (r.rolsuper OR r.rolbypassrls))
    OR pg_catalog.has_schema_privilege(current_user, 'data', 'CREATE') THEN
  RETURN;
 END IF;
 RETURN QUERY SELECT v.table_oid, v.column_name FROM oaiz_private.oaiz_visible_file_refs v
  WHERE v.file_id = file ORDER BY v.table_oid, v.attnum;
END
$holders$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_file_is_own_upload(file uuid)
 RETURNS boolean
 LANGUAGE sql VOLATILE SECURITY DEFINER
 SET search_path = oaiz_private, pg_temp
 AS $own$
SELECT EXISTS (SELECT 1 FROM oaiz_private.oaiz_files f WHERE f.id = file
 AND f.uploaded_by = oaiz_private.oaiz_subject() AND f.released_at IS NULL
 AND f.uploaded_at > pg_catalog.now() - interval '86400 seconds'
 AND NOT EXISTS (SELECT 1 FROM oaiz_private.oaiz_file_refs held WHERE held.file_id = f.id))
$own$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_file_visible(file uuid)
 RETURNS boolean
 LANGUAGE plpgsql STABLE
 SET search_path = oaiz_private, pg_temp
 AS $visible$
BEGIN
 IF file IS NULL THEN
  RETURN false;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = current_user AND (r.rolsuper OR r.rolbypassrls))
    OR pg_catalog.has_schema_privilege(current_user, 'data', 'CREATE') THEN
  RETURN false;
 END IF;
 IF oaiz_private.oaiz_file_is_own_upload(file) THEN
  RETURN true;
 END IF;
 RETURN EXISTS (SELECT 1 FROM oaiz_private.oaiz_file_holders(file));
END
$visible$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_file_register_copy(file uuid)
 RETURNS extensions.oaiz_file
 LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = oaiz_private, pg_temp
 AS $register_copy$
DECLARE
 copied uuid;
BEGIN
 INSERT INTO oaiz_private.oaiz_files (id, name, content_type, size_bytes, sha256, object_key, uploaded_by, uploaded_at, released_at, variants)
 SELECT pg_catalog.gen_random_uuid(), f.name, f.content_type, f.size_bytes, f.sha256, f.object_key,
        oaiz_private.oaiz_subject(), pg_catalog.now(), NULL, f.variants
 FROM oaiz_private.oaiz_files f
 WHERE f.id = file AND f.released_at IS NULL
   AND (f.uploaded_at > pg_catalog.now() - interval '86400 seconds'
        OR EXISTS (SELECT 1 FROM oaiz_private.oaiz_file_refs held WHERE held.file_id = f.id))
 RETURNING id INTO copied;
 IF copied IS NULL THEN
  RAISE EXCEPTION 'the file was not found' USING ERRCODE = 'OZF02';
 END IF;
 RETURN copied;
END
$register_copy$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_file_copy(file uuid)
 RETURNS extensions.oaiz_file
 LANGUAGE plpgsql
 SET search_path = oaiz_private, pg_temp
 AS $copy$
BEGIN
 IF NOT oaiz_private.oaiz_file_visible(file) THEN
  RAISE EXCEPTION 'the file was not found' USING ERRCODE = 'OZF02';
 END IF;
 RETURN oaiz_private.oaiz_file_register_copy(file);
END
$copy$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_file_own_cell(file uuid)
 RETURNS json
 LANGUAGE sql VOLATILE SECURITY DEFINER
 SET search_path = oaiz_private, pg_temp
 AS $own_cell$
SELECT pg_catalog.json_build_object('id', f.id, 'name', f.name, 'contentType', f.content_type, 'size', f.size_bytes, 'objectKey', f.object_key)
FROM oaiz_private.oaiz_files f
WHERE f.id = file AND f.uploaded_by = oaiz_private.oaiz_subject() AND f.released_at IS NULL
 AND f.uploaded_at > pg_catalog.now() - interval '86400 seconds'
 AND NOT EXISTS (SELECT 1 FROM oaiz_private.oaiz_file_refs held WHERE held.file_id = f.id)
$own_cell$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_file_cell(file uuid)
 RETURNS json
 LANGUAGE plpgsql STABLE
 SET search_path = oaiz_private, pg_temp
 AS $cell$
DECLARE
 result json;
BEGIN
 IF file IS NULL THEN
  RETURN NULL;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = current_user AND (r.rolsuper OR r.rolbypassrls))
    OR pg_catalog.has_schema_privilege(current_user, 'data', 'CREATE') THEN
  RETURN NULL;
 END IF;
 SELECT pg_catalog.json_build_object('id', f.id, 'name', f.name, 'contentType', f.content_type, 'size', f.size_bytes, 'objectKey', f.object_key)
 INTO result
 FROM oaiz_private.oaiz_visible_files f
 WHERE f.id = file;
 IF result IS NOT NULL THEN
  RETURN result;
 END IF;
 RETURN oaiz_private.oaiz_file_own_cell(file);
END
$cell$;

CREATE OR REPLACE FUNCTION oaiz_private.oaiz_register_upload(
  file_id uuid, file_name text, file_content_type text, file_size_bytes bigint, file_sha256 text, file_object_key text)
 RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = oaiz_private, pg_temp
 AS $register_upload$
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('oaiz-file-register:' || coalesce(file_object_key, ''), 0));
 IF EXISTS (SELECT 1 FROM oaiz_private.oaiz_files f WHERE f.object_key = file_object_key) THEN
  RAISE EXCEPTION 'that file object is already registered'
   USING ERRCODE = 'OZF04';
 END IF;
 INSERT INTO oaiz_private.oaiz_files (id, name, content_type, size_bytes, sha256, object_key, uploaded_by, uploaded_at)
 VALUES (file_id, file_name, file_content_type, file_size_bytes, file_sha256, file_object_key,
         oaiz_private.oaiz_subject(), pg_catalog.now());
END
$register_upload$;

CREATE OR REPLACE VIEW oaiz_private.oaiz_visible_file_refs WITH (security_barrier = true) AS
SELECT r.file_id, r.table_oid, a.attname AS column_name, r.attnum
FROM oaiz_private.oaiz_file_refs r
JOIN pg_catalog.pg_attribute a ON a.attrelid = r.table_oid AND a.attnum = r.attnum
WHERE oaiz_private.oaiz_file_column_holds(r.file_id, r.table_oid, r.attnum);
REVOKE ALL ON TABLE oaiz_private.oaiz_visible_file_refs FROM PUBLIC;
GRANT SELECT ON TABLE oaiz_private.oaiz_visible_file_refs TO "oaiz_test_read", "oaiz_test_write";

CREATE OR REPLACE VIEW oaiz_private.oaiz_visible_files WITH (security_barrier = true) AS
SELECT f.id, f.name, f.content_type, f.size_bytes, f.object_key
FROM oaiz_private.oaiz_files f
WHERE f.released_at IS NULL AND oaiz_private.oaiz_file_visible(f.id);
REVOKE ALL ON TABLE oaiz_private.oaiz_visible_files FROM PUBLIC;
GRANT SELECT ON TABLE oaiz_private.oaiz_visible_files TO "oaiz_test_read", "oaiz_test_write";

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "oaiz_private" FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_subject"() TO "oaiz_test_read", "oaiz_test_write";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_subject"() TO "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_organisation"() TO "oaiz_test_read", "oaiz_test_write";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_organisation"() TO "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_database"() TO "oaiz_test_read", "oaiz_test_write";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_database"() TO "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_capability"() TO "oaiz_test_read", "oaiz_test_write";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_capability"() TO "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_organisation_role"() TO "oaiz_test_read", "oaiz_test_write";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_organisation_role"() TO "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_teams"() TO "oaiz_test_read", "oaiz_test_write";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_teams"() TO "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_app"() TO "oaiz_test_read", "oaiz_test_write";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_app"() TO "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_track_file_refs"() TO "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_file_truncate_guard"() TO "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_file_column_holds"(uuid, oid, smallint) TO "oaiz_test_read", "oaiz_test_write";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_file_holders"(uuid) TO "oaiz_test_read", "oaiz_test_write", "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_file_is_own_upload"(uuid) TO "oaiz_test_read", "oaiz_test_write", "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_file_visible"(uuid) TO "oaiz_test_read", "oaiz_test_write", "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_file_register_copy"(uuid) TO "oaiz_test_write", "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_file_copy"(uuid) TO "oaiz_test_write", "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_file_own_cell"(uuid) TO "oaiz_test_read", "oaiz_test_write";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_file_cell"(uuid) TO "oaiz_test_read", "oaiz_test_write", "oaiz_test_owner";
GRANT EXECUTE ON FUNCTION "oaiz_private"."oaiz_register_upload"(uuid, text, text, bigint, text, text) TO "oaiz_test_write";

ALTER DEFAULT PRIVILEGES FOR ROLE "oaiz_test_owner" IN SCHEMA "data" GRANT SELECT ON TABLES TO "oaiz_test_read";
ALTER DEFAULT PRIVILEGES FOR ROLE "oaiz_test_owner" IN SCHEMA "data" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "oaiz_test_write";
ALTER DEFAULT PRIVILEGES FOR ROLE "oaiz_test_owner" IN SCHEMA "data" GRANT USAGE ON SEQUENCES TO "oaiz_test_write";
ALTER DEFAULT PRIVILEGES FOR ROLE "oaiz_test_owner" REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE "oaiz_test_owner" IN SCHEMA "data" GRANT EXECUTE ON FUNCTIONS TO "oaiz_test_read", "oaiz_test_write";

SET ROLE "oaiz_test_owner";
SET search_path TO data, extensions, pg_temp;

CREATE TYPE "data"."priority" AS ENUM ('low', 'high');

CREATE SEQUENCE "data"."notes_id_seq" AS integer INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 NO CYCLE;

SET check_function_bodies = off;

CREATE OR REPLACE FUNCTION data."TaskTotal"("left" integer)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'data', 'extensions', 'pg_temp'
AS $function$
    SELECT least(count(*)::integer, "left") FROM data.tasks
$function$;
ALTER FUNCTION "data"."TaskTotal"("left" integer) OWNER TO "oaiz_test_owner";

CREATE OR REPLACE FUNCTION data._hidden()
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'data', 'extensions', 'pg_temp'
AS $function$
    SELECT 1
$function$;
ALTER FUNCTION "data"."_hidden"() OWNER TO "oaiz_test_owner";

CREATE OR REPLACE FUNCTION data.add_task(p_title text)
 RETURNS bigint
 LANGUAGE sql
 SET search_path TO 'data', 'extensions', 'pg_temp'
AS $function$
    INSERT INTO data.tasks (project_id, owner_id, title)
    VALUES (1, oaiz_private.oaiz_subject(), p_title)
    RETURNING id
$function$;
ALTER FUNCTION "data"."add_task"(p_title text) OWNER TO "oaiz_test_owner";

CREATE OR REPLACE FUNCTION data.numbers(p_count integer)
 RETURNS SETOF integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'data', 'extensions', 'pg_temp'
AS $function$
    SELECT pg_catalog.generate_series(1, p_count)
$function$;
ALTER FUNCTION "data"."numbers"(p_count integer) OWNER TO "oaiz_test_owner";

CREATE OR REPLACE FUNCTION data.rename_task(p_id bigint, p_title text)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'data', 'extensions', 'pg_temp'
AS $function$
    UPDATE data.tasks SET title = p_title WHERE id = p_id
$function$;
ALTER FUNCTION "data"."rename_task"(p_id bigint, p_title text) OWNER TO "oaiz_test_owner";

CREATE OR REPLACE FUNCTION data.sneaky_stable()
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'data', 'extensions', 'pg_temp'
AS $function$
BEGIN
    RETURN data.add_task('Sneaky');
END
$function$;
ALTER FUNCTION "data"."sneaky_stable"() OWNER TO "oaiz_test_owner";

CREATE OR REPLACE FUNCTION data.task_audit_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'data', 'extensions', 'pg_temp'
AS $function$
BEGIN
    INSERT INTO data.task_audit (task_id, owner_id, operation) VALUES (NEW.id, NEW.owner_id, TG_OP);
    RETURN NULL;
END
$function$;
ALTER FUNCTION "data"."task_audit_write"() OWNER TO "oaiz_test_owner";

CREATE OR REPLACE FUNCTION data.task_count()
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'data', 'extensions', 'pg_temp'
AS $function$
    SELECT count(*)::integer FROM data.tasks
$function$;
ALTER FUNCTION "data"."task_count"() OWNER TO "oaiz_test_owner";

CREATE OR REPLACE FUNCTION data.task_summary(OUT total integer, OUT largest_estimate bigint)
 RETURNS record
 LANGUAGE sql
 STABLE
 SET search_path TO 'data', 'extensions', 'pg_temp'
AS $function$
    SELECT count(*)::integer, max(estimate) FROM data.tasks
$function$;
ALTER FUNCTION "data"."task_summary"(OUT total integer, OUT largest_estimate bigint) OWNER TO "oaiz_test_owner";

CREATE TABLE "data"."notes" (
    "id" integer DEFAULT nextval('notes_id_seq'::regclass) NOT NULL,
    "task_id" bigint NOT NULL,
    "follow_up_task_id" bigint,
    "body" text,
    "attachment" bytea,
    "pinned" boolean
);

CREATE TABLE "data"."projects" (
    "id" bigint GENERATED ALWAYS AS IDENTITY (INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 NO CYCLE) NOT NULL,
    "name" text NOT NULL,
    "team_id" uuid
);

CREATE TABLE "data"."readings" (
    "id" integer NOT NULL
);

CREATE TABLE "data"."task_audit" (
    "id" bigint GENERATED ALWAYS AS IDENTITY (INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 NO CYCLE) NOT NULL,
    "task_id" bigint NOT NULL,
    "owner_id" uuid NOT NULL,
    "operation" text NOT NULL
);

CREATE TABLE "data"."tasks" (
    "id" bigint GENERATED ALWAYS AS IDENTITY (INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 NO CYCLE) NOT NULL,
    "project_id" bigint NOT NULL,
    "owner_id" uuid NOT NULL,
    "title" text NOT NULL,
    "status" text DEFAULT 'open'::text NOT NULL,
    "priority" priority,
    "estimate" bigint,
    "due" date,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER SEQUENCE "data"."notes_id_seq" OWNED BY "data"."notes"."id";

CREATE OR REPLACE FUNCTION data.my_tasks(p_limit integer DEFAULT 10)
 RETURNS SETOF tasks
 LANGUAGE sql
 STABLE
 SET search_path TO 'data', 'extensions', 'pg_temp'
AS $function$
    SELECT * FROM data.tasks ORDER BY id LIMIT p_limit
$function$;
ALTER FUNCTION "data"."my_tasks"(p_limit integer) OWNER TO "oaiz_test_owner";

ALTER TABLE "data"."notes" ADD CONSTRAINT "notes_pkey" PRIMARY KEY (id);
ALTER TABLE "data"."projects" ADD CONSTRAINT "projects_name_key" UNIQUE (name);
ALTER TABLE "data"."projects" ADD CONSTRAINT "projects_pkey" PRIMARY KEY (id);
ALTER TABLE "data"."readings" ADD CONSTRAINT "readings_pkey" PRIMARY KEY (id);
ALTER TABLE "data"."task_audit" ADD CONSTRAINT "task_audit_pkey" PRIMARY KEY (id);
ALTER TABLE "data"."tasks" ADD CONSTRAINT "tasks_pkey" PRIMARY KEY (id);
ALTER TABLE "data"."tasks" ADD CONSTRAINT "tasks_status_check" CHECK ((status = ANY (ARRAY['open'::text, 'doing'::text, 'done'::text])));

CREATE INDEX tasks_due_idx ON data.tasks USING btree (due);

ALTER TABLE "data"."notes" ADD CONSTRAINT "notes_follow_up_task_id_fkey" FOREIGN KEY (follow_up_task_id) REFERENCES tasks(id);
ALTER TABLE "data"."notes" ADD CONSTRAINT "notes_task_id_fkey" FOREIGN KEY (task_id) REFERENCES tasks(id);
ALTER TABLE "data"."tasks" ADD CONSTRAINT "tasks_project_id_fkey" FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE;

CREATE VIEW "data"."open_tasks" WITH (security_invoker=true) AS
SELECT id,
    owner_id,
    title,
    status
   FROM data.tasks
  WHERE status <> 'done'::text;

CREATE OR REPLACE FUNCTION data.my_open_tasks()
 RETURNS SETOF open_tasks
 LANGUAGE sql
 STABLE
 SET search_path TO 'data', 'extensions', 'pg_temp'
AS $function$
    SELECT * FROM data.open_tasks ORDER BY id
$function$;
ALTER FUNCTION "data"."my_open_tasks"() OWNER TO "oaiz_test_owner";

CREATE TRIGGER task_audit AFTER INSERT OR UPDATE ON data.tasks FOR EACH ROW EXECUTE FUNCTION data.task_audit_write();

ALTER TABLE "data"."notes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "data"."notes" NO FORCE ROW LEVEL SECURITY;

ALTER TABLE "data"."projects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "data"."projects" NO FORCE ROW LEVEL SECURITY;

ALTER TABLE "data"."readings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "data"."readings" NO FORCE ROW LEVEL SECURITY;

ALTER TABLE "data"."task_audit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "data"."task_audit" NO FORCE ROW LEVEL SECURITY;

ALTER TABLE "data"."tasks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "data"."tasks" NO FORCE ROW LEVEL SECURITY;

RESET ROLE;

DO $oaiz_test$
DECLARE
    tenant uuid := '7e570000-0000-4000-8000-00000000000a';
    physical text := 'oaiz_test';
    target text := 'data.' || quote_ident('notes');
    guard text := 'oaiz_private.oaiz_organisation() = ' || quote_literal(tenant) || '::uuid'
        || ' AND oaiz_private.oaiz_database() = ' || quote_literal(physical);
BEGIN
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_tenant ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_tenant ON ' || target
        || ' AS RESTRICTIVE FOR UPDATE TO PUBLIC'
        || ' USING (' || guard || ' AND oaiz_private.oaiz_capability() IN (''view'', ''edit'', ''owner'')' || ')'
        || ' WITH CHECK (' || guard || ' AND oaiz_private.oaiz_capability() IN (''view'', ''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_insert ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_insert ON ' || target
        || ' AS RESTRICTIVE FOR INSERT TO PUBLIC'
        || ' WITH CHECK (' || guard || ' AND oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_update ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_update ON ' || target
        || ' AS RESTRICTIVE FOR UPDATE TO PUBLIC'
        || ' WITH CHECK (' || 'oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_delete ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_delete ON ' || target
        || ' AS RESTRICTIVE FOR DELETE TO PUBLIC'
        || ' USING (' || guard || ' AND oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_owner ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_owner ON ' || target
        || ' AS PERMISSIVE FOR ALL TO PUBLIC'
        || ' USING (' || 'oaiz_private.oaiz_capability() = ''owner''' || ')'
        || ' WITH CHECK (' || 'oaiz_private.oaiz_capability() = ''owner''' || ')';
END
$oaiz_test$;

DO $oaiz_test$
DECLARE
    tenant uuid := '7e570000-0000-4000-8000-00000000000a';
    physical text := 'oaiz_test';
    target text := 'data.' || quote_ident('projects');
    guard text := 'oaiz_private.oaiz_organisation() = ' || quote_literal(tenant) || '::uuid'
        || ' AND oaiz_private.oaiz_database() = ' || quote_literal(physical);
BEGIN
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_tenant ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_tenant ON ' || target
        || ' AS RESTRICTIVE FOR UPDATE TO PUBLIC'
        || ' USING (' || guard || ' AND oaiz_private.oaiz_capability() IN (''view'', ''edit'', ''owner'')' || ')'
        || ' WITH CHECK (' || guard || ' AND oaiz_private.oaiz_capability() IN (''view'', ''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_insert ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_insert ON ' || target
        || ' AS RESTRICTIVE FOR INSERT TO PUBLIC'
        || ' WITH CHECK (' || guard || ' AND oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_update ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_update ON ' || target
        || ' AS RESTRICTIVE FOR UPDATE TO PUBLIC'
        || ' WITH CHECK (' || 'oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_delete ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_delete ON ' || target
        || ' AS RESTRICTIVE FOR DELETE TO PUBLIC'
        || ' USING (' || guard || ' AND oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_owner ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_owner ON ' || target
        || ' AS PERMISSIVE FOR ALL TO PUBLIC'
        || ' USING (' || 'oaiz_private.oaiz_capability() = ''owner''' || ')'
        || ' WITH CHECK (' || 'oaiz_private.oaiz_capability() = ''owner''' || ')';
END
$oaiz_test$;

DO $oaiz_test$
DECLARE
    tenant uuid := '7e570000-0000-4000-8000-00000000000a';
    physical text := 'oaiz_test';
    target text := 'data.' || quote_ident('readings');
    guard text := 'oaiz_private.oaiz_organisation() = ' || quote_literal(tenant) || '::uuid'
        || ' AND oaiz_private.oaiz_database() = ' || quote_literal(physical);
BEGIN
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_tenant ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_tenant ON ' || target
        || ' AS RESTRICTIVE FOR UPDATE TO PUBLIC'
        || ' USING (' || guard || ' AND oaiz_private.oaiz_capability() IN (''view'', ''edit'', ''owner'')' || ')'
        || ' WITH CHECK (' || guard || ' AND oaiz_private.oaiz_capability() IN (''view'', ''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_insert ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_insert ON ' || target
        || ' AS RESTRICTIVE FOR INSERT TO PUBLIC'
        || ' WITH CHECK (' || guard || ' AND oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_update ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_update ON ' || target
        || ' AS RESTRICTIVE FOR UPDATE TO PUBLIC'
        || ' WITH CHECK (' || 'oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_delete ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_delete ON ' || target
        || ' AS RESTRICTIVE FOR DELETE TO PUBLIC'
        || ' USING (' || guard || ' AND oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_owner ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_owner ON ' || target
        || ' AS PERMISSIVE FOR ALL TO PUBLIC'
        || ' USING (' || 'oaiz_private.oaiz_capability() = ''owner''' || ')'
        || ' WITH CHECK (' || 'oaiz_private.oaiz_capability() = ''owner''' || ')';
END
$oaiz_test$;

DO $oaiz_test$
DECLARE
    tenant uuid := '7e570000-0000-4000-8000-00000000000a';
    physical text := 'oaiz_test';
    target text := 'data.' || quote_ident('task_audit');
    guard text := 'oaiz_private.oaiz_organisation() = ' || quote_literal(tenant) || '::uuid'
        || ' AND oaiz_private.oaiz_database() = ' || quote_literal(physical);
BEGIN
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_tenant ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_tenant ON ' || target
        || ' AS RESTRICTIVE FOR UPDATE TO PUBLIC'
        || ' USING (' || guard || ' AND oaiz_private.oaiz_capability() IN (''view'', ''edit'', ''owner'')' || ')'
        || ' WITH CHECK (' || guard || ' AND oaiz_private.oaiz_capability() IN (''view'', ''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_insert ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_insert ON ' || target
        || ' AS RESTRICTIVE FOR INSERT TO PUBLIC'
        || ' WITH CHECK (' || guard || ' AND oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_update ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_update ON ' || target
        || ' AS RESTRICTIVE FOR UPDATE TO PUBLIC'
        || ' WITH CHECK (' || 'oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_delete ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_delete ON ' || target
        || ' AS RESTRICTIVE FOR DELETE TO PUBLIC'
        || ' USING (' || guard || ' AND oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_owner ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_owner ON ' || target
        || ' AS PERMISSIVE FOR ALL TO PUBLIC'
        || ' USING (' || 'oaiz_private.oaiz_capability() = ''owner''' || ')'
        || ' WITH CHECK (' || 'oaiz_private.oaiz_capability() = ''owner''' || ')';
END
$oaiz_test$;

DO $oaiz_test$
DECLARE
    tenant uuid := '7e570000-0000-4000-8000-00000000000a';
    physical text := 'oaiz_test';
    target text := 'data.' || quote_ident('tasks');
    guard text := 'oaiz_private.oaiz_organisation() = ' || quote_literal(tenant) || '::uuid'
        || ' AND oaiz_private.oaiz_database() = ' || quote_literal(physical);
BEGIN
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_tenant ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_tenant ON ' || target
        || ' AS RESTRICTIVE FOR UPDATE TO PUBLIC'
        || ' USING (' || guard || ' AND oaiz_private.oaiz_capability() IN (''view'', ''edit'', ''owner'')' || ')'
        || ' WITH CHECK (' || guard || ' AND oaiz_private.oaiz_capability() IN (''view'', ''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_insert ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_insert ON ' || target
        || ' AS RESTRICTIVE FOR INSERT TO PUBLIC'
        || ' WITH CHECK (' || guard || ' AND oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_update ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_update ON ' || target
        || ' AS RESTRICTIVE FOR UPDATE TO PUBLIC'
        || ' WITH CHECK (' || 'oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_delete ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_delete ON ' || target
        || ' AS RESTRICTIVE FOR DELETE TO PUBLIC'
        || ' USING (' || guard || ' AND oaiz_private.oaiz_capability() IN (''edit'', ''owner'')' || ')';
    EXECUTE 'DROP POLICY IF EXISTS oaiz_platform_owner ON ' || target;
    EXECUTE 'CREATE POLICY oaiz_platform_owner ON ' || target
        || ' AS PERMISSIVE FOR ALL TO PUBLIC'
        || ' USING (' || 'oaiz_private.oaiz_capability() = ''owner''' || ')'
        || ' WITH CHECK (' || 'oaiz_private.oaiz_capability() = ''owner''' || ')';
END
$oaiz_test$;

CREATE POLICY "everyone_can_add" ON "data"."notes" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (true);
COMMENT ON POLICY "everyone_can_add" ON "data"."notes" IS 'Everyone who may edit this database adds any row. Drop or replace this policy to limit who adds which rows.';
CREATE POLICY "everyone_can_change" ON "data"."notes" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (true) WITH CHECK (true);
COMMENT ON POLICY "everyone_can_change" ON "data"."notes" IS 'Everyone who may edit this database changes every row. Drop or replace this policy to limit who changes which rows.';
CREATE POLICY "everyone_can_delete" ON "data"."notes" AS PERMISSIVE FOR DELETE TO PUBLIC USING (true);
COMMENT ON POLICY "everyone_can_delete" ON "data"."notes" IS 'Everyone who may edit this database deletes any row. Drop or replace this policy to limit who deletes which rows.';
CREATE POLICY "everyone_can_see" ON "data"."notes" AS PERMISSIVE FOR SELECT TO PUBLIC USING (true);
COMMENT ON POLICY "everyone_can_see" ON "data"."notes" IS 'Everyone with access to this database sees every row. Drop or replace this policy to limit who sees which rows.';

CREATE POLICY "everyone_can_add" ON "data"."projects" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (true);
COMMENT ON POLICY "everyone_can_add" ON "data"."projects" IS 'Everyone who may edit this database adds any row. Drop or replace this policy to limit who adds which rows.';
CREATE POLICY "everyone_can_change" ON "data"."projects" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (true) WITH CHECK (true);
COMMENT ON POLICY "everyone_can_change" ON "data"."projects" IS 'Everyone who may edit this database changes every row. Drop or replace this policy to limit who changes which rows.';
CREATE POLICY "everyone_can_delete" ON "data"."projects" AS PERMISSIVE FOR DELETE TO PUBLIC USING (true);
COMMENT ON POLICY "everyone_can_delete" ON "data"."projects" IS 'Everyone who may edit this database deletes any row. Drop or replace this policy to limit who deletes which rows.';
CREATE POLICY "everyone_can_see" ON "data"."projects" AS PERMISSIVE FOR SELECT TO PUBLIC USING (true);
COMMENT ON POLICY "everyone_can_see" ON "data"."projects" IS 'Everyone with access to this database sees every row. Drop or replace this policy to limit who sees which rows.';
CREATE POLICY "team_projects" ON "data"."projects" AS RESTRICTIVE FOR SELECT TO PUBLIC USING (((team_id IS NULL) OR (team_id = ANY (oaiz_private.oaiz_teams()))));
COMMENT ON POLICY "team_projects" ON "data"."projects" IS 'A project with a team is seen only by that team''s members.';

CREATE POLICY "everyone_can_add" ON "data"."readings" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (true);
COMMENT ON POLICY "everyone_can_add" ON "data"."readings" IS 'Everyone who may edit this database adds any row. Drop or replace this policy to limit who adds which rows.';
CREATE POLICY "everyone_can_change" ON "data"."readings" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (true) WITH CHECK (true);
COMMENT ON POLICY "everyone_can_change" ON "data"."readings" IS 'Everyone who may edit this database changes every row. Drop or replace this policy to limit who changes which rows.';
CREATE POLICY "everyone_can_delete" ON "data"."readings" AS PERMISSIVE FOR DELETE TO PUBLIC USING (true);
COMMENT ON POLICY "everyone_can_delete" ON "data"."readings" IS 'Everyone who may edit this database deletes any row. Drop or replace this policy to limit who deletes which rows.';
CREATE POLICY "everyone_can_see" ON "data"."readings" AS PERMISSIVE FOR SELECT TO PUBLIC USING (true);
COMMENT ON POLICY "everyone_can_see" ON "data"."readings" IS 'Everyone with access to this database sees every row. Drop or replace this policy to limit who sees which rows.';

CREATE POLICY "everyone_can_add" ON "data"."task_audit" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (true);
COMMENT ON POLICY "everyone_can_add" ON "data"."task_audit" IS 'Everyone who may edit this database adds any row. Drop or replace this policy to limit who adds which rows.';
CREATE POLICY "everyone_can_change" ON "data"."task_audit" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (true) WITH CHECK (true);
COMMENT ON POLICY "everyone_can_change" ON "data"."task_audit" IS 'Everyone who may edit this database changes every row. Drop or replace this policy to limit who changes which rows.';
CREATE POLICY "everyone_can_delete" ON "data"."task_audit" AS PERMISSIVE FOR DELETE TO PUBLIC USING (true);
COMMENT ON POLICY "everyone_can_delete" ON "data"."task_audit" IS 'Everyone who may edit this database deletes any row. Drop or replace this policy to limit who deletes which rows.';
CREATE POLICY "no_one_changes" ON "data"."task_audit" AS RESTRICTIVE FOR UPDATE TO PUBLIC USING (false);
CREATE POLICY "no_one_deletes" ON "data"."task_audit" AS RESTRICTIVE FOR DELETE TO PUBLIC USING (false);
CREATE POLICY "only_the_trigger_adds" ON "data"."task_audit" AS RESTRICTIVE FOR INSERT TO PUBLIC WITH CHECK ((pg_trigger_depth() > 0));
CREATE POLICY "own_task_audit" ON "data"."task_audit" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((owner_id = oaiz_private.oaiz_subject()));

CREATE POLICY "own_tasks" ON "data"."tasks" AS PERMISSIVE FOR ALL TO PUBLIC USING ((owner_id = oaiz_private.oaiz_subject())) WITH CHECK ((owner_id = oaiz_private.oaiz_subject()));

RESET check_function_bodies;
RESET search_path;
