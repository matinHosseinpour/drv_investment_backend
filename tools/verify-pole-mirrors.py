#!/usr/bin/env python3
"""Run ON POLE: verify TLS, pinned Docker pulls, signed APT, npm and pip bytes.
This preflight does not deploy services or change Docker daemon configuration.
"""
import argparse,base64,hashlib,hmac,ipaddress,json,os,re,socket,ssl,subprocess,tempfile
from pathlib import Path
from urllib.parse import urlparse,urljoin
from urllib.request import Request,urlopen,build_opener,HTTPSHandler,HTTPRedirectHandler
ROOT=Path(__file__).resolve().parents[1]
class HTTPSOnly(HTTPRedirectHandler):
 def redirect_request(self,req,fp,code,msg,headers,newurl):
  if urlparse(newurl).scheme!='https':raise RuntimeError('HTTPS downgrade refused')
  return super().redirect_request(req,fp,code,msg,headers,newurl)
opener=build_opener(HTTPSHandler(context=ssl.create_default_context()),HTTPSOnly())
def fetch(url,limit=20_000_000):
 parsed=urlparse(url)
 if parsed.scheme!='https' or parsed.username or parsed.password:raise RuntimeError('HTTPS without embedded credentials required')
 with opener.open(Request(url,headers={'User-Agent':'Chart-deployment-preflight/1.0'}),timeout=30) as r:
  data=r.read(limit+1)
  if len(data)>limit:raise RuntimeError('Artifact too large')
  return data

def run(args):
 p=subprocess.run(args,capture_output=True,text=True,timeout=600)
 if p.returncode:raise RuntimeError('Verified external operation failed: '+args[0])
 return p.stdout.strip()
def config(file):
 values={}
 for line in file.read_text().splitlines():
  if line.strip() and not line.lstrip().startswith('#'):
   k,v=line.split('=',1);values[k.strip()]=v.strip()
 return values

def verify(env,pull=True,edge=False):
 pins=json.loads((ROOT/'deploy/image-digests.json').read_text())['images'];checks=[]
 hosts={'NPM_REGISTRY':['registry.npmjs.org','mirror-npm.runflare.com'],'PYPI_INDEX_URL':['pypi.org','mirror-pypi.runflare.com'],'DEBIAN_MIRROR':['deb.debian.org','mirror.arvancloud.ir'],'DEBIAN_SECURITY_MIRROR':['deb.debian.org','security.debian.org','mirror.arvancloud.ir']}
 for key,allowed in hosts.items():
  u=urlparse(env[key])
  if u.scheme!='https' or u.hostname not in allowed or u.username or u.password or u.query or u.fragment:raise RuntimeError('Unapproved package mirror: '+key)
 references=[]
 for key,name in [('NODE_IMAGE','node'),('NGINX_IMAGE','nginx'),('CERTBOT_IMAGE','certbot')]:
  value=env[key];expected=pins[name]
  if not re.fullmatch(r'docker\.arvancloud\.ir/'+re.escape(expected['repository'])+r':[^@\s]+@'+re.escape(expected['digest']),value):raise RuntimeError('Upstream-pinned mirror image required: '+name)
  if name=='node' or edge:references.append(value)
 if pull:
  info=json.loads(run(['docker','info','--format','{{json .RegistryConfig}}']))
  index=info.get('IndexConfigs',{}).get('docker.arvancloud.ir',{})
  if index.get('Secure',True) is False:raise RuntimeError('Docker mirror is configured as insecure')
  addresses={r[4][0] for r in socket.getaddrinfo('docker.arvancloud.ir',443,type=socket.SOCK_STREAM)}
  for cidr in info.get('InsecureRegistryCIDRs',[]):
   if any(ipaddress.ip_address(a) in ipaddress.ip_network(cidr) for a in addresses if ipaddress.ip_address(a).version==ipaddress.ip_network(cidr).version):raise RuntimeError('Docker mirror matches an insecure registry CIDR')
  for reference in references:
   run(['docker','pull',reference]);digests=json.loads(run(['docker','image','inspect','--format','{{json .RepoDigests}}',reference]))
   if not any(x.endswith('@'+reference.split('@')[1]) for x in digests or []):raise RuntimeError('Pulled image digest not confirmed')
  checks.append(str(len(references))+'_upstream_pinned_image_pulls')
  run(['docker','run','--rm','--mount','type=bind,src='+str(ROOT/'deploy/configure-apt.cjs')+',dst=/configure-apt.cjs,readonly','-e','DEBIAN_MIRROR='+env['DEBIAN_MIRROR'],'-e','DEBIAN_SECURITY_MIRROR='+env['DEBIAN_SECURITY_MIRROR'],env['NODE_IMAGE'],'sh','-ec','node /configure-apt.cjs && apt-get update'])
  checks.append('apt_inrelease_signatures_verified_by_debian_keyring')
 lock=json.loads((ROOT/'package-lock.json').read_text());entry=lock['packages']['node_modules/class-transformer']
 source=urlparse(entry['resolved']);artifact=env['NPM_REGISTRY'].rstrip('/')+source.path
 value=fetch(artifact);algorithm,expected=entry['integrity'].split('-',1)
 if algorithm!='sha512' or not hmac.compare_digest(base64.b64encode(hashlib.sha512(value).digest()).decode(),expected):raise RuntimeError('npm lockfile integrity mismatch')
 checks.append('npm_tarball_matches_committed_sha512')
 # A direct pinned wheel download through pip also tests TLS, resolution and all required hashes.
 with tempfile.TemporaryDirectory(prefix='chart-pip-preflight-') as tmp:
  import sys
  clean={k:v for k,v in os.environ.items() if not k.startswith('PIP_') and k not in ['REQUESTS_CA_BUNDLE','CURL_CA_BUNDLE','PYTHONHTTPSVERIFY']};clean['PIP_CONFIG_FILE']=os.devnull
  p=subprocess.run([sys.executable,'-m','pip','download','--no-cache-dir','--require-hashes','--only-binary=:all:','--no-deps','--index-url',env['PYPI_INDEX_URL'],'-r',str(ROOT/'requirements.txt'),'--dest',tmp],env=clean,capture_output=True,timeout=180)
  if p.returncode:raise RuntimeError('Python mirror TLS/hash verification failed')
  wheels=list(Path(tmp).glob('xlrd-2.0.2-*.whl'))
  expected=re.search(r'--hash=sha256:([a-f0-9]{64})',(ROOT/'requirements.txt').read_text()).group(1)
  if len(wheels)!=1 or not hmac.compare_digest(hashlib.sha256(wheels[0].read_bytes()).hexdigest(),expected):raise RuntimeError('Python wheel integrity mismatch')
 checks.append('python_wheel_matches_committed_sha256');return checks
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--env-file',type=Path,default=ROOT/'deploy/iran.env');p.add_argument('--edge',action='store_true',help='Also verify optional Nginx and Certbot pulls');p.add_argument('--packages-only',action='store_true',help='No Docker checks; not a full deployment preflight');a=p.parse_args()
 try:print(json.dumps({'status':'passed','scope':'packages_only' if a.packages_only else 'this_machine_full_mirror_preflight','checks':verify(config(a.env_file),not a.packages_only,a.edge)}))
 except Exception as error:print(json.dumps({'status':'failed','errorType':type(error).__name__,'details':'Preflight failed closed; no TLS/signature bypass was attempted.'}));raise SystemExit(1)
