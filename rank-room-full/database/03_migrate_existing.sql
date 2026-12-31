-- Rank Room migration for databases created from the LEGACY 01_schema.sql.
-- Run ONCE on an existing LEGACY database (back up first!).
--
-- STOP: do NOT run this file on a database created from the NEW 01_schema.sql. Fresh installs
-- use 01_schema.sql and then 02_seed.sql only. If you run this file on a new-schema database
-- it fails immediately with "Duplicate column name 'timezone'" (the columns already exist).
-- If an earlier migration run failed partway, restore your backup before retrying.
--
-- Notes:
--   * MySQL does not support "ADD COLUMN IF NOT EXISTS", so this script is not idempotent.
--   * Composite foreign keys added to the fresh schema are NOT retrofitted here because legacy
--     constraint names are auto-generated; the API continues to enforce institute scoping on
--     every query. Fresh installs get the stricter composite FKs from 01_schema.sql.
--   * If the unique fee/title index step fails, remove duplicate fee rows for the same
--     (student_membership_id, title, period) first and re-run that statement.
--   * Existing demo users keep their old password hashes; after migrating, reset passwords
--     with the owner/admin "Reset password" action (temporary password, forced change on login)
--     or re-run 02_seed.sql on a fresh database.

USE rank_room;

-- ---------------------------------------------------------------- institutes (H3)
ALTER TABLE institutes
  ADD COLUMN timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata' AFTER upi_vpa,
  ADD COLUMN brand_color VARCHAR(16) NULL AFTER timezone,
  ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP;

-- ---------------------------------------------------------------- users (A2, A4, H1, F3)
ALTER TABLE users
  MODIFY COLUMN username VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT FALSE AFTER status,
  ADD COLUMN password_changed_at DATETIME NULL AFTER must_change_password,
  ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  ADD INDEX idx_users_student_code (student_code);

-- F3: phone_e164 was never populated or read by the application (enquiries store their own phone).
ALTER TABLE users DROP COLUMN phone_e164;

-- ---------------------------------------------------------------- memberships
ALTER TABLE memberships
  ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  ADD UNIQUE KEY uq_memberships_inst_id (institute_id, id);

-- ---------------------------------------------------------------- parent_child_links
ALTER TABLE parent_child_links
  ADD COLUMN created_by VARCHAR(64) NULL AFTER student_membership_id;

-- ---------------------------------------------------------------- batches
ALTER TABLE batches
  ADD COLUMN created_by VARCHAR(64) NULL AFTER teacher_membership_id,
  ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  ADD UNIQUE KEY uq_batches_inst_id (institute_id, id);

-- ---------------------------------------------------------------- batch_students
ALTER TABLE batch_students
  ADD COLUMN created_by VARCHAR(64) NULL AFTER student_membership_id;

-- ---------------------------------------------------------------- tests (C1)
-- Legacy uniqueness was (institute_id, title) which blocked the same test title for different
-- batches/dates. The new key is (institute_id, batch-or-institute, title, test_date) using a
-- functional key part (MySQL 8.0.13+) so NULL batch_id (whole-institute tests) is covered
-- without adding a generated column: the legacy tests.batch_id FK uses ON DELETE SET NULL, and
-- MySQL forbids that action on a column that is the base of a stored generated column (error 1215).
ALTER TABLE tests
  ADD COLUMN created_by VARCHAR(64) NULL AFTER test_date,
  ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  DROP INDEX uq_inst_test_title,
  ADD UNIQUE KEY uq_tests_scope_title_date (institute_id, (COALESCE(batch_id, '__INSTITUTE__')), title, test_date),
  ADD UNIQUE KEY uq_tests_inst_id (institute_id, id),
  ADD INDEX idx_tests_batch (batch_id);

-- ---------------------------------------------------------------- test_results (C7)
ALTER TABLE test_results
  ADD COLUMN updated_by VARCHAR(64) NULL AFTER created_at,
  ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER updated_by,
  ADD INDEX idx_results_inst_student (institute_id, student_membership_id);

-- ---------------------------------------------------------------- fees (D1, D2, D4)
ALTER TABLE fees
  ADD COLUMN period VARCHAR(40) NOT NULL DEFAULT '' AFTER title,
  ADD COLUMN due_date DATE NULL AFTER period,
  ADD COLUMN amount_paid DECIMAL(10,2) NOT NULL DEFAULT 0.00 AFTER amount_due,
  ADD COLUMN amount_waived DECIMAL(10,2) NOT NULL DEFAULT 0.00 AFTER amount_paid,
  MODIFY COLUMN status ENUM('PENDING', 'PENDING_VERIFICATION', 'PAID', 'REJECTED', 'PARTIAL', 'WAIVED', 'VOID') NOT NULL DEFAULT 'PENDING',
  ADD COLUMN payment_ref VARCHAR(35) NOT NULL DEFAULT '' AFTER status,
  MODIFY COLUMN upi_ref VARCHAR(64) NULL,
  ADD COLUMN claimed_amount DECIMAL(10,2) NULL AFTER upi_ref,
  ADD COLUMN payment_screenshot MEDIUMTEXT NULL AFTER claimed_amount,
  ADD COLUMN submitted_by VARCHAR(64) NULL AFTER payment_screenshot,
  ADD COLUMN submitted_at DATETIME NULL AFTER submitted_by,
  ADD COLUMN paid_by VARCHAR(64) NULL AFTER submitted_at,
  ADD COLUMN verified_by VARCHAR(64) NULL AFTER paid_at,
  ADD COLUMN verified_at DATETIME NULL AFTER verified_by,
  ADD COLUMN verification_note VARCHAR(255) NULL AFTER verified_at,
  ADD COLUMN waived_at DATETIME NULL AFTER verification_note,
  ADD COLUMN created_by VARCHAR(64) NULL AFTER waived_at,
  ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP;

-- Backfill: existing PAID rows are treated as fully paid; every fee gets a stable UPI reference.
UPDATE fees
   SET amount_paid = CASE WHEN status = 'PAID' THEN amount_due ELSE 0 END,
       paid_at = CASE WHEN status = 'PAID' THEN COALESCE(paid_at, created_at) ELSE paid_at END;
UPDATE fees
   SET payment_ref = CONCAT('RRM', UPPER(SUBSTRING(SHA2(CONCAT(id, '|', created_at, '|', IFNULL(student_membership_id, '')), 256), 1, 20)))
 WHERE payment_ref = '';

ALTER TABLE fees
  ADD UNIQUE KEY uq_fees_payment_ref (payment_ref),
  ADD UNIQUE KEY uq_fees_student_title_period (student_membership_id, title, period),
  ADD INDEX idx_fees_inst_status (institute_id, status),
  ADD INDEX idx_fees_inst_due (institute_id, due_date),
  ADD CONSTRAINT chk_fees_amount_paid CHECK (amount_paid >= 0),
  ADD CONSTRAINT chk_fees_amount_waived CHECK (amount_waived >= 0);

-- ---------------------------------------------------------------- announcements (H5)
ALTER TABLE announcements
  ADD COLUMN created_by VARCHAR(64) NULL AFTER message,
  ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_by;

-- ---------------------------------------------------------------- enquiries (B7, H8)
ALTER TABLE enquiries
  ADD COLUMN status ENUM('NEW', 'HANDLED') NOT NULL DEFAULT 'NEW' AFTER message,
  ADD COLUMN consent BOOLEAN NOT NULL DEFAULT FALSE AFTER status,
  ADD COLUMN handled_at DATETIME NULL AFTER consent,
  ADD COLUMN handled_by VARCHAR(64) NULL AFTER handled_at,
  ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER handled_by,
  ADD INDEX idx_enq_inst_status (institute_id, status);

-- ---------------------------------------------------------------- new tables (H1, audit)
CREATE TABLE IF NOT EXISTS password_resets (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  token_hash CHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_password_resets_token (token_hash),
  INDEX idx_password_resets_user (user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  institute_id VARCHAR(64) NULL,
  actor_user_id VARCHAR(64) NULL,
  action VARCHAR(64) NOT NULL,
  entity_type VARCHAR(40) NULL,
  entity_id VARCHAR(255) NULL,
  details JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_inst_created (institute_id, created_at),
  INDEX idx_audit_actor (actor_user_id)
);

-- ---------------------------------------------------------------- reliability infrastructure
CREATE TABLE IF NOT EXISTS background_jobs (
  id VARCHAR(64) PRIMARY KEY,
  job_type VARCHAR(64) NOT NULL,
  payload_json JSON NULL,
  status ENUM('QUEUED', 'RUNNING', 'DONE', 'FAILED') NOT NULL DEFAULT 'QUEUED',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  run_after DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  locked_by VARCHAR(64) NULL,
  locked_at DATETIME NULL,
  last_error TEXT NULL,
  result_json JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_jobs_status_run (status, run_after),
  INDEX idx_jobs_type (job_type)
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope VARCHAR(64) NOT NULL,
  route VARCHAR(255) NOT NULL,
  idem_key VARCHAR(128) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  status_code SMALLINT UNSIGNED NULL,
  response_json MEDIUMTEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  PRIMARY KEY (scope, route, idem_key),
  INDEX idx_idem_expires (expires_at)
);

CREATE TABLE IF NOT EXISTS backups (
  id VARCHAR(64) PRIMARY KEY,
  db_name VARCHAR(64) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  file_path VARCHAR(512) NOT NULL,
  size_bytes BIGINT UNSIGNED NOT NULL,
  checksum CHAR(64) NOT NULL,
  method VARCHAR(32) NOT NULL,
  status ENUM('OK', 'FAILED') NOT NULL DEFAULT 'OK',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_backups_created (created_at)
);

-- Millisecond precision so the 10-session cap deterministically evicts the oldest login.
ALTER TABLE sessions
  MODIFY COLUMN expires_at DATETIME(3) NOT NULL,
  MODIFY COLUMN created_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3);
