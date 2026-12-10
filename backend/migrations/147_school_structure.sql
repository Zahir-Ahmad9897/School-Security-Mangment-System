-- School structure (FR-SCHOOL-001 to FR-SCHOOL-010): school years and terms,
-- grades and sections, subjects, the weekly period allocation of each grade
-- with its books, teacher eligibility, teaching assignments, bell templates
-- and the school week. These tables stand beside the older academic tables
-- and replace them phase by phase (docs/SCHOOL_PLAN.md).
--
-- Every table carries organization_id, so the tenant policies are uniform.
-- A child also repeats its parent's organization in the foreign key, so a row
-- can never point at a parent that belongs to another school. Overlap rules
-- (years, terms, bell periods) and the weekly allocation limit are enforced
-- by the auth service (school-policy.js), inside one transaction per write.

CREATE TABLE IF NOT EXISTS school_years (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on > starts_on),
  UNIQUE (id, organization_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS school_years_name_idx ON school_years (organization_id, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS school_years_one_active_idx ON school_years (organization_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS school_terms (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  school_year_id uuid NOT NULL,
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80),
  ordinal smallint NOT NULL CHECK (ordinal >= 1),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on > starts_on),
  FOREIGN KEY (school_year_id, organization_id) REFERENCES school_years (id, organization_id) ON DELETE CASCADE,
  -- Deferred, so the terms of a year can be renumbered by start date in one transaction.
  CONSTRAINT school_terms_ordinal_key UNIQUE (school_year_id, ordinal) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS school_grades (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80),
  level smallint NOT NULL CHECK (level BETWEEN -5 AND 20),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, organization_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS school_grades_name_idx ON school_grades (organization_id, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS school_grades_level_idx ON school_grades (organization_id, level);

CREATE TABLE IF NOT EXISTS school_sections (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  school_year_id uuid NOT NULL,
  grade_id uuid NOT NULL,
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_year_id, organization_id) REFERENCES school_years (id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (grade_id, organization_id) REFERENCES school_grades (id, organization_id) ON DELETE RESTRICT,
  UNIQUE (id, organization_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS school_sections_name_idx ON school_sections (school_year_id, grade_id, lower(name));
CREATE INDEX IF NOT EXISTS school_sections_grade_idx ON school_sections (grade_id);

CREATE TABLE IF NOT EXISTS school_subjects (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80),
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9-]{1,12}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, organization_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS school_subjects_name_idx ON school_subjects (organization_id, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS school_subjects_code_idx ON school_subjects (organization_id, lower(code));

-- One row is one timetable requirement of a grade in a year. Books hang off
-- it and never change how many lessons the subject gets (INV-SCHOOL-001).
CREATE TABLE IF NOT EXISTS school_curriculum (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  school_year_id uuid NOT NULL,
  grade_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  periods_per_week smallint NOT NULL CHECK (periods_per_week BETWEEN 1 AND 60),
  double_periods_per_week smallint NOT NULL DEFAULT 0 CHECK (double_periods_per_week >= 0),
  distribution text NOT NULL DEFAULT 'spread' CHECK (distribution IN ('spread', 'allow_same_day')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (2 * double_periods_per_week <= periods_per_week),
  FOREIGN KEY (school_year_id, organization_id) REFERENCES school_years (id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (grade_id, organization_id) REFERENCES school_grades (id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (subject_id, organization_id) REFERENCES school_subjects (id, organization_id) ON DELETE RESTRICT,
  UNIQUE (id, organization_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS school_curriculum_row_idx ON school_curriculum (school_year_id, grade_id, subject_id);
CREATE INDEX IF NOT EXISTS school_curriculum_grade_idx ON school_curriculum (grade_id);
CREATE INDEX IF NOT EXISTS school_curriculum_subject_idx ON school_curriculum (subject_id);

CREATE TABLE IF NOT EXISTS school_books (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  curriculum_id uuid NOT NULL,
  title text NOT NULL CHECK (title = btrim(title) AND char_length(title) BETWEEN 1 AND 200),
  publisher text CHECK (publisher IS NULL OR (publisher = btrim(publisher) AND char_length(publisher) BETWEEN 1 AND 120)),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (curriculum_id, organization_id) REFERENCES school_curriculum (id, organization_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS school_books_curriculum_idx ON school_books (curriculum_id, sort_order);

-- "Science, grades 6-8": the subject and the range of grade levels a teacher may teach.
CREATE TABLE IF NOT EXISTS school_teacher_eligibility (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  teacher_id uuid NOT NULL REFERENCES teachers(id) ON DELETE RESTRICT,
  subject_id uuid NOT NULL,
  min_level smallint NOT NULL CHECK (min_level BETWEEN -5 AND 20),
  max_level smallint NOT NULL CHECK (max_level BETWEEN -5 AND 20),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (min_level <= max_level),
  FOREIGN KEY (subject_id, organization_id) REFERENCES school_subjects (id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS school_teacher_eligibility_row_idx ON school_teacher_eligibility (teacher_id, subject_id);
CREATE INDEX IF NOT EXISTS school_teacher_eligibility_subject_idx ON school_teacher_eligibility (subject_id);

-- Removing a section removes its assignments; a curriculum row or a teacher
-- that an assignment refers to cannot be removed.
CREATE TABLE IF NOT EXISTS school_teaching_assignments (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  section_id uuid NOT NULL,
  curriculum_id uuid NOT NULL,
  teacher_id uuid NOT NULL REFERENCES teachers(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (section_id, organization_id) REFERENCES school_sections (id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (curriculum_id, organization_id) REFERENCES school_curriculum (id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS school_teaching_assignments_row_idx ON school_teaching_assignments (section_id, curriculum_id);
CREATE INDEX IF NOT EXISTS school_teaching_assignments_curriculum_idx ON school_teaching_assignments (curriculum_id);
CREATE INDEX IF NOT EXISTS school_teaching_assignments_teacher_idx ON school_teaching_assignments (teacher_id);

CREATE TABLE IF NOT EXISTS school_bell_templates (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, organization_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS school_bell_templates_name_idx ON school_bell_templates (organization_id, lower(name));

CREATE TABLE IF NOT EXISTS school_bell_periods (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  template_id uuid NOT NULL,
  ordinal smallint NOT NULL CHECK (ordinal >= 1),
  kind text NOT NULL CHECK (kind IN ('lesson', 'break')),
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80),
  starts_at time NOT NULL,
  ends_at time NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (template_id, organization_id) REFERENCES school_bell_templates (id, organization_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS school_bell_periods_ordinal_idx ON school_bell_periods (template_id, ordinal);

-- The template of each weekday of a year (1 = Monday ... 7 = Sunday). An
-- empty template means there is no school on that day.
CREATE TABLE IF NOT EXISTS school_week_days (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  school_year_id uuid NOT NULL,
  weekday smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  template_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_year_id, organization_id) REFERENCES school_years (id, organization_id) ON DELETE CASCADE,
  FOREIGN KEY (template_id, organization_id) REFERENCES school_bell_templates (id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS school_week_days_day_idx ON school_week_days (school_year_id, weekday);
CREATE INDEX IF NOT EXISTS school_week_days_template_idx ON school_week_days (template_id) WHERE template_id IS NOT NULL;

-- Tables created after 134 do not get its automatic policies. Every role that
-- can write timetable entries (and the table's owner when it is not the
-- migration role) needs the same access to these tables; see 138 to 140.
DO $$
DECLARE
  school_table text;
  writer text;
BEGIN
  FOREACH school_table IN ARRAY ARRAY[
    'school_years', 'school_terms', 'school_grades', 'school_sections', 'school_subjects',
    'school_curriculum', 'school_books', 'school_teacher_eligibility', 'school_teaching_assignments',
    'school_bell_templates', 'school_bell_periods', 'school_week_days'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', school_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', school_table);
    EXECUTE format('DROP POLICY IF EXISTS iridai_scope_guard ON %I', school_table);
    EXECUTE format('DROP POLICY IF EXISTS iridai_scoped_access ON %I', school_table);
    EXECUTE format('CREATE POLICY iridai_scope_guard ON %I AS RESTRICTIVE FOR ALL
      USING (iridai_tenant_matches(organization_id::text)) WITH CHECK (iridai_tenant_matches(organization_id::text))', school_table);
    EXECUTE format('CREATE POLICY iridai_scoped_access ON %I FOR ALL
      USING (iridai_tenant_matches(organization_id::text)) WITH CHECK (iridai_tenant_matches(organization_id::text))', school_table);
    FOR writer IN
      SELECT DISTINCT pg_get_userbyid(acl.grantee)
        FROM pg_class AS entries, aclexplode(entries.relacl) AS acl
       WHERE entries.oid = 'timetable_entries'::regclass
         AND acl.privilege_type = 'INSERT'
         AND acl.grantee <> 0
         AND acl.grantee <> entries.relowner
      UNION
      SELECT pg_get_userbyid(relowner) FROM pg_class
       WHERE oid = 'timetable_entries'::regclass AND pg_get_userbyid(relowner) <> current_user
    LOOP
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO %I', school_table, writer);
    END LOOP;
  END LOOP;
END
$$;
