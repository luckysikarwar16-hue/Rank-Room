CREATE DATABASE IF NOT EXISTS rank_room
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE rank_room;

CREATE TABLE IF NOT EXISTS institutes (
  id VARCHAR(64) PRIMARY KEY,
  institute_code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  upi_vpa VARCHAR(120) NULL,
  status ENUM('ACTIVE', 'SUSPENDED') NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  username VARCHAR(64) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  phone_e164 VARCHAR(20) NULL,
  student_code VARCHAR(32) NULL,
  full_name VARCHAR(120) NOT NULL,
  is_super_admin BOOLEAN NOT NULL DEFAULT FALSE,
  status ENUM('ACTIVE', 'BLOCKED') NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS memberships (
  id VARCHAR(128) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  role ENUM('OWNER', 'TEACHER', 'PARENT', 'STUDENT') NOT NULL,
  status ENUM('ACTIVE', 'REVOKED') NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_inst_user_role (institute_id, user_id, role),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sessions (
  token VARCHAR(128) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  active_institute_id VARCHAR(64) NULL,
  active_role ENUM('SUPER_ADMIN', 'OWNER', 'TEACHER', 'PARENT', 'STUDENT') NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sessions_user (user_id),
  INDEX idx_sessions_expires (expires_at),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (active_institute_id) REFERENCES institutes(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS parent_child_links (
  id VARCHAR(264) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  parent_membership_id VARCHAR(128) NOT NULL,
  student_membership_id VARCHAR(128) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_parent_student (institute_id, parent_membership_id, student_membership_id),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (parent_membership_id) REFERENCES memberships(id) ON DELETE CASCADE,
  FOREIGN KEY (student_membership_id) REFERENCES memberships(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS batches (
  id VARCHAR(64) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  subject VARCHAR(80) NOT NULL,
  schedule_text VARCHAR(120) NULL,
  teacher_membership_id VARCHAR(128) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (teacher_membership_id) REFERENCES memberships(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS batch_students (
  id VARCHAR(255) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  batch_id VARCHAR(64) NOT NULL,
  student_membership_id VARCHAR(128) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_batch_student (batch_id, student_membership_id),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE,
  FOREIGN KEY (student_membership_id) REFERENCES memberships(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tests (
  id VARCHAR(64) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  batch_id VARCHAR(64) NULL,
  title VARCHAR(160) NOT NULL,
  max_marks DECIMAL(7,2) NOT NULL,
  test_date DATE NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_inst_test_title (institute_id, title),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE SET NULL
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
  UNIQUE KEY uq_test_student (test_id, student_membership_id),
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (test_id) REFERENCES tests(id) ON DELETE CASCADE,
  FOREIGN KEY (student_membership_id) REFERENCES memberships(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS fees (
  id VARCHAR(64) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  student_membership_id VARCHAR(128) NOT NULL,
  title VARCHAR(160) NOT NULL,
  amount_due DECIMAL(10,2) NOT NULL,
  status ENUM('PENDING', 'PAID') NOT NULL DEFAULT 'PENDING',
  upi_ref VARCHAR(120) NULL,
  paid_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE,
  FOREIGN KEY (student_membership_id) REFERENCES memberships(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS announcements (
  id VARCHAR(64) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  target_role ENUM('ALL', 'TEACHER', 'PARENT', 'STUDENT') NOT NULL DEFAULT 'ALL',
  title VARCHAR(160) NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS enquiries (
  id VARCHAR(64) PRIMARY KEY,
  institute_id VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  message TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (institute_id) REFERENCES institutes(id) ON DELETE CASCADE
);
