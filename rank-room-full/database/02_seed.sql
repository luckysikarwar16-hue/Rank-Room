USE rank_room;

-- Demo seed for local evaluation only.
-- All demo users share the password: RankRoom@2026  (meets the >=10 char policy; CHANGE IT before production!)
-- Never load this file into a production database.

INSERT IGNORE INTO institutes (id, institute_code, name, upi_vpa, timezone, brand_color, status)
VALUES
  ('101', 'INST101', 'Rank Room Demo Institute', 'rankroom@upi', 'Asia/Kolkata', '#6558df', 'ACTIVE'),
  ('102', 'INST102', 'Apex Science Academy', 'apex@upi', 'Asia/Kolkata', '#0f766e', 'ACTIVE');

INSERT IGNORE INTO users (id, username, password_hash, student_code, full_name, is_super_admin, status, must_change_password)
VALUES
  ('usr_super1', 'admin_super', 'bdbe718c9693313cc776234bd8fc99cb:7f5d72a81cdf1f799cf2f60543a0d9ce9f469cd6cb281e40cf858231f700d620388307ac8b8b30b2e82e37ee7fd8a87010759a9d64361b4531f8985c773a3f08', NULL, 'Platform Super Admin', TRUE, 'ACTIVE', FALSE),
  ('usr_owner1', 'owner_demo',  '762243eca28dbef8d8880a47d132e351:2b2ed9fdf11ba4534db04919a08687737815550bf11c8190934c6f3b78041d08310dcc1594040dc828f59cb56bbb4ee9589399f4c6dd984bdc1f950ff14cf7b0', NULL, 'Demo Owner', FALSE, 'ACTIVE', FALSE),
  ('usr_owner2', 'owner_apex',  '4ecba4705f0ee75b97cb79c2fe771a1a:2af3620a0a1ee9947afc40d716071ad87727fc0f5cd5db9848904f8b174b67e0fec2cc7d1fa42c478a53834996f9eec7c6e155a4af20c5852a6a9f5f39a60ecd', NULL, 'Rajesh Sharma', FALSE, 'ACTIVE', FALSE),
  ('usr_teach1', 'ravi_sir',    'fd83c081f35cf3782c92c1868cd56e44:74cc97b2fe90368610f16c6fd924de9f7613128c7345dbdf455d67b08fae678b8093d576a09e57a2b89d54361c689dc23afe3a1e99a94a7c211baaf08aa10fc4', NULL, 'Ravi Verma', FALSE, 'ACTIVE', FALSE),
  ('usr_stu101', 'stu101',      '991f2001b651f2cc4012d5c101ceeb8b:52a810b0448c1c9cf5d073fc344be2fceda8b226c35347dc61cf662a04085708fd35f118287274671b57f4a69ec6d115d83262e319c55ebf83bab6d6028be881', 'STU101', 'Aarav Patel', FALSE, 'ACTIVE', FALSE),
  ('usr_stu102', 'stu102',      '829403b20d51da3cf652e2dc57f411d5:65ccdc9bc2b05bffee5bb043542419482a626ebf4dd6384d31807399711068305d1d96c7f5b7a3f1c5b38c950e7425366a0e62efc5ea875f1f4833ca1477f2ae', 'STU102', 'Ananya Gupta', FALSE, 'ACTIVE', FALSE),
  ('usr_par1',   'parent_demo', '7f39a3dd006e431cd72542f3de2a4b88:0f97cfcf4c9e91f5fd07d9696516a1d8cb5db6ad3d25be204171565ec2913b1f338444c2caf1ed00db9ac38a8b96c1d882a248cb10ec4213c4a466525061249c', NULL, 'Suresh Sharma', FALSE, 'ACTIVE', FALSE);

INSERT IGNORE INTO memberships (id, institute_id, user_id, role, status)
VALUES
  ('101_usr_owner1_OWNER',  '101', 'usr_owner1', 'OWNER', 'ACTIVE'),
  ('102_usr_owner2_OWNER',  '102', 'usr_owner2', 'OWNER', 'ACTIVE'),
  ('101_usr_teach1_TEACHER','101', 'usr_teach1', 'TEACHER', 'ACTIVE'),
  ('101_usr_stu101_STUDENT','101', 'usr_stu101', 'STUDENT', 'ACTIVE'),
  ('101_usr_stu102_STUDENT','101', 'usr_stu102', 'STUDENT', 'ACTIVE'),
  ('101_usr_par1_PARENT',   '101', 'usr_par1',   'PARENT', 'ACTIVE');

INSERT IGNORE INTO parent_child_links (id, institute_id, parent_membership_id, student_membership_id, created_by)
VALUES
  ('101_usr_par1_PARENT__101_usr_stu101_STUDENT', '101', '101_usr_par1_PARENT', '101_usr_stu101_STUDENT', 'usr_owner1');

INSERT IGNORE INTO batches (id, institute_id, name, subject, schedule_text, teacher_membership_id, created_by)
VALUES
  ('bat_phy1', '101', 'Physics & Maths Target', 'Physics', 'Mon-Sat 10:00 AM', '101_usr_teach1_TEACHER', 'usr_owner1');

-- Both students are enrolled in the batch so marks can be published for them (F5).
INSERT IGNORE INTO batch_students (id, institute_id, batch_id, student_membership_id, created_by)
VALUES
  ('bat_phy1__101_usr_stu101_STUDENT', '101', 'bat_phy1', '101_usr_stu101_STUDENT', 'usr_owner1'),
  ('bat_phy1__101_usr_stu102_STUDENT', '101', 'bat_phy1', '101_usr_stu102_STUDENT', 'usr_owner1');

INSERT IGNORE INTO tests (id, institute_id, batch_id, title, max_marks, test_date, created_by)
VALUES
  ('tst_mock1', '101', 'bat_phy1', 'Weekly Mock Test #1', 100.00, '2026-01-10', 'usr_owner1');

-- C4/C6: competition ranks, midpoint percentile ((below + 0.5*equal)/N*100), topper flag.
INSERT IGNORE INTO test_results (id, institute_id, test_id, student_membership_id, marks_obtained, rank_position, percentile, is_topper, remarks, updated_by)
VALUES
  ('tst_mock1_101_usr_stu102_STUDENT', '101', 'tst_mock1', '101_usr_stu102_STUDENT', 92.00, 1, 75.00, TRUE, 'Topper', 'usr_owner1'),
  ('tst_mock1_101_usr_stu101_STUDENT', '101', 'tst_mock1', '101_usr_stu101_STUDENT', 84.00, 2, 25.00, FALSE, 'Good progress', 'usr_owner1');

INSERT IGNORE INTO fees (id, institute_id, student_membership_id, title, period, due_date, amount_due, amount_paid, amount_waived, status, payment_ref, created_by)
VALUES
  ('fee_dec1', '101', '101_usr_stu101_STUDENT', 'December Tuition Fee', '2025-12', '2026-01-15', 1500.00, 0.00, 0.00, 'PENDING', 'RRDEMO0000000001', 'usr_owner1');

INSERT IGNORE INTO announcements (id, institute_id, target_role, title, message, created_by)
VALUES
  ('ann_wel1', '101', 'ALL', 'Mock Test Results Live', 'Weekly Mock Test #1 ranks are now available in Rank Room.', 'usr_owner1');
