/* Preserve Debian's archive trust roots; select only HTTPS transport endpoints. */
const fs=require('node:fs');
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
if(require.main===module){
 configure();fs.writeFileSync('/etc/apt/apt.conf.d/99-chart-secure','Acquire::https::Verify-Peer "true";\nAcquire::https::Verify-Host "true";\nAcquire::AllowInsecureRepositories "false";\nAcquire::AllowDowngradeToInsecureRepositories "false";\nAcquire::Check-Valid-Until "true";\nAPT::Get::AllowUnauthenticated "false";\n');
}
module.exports={configure,approvedUrl};
