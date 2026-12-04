#!/usr/bin/env python3
"""Idempotent scoped body limit for personal chart layouts. No secrets or backups."""
import argparse,json,os,re,subprocess,tempfile
from pathlib import Path
DOMAIN='gold.darvishipioneers.com'
ROUTE='''    # Chart personal workspaces: authenticated/RBAC-checked by Nest.
    location ^~ /api/chart-workspaces/ {
        client_max_body_size 512k;
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_read_timeout 60s;
    }
'''
def scoped_update(text):
    # The installed Chart site uses ordinary server/location blocks; comments and quotes are masked.
    masked=re.sub(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|#[^\n]*',lambda m:' '*(len(m[0])),text)
    blocks=[]
    for match in re.finditer(r'\bserver\s*\{',masked):
        start=match.end();depth=1;end=start
        while end<len(masked) and depth:
            depth += (masked[end]=='{')-(masked[end]=='}');end+=1
        if depth:raise ValueError('INVALID_NGINX_BLOCK')
        body=text[start:end-1]
        if re.search(r'\bserver_name\s+[^;]*\b'+re.escape(DOMAIN)+r'(?=\s|;)',body) and re.search(r'\blisten\s+443\b',body):blocks.append((start,end-1,body))
    if len(blocks)!=1:raise ValueError('EXACT_CHART_TLS_SITE_REQUIRED')
    start,end,body=blocks[0]
    if re.search(r'location\s+\^~\s+/api/chart-workspaces/\s*\{',body):
        if not re.search(r'location\s+\^~\s+/api/chart-workspaces/\s*\{[^}]*client_max_body_size\s+512k\s*;',body):raise ValueError('EXISTING_ROUTE_NEEDS_REVIEW')
        return text
    if 'proxy_pass http://127.0.0.1:3100;' not in body:raise ValueError('EXPECTED_LOOPBACK_FRONT_REQUIRED')
    return text[:end]+ROUTE+text[end:]
def atomic(file,data,mode):
    fd,name=tempfile.mkstemp(prefix='.chart-nginx-',dir=file.parent)
    try:
        os.fchmod(fd,mode)
        with os.fdopen(fd,'w') as stream:stream.write(data);stream.flush();os.fsync(stream.fileno())
        os.replace(name,file)
    finally:
        if os.path.exists(name):os.unlink(name)
def main():
    p=argparse.ArgumentParser();p.add_argument('--apply',action='store_true');args=p.parse_args()
    if os.geteuid()!=0:raise ValueError('ROOT_REQUIRED')
    result=subprocess.run(['nginx','-T'],capture_output=True,text=True,check=True)
    files=set(re.findall(r'^# configuration file (/[^\n]+):$',result.stdout,re.M));candidates=[]
    for raw in files:
        file=Path(raw).resolve()
        if not file.is_relative_to('/etc/nginx') or not file.is_file():continue
        text=file.read_text()
        if DOMAIN not in text:continue
        try:new=scoped_update(text)
        except ValueError:continue
        candidates.append((file,text,new))
    if len(candidates)!=1:raise ValueError('EXACT_CHART_CONFIG_REQUIRED')
    file,old,new=candidates[0];changed=new!=old
    if args.apply and changed:
        stat=file.stat()
        if stat.st_uid!=0 or stat.st_mode&0o022:raise ValueError('UNSAFE_NGINX_CONFIG')
        atomic(file,new,stat.st_mode&0o777)
        try:
            subprocess.run(['nginx','-t'],capture_output=True,check=True)
            subprocess.run(['systemctl','reload','nginx'],capture_output=True,check=True)
        except Exception:
            atomic(file,old,stat.st_mode&0o777)
            subprocess.run(['nginx','-t'],capture_output=True,check=True)
            raise
    print(json.dumps({'domain':DOMAIN,'changed':changed,'applied':args.apply,'scope':'/api/chart-workspaces/','bodyLimit':'512k','backups':False}))
if __name__=='__main__':
    try:main()
    except Exception as e:raise SystemExit(str(e) if isinstance(e,ValueError) else type(e).__name__)
