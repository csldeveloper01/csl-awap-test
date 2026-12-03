-- Legacy Skill Matrix Database Cleanup Reference (Non-Destructive Manual Maintenance Only)
-- =========================================================================================
-- During consolidation into the CSL Assessment Portal:
--   - apps.skills, apps.courses, apps.activities, apps.performance, and users.StudentProfile
--     were decoupled and removed from INSTALLED_APPS and URL routing.
--   - apps.users migrations were squashed into 0001_initial with ZERO dependency on courses.
--
-- IMPORTANT:
--   Do NOT run destructive drops without taking a database snapshot/backup first.
--   Because apps.assessments only references users.User, existing Neon/PostgreSQL assessment
--   records continue operating immediately with these orphaned tables left intact.
--   Once you have verified assessment data integrity and taken a backup, an administrator may
--   optionally remove orphaned legacy tables and stale migration history entries:

BEGIN;

-- 1. Drop legacy Skill Matrix tables (order handles FK dependencies safely)
DROP TABLE IF EXISTS performance_studentperformance CASCADE;
DROP TABLE IF EXISTS activities_studentprogress CASCADE;
DROP TABLE IF EXISTS activities_activitytestcase CASCADE;
DROP TABLE IF EXISTS activities_activitysubmission CASCADE;
DROP TABLE IF EXISTS activities_activity CASCADE;
DROP TABLE IF EXISTS activities_project CASCADE;
DROP TABLE IF EXISTS activities_task CASCADE;
DROP TABLE IF EXISTS activities_assessment CASCADE;
DROP TABLE IF EXISTS activities_question CASCADE;
DROP TABLE IF EXISTS courses_courseskill CASCADE;
DROP TABLE IF EXISTS courses_batch CASCADE;
DROP TABLE IF EXISTS courses_course CASCADE;
DROP TABLE IF EXISTS skills_subskill CASCADE;
DROP TABLE IF EXISTS skills_skill CASCADE;
DROP TABLE IF EXISTS skills_skillcategory CASCADE;
DROP TABLE IF EXISTS users_studentprofile CASCADE;

-- 2. Clean orphaned Django migration records for removed apps
DELETE FROM django_migrations
WHERE app IN ('skills', 'courses', 'activities', 'performance');

-- Optionally prune ContentType rows for removed apps (run only if no admin log references remain)
-- DELETE FROM django_content_type WHERE app_label IN ('skills', 'courses', 'activities', 'performance')
--    OR (app_label = 'users' AND model = 'studentprofile');

COMMIT;
