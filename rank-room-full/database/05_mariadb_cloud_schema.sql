-- Rank Room schema for MariaDB 10.6+ (alwaysdata free plan) and other MySQL-compatible hosts.
-- Identical to 01_schema.sql except the tests uniqueness rule uses an indexed VIRTUAL
-- generated column instead of MySQL 8's functional index syntax, which MariaDB lacks.
-- For an existing database created from the older schema, run 03_migrate_existing.sql instead.
CREATE DATABASE IF NOT EXISTS rank_room
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE rank_room;

CREATE TABLE IF NOT EXISTS institutes (
  id VARCHAR(64) PRIMARY KEY,
  institute_code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  upi_vpa VARCHAR(120) NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  brand_color VARCHAR(16) NULL,
  status ENUM('ACTIVE', 'SUSPENDED') NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  -- A2: binary collation makes usernames case-sensitive at the DB layer too;
  -- the API canonicalises usernames to lowercase before storage/lookup.
  username VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  student_code VARCHAR(32) NULL,
  full_name VARCHAR(120) NOT NULL,
  is_super_admin BOOLEAN NOT NULL DEFAULT FALSE,
  status ENUM('ACTIVE', 'BLOCKED') NOT NULL DEFAULT 'ACTIVE',
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  password_changed_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_username (username),
  INDEX idx_users_student_code (student_code)
);

CREATE TABLE IF NOT EXISTS memberships (
  id VARCHAR(128) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  role ENUM('OWNER', 'TEACHER', 'PARENT', 'STUDENT') NOT NULL,
  status ENUM('ACTIVE', 'REVOKED') NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_inst_user_role (institute_id, user_id, role),
  UNIQUE KEY uq_memberships_inst_id (institute_id, id),
  INDEX idx_memberships_inst_role (institute_id, role, status),
  INDEX idx_memberships_user (user_id),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash CHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  active_institute_id VARCHAR(64) NULL,
  active_role ENUM('SUPER_ADMIN', 'OWNER', 'TEACHER', 'PARENT', 'STUDENT') NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_sessions_user (user_id),
  INDEX idx_sessions_expires (expires_at),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (active_institute_id) REFERENCES institutes(id) ON DELETE SET NULL
);

-- H1: single-use password reset tokens (only the SHA-256 hash is stored).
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

-- F1: composite foreign keys keep every child row in the same institute as its parent.
CREATE TABLE IF NOT EXISTS parent_child_links (
  id VARCHAR(264) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  parent_membership_id VARCHAR(128) NOT NULL,
  student_membership_id VARCHAR(128) NOT NULL,
  created_by VARCHAR(64) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_parent_student (institute_id, parent_membership_id, student_membership_id),
  INDEX idx_pcl_parent (parent_membership_id),
  INDEX idx_pcl_student (student_membership_id),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, parent_membership_id) REFERENCES memberships(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, student_membership_id) REFERENCES memberships(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS batches (
  id VARCHAR(64) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  subject VARCHAR(80) NOT NULL,
  schedule_text VARCHAR(120) NULL,
  teacher_membership_id VARCHAR(128) NULL,
  created_by VARCHAR(64) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_batches_inst_id (institute_id, id),
  INDEX idx_batches_inst (institute_id),
  INDEX idx_batches_teacher (teacher_membership_id),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (teacher_membership_id) REFERENCES memberships(id) ON DELETE SET NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS batch_students (
  id VARCHAR(255) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  batch_id VARCHAR(64) NOT NULL,
  student_membership_id VARCHAR(128) NOT NULL,
  created_by VARCHAR(64) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_batch_student (batch_id, student_membership_id),
  INDEX idx_bs_batch (batch_id),
  INDEX idx_bs_student (student_membership_id),
  INDEX idx_bs_inst_student (institute_id, student_membership_id),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, batch_id) REFERENCES batches(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, student_membership_id) REFERENCES memberships(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

-- Attendance: one row per batch + student + date; P = PRESENT, L = LATE, A = ABSENT.
CREATE TABLE IF NOT EXISTS attendance (
  id VARCHAR(255) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  batch_id VARCHAR(64) NOT NULL,
  student_membership_id VARCHAR(128) NOT NULL,
  attendance_date DATE NOT NULL,
  status ENUM('PRESENT', 'LATE', 'ABSENT') NOT NULL,
  marked_by VARCHAR(64) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_attendance_batch_date_student (batch_id, attendance_date, student_membership_id),
  UNIQUE KEY uq_attendance_inst_id (institute_id, id),
  INDEX idx_attendance_inst_date (institute_id, attendance_date),
  INDEX idx_attendance_student (student_membership_id),
  INDEX idx_attendance_batch_date (batch_id, attendance_date),
  CONSTRAINT chk_attendance_status CHECK (status IN ('PRESENT', 'LATE', 'ABSENT')),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, batch_id) REFERENCES batches(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, student_membership_id) REFERENCES memberships(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (marked_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS tests (
  id VARCHAR(64) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  batch_id VARCHAR(64) NULL,
  title VARCHAR(160) NOT NULL,
  max_marks DECIMAL(7,2) NOT NULL,
  test_date DATE NOT NULL,
  created_by VARCHAR(64) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  -- C1: (institute, batch-or-institute, title, date) is unique even when batch_id IS NULL
  -- (unique indexes treat NULLs as distinct). MariaDB has no functional index syntax, so
  -- an indexed VIRTUAL generated column provides the same guarantee.
  batch_scope VARCHAR(64) AS (COALESCE(batch_id, '__INSTITUTE__')) VIRTUAL,
  UNIQUE KEY uq_tests_scope_title_date (institute_id, batch_scope, title, test_date),
  UNIQUE KEY uq_tests_inst_id (institute_id, id),
  INDEX idx_tests_inst_date (institute_id, test_date),
  INDEX idx_tests_batch (batch_id),
  CONSTRAINT chk_tests_max_marks CHECK (max_marks > 0),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE SET NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS test_results (
  id VARCHAR(255) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  test_id VARCHAR(64) NOT NULL,
  student_membership_id VARCHAR(128) NOT NULL,
  marks_obtained DECIMAL(7,2) NOT NULL,
  rank_position INT NULL,
  percentile DECIMAL(5,2) NULL,
  is_topper BOOLEAN NOT NULL DEFAULT FALSE,
  remarks VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by VARCHAR(64) NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_test_student (test_id, student_membership_id),
  INDEX idx_results_test (test_id),
  INDEX idx_results_student (student_membership_id),
  INDEX idx_results_inst_student (institute_id, student_membership_id),
  CONSTRAINT chk_results_marks_nonneg CHECK (marks_obtained >= 0),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, test_id) REFERENCES tests(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, student_membership_id) REFERENCES memberships(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS fees (
  id VARCHAR(64) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  student_membership_id VARCHAR(128) NOT NULL,
  title VARCHAR(160) NOT NULL,
  period VARCHAR(40) NOT NULL DEFAULT '',
  due_date DATE NULL,
  amount_due DECIMAL(10,2) NOT NULL,
  amount_paid DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  amount_waived DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  status ENUM('PENDING', 'PENDING_VERIFICATION', 'PAID', 'REJECTED', 'PARTIAL', 'WAIVED', 'VOID') NOT NULL DEFAULT 'PENDING',
  -- Stable per-fee reference sent to the UPI app (tr parameter).
  payment_ref VARCHAR(35) NOT NULL,
  -- UPI UTR / reference submitted by the payer; nullable + unique (NULLs are allowed multiple times).
  upi_ref VARCHAR(64) NULL,
  claimed_amount DECIMAL(10,2) NULL,
  payment_screenshot MEDIUMTEXT NULL,
  submitted_by VARCHAR(64) NULL,
  submitted_at DATETIME NULL,
  paid_by VARCHAR(64) NULL,
  paid_at DATETIME NULL,
  verified_by VARCHAR(64) NULL,
  verified_at DATETIME NULL,
  verification_note VARCHAR(255) NULL,
  waived_at DATETIME NULL,
  created_by VARCHAR(64) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fees_upi_ref (upi_ref),
  UNIQUE KEY uq_fees_payment_ref (payment_ref),
  UNIQUE KEY uq_fees_student_title_period (student_membership_id, title, period),
  INDEX idx_fees_inst_student (institute_id, student_membership_id),
  INDEX idx_fees_inst_status (institute_id, status),
  INDEX idx_fees_inst_due (institute_id, due_date),
  CONSTRAINT chk_fees_amount_due CHECK (amount_due > 0),
  CONSTRAINT chk_fees_amount_paid CHECK (amount_paid >= 0),
  CONSTRAINT chk_fees_amount_waived CHECK (amount_waived >= 0),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (institute_id, student_membership_id) REFERENCES memberships(institute_id, id) ON DELETE CASCADE,
  FOREIGN KEY (submitted_by) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (paid_by) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS announcements (
  id VARCHAR(64) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  target_role ENUM('ALL', 'TEACHER', 'PARENT', 'STUDENT') NOT NULL DEFAULT 'ALL',
  title VARCHAR(160) NOT NULL,
  message TEXT NOT NULL,
  created_by VARCHAR(64) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_ann_inst_created (institute_id, created_at),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS enquiries (
  id VARCHAR(64) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  message TEXT NULL,
  status ENUM('NEW', 'HANDLED') NOT NULL DEFAULT 'NEW',
  consent BOOLEAN NOT NULL DEFAULT FALSE,
  handled_at DATETIME NULL,
  handled_by VARCHAR(64) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_enq_inst_created (institute_id, created_at),
  INDEX idx_enq_inst_status (institute_id, status),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (handled_by) REFERENCES users(id) ON DELETE SET NULL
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

-- Background job queue ("kaam ka queue"): durable, retryable async work.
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

-- Idempotency keys for safe retries of mutating API requests.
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

-- Automatic backup history and verification manifest.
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
