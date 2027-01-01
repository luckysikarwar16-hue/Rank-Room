-- 06_attendance.sql
-- Attendance feature: one row per batch + student + date.
-- Status uses three marks: PRESENT (P), LATE (L), ABSENT (A).
-- Safe to run on an existing rank_room database (CREATE TABLE IF NOT EXISTS).
-- Targets MySQL 8.0.19+ / 9.x and MariaDB 10.5+ (same DDL as 01_schema.sql).

USE rank_room;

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
  -- One mark per student per batch per day.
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
