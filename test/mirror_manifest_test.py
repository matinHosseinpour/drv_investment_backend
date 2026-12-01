"""Trust-boundary tests for multiarchitecture mirror resolution; no network."""
import hashlib, importlib.util, json, unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('mirror_preflight',Path(__file__).parents[1]/'tools/verify-pole-mirrors.py')
mirror=importlib.util.module_from_spec(spec);spec.loader.exec_module(mirror)

class ManifestTrustTests(unittest.TestCase):
 def setUp(self):
  self.child='sha256:'+'1'*64
  self.document={'manifests':[{'digest':self.child,'platform':{'os':'linux','architecture':'amd64'}},{'digest':'sha256:'+'2'*64,'platform':{'os':'unknown','architecture':'unknown'},'annotations':{'vnd.docker.reference.type':'attestation-manifest'}}]}
 def encoded(self):
  raw=json.dumps(self.document).encode();return raw,'sha256:'+hashlib.sha256(raw).hexdigest()
 def test_platform_must_belong_to_exact_pinned_index(self):
  raw,digest=self.encoded()
  self.assertEqual(mirror.select_platform(raw,digest,'linux','x86_64'),self.child)
  with self.assertRaises(RuntimeError):mirror.select_platform(raw,'sha256:'+'0'*64,'linux','amd64')
  with self.assertRaises(RuntimeError):mirror.select_platform(raw,digest,'linux','arm64')
 def test_ambiguous_platform_or_malformed_digest_is_rejected(self):
  self.document['manifests'].append(self.document['manifests'][0].copy())
  with self.assertRaises(RuntimeError):mirror.select_platform(*self.encoded(),'linux','amd64')
  self.document['manifests']=self.document['manifests'][:1];self.document['manifests'][0]['digest']='not-a-digest'
  with self.assertRaises(RuntimeError):mirror.select_platform(*self.encoded(),'linux','amd64')

if __name__=='__main__':unittest.main()
