-- Repair migration for installations where the background job queue table is missing.
-- Safe to run more than once; does not modify existing queue data.
USE rank_room;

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
