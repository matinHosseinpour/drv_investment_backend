'use strict';
// Process-local derived data only. Authorization and per-user filtering must
// still run on every request; never put sessions or permission decisions here.
class VersionedCache{
 constructor({maxEntries=2,maxBytes=16*1024*1024}={}){this.entries=new Map();this.bytes=0;this.maxEntries=maxEntries;this.maxBytes=maxBytes;}
 get(key,version){const entry=this.entries.get(key);if(!entry)return undefined;if(entry.version!==version){this.delete(key);return undefined;}this.entries.delete(key);this.entries.set(key,entry);return entry.value;}
 delete(key){const old=this.entries.get(key);if(old){this.bytes-=old.bytes;this.entries.delete(key);}}
 set(key,version,value,bytes){this.delete(key);if(!Number.isFinite(bytes)||bytes<0||bytes>this.maxBytes)return value;while(this.entries.size&&(this.entries.size>=this.maxEntries||this.bytes+bytes>this.maxBytes))this.delete(this.entries.keys().next().value);this.entries.set(key,{version,value,bytes});this.bytes+=bytes;return value;}
}
module.exports={VersionedCache};
