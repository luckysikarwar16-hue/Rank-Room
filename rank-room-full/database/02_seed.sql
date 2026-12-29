USE rank_room;

-- All demo users share password: pass1234 (rotate before production!)
INSERT IGNORE INTO institutes (id, institute_code, name, upi_vpa, status)
VALUES
  ('101', 'INST101', 'Rank Room Demo Institute', 'rankroom@upi', 'ACTIVE'),
  ('102', 'INST102', 'Apex Science Academy', 'apex@upi', 'ACTIVE');

INSERT IGNORE INTO users (id, username, password_hash, phone_e164, student_code, full_name, is_super_admin, status)
VALUES
  ('usr_super1', 'admin_super', '11223344556677889900aabbccddeeff:21a98c3b28d31a0074d755b6e38beaf6f08c0bee053883ea809a52a6f9a0b7b272c79933b7c0e411db700d04312f6d5f5ad79763c438fd9cf4246d26d4964373', '+919800000000', NULL, 'Platform Super Admin', TRUE, 'ACTIVE'),
  ('usr_owner1', 'owner_demo',  '11223344556677889900aabbccddeeff:21a98c3b28d31a0074d755b6e38beaf6f08c0bee053883ea809a52a6f9a0b7b272c79933b7c0e411db700d04312f6d5f5ad79763c438fd9cf4246d26d4964373', '+919800000001', NULL, 'Demo Owner', FALSE, 'ACTIVE'),
  ('usr_owner2', 'owner_apex',  '11223344556677889900aabbccddeeff:21a98c3b28d31a0074d755b6e38beaf6f08c0bee053883ea809a52a6f9a0b7b272c79933b7c0e411db700d04312f6d5f5ad79763c438fd9cf4246d26d4964373', '+919800000002', NULL, 'Rajesh Sharma', FALSE, 'ACTIVE'),
  ('usr_teach1', 'ravi_sir',    '11223344556677889900aabbccddeeff:21a98c3b28d31a0074d755b6e38beaf6f08c0bee053883ea809a52a6f9a0b7b272c79933b7c0e411db700d04312f6d5f5ad79763c438fd9cf4246d26d4964373', '+919800000003', NULL, 'Ravi Verma', FALSE, 'ACTIVE'),
  ('usr_stu101', 'stu101',      '11223344556677889900aabbccddeeff:21a98c3b28d31a0074d755b6e38beaf6f08c0bee053883ea809a52a6f9a0b7b272c79933b7c0e411db700d04312f6d5f5ad79763c438fd9cf4246d26d4964373', '+919800000011', 'STU101', 'Aarav Patel', FALSE, 'ACTIVE'),
  ('usr_stu102', 'stu102',      '11223344556677889900aabbccddeeff:21a98c3b28d31a0074d755b6e38beaf6f08c0bee053883ea809a52a6f9a0b7b272c79933b7c0e411db700d04312f6d5f5ad79763c438fd9cf4246d26d4964373', '+919800000012', 'STU102', 'Ananya Gupta', FALSE, 'ACTIVE'),
  ('usr_par1',   'parent_demo', '11223344556677889900aabbccddeeff:21a98c3b28d31a0074d755b6e38beaf6f08c0bee053883ea809a52a6f9a0b7b272c79933b7c0e411db700d04312f6d5f5ad79763c438fd9cf4246d26d4964373', '+919800000005', NULL, 'Suresh Sharma', FALSE, 'ACTIVE');

INSERT IGNORE INTO memberships (id, institute_id, user_id, role, status)
VALUES
  ('101_usr_owner1_OWNER',  '101', 'usr_owner1', 'OWNER', 'ACTIVE'),
  ('102_usr_owner2_OWNER',  '102', 'usr_owner2', 'OWNER', 'ACTIVE'),
  ('101_usr_teach1_TEACHER','101', 'usr_teach1', 'TEACHER', 'ACTIVE'),
  ('101_usr_stu101_STUDENT','101', 'usr_stu101', 'STUDENT', 'ACTIVE'),
  ('101_usr_stu102_STUDENT','101', 'usr_stu102', 'STUDENT', 'ACTIVE'),
  ('101_usr_par1_PARENT',   '101', 'usr_par1',   'PARENT', 'ACTIVE');

INSERT IGNORE INTO parent_child_links (id, institute_id, parent_membership_id, student_membership_id)
VALUES
  ('101_usr_par1_PARENT__101_usr_stu101_STUDENT', '101', '101_usr_par1_PARENT', '101_usr_stu101_STUDENT');

INSERT IGNORE INTO batches (id, institute_id, name, subject, schedule_text, teacher_membership_id)
VALUES
  ('bat_phy1', '101', 'Physics & Maths Target', 'Physics', 'Mon-Sat 10:00 AM', '101_usr_teach1_TEACHER');

INSERT IGNORE INTO tests (id, institute_id, batch_id, title, max_marks, test_date)
VALUES
  ('tst_mock1', '101', 'bat_phy1', 'Weekly Mock Test #1', 100.00, CURDATE());

INSERT IGNORE INTO test_results (id, institute_id, test_id, student_membership_id, marks_obtained, rank_position, percentile, is_topper, remarks)
VALUES
  ('tst_mock1_101_usr_stu102_STUDENT', '101', 'tst_mock1', '101_usr_stu102_STUDENT', 92.00, 1, 100.00, TRUE, 'Topper'),
  ('tst_mock1_101_usr_stu101_STUDENT', '101', 'tst_mock1', '101_usr_stu101_STUDENT', 84.00, 2, 0.00, FALSE, 'Good progress');

INSERT IGNORE INTO fees (id, institute_id, student_membership_id, title, amount_due, status)
VALUES
  ('fee_dec1', '101', '101_usr_stu101_STUDENT', 'December Tuition Fee', 1500.00, 'PENDING');

INSERT IGNORE INTO announcements (id, institute_id, target_role, title, message)
VALUES
  ('ann_wel1', '101', 'ALL', 'Mock Test Results Live', 'Weekly Mock Test #1 ranks are now available in Rank Room.');
