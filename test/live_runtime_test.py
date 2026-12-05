import hashlib
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('chart_live',Path(__file__).parents[1]/'tools/verify-live-deployment.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
class RuntimeChecks(unittest.TestCase):
 def test_missing_or_unexpected_runtime_cannot_pass_live_verification(self):
  body=b'synthetic runtime response';expected={'version':'fixture','entrypointSha256':hashlib.sha256(body).hexdigest()}
  for status,payload in [(404,b''),(200,b'<html>not a library</html>'),(200,b'wrong version')]:
   with self.subTest(status=status),patch.object(module,'get',return_value=(status,payload)):
    with self.assertRaises(RuntimeError):module.verify_chart_runtime('https://example.test',expected)
  with patch.object(module,'get',return_value=(200,body)) as get:
   self.assertEqual(module.verify_chart_runtime('https://example.test',expected),{'status':'passed','version':'fixture'})
   self.assertEqual(get.call_args.args[0],'https://example.test/vendor/tradingview/charting_library/charting_library.standalone.js')
 def test_runtime_requires_the_expected_bytes_even_when_health_is_ok(self):
  with patch.object(module,'get',return_value=(200,b'{"ok":true}')):
   with self.assertRaises(RuntimeError):module.verify_chart_runtime('https://example.test',{'version':'fixture','entrypointSha256':'0'*64})

class HtmlBounds(unittest.TestCase):
 def test_valid_login_html_larger_than_legacy_cap_remains_bounded(self):
  from io import BytesIO
  class Response(BytesIO):
   status=200
  body=b'<!doctype html>'+b' '*24000
  with patch.object(module.http,'open',return_value=Response(body)):
   self.assertEqual(module.get('https://example.test/login',256*1024),(200,body))
  with patch.object(module.http,'open',return_value=Response(b'x'*(256*1024+1))):
   with self.assertRaises(RuntimeError):module.get('https://example.test/login',256*1024)

if __name__=='__main__':unittest.main()
