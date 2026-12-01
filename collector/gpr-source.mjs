// This is the author's own website repository, not a third-party data proxy.
// Its CNAME is www.matteoiacoviello.com; identical file bytes were verified.
export const GPR_WEBSITE='https://www.matteoiacoviello.com/gpr_files/data_gpr_export.xls';
export const GPR_AUTHOR_REPOSITORY='https://raw.githubusercontent.com/iacoviel/iacoviel.github.io/master/gpr_files/data_gpr_export.xls';
export async function retrieveGpr(source,result,download){
 if(source.url!==GPR_WEBSITE)throw Error('UNEXPECTED_GPR_SOURCE');
 try{await download(source);return;}catch{}
 await download({...source,url:GPR_AUTHOR_REPOSITORY});
 // Record where the successful response actually came from, only after success.
 Object.assign(result,{primaryUrl:GPR_WEBSITE,url:GPR_AUTHOR_REPOSITORY,retrievalMethod:'author_website_repository'});
}
