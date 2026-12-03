const engine=require('./releases.cjs'),{coverage}=require('./release-coverage.cjs');
function assemble(input,notes){
 const stage=input?.staged;
 if(stage?.schema!==1||stage.kind!=='chart-mobile-stage'||JSON.stringify(stage.sourceDigests)!==JSON.stringify(input.sourceDigests)||Object.values(stage.sourceDigests).some(s=>!/^[a-f0-9]{64}$/.test(s)))throw Error('STAGED_SOURCE_MISMATCH');
 if(stage.version!==notes.version||stage.title!==notes.title||JSON.stringify(stage.base)!==JSON.stringify(notes.base)||JSON.stringify(stage.changes.map(({target,summary})=>({target,summary})))!==JSON.stringify(notes.changes))throw Error('STAGED_NOTES_MISMATCH');
 const required=coverage(input.files,notes.coverageOverrides);
 const bundle={manifest:{schema:1,id:'release-'+stage.version,version:stage.version,title:stage.title,preview:false,commits:input.commits,base:stage.base,capturedAt:stage.capturedAt,changes:stage.changes,requiredTargets:required.targets,coverage:required.files,sourceDigests:stage.sourceDigests},images:input.images};
 engine.validate(bundle);return bundle;
}
module.exports={assemble};
