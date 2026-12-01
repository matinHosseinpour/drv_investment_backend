/* Preserve Debian's archive trust roots; select only HTTPS transport endpoints. */
const fs=require('node:fs');
const path=require('node:path');
const {rootCertificates}=require('node:tls');
function approvedUrl(value,hosts){const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||!hosts.includes(url.hostname))throw Error('Unapproved HTTPS package mirror');return url.href.replace(/\/$/,'');}
function configure(file='/etc/apt/sources.list.d/debian.sources',options={}){
 const archive=approvedUrl(options.archive||process.env.DEBIAN_MIRROR||'https://deb.debian.org/debian',['deb.debian.org','mirror.arvancloud.ir']);
 const security=approvedUrl(options.security||process.env.DEBIAN_SECURITY_MIRROR||'https://deb.debian.org/debian-security',['deb.debian.org','security.debian.org','mirror.arvancloud.ir']);
 const original=fs.readFileSync(file,'utf8'),signedBy=original.match(/^Signed-By:.*$/gm);
 if(!signedBy?.length||/^Trusted:\s*yes/im.test(original))throw Error('Debian Signed-By trust configuration is required');
 const next=original.replace(/^URIs:\s+.*$/gm,line=>{
  const urls=line.replace(/^URIs:\s+/,'').trim().split(/\s+/);
  return 'URIs: '+urls.map(raw=>{const url=new URL(raw);if(!['deb.debian.org','security.debian.org','mirror.arvancloud.ir'].includes(url.hostname))throw Error('Unexpected base-image APT source');return /debian-security\/?$/.test(url.pathname)?security:archive;}).join(' ');
 });
 if(JSON.stringify(next.match(/^Signed-By:.*$/gm))!==JSON.stringify(signedBy))throw Error('APT trust roots changed');
 fs.writeFileSync(file,next);return next;
}
function configureTrust(caFile='/etc/ssl/certs/ca-certificates.crt',configFile='/etc/apt/apt.conf.d/99-chart-secure'){
 // The pinned slim image has Node's Mozilla trust roots but no OS CA package yet.
 // Bootstrap the normal trust path; signed ca-certificates replaces it on install.
 if(!fs.existsSync(caFile)){
  if(!rootCertificates.length)throw Error('Trusted Node CA roots are unavailable');
  fs.mkdirSync(path.dirname(caFile),{recursive:true});
  fs.writeFileSync(caFile,rootCertificates.join('\n')+'\n',{flag:'wx',mode:0o644});
 }
 fs.writeFileSync(configFile,'Acquire::https::Verify-Peer "true";\nAcquire::https::Verify-Host "true";\nAcquire::AllowInsecureRepositories "false";\nAcquire::AllowDowngradeToInsecureRepositories "false";\nAcquire::Check-Valid-Until "true";\nAPT::Get::AllowUnauthenticated "false";\nAPT::Update::Error-Mode "any";\n');
}
if(require.main===module){configure();configureTrust();}
module.exports={configure,approvedUrl,configureTrust};
