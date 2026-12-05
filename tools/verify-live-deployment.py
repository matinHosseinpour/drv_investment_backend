#!/usr/bin/env python3
"""Run ON POLE after deployment. No credentials, environment dumps or TLS bypass."""
import argparse,hashlib,json,ssl,subprocess
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import build_opener,HTTPSHandler,HTTPRedirectHandler
from urllib.error import HTTPError
ROOT=Path(__file__).resolve().parents[1]
def run(args,cwd=ROOT):
 p=subprocess.run(args,cwd=cwd,capture_output=True,text=True,timeout=60)
 if p.returncode:raise RuntimeError('Verification command failed')
 return p.stdout.strip()
class NoRedirect(HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs):return None
http=build_opener(HTTPSHandler(context=ssl.create_default_context()),NoRedirect())
def get(url,max_bytes=20000):
 try:
  with http.open(url,timeout=30) as r:
   body=r.read(max_bytes+1)
   if len(body)>max_bytes:raise RuntimeError('Verification response exceeded its bound')
   return r.status,body
 except HTTPError as e:return e.code,b''
def verify_chart_runtime(url,expected=None):
 if expected is None:expected=json.loads((ROOT.parent/'front/src/modules/financial-chart/native-runtime.json').read_text())
 status,body=get(url.rstrip('/')+'/vendor/tradingview/charting_library/charting_library.standalone.js',25*1024*1024)
 if status!=200 or hashlib.sha256(body).hexdigest()!=expected['entrypointSha256']:raise RuntimeError('Native chart runtime missing or unexpected')
 return {'status':'passed','version':expected['version']}

def verify(url):
 u=urlparse(url)
 if u.scheme!='https' or u.username or u.password or u.path not in ['', '/'] or u.query or u.fragment:raise RuntimeError('An exact HTTPS origin is required')
 report={}
 for service,repo in [('backend',ROOT),('front',ROOT.parent/'front')]:
  commit=run(['git','rev-parse','HEAD'],repo)
  if run(['git','status','--porcelain'],repo):raise RuntimeError('Dirty deployment checkout')
  if run(['git','rev-parse','origin/main'],repo)!=commit:raise RuntimeError('Deployment checkout does not match fetched origin/main')
  cid=run(['docker','compose','ps','-q',service])
  if not cid:raise RuntimeError('Running service missing')
  if run(['docker','inspect','--format','{{.HostConfig.Privileged}}',cid])!='false' or run(['docker','inspect','--format','{{.HostConfig.NetworkMode}}',cid])=='host':raise RuntimeError('Privileged or host-network container refused')
  image=run(['docker','inspect','--format','{{.Image}}',cid]);label=run(['docker','image','inspect','--format','{{index .Config.Labels "org.opencontainers.image.revision"}}',image])
  if label!=commit:raise RuntimeError('Running image does not identify the expected commit')
  if run(['docker','inspect','--format','{{.Config.User}}',cid])!='node':raise RuntimeError('Application container must run as node')
  opts=json.loads(run(['docker','inspect','--format','{{json .HostConfig.SecurityOpt}}',cid])) or []
  drops=json.loads(run(['docker','inspect','--format','{{json .HostConfig.CapDrop}}',cid])) or []
  if not any(x.startswith('no-new-privileges') for x in opts) or 'ALL' not in drops:raise RuntimeError('Container privilege restrictions missing')
  ports=json.loads(run(['docker','inspect','--format','{{json .NetworkSettings.Ports}}',cid]))
  for bindings in (ports or {}).values():
   for bind in bindings or []:
    if service=='backend' or bind['HostIp'] not in ['127.0.0.1','::1']:raise RuntimeError('Unexpected public application port')
  report[service]={'commit':commit,'imageId':image,'portsPrivate':True,'nonRoot':True}
 status,body=get(url.rstrip('/')+'/api/health')
 if status!=200 or json.loads(body).get('service')!='gpp-gold' or json.loads(body).get('ok') is not True or json.loads(body).get('revision')!=report['backend']['commit']:raise RuntimeError('HTTPS health check failed')
 front_status,front_body=get(url.rstrip('/')+'/version.json')
 if front_status!=200 or json.loads(front_body).get('commit')!=report['front']['commit']:raise RuntimeError('Live frontend commit does not match running image')
 chart_runtime=verify_chart_runtime(url)
 if get(url.rstrip('/')+'/login',256*1024)[0]!=200:raise RuntimeError('HTTPS login page unavailable')
 for route in ['/api/models/metadata','/api/models/default','/api/admin/users','/api/admin/audit','/api/changes','/api/changes/not-a-release/images/nope']:
  if get(url.rstrip('/')+route)[0]!=401:raise RuntimeError('Unauthenticated private route was not denied')
 return {'status':'passed','scope':'https_health_unauthenticated_access_and_running_image_commits','services':report,'chartRuntime':chart_runtime,'authenticatedRbac':'must additionally verify with authorized production test accounts'}
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--url',default='https://gold.darvishipioneers.com');a=p.parse_args()
 try:print(json.dumps(verify(a.url)))
 except Exception as error:print(json.dumps({'status':'failed','errorType':type(error).__name__,'details':'Live verification failed; no certificate/host-key bypass was attempted.'}));raise SystemExit(1)
