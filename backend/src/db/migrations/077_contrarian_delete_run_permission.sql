-- Delete an archived Contrarian Finder run (e.g. an Incomplete one) from the Run History drawer.
-- Zero default grants; admin-master only (enforced in roles.service.ts ADMIN_MASTER_ONLY_PERMISSIONS)
-- and a child of contrarian_finder:view_history (PERMISSION_REQUIRES).
INSERT INTO m_function_master (permission_key, name, description, status) VALUES
  ('contrarian_finder:delete_run', 'Delete Contrarian Finder Run',
   'Delete an archived Contrarian Finder run from the Run History drawer. Admin-master only.',
   'active');
