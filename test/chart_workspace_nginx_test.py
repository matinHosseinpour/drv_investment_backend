import importlib.util,unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('workspace_nginx',Path(__file__).parents[1]/'deploy/chart_workspace_nginx.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
class WorkspaceNginx(unittest.TestCase):
 def test_only_chart_tls_block_changes(self):
  old='server { listen 443 ssl; server_name other.example; location / { proxy_pass http://127.0.0.1:9000; } }\nserver { listen 80; server_name gold.darvishipioneers.com; return 301 https://$host$request_uri; }\nserver { listen 443 ssl; server_name gold.darvishipioneers.com; client_max_body_size 64k; location / { proxy_pass http://127.0.0.1:3100; } }'
  new=module.scoped_update(old);self.assertEqual(new.count('/api/chart-workspaces/'),1);self.assertIn('client_max_body_size 64k;',new);self.assertTrue(new.startswith(old.split('\n')[0]));self.assertEqual(module.scoped_update(new),new)
 def test_uncertain_or_wrong_upstreams_are_refused(self):
  for text in ['server { listen 443 ssl; server_name other.example; }','server { listen 443 ssl; server_name gold.darvishipioneers.com; proxy_pass http://example.com; }']:
   with self.assertRaises(ValueError):module.scoped_update(text)
